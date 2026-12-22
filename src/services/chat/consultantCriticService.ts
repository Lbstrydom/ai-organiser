/**
 * Independent cross-family critic (plan Cluster D / Phase 7). Implements the
 * `StoryboardJudge` seam Cluster A exposed: a single LLM pass that (1) verifies the
 * inferential (cited-but-not-verbatim) numeric claims against a BLIND
 * `{claim, cited_spans}` payload, and (2) checks the storyline for MECE + laddering.
 *
 * The CALLER resolves the critic's LLM context to a DIFFERENT model family from the
 * generator (via `presentationModelResolver` → a specialist service), so this is a
 * genuinely independent review, not the author grading its own work. Never throws —
 * any failure (offline / abort / malformed JSON) degrades to an empty verdict, so
 * the deterministic structural audit always stands on its own.
 */
import type { LLMFacadeContext } from '../llmFacade';
import { summarizeText } from '../llmFacade';
import type { ConsultantStoryboard, EvidenceSpan } from '../presentationIr/consultantStoryboard';
import type { ClaimCheck } from '../presentationIr/evidenceGrounding';
import { selfCheckStoryboard, buildGroundingAuditPayload } from '../presentationIr/evidenceGrounding';
import type { StoryboardJudge, JudgeVerdict, StructuralFinding } from './consultantAuditService';
import { isValidFinding } from './consultantAuditService';
import type { Fidelity } from '../types';
import type { OutlineKind } from '../presentationIr/outlineKind';
import { leftOutOf } from '../presentationIr/outlineCoverage';
import { SUMMARY_RULES } from '../presentationIr/storyboardPrompts';
import { ARGUMENT_FAULT_KINDS, SUMMARY_FAULT_KINDS } from '../presentationIr/structuralAuditTypes';
import type { ArgumentFaultKind } from '../presentationIr/structuralAuditTypes';
import type { Independence } from '../presentationIr/presentationModelResolver';
import { independenceFor } from '../presentationIr/presentationModelResolver';
import { tryExtractJson } from '../../utils/responseParser';
import { logger } from '../../utils/logger';

export interface CriticOptions {
    signal?: AbortSignal;
    outputLanguage?: string;
    timeoutMs?: number;
    /** Same-provider critic role: switch the model via modelOverride (cross-provider uses a specialist context). */
    modelOverride?: string;
    /** The `fidelity` of the generation call that produced the storyboard being judged. A getter, because the
     *  judge is built before generation finishes (llm-option-fidelity D3). Absent -> independence is unknown. */
    getGeneratorFidelity?: () => Fidelity | undefined;
    /** The sharper checklist (policy `criticChecklist`, plan §4.6): adds the closed argument-fault kinds. Absent or false → today's prompt, byte-identical. */
    criticChecklist?: boolean;
    /** `summarise`: judged on coverage, balance, duplicates and titles against content, never as an argument. Absent = today's review. */
    kind?: OutlineKind;
    /** Called once when the critic call failed (not when the person stopped it): nothing was reviewed. */
    onFailure?: () => void;
    /** Called once after a successful critic call with the recomputed independence. */
    onIndependence?: (independence: Independence) => void;
}

const DEFAULT_TIMEOUT_MS = 120_000;

function neutralise(s: string): string {
    return s.replace(/</g, '<​');
}

/** The checklist's extra tasks, each naming the anchor the answer must carry (plan §4.6). */
const CHECKLIST_TASKS = `4. MISSING CONDITION: does the recommendation rest on a condition no slide establishes? Flag it (dimension "missing-what-has-to-be-true", severity "major"; the message must name the condition; slideId = the recommendation's slide, or null).
5. OVERCLAIMING TITLE: is a slide's title wider, stronger or more general than the sources it cites? Flag it (dimension "title-overclaims-evidence", severity "major", slideId = the slide; the message must quote the overclaiming words).
6. ALTERNATIVE MISSING: does a recommendation or comparison omit what it was chosen over? Flag it (dimension "alternative-missing", severity "major", slideId = the slide; the message must name the missing alternative).
7. FIGURE CONFLICT: do two slides state one quantity differently? Flag it (dimension "figure-conflict", severity "major", slideId = the first slide, otherSlideId = the second slide; the message must name the quantity).
8. RANKING: does a title's ranking contradict the values shown on its own slide? Flag it (dimension "ranking-contradicts-values", severity "major", slideId = the slide; the message must name the item and the value).`;

const CHECKLIST_DETAIL_MAX = 600;

/** A slide's message and exhibit data for the checklist, bounded. */
function checklistDetail(s: ConsultantStoryboard['slides'][number]): string {
    const data = JSON.stringify(s.visual_data);
    const shown = data.length > CHECKLIST_DETAIL_MAX ? `${data.slice(0, CHECKLIST_DETAIL_MAX)}…` : data;
    return `\n   message: ${neutralise(s.core_message)}\n   exhibit: ${neutralise(shown)}`;
}

function buildCriticPrompt(storyboard: ConsultantStoryboard, inferential: readonly ClaimCheck[], catalog: readonly EvidenceSpan[], outputLanguage?: string, checklist = false): string {
    const langLine = outputLanguage && outputLanguage !== 'en' ? `\nWrite all messages in ${neutralise(outputLanguage)}.` : '';
    // With the checklist the critic compares titles with what the slides show, so it sees each slide's
    // message and exhibit data (audit B-r2 H4); without it the payload is today's.
    const slides = storyboard.slides.map((s, i) => `${i + 1}. [${s.role}] id=${s.id} — ${neutralise(s.action_title)}${checklist ? checklistDetail(s) : ''}`).join('\n');
    const claims = inferential.map((c, i) => {
        const p = buildGroundingAuditPayload(c, catalog);
        return `N${i + 1} (slide ${c.slideId}): claim="${neutralise(p.claim)}" | cited_sources=${neutralise(JSON.stringify(p.cited_spans))}`;
    }).join('\n');

    return `You are an INDEPENDENT review consultant pressure-testing a colleague's deck storyline before it ships. Be skeptical and specific.${langLine}

<thesis>${neutralise(storyboard.thesis)}</thesis>

<slides>
${slides}
</slides>

<numeric_claims_to_verify>
${claims || '(none)'}
</numeric_claims_to_verify>

<task>
1. GROUNDING: for each numeric claim, decide whether the cited_sources ACTUALLY support that exact number. If a claim is NOT supported by its cited sources, flag it (dimension "grounding", severity "blocker", slideId = the claim's slide).
2. MECE: do the slides overlap or leave gaps in the argument? Flag overlaps/gaps (dimension "mece", severity "major", slideId null).
3. LADDERING: does every slide ladder up to the thesis (pyramid principle)? Flag any slide that doesn't follow (dimension "laddering", severity "major", slideId = the slide).${checklist ? `\n${CHECKLIST_TASKS}` : ''}
</task>

<output_format>
Return ONLY a JSON array (no prose, no markdown fences):
[{"slideId":"<slide id or null>",${checklist ? '"otherSlideId":"<second slide id, figure-conflict only>",' : ''}"dimension":"grounding|mece|laddering${checklist ? `|${ARGUMENT_FAULT_KINDS.join('|')}` : ''}","severity":"blocker|major|minor","message":"<specific, actionable>"}]
Return [] when the storyline is sound.
</output_format>`;
}

/** The most source text the reviewer of a summary reads; above it, it gets the names of the sections instead. */
const REVIEW_SOURCE_CHARS = 120_000;
/** The most points a summary's reviewer may give. */
const MAX_SUMMARY_FINDINGS = 5;

/** The reviewer's prompt for an outline that summarises. `sourced`: every number to verify came with its source text. */
function buildSummaryCriticPrompt(storyboard: ConsultantStoryboard, inferential: readonly ClaimCheck[], catalog: readonly EvidenceSpan[], outputLanguage?: string): { prompt: string; sourced: boolean } {
    const langLine = outputLanguage && outputLanguage !== 'en' ? `\nWrite all messages in ${neutralise(outputLanguage)}.` : '';
    let sourced = true;
    const slides = storyboard.slides.map((s, i) => `${i + 1}. id=${s.id} — ${neutralise(s.action_title)}${checklistDetail(s)}`).join('\n');
    const whole = catalog.reduce((n, s) => n + s.text.length, 0) <= REVIEW_SOURCE_CHARS;
    // Without the source at hand, a claim comes with the text it cites, as long as there is room
    let room = REVIEW_SOURCE_CHARS;
    const citedText = (c: ClaimCheck): string => {
        const text = neutralise(JSON.stringify(buildGroundingAuditPayload(c, catalog).cited_spans));
        if (!whole && text.length > room) sourced = false;
        if (whole || text.length > room) return `cited spans: ${c.citedSpanIds.map(neutralise).join(', ')}`;
        room -= text.length;
        return `cited_sources=${text}`;
    };
    const claims = inferential.map((c, i) => `N${i + 1} (slide ${c.slideId}): claim="${neutralise(c.claim)}" | ${citedText(c)}`).join('\n');
    const source = whole
        ? catalog.map((s) => `[${neutralise(s.id)}] ${neutralise(s.text)}`).join('\n')
        : `(too long to give in full; its sections)\n${[...new Set(catalog.map((s) => s.section ?? ''))].filter(Boolean).map((s) => `- ${neutralise(s)}`).join('\n')}`;
    let missing: string[] = [];
    try {
        missing = leftOutOf(catalog, storyboard).map((l) => (l.points ? `${l.name} (${l.points.missing} of ${l.points.of} points)` : l.name));
    } catch (e) {
        // A help for the reviewer only: it reviews without it
        logger.warn('Presentation', `outline coverage failed: ${e instanceof Error ? e.message : String(e)}`);
    }

    const prompt = `You are an INDEPENDENT reviewer. A colleague wrote a slide outline that SUMMARISES the source below for readers who were not there. Compare the outline with the source.${langLine}

<rules_the_outline_was_given>
${SUMMARY_RULES}
</rules_the_outline_was_given>

<source>
${source}
</source>

<slides>
${slides}
</slides>

<possibly_left_out>
${missing.map((m) => `- ${neutralise(m)}`).join('\n') || '(none found)'}
</possibly_left_out>

<numeric_claims_to_verify>
${claims || '(none)'}
</numeric_claims_to_verify>

<task>
Report only what a reader would be misled by or would miss. At most ${MAX_SUMMARY_FINDINGS} points, the most important first; fewer is better. Do not judge the outline as an argument: there is no thesis to support, and a topic is never "off topic" because it does not fit the others.
1. grounding (severity "blocker"): a numeric claim above that the source does not support. slideId = its slide.
2. coverage (severity "major"): a main matter, decision or action of the source that no slide tells. Name it. "possibly_left_out" was found by comparing words and can be wrong: check it, and leave out minor items. slideId null.
3. balance (severity "minor"): a minor matter with a slide of its own while a main one has a line, or unrelated matters on one slide. slideId = the slide.
4. duplicate (severity "minor"): one matter told in full on two slides. "In short" naming it again is no duplicate. slideId = the second slide.
5. title-content (severity "major"): a title that its own slide's lines or figures, or the source, contradict. Quote the words. slideId = the slide.
</task>

<output_format>
Return ONLY a JSON array (no prose, no markdown fences):
[{"slideId":"<slide id or null>","dimension":"grounding|${SUMMARY_FAULT_KINDS.join('|')}","severity":"blocker|major|minor","message":"<one or two short sentences: what is wrong and what to change>"}]
Return [] when the outline is sound.
</output_format>`;
    return { prompt, sourced };
}

/** The anchor each argument-fault kind must carry; an answer without it is dropped. */
function hasAnchor(kind: ArgumentFaultKind, slideId: string | undefined, otherSlideId: unknown): boolean {
    if (kind === 'missing-what-has-to-be-true') return true; // a deck-level condition has no slide; the message names it
    if (!slideId) return false;
    if (kind === 'figure-conflict') return typeof otherSlideId === 'string' && otherSlideId !== '' && otherSlideId !== 'null' && otherSlideId !== slideId;
    return true;
}

/** Parse + runtime-validate the critic's JSON findings (normalises null/'' slideId → undefined). */
function parseCriticFindings(content: string, checklist: boolean, summary: boolean): StructuralFinding[] {
    const parsed = tryExtractJson(content);
    const arr = Array.isArray(parsed) ? parsed : [];
    const out: StructuralFinding[] = [];
    for (const raw of arr.slice(0, 50)) { // cap the number of untrusted findings
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        const slideId = typeof r.slideId === 'string' && r.slideId && r.slideId !== 'null' ? r.slideId : undefined;
        // Bound the untrusted diagnostic message (audit M16) so a runaway LLM
        // response can't inject a huge string into the audit/UI.
        const message = typeof r.message === 'string' ? r.message.slice(0, 500) : r.message;
        // Each kind of outline has its own closed list; a point of the other list is not shown.
        if (summary ? r.dimension !== 'grounding' && !(SUMMARY_FAULT_KINDS as readonly unknown[]).includes(r.dimension) : (SUMMARY_FAULT_KINDS as readonly unknown[]).includes(r.dimension)) continue;
        const isFault = (ARGUMENT_FAULT_KINDS as readonly unknown[]).includes(r.dimension);
        // Closed kinds: the argument-fault kinds exist only with the checklist on, and each needs its anchor.
        if (isFault && (!checklist || !hasAnchor(r.dimension as ArgumentFaultKind, slideId, r.otherSlideId))) continue;
        const other = typeof r.otherSlideId === 'string' && r.otherSlideId && r.otherSlideId !== 'null' ? r.otherSlideId : undefined;
        const candidate = { slideId, dimension: r.dimension, severity: r.severity, message, ...(isFault && other ? { relatedSlideIds: [other] } : {}) };
        if (isValidFinding(candidate)) out.push(candidate);
    }
    return summary ? [...out.filter((f) => f.severity === 'blocker'), ...out.filter((f) => f.severity !== 'blocker').slice(0, MAX_SUMMARY_FINDINGS)] : out;
}

/**
 * Build the independent-critic `StoryboardJudge`. The judge re-grounds the
 * storyboard against the catalog itself (so it needs no pre-computed report) and
 * runs ONE critic LLM call. Returns an empty verdict (graceful) on any failure.
 */
export function buildStoryboardJudge(
    context: LLMFacadeContext,
    catalog: readonly EvidenceSpan[],
    options: CriticOptions = {},
): StoryboardJudge {
    return async (storyboard: ConsultantStoryboard): Promise<JudgeVerdict> => {
        const grounding = selfCheckStoryboard(storyboard, catalog);
        // Nothing for the critic to add when there are no unverified numbers AND the
        // deck is too small to have MECE/laddering structure.
        const summary = options.kind === 'summarise';
        if (!summary && grounding.inferential.length === 0 && storyboard.slides.length < 2) return { findings: [] };
        try {
            const { prompt, sourced } = summary ? buildSummaryCriticPrompt(storyboard, grounding.inferential, catalog, options.outputLanguage) : { sourced: true, prompt: buildCriticPrompt(storyboard, grounding.inferential, catalog, options.outputLanguage, options.criticChecklist === true) };
            const r = await summarizeText(context, prompt, {
                signal: options.signal,
                timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
                label: 'presentation-critic',
                disableThinking: true,  // structured judgment task — no adaptive thinking (latency)
                ...(options.modelOverride ? { modelOverride: options.modelOverride } : {}),
            });
            if (options.signal?.aborted) return { findings: [] };
            if (!r.success || !r.content) {
                logger.warn('Presentation', `independent critic call failed: ${r.error ?? 'empty reply'}`);
                options.onFailure?.();
                return { findings: [] };
            }
            const findings = parseCriticFindings(r.content, options.criticChecklist === true, summary);
            // An empty list is a review; a list of which nothing can be used is none. A review that did not see the source of every
            // number is one too, but not a `reviewed` one: the code's own warnings about the numbers then stay.
            const reply = tryExtractJson(r.content);
            const reviewed = Array.isArray(reply) && (reply.length === 0 || findings.length > 0);
            if (!reviewed) options.onFailure?.();
            if (!options.getGeneratorFidelity && !options.onIndependence) return { findings, reviewed: reviewed && sourced };
            // The identity getter and the notice hook are auxiliary: a throw in either must not
            // discard findings the critic already produced.
            let independence: Independence = 'unknown';
            try {
                independence = independenceFor(options.getGeneratorFidelity?.(), r.fidelity);
            } catch (e) {
                logger.warn('Presentation', `critic independence check failed: ${e instanceof Error ? e.message : String(e)}`);
            }
            try {
                options.onIndependence?.(independence);
            } catch (e) {
                logger.warn('Presentation', `critic independence notice failed: ${e instanceof Error ? e.message : String(e)}`);
            }
            return { findings: findings.map((f) => ({ ...f, criticIndependence: independence })), reviewed: reviewed && sourced };
        } catch (e) {
            logger.warn('Presentation', `independent critic failed, using deterministic audit only: ${e instanceof Error ? e.message : String(e)}`);
            if (!options.signal?.aborted) options.onFailure?.();
            return { findings: [] };
        }
    };
}
