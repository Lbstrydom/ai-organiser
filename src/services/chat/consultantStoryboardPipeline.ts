/**
 * Consultant storyboard pipeline (plan Cluster A) — the thin orchestrator that
 * composes the pure content-spine services into the two seams the presentation
 * handler calls:
 *
 *   1. `runStoryboardStage` — brief + evidence → generate storyboard → ground →
 *      structural-audit → render the dot-dash storyline markdown (RETURNED to the
 *      handler, which keeps it in memory; no `.md` is written here — the handler
 *      materializes one only on an explicit Save / Create-deck, see
 *      storyline-deferred-materialization). (The pre-IR stage.)
 *   2. `buildDeckFromStoryboard` — the in-memory `ConsultantStoryboard` → validate →
 *      DETERMINISTIC translate → `SlideDeckIr`. (The primary after-review build.)
 *   3. `buildDeckFromStoryline` — a SAVED + hand-edited storyline `.md` → parse →
 *      re-ground → re-audit → translate → `SlideDeckIr`. (The note-editor path.)
 *
 * Extracted (not inlined into the 1500-line handler) so the composition is pure +
 * unit-testable; the handler keeps only the UI gate (write note / open / command).
 * The LLM judge is an injected seam (Cluster D supplies the cross-family critic).
 */
import type { Result } from '../../core/result';
import { ok, err } from '../../core/result';
import type { LLMFacadeContext } from '../llmFacade';
import type { SlideDeckIr } from '../presentationIr/slideIr';
import type { ConsultantStoryboard, EvidenceSpan } from '../presentationIr/consultantStoryboard';
import { validateStoryboard } from '../presentationIr/consultantStoryboard';
import type { GroundingReport } from '../presentationIr/evidenceGrounding';
import { selfCheckStoryboard } from '../presentationIr/evidenceGrounding';
import { generateStoryboard, generateRevisedStoryboard, translateStoryboardToIr } from '../presentationIr/storyboardService';
import type { GenerateStoryboardOptions, TranslateOptions } from '../presentationIr/storyboardService';
import type { StorylineComment } from '../presentationIr/storyboardPrompts';
import { storyboardToMarkdown } from '../presentationIr/dotDashSerializer';
import { markdownToStoryboard } from '../presentationIr/dotDashParser';
import type { ParseOptions } from '../presentationIr/dotDashParser';
import type { StructuralAuditResult, StoryboardJudge } from './consultantAuditService';
import { auditStoryboard, auditStoryboardWithJudge } from './consultantAuditService';

export interface StoryboardStageOptions extends GenerateStoryboardOptions {
    /** The italic line under the thesis (see `storyboardToMarkdown`); the note wording when absent. */
    intro?: string;
    /** Optional LLM judge for the MECE/laddering residue (Cluster D critic). */
    judge?: StoryboardJudge;
}

export interface StoryboardStageResult {
    readonly storyboard: ConsultantStoryboard;
    readonly grounding: GroundingReport;
    readonly audit: StructuralAuditResult;
    /** The dot-dash storyline note (written to the vault for the review gate). */
    readonly storylineMarkdown: string;
}

/**
 * The pre-IR stage: generate a grounded, audited storyboard and render the
 * outline `.md` the person reviews before any slide is built.
 */
// @duplicate-justification: target=src/services/chat/consultantStoryboardPipeline.ts:reviseStoryboard reason=pre-existing pair (drafting vs revising run different generators and retry rules); merging the shared tail is out of scope for this UI cleanup
export async function runStoryboardStage(
    context: LLMFacadeContext,
    brief: string,
    catalog: readonly EvidenceSpan[],
    options: StoryboardStageOptions = {},
): Promise<Result<StoryboardStageResult>> {
    const generated = await generateStoryboard(context, brief, catalog, options);
    if (!generated.ok) return generated;
    // Audit H8: keep the post-generate steps (selfCheck / judge / serialize) inside
    // the Result boundary — a throw here (injected judge, serializer, audit) must
    // surface as Result.err, not reject past the contract.
    try {
        const grounding = selfCheckStoryboard(generated.value, catalog);
        const audit = await auditStoryboardWithJudge(generated.value, grounding, options.judge, { outputLanguage: options.outputLanguage, outlineItems: options.outlineItems === true, kind: options.kind });
        const storylineMarkdown = storyboardToMarkdown(generated.value, { bySlide: audit.bySlide, intro: options.intro, kind: options.kind });
        return ok({ storyboard: generated.value, grounding, audit, storylineMarkdown });
    } catch (e) {
        return err(`storyboard stage: ${e instanceof Error ? e.message : String(e)}`);
    }
}

export interface DeckFromStorylineResult {
    readonly deck: SlideDeckIr;
    /** The outline the deck was built from (the designer pass re-designs from it). */
    readonly storyboard: ConsultantStoryboard;
    readonly grounding: GroundingReport;
    readonly audit: StructuralAuditResult;
    readonly comments: ReadonlyArray<{ slideId: string; comment: string }>;
}

/**
 * After sign-off: turn the (possibly edited) outline `.md` into a `SlideDeckIr`.
 * Re-grounds + re-audits the edited storyboard (the user may have changed claims),
 * then deterministically translates. Pass the kept evidence catalogue when there is
 * one, so the slides keep their sources. Pure (no LLM).
 */
export function buildDeckFromStoryline(
    storylineMarkdown: string,
    catalog: readonly EvidenceSpan[],
    outputLanguage?: string,
    translate: TranslateOptions = {},
    parse: ParseOptions = {},
): Result<DeckFromStorylineResult> {
    try { // Gemini-gate: SYNC export honours the Result boundary (parse/ground/audit/translate can throw).
        const parsed = markdownToStoryboard(storylineMarkdown, parse);
        if (!parsed.ok) return parsed;
        const grounding = selfCheckStoryboard(parsed.value.storyboard, catalog);
        const audit = auditStoryboard(parsed.value.storyboard, grounding, { outputLanguage, outlineItems: parse.items === true, kind: parsed.value.kind });
        const deck = translateStoryboardToIr(parsed.value.storyboard, catalog, translate);
        if (!deck.ok) return deck;
        return ok({ deck: deck.value, storyboard: parsed.value.storyboard, grounding, audit, comments: parsed.value.comments });
    } catch (e) {
        return err(`storyboard build from note: ${e instanceof Error ? e.message : String(e)}`);
    }
}

/** Primary after-review build: in-memory storyboard → IR directly (no markdown
 *  round-trip). Audit H5: re-validate at this boundary — the storyboard may arrive
 *  from a restored/persisted snapshot, not just a freshly schema-parsed LLM response,
 *  so don't trust the TS type at runtime. `translateStoryboardToIr` still applies its
 *  own `validateDeckIr` gate on the output. */
export function buildDeckFromStoryboard(storyboard: ConsultantStoryboard, catalog: readonly EvidenceSpan[] = [], translate: TranslateOptions = {}): Result<SlideDeckIr> {
    try { // Gemini-gate: the SYNC exports must honour the Result boundary too (H8 completion).
        const valid = validateStoryboard(storyboard);
        if (!valid.ok) return valid;
        return translateStoryboardToIr(valid.value, catalog, translate);
    } catch (e) {
        return err(`storyboard build: ${e instanceof Error ? e.message : String(e)}`);
    }
}

/**
 * Conversational revision step: apply the user's request (+ reviewer comments) to
 * the current storyboard, then re-ground + re-audit + re-render the storyline. The
 * caller posts it in the chat, updates a saved note, and stays in review. Same
 * `StoryboardStageResult` shape as `runStoryboardStage`.
 */
export async function reviseStoryboard(
    context: LLMFacadeContext,
    current: ConsultantStoryboard,
    request: string,
    comments: readonly StorylineComment[],
    catalog: readonly EvidenceSpan[],
    options: StoryboardStageOptions = {},
): Promise<Result<StoryboardStageResult>> {
    const revised = await generateRevisedStoryboard(context, current, request, comments, catalog, options);
    if (!revised.ok) return revised;
    try { // Audit H8: keep post-generate steps inside the Result boundary.
        const grounding = selfCheckStoryboard(revised.value, catalog);
        const audit = await auditStoryboardWithJudge(revised.value, grounding, options.judge, { outputLanguage: options.outputLanguage, outlineItems: options.outlineItems === true, kind: options.kind });
        const storylineMarkdown = storyboardToMarkdown(revised.value, { bySlide: audit.bySlide, intro: options.intro, kind: options.kind });
        return ok({ storyboard: revised.value, grounding, audit, storylineMarkdown });
    } catch (e) {
        return err(`storyboard revise: ${e instanceof Error ? e.message : String(e)}`);
    }
}

// Only an exact build word builds from the chat; the Create slides button is the
// usual way. Everything else, approvals included ("yes", "looks good") and a build
// phrase with a change after it ("create slides but drop slide 4"), is a revision,
// so a change request is never lost to an accidental build.
const BUILD_WORDS: ReadonlySet<string> = new Set(['build', 'build slides', 'build deck', 'create deck', 'create slides']);

/** True only for an exact build word (the button is the usual way to build). */
export function looksLikeBuildCommand(message: string): boolean {
    const m = message.trim().toLowerCase().replace(/[.!]+$/, '').replace(/\s+/g, ' ');
    return BUILD_WORDS.has(m);
}
