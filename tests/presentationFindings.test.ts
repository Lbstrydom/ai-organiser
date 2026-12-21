import { describe, it, expect } from 'vitest';
import type { Finding } from '../src/services/presentationIr/findings';
import { actionsFor, arbitrate, dedupe, isVerifiable, verifyingPredicateFor, countByRule, boundDetail } from '../src/services/presentationIr/findings';
import { POLICY_ALL_OFF } from '../src/services/presentationIr/featurePolicy';
import type { PresentationFeaturePolicy } from '../src/services/presentationIr/featurePolicy';

const policy = (over: Partial<PresentationFeaturePolicy>): PresentationFeaturePolicy => ({ ...POLICY_ALL_OFF, ...over });

function code(over: Partial<Finding> = {}): Finding {
    return {
        id: 'X-VALUE:s3:1', source: 'code', family: 'slide-defect', ruleId: 'X-VALUE', status: 'enforced',
        subject: { slideId: 's3', occurrence: 'revenue|unscoped|currency|2025' }, predicate: 'X-VALUE', coverage: 'failed',
        severity: 'major', evidence: { kind: 'storyboard', detail: 'Revenue stated twice' }, fixHint: 'reconcile-value', ...over,
    };
}

function reviewer(over: Partial<Finding> = {}): Finding {
    return {
        id: 'r1', source: 'reviewer', family: 'reviewer', ruleId: 'figure-conflict', status: 'enforced',
        subject: { slideId: 's3', occurrence: 'revenue|unscoped|currency|2025' }, severity: 'major',
        evidence: { kind: 'opinion', detail: 'Two revenue figures' }, ...over,
    };
}

describe('actionsFor', () => {
    const on = policy({ slideChecks: 'shown', autoRepair: 'both', keepIfBetter: true, execSummaryCheck: true });

    it('gives a shadow finding none of the four actions', () => {
        expect(actionsFor(code({ status: 'shadow' }), on)).toEqual({ display: false, score: false, triggerRepair: false, vetoAcceptance: false });
    });

    it('lets an enforced major slide defect display, repair and veto, but never score', () => {
        expect(actionsFor(code(), on)).toEqual({ display: true, score: false, triggerRepair: true, vetoAcceptance: true });
    });

    it('does not display slide defects while checks are in shadow mode', () => {
        expect(actionsFor(code(), policy({ slideChecks: 'shadow' })).display).toBe(false);
    });

    it('shows nothing for exec-summary findings when slide checks are off even with the member on', () => {
        expect(actionsFor(code({ family: 'exec-summary', ruleId: 'ES-GAP' }), policy({ slideChecks: 'off', execSummaryCheck: true })).display).toBe(false);
    });

    it('lets render findings score only with renderChecksScored, and never veto when unmeasured', () => {
        const f = code({ family: 'render', ruleId: 'overflow', predicate: 'overflow' });
        expect(actionsFor(f, policy({ renderChecks: true })).score).toBe(false);
        expect(actionsFor(f, policy({ renderChecks: true, renderChecksScored: true })).score).toBe(true);
        expect(actionsFor({ ...f, coverage: 'unmeasurable' }, policy({ renderChecks: true, keepIfBetter: true })).vetoAcceptance).toBe(false);
    });

    it('never lets a reviewer veto, and repairs only a verifiable reviewer kind', () => {
        expect(actionsFor(reviewer(), on).vetoAcceptance).toBe(false);
        expect(actionsFor(reviewer(), on).triggerRepair).toBe(true);
        expect(actionsFor(reviewer({ ruleId: 'title-overclaims-evidence' }), on).triggerRepair).toBe(false);
    });

    it('never repairs or vetoes on the direct path', () => {
        const a = actionsFor(code(), on, 'direct');
        expect(a.triggerRepair).toBe(false);
        expect(a.vetoAcceptance).toBe(false);
        expect(a.display).toBe(true);
    });

    it('does not repair a minor finding', () => {
        expect(actionsFor(code({ severity: 'minor' }), on).triggerRepair).toBe(false);
    });
});

describe('arbitration', () => {
    it('drops a reviewer finding when the same-proposition predicate passed on the same subject', () => {
        const r = arbitrate([reviewer()], [{ predicate: 'X-VALUE', subject: { slideId: 's3', occurrence: 'revenue|unscoped|currency|2025' } }]);
        expect(r.dropped).toHaveLength(1);
        expect(r.kept).toHaveLength(0);
    });

    it('keeps a reviewer finding whose kind has no predicate, even when the numbers are exact', () => {
        const f = reviewer({ ruleId: 'title-overclaims-evidence' });
        const r = arbitrate([f], [{ predicate: 'grounding-exact', subject: { slideId: 's3' } }]);
        expect(r.kept).toEqual([f]);
    });

    it('keeps a reviewer finding when the passing verdict is on another subject', () => {
        const r = arbitrate([reviewer()], [{ predicate: 'X-VALUE', subject: { slideId: 's3', occurrence: 'margin|unscoped|percent|2025' } }]);
        expect(r.kept).toHaveLength(1);
    });

    it('never drops a code blocker', () => {
        const blocker = code({ severity: 'blocker' });
        expect(arbitrate([blocker], [{ predicate: 'X-VALUE', subject: blocker.subject }]).kept).toEqual([blocker]);
    });

    it('merges a reviewer finding into the code finding on the same proposition', () => {
        const kept = dedupe([reviewer(), code()]);
        expect(kept).toHaveLength(1);
        expect(kept[0].source).toBe('code');
    });
});

describe('finding helpers', () => {
    it('maps reviewer kinds to predicates from the data table', () => {
        expect(verifyingPredicateFor('figure-conflict')).toBe('X-VALUE');
        expect(verifyingPredicateFor('ranking-contradicts-values')).toBe('X-RANK');
        expect(verifyingPredicateFor('alternative-missing')).toBeUndefined();
        expect(verifyingPredicateFor('toString')).toBeUndefined();
    });

    it('treats a skipped code check as unverifiable', () => {
        expect(isVerifiable(code({ coverage: 'skipped' }))).toBe(false);
        expect(isVerifiable(code())).toBe(true);
    });

    it('counts storyline and direct hits apart for calibration', () => {
        expect(countByRule([code(), code({ path: 'direct' }), code({ path: 'storyline' })])['X-VALUE']).toEqual({ storyline: 2, direct: 1 });
    });

    it('bounds detail text to 200 characters', () => {
        expect(boundDetail('x'.repeat(400))).toHaveLength(200);
    });
});

describe('audit A-r1 regressions', () => {
    const pass = (subject: Finding['subject']) => ({ predicate: 'X-VALUE', subject });

    it('a pass on an unscoped or different subject does not drop a scoped reviewer finding (H3)', () => {
        const f = reviewer();
        expect(arbitrate([f], [pass({ slideId: 's3' })]).kept).toHaveLength(1);
        expect(arbitrate([f], [pass({ slideId: 's3', occurrence: 'other' })]).kept).toHaveLength(1);
        expect(arbitrate([reviewer({ subject: { slideId: 's3', path: 'blocks.1' } })], [pass({ slideId: 's3', path: 'blocks.0' })]).kept).toHaveLength(1);
        expect(arbitrate([f], [pass(f.subject)]).dropped).toHaveLength(1);
    });

    it('keeps the strongest duplicate whatever the arrival order (H6)', () => {
        const minor = code({ id: 'a', severity: 'minor' });
        const blocker = code({ id: 'b', severity: 'blocker' });
        const shadow = code({ id: 'c', status: 'shadow', severity: 'blocker' });
        expect(dedupe([minor, blocker]).map((f) => f.id)).toEqual(['b']);
        expect(dedupe([blocker, minor]).map((f) => f.id)).toEqual(['b']);
        expect(dedupe([shadow, minor]).map((f) => f.id)).toEqual(['a']);
        expect(dedupe([reviewer(), minor]).map((f) => f.id)).toEqual(['a']);
    });
});

describe('audit A-r2 H2: cross-slide scope', () => {
    it('keeps two conflicts on different related slides apart, and a pass on one does not dismiss the other', () => {
        const ab = code({ id: 'ab', subject: { slideId: 'a', occurrence: 'rev', relatedSlideIds: ['b'] } });
        const ac = code({ id: 'ac', subject: { slideId: 'a', occurrence: 'rev', relatedSlideIds: ['c'] } });
        expect(dedupe([ab, ac])).toHaveLength(2);
        const r = reviewer({ subject: { slideId: 'a', occurrence: 'rev', relatedSlideIds: ['c'] } });
        expect(arbitrate([r], [{ predicate: 'X-VALUE', subject: { slideId: 'a', occurrence: 'rev', relatedSlideIds: ['b'] } }]).kept).toHaveLength(1);
    });
});
