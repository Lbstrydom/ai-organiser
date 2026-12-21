/**
 * Automatic repair rounds (slide-designer-framework plan §2.2 "Rounds and stop rules").
 *
 * At most ONE storyline round and TWO deck rounds per generation. Only findings that
 * `actionsFor` lets trigger a repair AND that a code predicate can verify are targeted;
 * the creator's own word never counts as proof: code re-runs its checks. A round ends
 * `converged` (every target resolved, no new enforced code finding), `stalled` (the
 * change was not kept) or `capped` (round or call ceiling). Targets the predicate could
 * not re-measure are `unverified`, listed apart and never counted as converged.
 *
 * Never throws past `Result`; a failed round leaves the outline or deck as it was.
 */
import type { Result } from '../../core/result';
import { ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import type { ConsultantStoryboard, EvidenceSpan } from './consultantStoryboard';
import type { PresentationFeaturePolicy } from './featurePolicy';
import type { Finding, PassVerdict } from './findings';
import { actionsFor, dedupe, verifyingPredicateFor } from './findings';
import type { SlideDeckIr } from './slideIr';
import type { StorylineComment } from './storyboardPrompts';
import type { TranslateOptions } from './storyboardService';
import type { CallBudget, DesignerLlm } from './designerPass';
import { runDesignerPass } from './designerPass';
import { findingKey, keepIfBetter } from './keepIfBetter';

export type RepairKind = 'storyline' | 'deck';
export type RoundEnd = 'none' | 'converged' | 'stalled' | 'capped';

export interface CheckResult {
    readonly findings: readonly Finding[];
    readonly passes: readonly PassVerdict[];
}

export interface RepairReport {
    readonly kind: RepairKind;
    readonly rounds: number;
    readonly end: RoundEnd;
    /** Target finding ids by verdict after the last round. */
    readonly resolved: readonly string[];
    readonly unresolved: readonly string[];
    readonly unverified: readonly string[];
}

/** Slides one deck round may send (one designer batch), so a round costs at most two calls. */
export const MAX_REPAIR_SLIDES = 8;
const MAX_ROUNDS: Record<RepairKind, number> = { storyline: 1, deck: 2 };

/** Rounds this policy allows for a kind (0 when its member is off). */
export function roundsAllowed(policy: PresentationFeaturePolicy, kind: RepairKind): number {
    const mode = policy.autoRepair;
    return mode === 'both' || mode === kind ? MAX_ROUNDS[kind] : 0;
}

/** Model calls the deck rounds may add to a build's ceiling (one batch + one unreadable-answer repair per round). */
export function deckRepairCalls(policy: PresentationFeaturePolicy): number {
    return roundsAllowed(policy, 'deck') * 2;
}

/** The findings a round may target: repair-triggering, verifiable, not on a slide the user changed. */
export function repairTargets(findings: readonly Finding[], policy: PresentationFeaturePolicy, excluded: ReadonlySet<string> = new Set()): Finding[] {
    return dedupe(findings.filter((f) => actionsFor(f, policy, 'storyline').triggerRepair
        && !(f.subject.slideId && excluded.has(f.subject.slideId))));
}

function predicateOf(f: Finding): string | undefined {
    return f.source === 'code' ? f.predicate : verifyingPredicateFor(f.ruleId);
}

function sameSlide(a: Finding['subject'], b: Finding['subject']): boolean {
    return (a.slideId ?? '') === (b.slideId ?? '') && (a.occurrence ?? '') === (b.occurrence ?? '');
}

/** resolved = its predicate passes on the same subject; unresolved = still fails; unverified = neither measured. */
export function classifyTargets(targets: readonly Finding[], after: CheckResult): { resolved: string[]; unresolved: string[]; unverified: string[] } {
    const out = { resolved: [] as string[], unresolved: [] as string[], unverified: [] as string[] };
    for (const t of targets) {
        const pred = predicateOf(t);
        const still = after.findings.some((f) => predicateOf(f) === pred && f.coverage !== 'skipped' && f.coverage !== 'unmeasurable' && sameSlide(f.subject, t.subject));
        if (still) { out.unresolved.push(t.id); continue; }
        // A pass proves the target only on the same slide AND occurrence (audit B-r1 H9).
        const passed = after.passes.some((p) => p.predicate === pred && sameSlide(p.subject, t.subject));
        (passed ? out.resolved : out.unverified).push(t.id);
    }
    return out;
}

/** An enforced code finding after the round that was not there before it. */
function newEnforced(before: CheckResult, after: CheckResult): boolean {
    // Same key as keep-if-better: an escalation or a newly enforced finding is new (audit B-r3 H3).
    // Counted, not a set: a second finding of the same kind on the same subject is new too (audit B-r4 H2).
    const key = (f: Finding): string => `${findingKey(f)}\u0000${f.severity}\u0000${f.status}`;
    const had = new Map<string, number>();
    for (const f of before.findings) had.set(key(f), (had.get(key(f)) ?? 0) + 1);
    for (const f of after.findings) {
        if (f.source !== 'code' || f.status !== 'enforced') continue;
        const n = had.get(key(f)) ?? 0;
        if (n === 0) return true;
        had.set(key(f), n - 1);
    }
    return false;
}

/** A finding as a line the creator can act on (data, after the cache marker). */
export function findingLine(f: Finding): string {
    return `${f.ruleId} (${f.severity}): ${f.evidence.detail}`;
}

// ── Storyline round (§2.2 step 4) ───────────────────────────────────────────

export interface StorylineRepairInput {
    readonly storyboard: ConsultantStoryboard;
    readonly policy: PresentationFeaturePolicy;
    /** Code findings and arbitrated reviewer findings on the outline. */
    readonly findings: readonly Finding[];
    /** One author call: revise the outline with these comments (today's revision prompt). */
    readonly revise: (storyboard: ConsultantStoryboard, request: string, comments: readonly StorylineComment[]) => Promise<Result<ConsultantStoryboard>>;
    /** Code checks on an outline. */
    readonly check: (storyboard: ConsultantStoryboard) => CheckResult;
    readonly excluded?: ReadonlySet<string>;
}

export const STORYLINE_REPAIR_REQUEST = 'Fix only the listed findings on the named slides. Keep every other slide, title, number and source exactly as it is. If a finding cannot be fixed from the evidence, leave that slide unchanged.';

/** The original outline with only the targeted slides taken from the revision (same ids, same order). */
export function takeTargetedSlides(original: ConsultantStoryboard, revised: ConsultantStoryboard, targets: readonly Finding[]): ConsultantStoryboard {
    const ids = new Set(targets.map((t) => t.subject.slideId).filter((x): x is string => !!x));
    const byId = new Map(revised.slides.map((s) => [s.id, s] as const));
    return { ...original, slides: original.slides.map((s) => (ids.has(s.id) ? byId.get(s.id) ?? s : s)) };
}

/** One storyline round. The revised outline is kept only if it resolves a target and adds no enforced finding. */
export async function runStorylineRepair(input: StorylineRepairInput): Promise<Result<{ storyboard: ConsultantStoryboard; report: RepairReport }>> {
    const none = (end: RoundEnd, rounds = 0): RepairReport => ({ kind: 'storyline', rounds, end, resolved: [], unresolved: [], unverified: [] });
    try {
        if (roundsAllowed(input.policy, 'storyline') === 0) return ok({ storyboard: input.storyboard, report: none('none') });
        const targets = repairTargets(input.findings, input.policy, input.excluded);
        if (targets.length === 0) return ok({ storyboard: input.storyboard, report: none('none') });
        const comments: StorylineComment[] = targets.map((f) => ({ slideId: f.subject.slideId ?? '', comment: findingLine(f) }));
        const revised = await input.revise(input.storyboard, STORYLINE_REPAIR_REQUEST, comments);
        if (!revised.ok) {
            logger.debug('Presentation', `storyline repair not run: ${revised.error}`);
            return ok({ storyboard: input.storyboard, report: none('stalled', 1) });
        }
        // Only the targeted slides may change: every other slide (and the slide order) stays as it was,
        // whatever the model returned (audit B-r1 H5).
        const merged = takeTargetedSlides(input.storyboard, revised.value, targets);
        const before = input.check(input.storyboard);
        const after = input.check(merged);
        const cls = classifyTargets(targets, after);
        const keep = cls.resolved.length > 0 && !newEnforced(before, after);
        const end: RoundEnd = !keep ? 'stalled' : cls.unresolved.length === 0 && cls.unverified.length === 0 ? 'converged' : 'capped';
        logger.debug('Presentation', `storyline repair: ${end} resolved=${cls.resolved.length} unresolved=${cls.unresolved.length} unverified=${cls.unverified.length}`);
        // A rejected revision changed nothing: the report describes the outline that is returned (audit B-r5 H4).
        const shown = keep ? cls : classifyTargets(targets, before);
        return ok({ storyboard: keep ? merged : input.storyboard, report: { kind: 'storyline', rounds: 1, end, ...shown } });
    } catch (e) {
        logger.warn('Presentation', `storyline repair failed: ${e instanceof Error ? e.message : String(e)}`);
        return err('storyline-repair-failed');
    }
}

// ── Deck rounds (§2.2 step 10) ──────────────────────────────────────────────

export interface DeckRepairInput {
    readonly storyboard: ConsultantStoryboard;
    readonly catalog: readonly EvidenceSpan[];
    readonly policy: PresentationFeaturePolicy;
    readonly deck: SlideDeckIr;
    readonly llm: DesignerLlm;
    readonly budget: CallBudget;
    readonly check: (deck: SlideDeckIr) => CheckResult;
    readonly signal?: AbortSignal;
    readonly translate?: TranslateOptions;
    readonly excluded?: ReadonlySet<string>;
}

/** The outline slide an IR slide was built from. */
function storyboardIdOf(slide: SlideDeckIr['slides'][number]): string {
    return slide.storyboard_slide_id ?? slide.id;
}

/** The baseline with the redesigned slides of `ids` put in place (a split's parts included). */
export function spliceSlides(base: SlideDeckIr, redesigned: SlideDeckIr, ids: ReadonlySet<string>): SlideDeckIr {
    const out: SlideDeckIr['slides'] = [];
    const placed = new Set<string>();
    for (const s of base.slides) {
        const sid = storyboardIdOf(s);
        if (!ids.has(sid)) { out.push(s); continue; }
        if (placed.has(sid)) continue;
        placed.add(sid);
        out.push(...redesigned.slides.filter((r) => storyboardIdOf(r) === sid));
    }
    const schemaVersion = Math.max(base.schemaVersion, redesigned.schemaVersion) as SlideDeckIr['schemaVersion'];
    return { ...base, schemaVersion, slides: out };
}

/** Up to two deck rounds over the flagged slides, each kept only where keep-if-better says it is better. */
export async function runDeckRepair(input: DeckRepairInput): Promise<Result<{ deck: SlideDeckIr; report: RepairReport }>> {
    const max = roundsAllowed(input.policy, 'deck');
    let deck = input.deck;
    let rounds = 0;
    let end: RoundEnd = 'none';
    let last = { resolved: [] as string[], unresolved: [] as string[], unverified: [] as string[] };
    try {
        let checked = input.check(deck);
        const storyIds = new Set(input.storyboard.slides.map((s) => s.id));
        while (rounds < max) {
            const flaggedSlides = new Map(deck.slides.map((s) => [s.id, storyboardIdOf(s)] as const));
            // A redesign replaces every part of an outline slide, so one edited part protects them all (audit B-r2 H5).
            const protectedStory = new Set([...(input.excluded ?? [])].map((id) => flaggedSlides.get(id) ?? id));
            const targets = repairTargets(checked.findings, input.policy, input.excluded)
                .filter((f) => {
                    const sid = f.subject.slideId ? flaggedSlides.get(f.subject.slideId) : undefined;
                    return sid !== undefined && storyIds.has(sid) && !protectedStory.has(sid);
                });
            if (targets.length === 0) { end = rounds === 0 ? 'none' : 'converged'; break; }
            const ids = new Set<string>();
            for (const f of targets) {
                const sid = flaggedSlides.get(f.subject.slideId!)!;
                if (ids.size < MAX_REPAIR_SLIDES || ids.has(sid)) ids.add(sid);
            }
            const notes = new Map<string, string[]>();
            for (const f of targets) {
                const sid = flaggedSlides.get(f.subject.slideId!)!;
                if (ids.has(sid)) notes.set(sid, [...(notes.get(sid) ?? []), findingLine(f)]);
            }
            if (input.budget.remaining === 0) { end = 'capped'; break; }
            rounds++;
            const redesigned = await runDesignerPass(input.storyboard, input.catalog, input.policy, {
                llm: input.llm, budget: input.budget, signal: input.signal, translate: input.translate, only: ids, notes,
            });
            if (input.signal?.aborted) return err('Aborted');
            if (!redesigned.ok) { end = input.budget.remaining === 0 ? 'capped' : 'stalled'; break; }
            const candidate = spliceSlides(deck, redesigned.value.deck, ids);
            const kept = keepIfBetter({ baseline: deck, candidate, policy: input.policy, planMode: 'storyline', targeted: targets, explicitRequest: false, check: (d) => { const c = input.check(d); return { findings: [...c.findings], passes: [...c.passes] }; } });
            // `accepted` also lists slides the round never touched; only a redesigned slide kept counts (audit B-r2 M1).
            const keptIds = new Set(kept.ok ? kept.value.accepted : []);
            // A kept slide counts only when it differs from the one it replaced (audit B-r3 M1/M6).
            const before = new Map(deck.slides.map((sl) => [sl.id, JSON.stringify(sl)] as const));
            const progressed = kept.ok && kept.value.deck.slides.some((sl) => keptIds.has(sl.id) && ids.has(storyboardIdOf(sl)) && before.get(sl.id) !== JSON.stringify(sl));
            if (!kept.ok || !progressed) { end = 'stalled'; break; }
            const after = input.check(kept.value.deck);
            last = classifyTargets(targets, after);
            const grew = newEnforced(checked, after);
            deck = kept.value.deck;
            checked = after;
            if (last.unresolved.length === 0 && last.unverified.length === 0 && !grew) { end = 'converged'; break; }
            end = 'capped';
        }
        logger.debug('Presentation', `deck repair: ${end} rounds=${rounds} resolved=${last.resolved.length} unresolved=${last.unresolved.length} unverified=${last.unverified.length}`);
        return ok({ deck, report: { kind: 'deck', rounds, end, ...last } });
    } catch (e) {
        logger.warn('Presentation', `deck repair failed: ${e instanceof Error ? e.message : String(e)}`);
        return ok({ deck, report: { kind: 'deck', rounds, end: 'stalled', ...last } });
    }
}
