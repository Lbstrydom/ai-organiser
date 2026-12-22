/**
 * The build stage of the slide designer framework (docs/plans/slide-designer-framework.md
 * §2.2 steps 6–8, §2.5): the designer pass over an approved outline, the deterministic
 * build it falls back to, and the code slide checks on the result.
 *
 * Off (the all-off policy) the storyline build is exactly `buildDeckFromStoryboard` and no
 * check runs. Every path returns a deck or the error the old build would have returned;
 * a designer or check failure never fails or delays a build.
 */
import { precisionConflicts } from '../presentationIr/numberFormat';
import { irOccurrences, validateOccurrences } from '../presentationIr/occurrences';
import { runHouseRules } from '../presentationIr/houseRules';
import type { Result } from '../../core/result';
import { ok } from '../../core/result';
import { logger } from '../../utils/logger';
import type { ConsultantStoryboard, EvidenceSpan } from '../presentationIr/consultantStoryboard';
import type { SlideDeckIr } from '../presentationIr/slideIr';
import type { PresentationFeaturePolicy } from '../presentationIr/featurePolicy';
import type { Finding } from '../presentationIr/findings';
import { countByRule } from '../presentationIr/findings';
import type { DesignerLlm, DesignOutcome } from '../presentationIr/designerPass';
import { CallBudget, runDesignerPass, planSlides, planDesignerBatches, designerCallCeiling } from '../presentationIr/designerPass';
import { runStoryboardChecks, runIrChecks, codeFinding } from '../presentationIr/slideDefects';
import { runExecSummaryCheck } from '../presentationIr/execSummaryCheck';
import { slideBodyBudget, irSlideBudget } from '../presentationIr/slotBudgets';
import { deckRepairCalls, roundsAllowed, runDeckRepair, runStorylineRepair, type RepairReport, type StorylineRepairInput } from '../presentationIr/autoRepair';
import { arbitrate, dedupe, reviewerFindingToFinding, type PassVerdict } from '../presentationIr/findings';
import type { StructuralFinding } from '../presentationIr/structuralAuditTypes';
import { buildDeckFromStoryboard } from './consultantStoryboardPipeline';

export interface StorylineBuildOptions {
    /** The designer's model call; absent → no designer pass. */
    readonly designer?: DesignerLlm;
    readonly signal?: AbortSignal;
    /** Called once, before the first designer call, with the call ceiling of this build. */
    readonly onCallCeiling?: (calls: number) => void;
}

export interface StorylineBuildResult {
    readonly deck: SlideDeckIr;
    /** Set when the designer was meant to run but was skipped (`designer-pass-skipped`). */
    readonly designerSkipped?: string;
    readonly designer?: DesignOutcome;
    /** The deck repair rounds, when they ran (§2.2 step 10). */
    readonly repair?: RepairReport;
    /** Code findings on the built deck (shadow ones included; `actionsFor` decides what shows). */
    readonly findings: readonly Finding[];
}

/** Model calls the designer pass of this outline may make (for the "up to N calls" notice). */
export function designerCallsFor(storyboard: ConsultantStoryboard, policy: PresentationFeaturePolicy): number {
    if (!policy.designerPass) return 0;
    return designerCallCeiling(planDesignerBatches(planSlides(storyboard, policy))) + deckRepairCalls(policy);
}

/** FILL-* budget of a storyboard slide: the body text its outline visual leaves room for. */
function storyboardBudget(slide: ConsultantStoryboard['slides'][number]): number | undefined {
    return slideBodyBudget(slide.visual_data.type);
}

/** Code checks on an outline (storyline path). Never throws; shadow findings are only logged. */
export function checkStoryline(storyboard: ConsultantStoryboard, policy: PresentationFeaturePolicy): Finding[] {
    const { findings } = checkStorylineWithPasses(storyboard, policy);
    logCalibration(findings);
    return findings;
}

/** Outline checks with their passing verdicts, for repair verification and arbitration. Never throws. */
export function checkStorylineWithPasses(storyboard: ConsultantStoryboard, policy: PresentationFeaturePolicy): { findings: Finding[]; passes: PassVerdict[] } {
    if (policy.slideChecks === 'off') return { findings: [], passes: [] };
    try {
        const r = runStoryboardChecks(storyboard, { budgetFor: storyboardBudget, outlineItems: policy.designerPass });
        const findings = [...r.findings];
        if (policy.execSummaryCheck) findings.push(...runExecSummaryCheck(storyboard).findings);
        return { findings, passes: [...r.passes] };
    } catch (e) {
        logger.debug('Presentation', `slide-checks-skipped: ${e instanceof Error ? e.message : String(e)}`);
        return { findings: [], passes: [] };
    }
}

/**
 * The storyline round (§2.2 step 4): the outline's code findings plus the reviewer's findings
 * that survive arbitration, repaired by one author call through `revise`. Returns the outline
 * to keep (the original when the round did not improve it). Never throws.
 */
export async function repairStoryline(
    storyboard: ConsultantStoryboard,
    reviewer: readonly StructuralFinding[],
    policy: PresentationFeaturePolicy,
    revise: StorylineRepairInput['revise'],
): Promise<ConsultantStoryboard> {
    if (roundsAllowed(policy, 'storyline') === 0) return storyboard;
    const checked = checkStorylineWithPasses(storyboard, policy);
    const mapped = reviewer.map((f, i) => reviewerFindingToFinding(f, i)).filter((f): f is Finding => f !== null);
    const merged = arbitrate([...checked.findings, ...mapped], checked.passes).kept;
    const res = await runStorylineRepair({ storyboard, policy, findings: merged, revise, check: (sb) => checkStorylineWithPasses(sb, policy) });
    return res.ok ? res.value.storyboard : storyboard;
}

/** Code checks on a finished IR deck (direct path, §2.5 item 2). Never throws, never changes the deck. */
export function checkDirectDeck(deck: SlideDeckIr, policy: PresentationFeaturePolicy): Finding[] {
    if (policy.slideChecks === 'off') return [];
    try {
        const findings = [...runIrChecks(deck, { budgetFor: irSlideBudget }).findings, ...runHouseRules(deck, { policy, path: 'direct' }),
            ...(policy.bindings ? validateOccurrences(irOccurrences(deck), deck.bindings) : []),
            ...(policy.numberFormat ? precisionFindings(deck) : [])];
        logCalibration(findings);
        return findings;
    } catch (e) {
        logger.debug('Presentation', `slide-checks-skipped: ${e instanceof Error ? e.message : String(e)}`);
        return [];
    }
}

/** R11: one metric shown at different precisions across the deck (shadow, §3). */
function precisionFindings(deck: SlideDeckIr): Finding[] {
    return precisionConflicts(irOccurrences(deck), deck.bindings ?? {}).map((c, i) => {
        const first = c.occurrences[0];
        return codeFinding('NUM-PRECISION', `NUM-PRECISION:${first?.slideId ?? 'deck'}:${i}`,
            { slideId: first?.slideId, path: first?.path, relatedSlideIds: [...new Set(c.occurrences.map((o) => o.slideId))] },
            'ir-text', `"${c.metric}" is shown with ${c.decimals.join(' and ')} decimals; use one precision.`, 'direct');
    });
}

/** Shadow telemetry: a debug line per rule with its storyline/direct counts (§4.5, O8 calibration). */
function logCalibration(findings: readonly Finding[]): void {
    if (findings.length === 0) return;
    const counts = Object.entries(countByRule(findings)).map(([rule, c]) => `${rule}=${c.storyline}/${c.direct}`).join(' ');
    logger.debug('Presentation', `slide checks: ${counts}`);
}

/**
 * Build the deck from an approved outline under the policy. All off → exactly
 * `buildDeckFromStoryboard`. Designer on → the designer pass, falling back to the
 * outline's own visuals with `designerSkipped` set. Never throws.
 */
export async function buildStorylineDeck(
    storyboard: ConsultantStoryboard,
    catalog: readonly EvidenceSpan[],
    policy: PresentationFeaturePolicy,
    options: StorylineBuildOptions = {},
): Promise<Result<StorylineBuildResult>> {
    const translate = policy.judgementVisuals === 'always' ? {} : { judgementVisuals: policy.judgementVisuals };
    if (policy.designerPass && options.designer) {
        const ceiling = designerCallsFor(storyboard, policy);
        // A caller's notice must never break the build (audit A-r1 M3).
        try { options.onCallCeiling?.(ceiling); } catch (e) { logger.debug('Presentation', `call-ceiling notice failed: ${String(e)}`); }
        const budget = new CallBudget(ceiling);
        const designed = await runDesignerPass(storyboard, catalog, policy, {
            llm: options.designer,
            budget,
            signal: options.signal,
            translate,
        });
        if (designed.ok) {
            let deck = designed.value.deck;
            let repair: RepairReport | undefined;
            // §2.2 step 10: deck rounds over the slides code flags, kept only where better (§5.4).
            if (roundsAllowed(policy, 'deck') > 0 && policy.slideChecks !== 'off') {
                const repaired = await runDeckRepair({
                    storyboard, catalog, policy, deck, llm: options.designer, budget, signal: options.signal, translate,
                    check: (d) => runIrChecks(d, { budgetFor: irSlideBudget }),
                });
                if (!repaired.ok) return repaired;
                deck = repaired.value.deck;
                repair = repaired.value.report;
            }
            // After a repair the designer's code findings describe the old deck: measure the final one (audit B-r2 M10).
            const designerFindings = repair
                ? [...designed.value.outcome.findings.filter((f) => f.source !== 'code'), ...runIrChecks(deck, { budgetFor: irSlideBudget }).findings]
                : designed.value.outcome.findings;
            const findings = [...designerFindings, ...checkStoryline(storyboard, policy)];
            // The final deck's own checks join the outline's, so a defect the chosen exhibit brings is
            // seen whether or not a repair round ran (audit B-r2 H6).
            const deckFindings = policy.slideChecks === 'off' ? [] : checkDirectDeck(deck, policy).map((f) => ({ ...f, path: 'storyline' as const }));
            return ok({ deck, designer: designed.value.outcome, findings: dedupe([...findings, ...deckFindings]), ...(repair ? { repair } : {}) });
        }
        if (options.signal?.aborted) return designed;
        const fallback = buildDeckFromStoryboard(storyboard, catalog, translate);
        if (!fallback.ok) return fallback;
        return ok({ deck: fallback.value, designerSkipped: designed.error, findings: checkStoryline(storyboard, policy) });
    }
    const deck = buildDeckFromStoryboard(storyboard, catalog, translate);
    if (!deck.ok) return deck;
    return ok({ deck: deck.value, findings: checkStoryline(storyboard, policy) });
}
