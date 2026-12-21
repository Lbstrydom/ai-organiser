/**
 * Keep only if better (slide-designer-framework plan §5.4), for IR decks.
 *
 * A model rewrite of existing slides (refine, polish, the designer's deck repair round)
 * produces a candidate deck. With `policy.keepIfBetter` on, the candidate is accepted per
 * DEPENDENCY GROUP, not per slide: slides that share a scoped quantity (the `X-VALUE` key) or a
 * `storyboard_slide_id` (a split's parts and their parent) are accepted or kept whole. A group is
 * accepted when its targeted findings cleared, no new vetoing finding appeared on its slides, and
 * grounding did not get worse. The mixed deck is then re-checked and any group carrying a new
 * vetoing finding is rolled back, until stable. Off, the candidate is returned untouched.
 *
 * Mixed-deck order rule: accepted slides keep the CANDIDATE order; each kept baseline slide is
 * re-inserted straight after its nearest earlier baseline neighbour that is present in the
 * result (or at the front when none is). Kept slides added by the candidate are dropped.
 *
 * Pure: no model calls, no Obsidian imports, never throws past `Result`.
 */
import type { Result } from '../../core/result';
import { err, ok } from '../../core/result';
import { logger } from '../../utils/logger';
import { sameJson } from '../../utils/smallHelpers';
import { irSlideBudget } from './slotBudgets';
import type { PlanMode, PresentationFeaturePolicy } from './featurePolicy';
import type { Finding, FindingSeverity, PassVerdict } from './findings';
import { actionsFor, isVerifiable, verifyingPredicateFor } from './findings';
import { irSharedQuantityKeys, runIrChecks } from './slideDefects';
import type { SlideDeckIr, SlideIr } from './slideIr';

export interface KeepCheckResult {
    readonly findings: readonly Finding[];
    readonly passes: readonly PassVerdict[];
}

export interface KeepIfBetterInput {
    readonly baseline: SlideDeckIr;
    readonly candidate: SlideDeckIr;
    readonly policy: PresentationFeaturePolicy;
    readonly planMode: PlanMode;
    /** Findings the rewrite was asked to fix (from the baseline). */
    readonly targeted?: readonly Finding[];
    /** The user's own instruction asked for the change (a group with no targeted finding may then be accepted). */
    readonly explicitRequest?: boolean;
    /** Deterministic checks on a deck. Default: `runIrChecks` with the layout budget the direct path uses. */
    readonly check?: (deck: SlideDeckIr) => KeepCheckResult;
    /**
     * Grounding cannot be computed on an IR deck without the evidence catalogue, so (c) is an
     * injected predicate: true when grounding of `slideIds` got worse in the candidate. Absent → (c) holds.
     */
    readonly groundingWorse?: (baseline: SlideDeckIr, candidate: SlideDeckIr, slideIds: readonly string[]) => boolean;
}

export interface KeptSlide {
    readonly slideId: string;
    readonly reason: string;
    readonly blockingRuleIds: string[];
    /** What each blocking finding says, in the check's own words, for the person (plan §15 P0). */
    readonly blockingDetails: string[];
}

export interface KeepOutcome {
    readonly deck: SlideDeckIr;
    /** Ids of slides whose candidate version is in the deck (a deleted slide accepted is listed too). */
    readonly accepted: string[];
    /** Changed slides that stayed as they were, each with why. */
    readonly kept: KeptSlide[];
    /** The dependency groups, as slide ids. */
    readonly groups: string[][];
}

/** Stable reasons (the `kept-worse` list shows them). */
export const KEEP_REASON = {
    notCleared: 'targeted-finding-not-cleared',
    newFinding: 'new-finding',
    groundingWorse: 'grounding-worse',
    notRequested: 'no-targeted-finding-and-not-requested',
    rolledBack: 'mixed-deck-new-finding',
    wouldEmpty: 'change-would-remove-every-slide',
} as const;

// ── Helpers ──────────────────────────────────────────────────────────────────

const SEVERITY_RANK: Record<FindingSeverity, number> = { blocker: 3, major: 2, minor: 1 };

function defaultCheck(deck: SlideDeckIr): KeepCheckResult {
    return runIrChecks(deck, { budgetFor: irSlideBudget });
}

/** Slides a finding speaks about. */
function slidesOf(f: Finding): string[] {
    return [...(f.subject.slideId !== undefined ? [f.subject.slideId] : []), ...(f.subject.relatedSlideIds ?? [])];
}

/** The proposition a finding names: a reviewer kind is compared as the code predicate that decides it. */
function ruleKeyOf(f: Finding): string {
    return f.source === 'reviewer' ? (verifyingPredicateFor(f.ruleId) ?? f.ruleId) : (f.predicate ?? f.ruleId);
}

/** Same rule on the same subject. The IR field path is left out: a rewrite shifts block indexes without changing the problem. */
/** A finding's subject identity: rule, slide, related slides, occurrence, region. Shared with deck repair. */
export function findingKey(f: Finding): string {
    const s = f.subject;
    return [ruleKeyOf(f), s.slideId ?? '', [...(s.relatedSlideIds ?? [])].sort().join(','), s.occurrence ?? '', s.region ?? ''].join('\u0000');
}

/** A finding's identity for "is it new": its subject AND severity, so an escalation (minor → blocker) counts as new (audit B-r1 H4). */
function newKey(f: Finding): string {
    return `${findingKey(f)}\u0000${f.severity}`;
}

function countByKey(findings: readonly Finding[]): Map<string, number> {
    const m = new Map<string, number>();
    for (const f of findings) m.set(newKey(f), (m.get(newKey(f)) ?? 0) + 1);
    return m;
}

/** Findings present in `after` beyond the count `before` already had (the "new" ones). */
function newFindings(before: ReadonlyMap<string, number>, after: readonly Finding[]): Finding[] {
    const seen = new Map<string, number>();
    const out: Finding[] = [];
    for (const f of after) {
        const k = newKey(f);
        const n = (seen.get(k) ?? 0) + 1;
        seen.set(k, n);
        if (n > (before.get(k) ?? 0)) out.push(f);
    }
    return out;
}

class UnionFind {
    private readonly parent = new Map<string, string>();
    add(x: string): void { if (!this.parent.has(x)) this.parent.set(x, x); }
    find(x: string): string {
        this.add(x);
        let root = x;
        while (this.parent.get(root) !== root) root = this.parent.get(root) as string;
        let cur = x;
        while (cur !== root) { const next = this.parent.get(cur) as string; this.parent.set(cur, root); cur = next; }
        return root;
    }
    union(a: string, b: string): void {
        const ra = this.find(a);
        const rb = this.find(b);
        if (ra !== rb) this.parent.set(rb, ra);
    }
}

interface Group {
    readonly ids: string[];
    /** Slides whose candidate differs from the baseline (changed, added or deleted). */
    readonly changed: string[];
}

/** Dependency groups over every slide id of either deck, in baseline-then-candidate order. */
function buildGroups(baseline: SlideDeckIr, candidate: SlideDeckIr): Group[] {
    const uf = new UnionFind();
    const base = new Map(baseline.slides.map((s) => [s.id, s]));
    const cand = new Map(candidate.slides.map((s) => [s.id, s]));
    const order: string[] = [...baseline.slides.map((s) => s.id), ...candidate.slides.filter((s) => !base.has(s.id)).map((s) => s.id)];
    order.forEach((id) => uf.add(id));
    const known = new Set(order);
    const byKey = new Map<string, string>();
    const byParent = new Map<string, string>();
    const link = (map: Map<string, string>, key: string, id: string): void => {
        const first = map.get(key);
        if (first === undefined) map.set(key, id); else uf.union(first, id);
    };
    for (const slide of [...baseline.slides, ...candidate.slides]) {
        for (const k of irSharedQuantityKeys(slide)) link(byKey, k, slide.id);
        if (slide.storyboard_slide_id) {
            link(byParent, slide.storyboard_slide_id, slide.id);
            // A split's parent: the slide whose own id is the storyboard id its parts name.
            if (known.has(slide.storyboard_slide_id)) uf.union(slide.storyboard_slide_id, slide.id);
        }
    }
    const buckets = new Map<string, string[]>();
    for (const id of order) {
        const r = uf.find(id);
        const list = buckets.get(r);
        if (list) list.push(id); else buckets.set(r, [id]);
    }
    return [...buckets.values()].map((ids) => ({
        ids,
        changed: ids.filter((id) => {
            const b = base.get(id);
            const c = cand.get(id);
            return !b || !c || !sameJson(b, c);
        }),
    }));
}

/** The mixed deck: accepted groups' candidate slides in candidate order, kept baseline slides at their baseline neighbours. */
function mixDeck(baseline: SlideDeckIr, candidate: SlideDeckIr, keptIds: ReadonlySet<string>): SlideDeckIr {
    const result: SlideIr[] = candidate.slides.filter((s) => !keptIds.has(s.id));
    baseline.slides.forEach((slide, i) => {
        if (!keptIds.has(slide.id)) return;
        let at = 0;
        for (let j = i - 1; j >= 0; j--) {
            const idx = result.findIndex((r) => r.id === baseline.slides[j].id);
            if (idx >= 0) { at = idx + 1; break; }
        }
        result.splice(at, 0, slide);
    });
    return { ...candidate, slides: result };
}

/** A pass of the finding's deciding predicate on the same slide and occurrence. */
function provenFixed(f: Finding, passes: readonly PassVerdict[]): boolean {
    const pred = f.source === 'code' ? f.predicate : verifyingPredicateFor(f.ruleId);
    return passes.some((p) => p.predicate === pred
        && (p.subject.slideId ?? '') === (f.subject.slideId ?? '')
        && (f.subject.occurrence === undefined || p.subject.occurrence === f.subject.occurrence));
}

/** A finding naming no slide is deck-wide: it touches every group, so a deck-wide defect vetoes every change (audit B-r1 H8). */
function touches(f: Finding, ids: ReadonlySet<string>): boolean {
    const slides = slidesOf(f);
    return slides.length === 0 || slides.some((id) => ids.has(id));
}

// ── Entry point ──────────────────────────────────────────────────────────────

/**
 * Decide, per dependency group, whether the candidate deck's changes are kept. Never throws:
 * any exception becomes `Result.err`.
 */
export function keepIfBetter(input: KeepIfBetterInput): Result<KeepOutcome> {
    try {
        const { baseline, candidate, policy, planMode } = input;
        if (!policy.keepIfBetter) {
            return ok({ deck: candidate, accepted: candidate.slides.map((s) => s.id), kept: [], groups: [] });
        }
        const check = input.check ?? defaultCheck;
        const groups = buildGroups(baseline, candidate);
        const baseRun = check(baseline);
        const candRun = check(candidate);
        const baseCounts = countByKey(baseRun.findings);
        const candNew = newFindings(baseCounts, candRun.findings);
        const candCounts = new Map<string, Finding[]>();
        for (const f of candRun.findings) {
            const list = candCounts.get(findingKey(f));
            if (list) list.push(f); else candCounts.set(findingKey(f), [f]);
        }
        const targeted = (input.targeted ?? []).filter((f) => isVerifiable(f));
        const vetoes = (f: Finding): boolean => actionsFor(f, policy, planMode).vetoAcceptance;

        const kept = new Map<string, { reason: string; rules: string[]; details?: string[] }>(); // by group index
        groups.forEach((g, gi) => {
            if (g.changed.length === 0) return; // identical either way
            const ids = new Set(g.ids);
            const mine = targeted.filter((f) => touches(f, ids));
            const notCleared = mine.filter((f) => {
                const now = candCounts.get(findingKey(f));
                if (now && now.length > 0) return !now.every((n) => SEVERITY_RANK[n.severity] < SEVERITY_RANK[f.severity]);
                // Gone is not proof: the check must have PASSED on the same subject (audit B-r2 H3).
                return !provenFixed(f, candRun.passes);
            });
            if (notCleared.length > 0) { kept.set(String(gi), { reason: KEEP_REASON.notCleared, rules: notCleared.map((f) => f.ruleId), details: notCleared.map((f) => f.evidence.detail) }); return; }
            if (mine.length === 0 && !input.explicitRequest) { kept.set(String(gi), { reason: KEEP_REASON.notRequested, rules: [] }); return; }
            const fresh = candNew.filter((f) => touches(f, ids) && vetoes(f));
            if (fresh.length > 0) { kept.set(String(gi), { reason: KEEP_REASON.newFinding, rules: fresh.map((f) => f.ruleId), details: fresh.map((f) => f.evidence.detail) }); return; }
            if (input.groundingWorse?.(baseline, candidate, g.ids)) kept.set(String(gi), { reason: KEEP_REASON.groundingWorse, rules: ['grounding'] });
        });

        // Roll back groups carrying a new vetoing finding in the mixed deck, until stable. Each pass keeps
        // at least one more group, so it ends; the all-accepted and all-kept mixes reuse the runs above.
        const keptIdSet = (): Set<string> => new Set(groups.flatMap((g, gi) => (kept.has(String(gi)) ? g.changed : [])));
        let mixed = mixDeck(baseline, candidate, keptIdSet());
        for (;;) {
            const changedGroups = groups.map((g, gi) => ({ g, gi })).filter(({ g }) => g.changed.length > 0);
            const acceptedCount = changedGroups.filter(({ gi }) => !kept.has(String(gi))).length;
            if (acceptedCount === 0) break;
            const run = kept.size === 0 ? candRun : check(mixed);
            const fresh = newFindings(baseCounts, run.findings).filter(vetoes);
            const roll = changedGroups.filter(({ g, gi }) => !kept.has(String(gi)) && fresh.some((f) => touches(f, new Set(g.ids))));
            if (roll.length === 0) break;
            for (const { g, gi } of roll) {
                const mineFresh = fresh.filter((f) => touches(f, new Set(g.ids)));
                kept.set(String(gi), { reason: KEEP_REASON.rolledBack, rules: mineFresh.map((f) => f.ruleId), details: mineFresh.map((f) => f.evidence.detail) });
            }
            mixed = mixDeck(baseline, candidate, keptIdSet());
        }

        if (mixed.slides.length === 0) {
            // Every slide removed: keep the baseline whole rather than hand back an invalid deck.
            const all = groups.flatMap((g) => g.changed);
            return ok({
                deck: { ...candidate, slides: baseline.slides },
                accepted: [],
                kept: all.map((slideId) => ({ slideId, reason: KEEP_REASON.wouldEmpty, blockingRuleIds: [], blockingDetails: [] })),
                groups: groups.map((g) => g.ids),
            });
        }
        const keptSlides: KeptSlide[] = [];
        const acceptedIds: string[] = [];
        groups.forEach((g, gi) => {
            const k = kept.get(String(gi));
            if (k) g.changed.forEach((slideId) => keptSlides.push({ slideId, reason: k.reason, blockingRuleIds: [...new Set(k.rules)], blockingDetails: [...new Set(k.details ?? [])] }));
        });
        const keptIds = keptIdSet();
        const accepted = new Set(candidate.slides.map((s) => s.id).filter((id) => !keptIds.has(id)));
        const baseIds = new Set(baseline.slides.map((s) => s.id));
        const candIds = new Set(candidate.slides.map((s) => s.id));
        groups.forEach((g, gi) => g.changed.forEach((id) => { if (!kept.has(String(gi)) && baseIds.has(id) && !candIds.has(id)) accepted.add(id); }));
        acceptedIds.push(...accepted);
        const allAccepted = keptSlides.length === 0;
        return ok({
            deck: allAccepted ? candidate : mixed,
            accepted: acceptedIds,
            kept: keptSlides,
            groups: groups.map((g) => g.ids),
        });
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        logger.warn('Presentation', `keep-if-better failed: ${message}`);
        return err('keep-if-better-failed');
    }
}
