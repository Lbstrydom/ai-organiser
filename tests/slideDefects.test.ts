import { describe, it, expect } from 'vitest';
import {
    runStoryboardChecks, runIrChecks, quantityKey, quantityKeyString, quantitiesComparable, SLIDE_CHECK_THRESHOLDS,
} from '../src/services/presentationIr/slideDefects';
import type { QuantityOccurrence, SlideCheckResult } from '../src/services/presentationIr/slideDefects';
import type { ConsultantStoryboard, StoryboardSlide, VisualData } from '../src/services/presentationIr/consultantStoryboard';
import type { SlideDeckIr } from '../src/services/presentationIr/slideIr';

// ── Fixtures (invented names only) ───────────────────────────────────────────

const bar = (items: Array<[string, number]>, unit?: string): VisualData => ({
    type: 'bar', unit, items: items.map(([label, value]) => ({ label, value, evidence_span_id: 'e1' })),
});
const line = (xs: string[]): VisualData => ({
    type: 'line', series: [{ label: 'Orders', points: xs.map((x, i) => ({ x, y: i + 1, evidence_span_id: 'e1' })) }],
});
const bullets: VisualData = { type: 'bullets' };
const processFlow: VisualData = { type: 'process-flow' };

function slide(id: string, title: string, message: string, visual: VisualData = bullets, ids: string[] = []): StoryboardSlide {
    return { id, role: 'insight', action_title: title, core_message: message, evidence_span_ids: ids, suggested_visual: visual.type, visual_data: visual } as StoryboardSlide;
}
function board(slides: StoryboardSlide[]): ConsultantStoryboard {
    return { schemaVersion: 1, thesis: 'Thesis', slides } as ConsultantStoryboard;
}
const run = (slides: StoryboardSlide[], budgetFor?: (s: StoryboardSlide) => number | undefined): SlideCheckResult =>
    runStoryboardChecks(board(slides), { budgetFor });
const codes = (r: SlideCheckResult): string[] => r.findings.map((f) => f.ruleId);
const fired = (r: SlideCheckResult, code: string): boolean => codes(r).includes(code);
const passed = (r: SlideCheckResult, code: string): boolean => r.passes.some((p) => p.predicate === code);

function ir(slides: Array<{ id: string; type?: string; title?: string; blocks?: unknown[] }>): SlideDeckIr {
    return { schemaVersion: 1, slides: slides.map((s) => ({ type: 'content', blocks: [], ...s })) } as unknown as SlideDeckIr;
}

// ── Catalogue ────────────────────────────────────────────────────────────────

describe('slide check thresholds', () => {
    it('is versioned, with every code shadow', () => {
        expect(SLIDE_CHECK_THRESHOLDS.version).toBe(1);
        expect(SLIDE_CHECK_THRESHOLDS.titles.topicMaxWords).toBe(4);
        expect(SLIDE_CHECK_THRESHOLDS.fill).toEqual({ low: 0.35, high: 1.0 });
        expect(SLIDE_CHECK_THRESHOLDS.diversity).toEqual({ minBodySlides: 5, maxShare: 0.5 });
        expect(SLIDE_CHECK_THRESHOLDS.process.minSteps).toBe(3);
        expect(SLIDE_CHECK_THRESHOLDS.shareSum.tolerance).toBe(1);
        for (const entry of Object.values(SLIDE_CHECK_THRESHOLDS.codes)) expect(entry.status).toBe('shadow');
    });
});

// ── TI-TOPIC ─────────────────────────────────────────────────────────────────

describe('TI-TOPIC', () => {
    it('fires on a short verbless label', () => {
        expect(fired(run([slide('s1', 'Cloud cost allocation', 'Detail here.')]), 'TI-TOPIC')).toBe(true);
    });
    it('fires on a generic title whatever its length', () => {
        expect(fired(run([slide('s1', 'Key findings', 'Detail here.')]), 'TI-TOPIC')).toBe(true);
        expect(fired(run([slide('s1', '3. Market overview', 'Detail here.')]), 'TI-TOPIC')).toBe(true);
    });
    it('is silent on a claim (clean twin)', () => {
        const r = run([slide('s1', 'Margins improved after the price rise', 'Detail here.')]);
        expect(fired(r, 'TI-TOPIC')).toBe(false);
        expect(passed(r, 'TI-TOPIC')).toBe(true);
    });
    it('boundary: 4 words with no verb fires, 5 words does not', () => {
        expect(fired(run([slide('s1', 'Cloud cost allocation model', 'x.')]), 'TI-TOPIC')).toBe(true);
        expect(fired(run([slide('s1', 'Cloud cost allocation model design', 'x.')]), 'TI-TOPIC')).toBe(false);
    });
    it('a title with a verb is not a topic even when short', () => {
        expect(fired(run([slide('s1', 'Costs are falling', 'x.')]), 'TI-TOPIC')).toBe(false);
    });
    it('skips section and closing slides on the direct path', () => {
        const r = runIrChecks(ir([{ id: 'a', type: 'section', title: 'Overview' }, { id: 'b', type: 'closing', title: 'Next steps' }]));
        expect(r.findings).toEqual([]);
        expect(passed(r, 'TI-TOPIC')).toBe(false);
    });
});

// ── TI-UNQUANT ───────────────────────────────────────────────────────────────

describe('TI-UNQUANT', () => {
    const regions = bar([['Europe', 60], ['Asia', 40]], '%');
    it('fires when the exhibit shows figures and the title states none', () => {
        expect(fired(run([slide('s1', 'Regions differ in their contribution', 'x.', regions)]), 'TI-UNQUANT')).toBe(true);
    });
    it('is silent when the title states a figure (clean twin)', () => {
        const r = run([slide('s1', 'Europe contributes 60% of the total', 'x.', regions)]);
        expect(fired(r, 'TI-UNQUANT')).toBe(false);
        expect(passed(r, 'TI-UNQUANT')).toBe(true);
    });
    it('boundary: one exhibit figure is not enough', () => {
        expect(fired(run([slide('s1', 'Regions differ in their contribution', 'x.', bar([['Europe', 60]], '%'))]), 'TI-UNQUANT')).toBe(false);
    });
    it('works on the direct path', () => {
        const stats = { kind: 'stat-grid', cards: [{ value: '42%', label: 'Retention' }, { value: '$3m', label: 'Savings' }] };
        const bad = runIrChecks(ir([{ id: 'a', title: 'The programme shows promising results', blocks: [stats] }]));
        expect(fired(bad, 'TI-UNQUANT')).toBe(true);
        const good = runIrChecks(ir([{ id: 'a', title: 'Retention reached 42% and savings $3m', blocks: [stats] }]));
        expect(fired(good, 'TI-UNQUANT')).toBe(false);
    });
});

// ── BODY-RESTATE ─────────────────────────────────────────────────────────────

describe('BODY-RESTATE', () => {
    const regions = bar([['Europe', 60], ['Asia', 40]], '%');
    it('fires when the body only repeats the exhibit figures', () => {
        expect(fired(run([slide('s1', 'Europe carries the year', 'Europe is 60%. Asia is 40%.', regions)]), 'BODY-RESTATE')).toBe(true);
    });
    it('is silent when one sentence adds a driver (clean twin)', () => {
        const r = run([slide('s1', 'Europe carries the year', 'Europe is 60%. Asia lags because distribution is thin.', regions)]);
        expect(fired(r, 'BODY-RESTATE')).toBe(false);
        expect(passed(r, 'BODY-RESTATE')).toBe(true);
    });
    it('boundary: a single restated figure does not fire', () => {
        expect(fired(run([slide('s1', 'Europe carries the year', 'Europe is 60%.', regions)]), 'BODY-RESTATE')).toBe(false);
    });
    it('skips a slide with no exhibit figures', () => {
        const r = run([slide('s1', 'Europe carries the year', 'Europe is 60%. Asia is 40%.')]);
        expect(fired(r, 'BODY-RESTATE')).toBe(false);
        expect(passed(r, 'BODY-RESTATE')).toBe(false);
    });
    it('works on the direct path', () => {
        const stats = { kind: 'stat-grid', cards: [{ value: '42%', label: 'Retention' }, { value: '$3m', label: 'Savings' }] };
        const bad = runIrChecks(ir([{ id: 'a', title: 'Both programmes delivered', blocks: [stats, { kind: 'paragraph', text: 'Retention is 42% and savings are $3m.' }] }]));
        expect(fired(bad, 'BODY-RESTATE')).toBe(true);
        const good = runIrChecks(ir([{ id: 'a', title: 'Both programmes delivered', blocks: [stats, { kind: 'paragraph', text: 'Retention is 42% and savings are $3m. Training drove most of it.' }] }]));
        expect(fired(good, 'BODY-RESTATE')).toBe(false);
    });
});

// ── BODY-MULTI ───────────────────────────────────────────────────────────────

describe('BODY-MULTI', () => {
    it('fires when two sentences cite disjoint evidence', () => {
        const r = run([slide('s1', 'Churn fell and hiring slowed', 'Churn fell after the redesign [ev1]. Separately, hiring slowed in the south [ev2].', bullets, ['ev1', 'ev2'])]);
        expect(fired(r, 'BODY-MULTI')).toBe(true);
    });
    it('is silent when the sentences share evidence (clean twin)', () => {
        const r = run([slide('s1', 'Churn fell after the redesign', 'Churn fell after the redesign [ev1]. It stayed low for a year [ev1][ev2].', bullets, ['ev1', 'ev2'])]);
        expect(fired(r, 'BODY-MULTI')).toBe(false);
        expect(passed(r, 'BODY-MULTI')).toBe(true);
    });
    it('skips when fewer than two sentences cite evidence', () => {
        const r = run([slide('s1', 'Churn fell after the redesign', 'Churn fell [ev1]. Hiring slowed.', bullets, ['ev1', 'ev2'])]);
        expect(fired(r, 'BODY-MULTI')).toBe(false);
        expect(passed(r, 'BODY-MULTI')).toBe(false);
    });
    it('never runs on the direct path', () => {
        const r = runIrChecks(ir([{ id: 'a', title: 'Churn fell [ev1] and hiring slowed [ev2]', blocks: [{ kind: 'paragraph', text: 'One [ev1]. Two [ev2].' }] }]));
        expect(fired(r, 'BODY-MULTI')).toBe(false);
    });
});

// ── PROCESS-AS-TEXT ──────────────────────────────────────────────────────────

describe('PROCESS-AS-TEXT', () => {
    const steps = '1. Scope the work\n2. Build the pilot\n3. Roll it out';
    it('fires on three numbered steps written as bullets', () => {
        expect(fired(run([slide('s1', 'The rollout follows three stages', steps)]), 'PROCESS-AS-TEXT')).toBe(true);
    });
    it('fires on sequence words', () => {
        expect(fired(run([slide('s1', 'The rollout follows three stages', 'First, scope the work\nThen build the pilot\nFinally roll it out')]), 'PROCESS-AS-TEXT')).toBe(true);
    });
    it('is silent when the visual is already a process (clean twin)', () => {
        expect(fired(run([slide('s1', 'The rollout follows three stages', steps, processFlow)]), 'PROCESS-AS-TEXT')).toBe(false);
    });
    it('is silent on unordered bullets', () => {
        const r = run([slide('s1', 'The rollout follows three stages', '- Scope the work\n- Build the pilot\n- Roll it out')]);
        expect(fired(r, 'PROCESS-AS-TEXT')).toBe(false);
        expect(passed(r, 'PROCESS-AS-TEXT')).toBe(true);
    });
    it('boundary: two steps do not fire', () => {
        expect(fired(run([slide('s1', 'The rollout follows two stages', '1. Scope the work\n2. Build the pilot')]), 'PROCESS-AS-TEXT')).toBe(false);
    });
    it('out-of-order numbers are not a sequence', () => {
        expect(fired(run([slide('s1', 'The rollout follows stages', '3. Roll it out\n2. Build the pilot\n1. Scope the work')]), 'PROCESS-AS-TEXT')).toBe(false);
    });
    it('works on the direct path, and skips a process-flow slide', () => {
        const list = { kind: 'bullets', items: ['1. Scope the work', '2. Build the pilot', '3. Roll it out'] };
        expect(fired(runIrChecks(ir([{ id: 'a', title: 'The rollout follows three stages', blocks: [list] }])), 'PROCESS-AS-TEXT')).toBe(true);
        const flow = { kind: 'process-flow', steps: [{ title: 'Scope' }, { title: 'Build' }] };
        expect(fired(runIrChecks(ir([{ id: 'a', title: 'The rollout follows three stages', blocks: [flow, list] }])), 'PROCESS-AS-TEXT')).toBe(false);
    });
});

// ── FILL-LOW / FILL-HIGH ─────────────────────────────────────────────────────

describe('FILL-LOW / FILL-HIGH', () => {
    const filled = (n: number): StoryboardSlide => slide('s1', 'Margins improved after the price rise', 'a'.repeat(n));
    const budget = (): number => 1000;
    it('FILL-LOW fires under 35% of the budget', () => {
        expect(fired(run([filled(100)], budget), 'FILL-LOW')).toBe(true);
    });
    it('boundary: exactly 35% is not low, 34.9% is', () => {
        expect(fired(run([filled(350)], budget), 'FILL-LOW')).toBe(false);
        expect(fired(run([filled(349)], budget), 'FILL-LOW')).toBe(true);
    });
    it('FILL-HIGH fires over 100% of the budget; exactly 100% does not', () => {
        expect(fired(run([filled(1001)], budget), 'FILL-HIGH')).toBe(true);
        expect(fired(run([filled(1000)], budget), 'FILL-HIGH')).toBe(false);
    });
    it('a well-filled slide is clean (twin) and records passes', () => {
        const r = run([filled(600)], budget);
        expect(codes(r).filter((c) => c.startsWith('FILL'))).toEqual([]);
        expect(passed(r, 'FILL-LOW')).toBe(true);
        expect(passed(r, 'FILL-HIGH')).toBe(true);
    });
    it('skips when the budget is unknown', () => {
        const r = run([filled(10)], () => undefined);
        expect(codes(r).filter((c) => c.startsWith('FILL'))).toEqual([]);
        expect(passed(r, 'FILL-LOW')).toBe(false);
        expect(codes(run([filled(10)]))).not.toContain('FILL-LOW');
    });
    it('works on the direct path', () => {
        const d = ir([{ id: 'a', title: 'Margins improved after the price rise', blocks: [{ kind: 'paragraph', text: 'a'.repeat(100) }] }]);
        expect(fired(runIrChecks(d, { budgetFor: () => 1000 }), 'FILL-LOW')).toBe(true);
        expect(fired(runIrChecks(d, { budgetFor: () => 200 }), 'FILL-LOW')).toBe(false);
    });
});

// ── DIVERSITY-LOW ────────────────────────────────────────────────────────────

describe('DIVERSITY-LOW', () => {
    const b = (id: string): StoryboardSlide => slide(id, `Segment ${id} grew steadily`, 'x.', bar([['A', 1], ['B', 2]]));
    const other = (id: string, v: VisualData): StoryboardSlide => slide(id, `Segment ${id} grew steadily`, 'x.', v);
    it('fires when more than half of ≥5 body slides share a primitive', () => {
        const r = run([b('1'), b('2'), b('3'), other('4', bullets), other('5', line(['2023', '2024']))]);
        expect(fired(r, 'DIVERSITY-LOW')).toBe(true);
        expect(r.findings.find((f) => f.ruleId === 'DIVERSITY-LOW')?.subject.relatedSlideIds).toEqual(['1', '2', '3']);
    });
    it('boundary: exactly 50% does not fire', () => {
        const r = run([b('1'), b('2'), b('3'), other('4', bullets), other('5', line(['2023', '2024'])), other('6', { type: 'pyramid', levels: [{ label: 'a' }, { label: 'b' }] })]);
        expect(fired(r, 'DIVERSITY-LOW')).toBe(false);
        expect(passed(r, 'DIVERSITY-LOW')).toBe(true);
    });
    it('boundary: fewer than 5 body slides skips', () => {
        const r = run([b('1'), b('2'), b('3'), b('4')]);
        expect(fired(r, 'DIVERSITY-LOW')).toBe(false);
        expect(passed(r, 'DIVERSITY-LOW')).toBe(false);
    });
    it('works on the direct path with bullets-only slides', () => {
        const slides = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, title: `Segment ${id} grew steadily`, blocks: [{ kind: 'bullets', items: ['one', 'two'] }] }));
        const r = runIrChecks(ir(slides));
        expect(fired(r, 'DIVERSITY-LOW')).toBe(true);
        expect(r.findings.find((f) => f.ruleId === 'DIVERSITY-LOW')?.path).toBe('direct');
    });
});

// ── X-COUNT ──────────────────────────────────────────────────────────────────

describe('X-COUNT', () => {
    const items = (n: number): VisualData => bar(Array.from({ length: n }, (_, i) => [`Driver ${i + 1}`, i + 1] as [string, number]));
    it('fires when a count word disagrees with the list', () => {
        expect(fired(run([slide('s1', 'Four drivers explain the gap', 'x.', items(6))]), 'X-COUNT')).toBe(true);
    });
    it('is silent when they agree (clean twin)', () => {
        const r = run([slide('s1', 'Four drivers explain the gap', 'x.', items(4))]);
        expect(fired(r, 'X-COUNT')).toBe(false);
        expect(passed(r, 'X-COUNT')).toBe(true);
    });
    it('does not treat "top 3" or a time span as a count of the list', () => {
        expect(fired(run([slide('s1', 'The top 3 drivers explain the gap', 'x.', items(6))]), 'X-COUNT')).toBe(false);
        expect(fired(run([slide('s1', 'Costs fell over three years', 'x.', items(6))]), 'X-COUNT')).toBe(false);
    });
    it('skips when no list is adjacent', () => {
        expect(fired(run([slide('s1', 'Four drivers explain the gap', 'x.')]), 'X-COUNT')).toBe(false);
    });
    it('reads a bullet list in the core message', () => {
        expect(fired(run([slide('s1', 'Three levers explain the gap', '- Price\n- Mix\n- Volume\n- Cost')]), 'X-COUNT')).toBe(true);
        expect(fired(run([slide('s1', 'Three levers explain the gap', '- Price\n- Mix\n- Volume')]), 'X-COUNT')).toBe(false);
    });
    it('works on the direct path for a heading followed by a list', () => {
        const mk = (n: number) => ir([{ id: 'a', title: 'Levers', blocks: [{ kind: 'heading', text: 'Four levers drive the gap', level: 2 }, { kind: 'bullets', items: Array.from({ length: n }, (_, i) => `item ${i}`) }] }]);
        expect(fired(runIrChecks(mk(6)), 'X-COUNT')).toBe(true);
        expect(fired(runIrChecks(mk(4)), 'X-COUNT')).toBe(false);
    });
});

// ── quantityKey (§4.5 fixtures) ──────────────────────────────────────────────

describe('quantityKey', () => {
    const occ = (label: string, value: string, slideId = 's1', extra: Partial<QuantityOccurrence> = {}): QuantityOccurrence => ({ slideId, label, value, ...extra });
    it('normalises metric, scope, unit dimension, scale and period', () => {
        const k = quantityKey(occ('European revenue 2025', '$1.2bn'));
        expect(k).toEqual({ metric: 'revenue', scope: 'europe', unitDimension: 'currency', scale: 1.2e9, period: '2025' });
    });
    it('writes equal values at different magnitudes to one scale', () => {
        const a = quantityKey(occ('Revenue 2025', '$1.2bn'));
        const b = quantityKey(occ('Revenue 2025', '$1,200m'));
        expect(a?.scale).toBeCloseTo(1.2e9);
        expect(b?.scale).toBeCloseTo(1.2e9);
        expect(quantityKeyString(a!)).toBe(quantityKeyString(b!));
    });
    it('uses the literal unscoped / unstated when nothing is found', () => {
        const k = quantityKey(occ('Revenue', '$3m'));
        expect(k?.scope).toBe('unscoped');
        expect(k?.period).toBe('unstated');
    });
    it('the binding population wins over a found scope', () => {
        expect(quantityKey(occ('European revenue 2025', '$1m', 's1', { population: 'Nordic customers' }))?.scope).toBe('nordic customers');
    });
    it('separates percent from an absolute figure of one metric', () => {
        const pct = quantityKey(occ('Revenue 2025', '12%'));
        const abs = quantityKey(occ('Revenue 2025', '$12m'));
        expect(pct?.unitDimension).toBe('percent');
        expect(abs?.unitDimension).toBe('currency');
        expect(quantitiesComparable({ slideId: 's1', key: pct! }, { slideId: 's1', key: abs! })).toBe(false);
    });
    it('is undecidable (null) without a metric, a figure, or with two periods', () => {
        expect(quantityKey(occ('in 2025', '$1m'))).toBeNull();
        expect(quantityKey(occ('Revenue', 'lots'))).toBeNull();
        expect(quantityKey(occ('Revenue 2024 to 2025', '$1m'))).toBeNull();
    });
    it('different scopes never conflict; unscoped/unstated compare only on one slide', () => {
        const eu = quantityKey(occ('European revenue 2025', '$1m'))!;
        const gl = quantityKey(occ('Global revenue 2025', '$1m'))!;
        expect(quantitiesComparable({ slideId: 's1', key: eu }, { slideId: 's2', key: gl })).toBe(false);
        const open = quantityKey(occ('Revenue 2025', '$1m'))!;
        expect(quantitiesComparable({ slideId: 's1', key: eu }, { slideId: 's2', key: open })).toBe(false);
        expect(quantitiesComparable({ slideId: 's1', key: open }, { slideId: 's2', key: open })).toBe(false);
        expect(quantitiesComparable({ slideId: 's1', key: open }, { slideId: 's1', key: open })).toBe(true);
        expect(quantitiesComparable({ slideId: 's1', key: eu }, { slideId: 's2', key: eu })).toBe(true);
    });
});

// ── X-VALUE ──────────────────────────────────────────────────────────────────

describe('X-VALUE', () => {
    const two = (a: string, b: string): SlideCheckResult => run([slide('s1', 'Europe carried the year', a), slide('s2', 'Europe held the line', b)]);
    it('fires on one scoped metric with two values on two slides', () => {
        const r = two('European revenue reached $1.2bn in 2025.', 'European revenue was $1.5bn in 2025.');
        expect(fired(r, 'X-VALUE')).toBe(true);
        const f = r.findings.find((x) => x.ruleId === 'X-VALUE')!;
        expect(f.subject.relatedSlideIds).toEqual(['s2']);
        expect(f.fixHint).toBe('reconcile-value');
    });
    it('is silent when the scopes differ', () => {
        expect(fired(two('European revenue reached $1.2bn in 2025.', 'Global revenue was $1.5bn in 2025.'), 'X-VALUE')).toBe(false);
    });
    it('is silent when one is scoped and the other unscoped', () => {
        expect(fired(two('European revenue reached $1.2bn in 2025.', 'Revenue was $1.5bn in 2025.'), 'X-VALUE')).toBe(false);
    });
    it('is silent for percent vs absolute of one metric', () => {
        expect(fired(two('European revenue reached $1.2bn in 2025.', 'European revenue was 12% in 2025.'), 'X-VALUE')).toBe(false);
    });
    it('is silent when the periods differ', () => {
        expect(fired(two('European revenue reached $1.2bn in 2024.', 'European revenue was $1.5bn in 2025.'), 'X-VALUE')).toBe(false);
    });
    it('equal values at different magnitudes agree (and record a pass)', () => {
        const r = two('European revenue reached $1.2bn in 2025.', 'European revenue was $1,200m in 2025.');
        expect(fired(r, 'X-VALUE')).toBe(false);
        expect(r.passes.filter((p) => p.predicate === 'X-VALUE').map((p) => p.subject.slideId).sort()).toEqual(['s1', 's2']);
        expect(r.passes.find((p) => p.predicate === 'X-VALUE')?.subject.occurrence).toBe('revenue|europe|currency|2025');
    });
    it('rounding is not a conflict: $1.2bn vs $1.23bn', () => {
        expect(fired(two('European revenue reached $1.2bn in 2025.', 'European revenue was $1.23bn in 2025.'), 'X-VALUE')).toBe(false);
        expect(fired(two('European revenue reached $1.2bn in 2025.', 'European revenue was $1.26bn in 2025.'), 'X-VALUE')).toBe(true);
    });
    it('stays silent on approximations and change figures', () => {
        expect(fired(two('European revenue reached about $1.2bn in 2025.', 'European revenue was $1.5bn in 2025.'), 'X-VALUE')).toBe(false);
        expect(fired(two('European revenue grew 12% in 2025.', 'European revenue grew 15% in 2025.'), 'X-VALUE')).toBe(false);
    });
    it('names differ: two invented companies never conflict', () => {
        expect(fired(two('Acme earned $1bn in 2025.', 'Zenith earned $2bn in 2025.'), 'X-VALUE')).toBe(false);
    });
    it('direct path compares within one slide only', () => {
        const card = { kind: 'stat-grid', cards: [{ value: '$1.5bn', label: 'Revenue 2025' }, { value: '$2m', label: 'Savings' }] };
        const same = runIrChecks(ir([{ id: 'a', title: 'Revenue anchors the plan', blocks: [{ kind: 'paragraph', text: 'Revenue was $1.2bn in 2025.' }, card] }]));
        expect(fired(same, 'X-VALUE')).toBe(true);
        expect(same.findings.find((f) => f.ruleId === 'X-VALUE')?.evidence.kind).toBe('ir-text');
        const para = (text: string) => ({ kind: 'paragraph', text });
        const across = runIrChecks(ir([
            { id: 'a', title: 'Europe carried the year', blocks: [para('European revenue reached $1.2bn in 2025.')] },
            { id: 'b', title: 'Europe held the line', blocks: [para('European revenue was $1.5bn in 2025.')] },
        ]));
        expect(fired(across, 'X-VALUE')).toBe(false);
    });
});

// ── X-PART-WHOLE ─────────────────────────────────────────────────────────────

describe('X-PART-WHOLE', () => {
    const grid = (part: string) => ({ kind: 'stat-grid', cards: [{ value: '$100m', label: 'Total revenue 2025' }, { value: part, label: 'Europe revenue 2025' }] });
    it('fires when a part exceeds its stated total', () => {
        const r = runIrChecks(ir([{ id: 'a', title: 'Europe is the largest region', blocks: [grid('$120m')] }]));
        expect(fired(r, 'X-PART-WHOLE')).toBe(true);
    });
    it('is silent when the part fits (clean twin)', () => {
        const r = runIrChecks(ir([{ id: 'a', title: 'Europe is the largest region', blocks: [grid('$60m')] }]));
        expect(fired(r, 'X-PART-WHOLE')).toBe(false);
        expect(passed(r, 'X-PART-WHOLE')).toBe(true);
    });
    it('boundary: a part equal to the total is fine', () => {
        expect(fired(runIrChecks(ir([{ id: 'a', title: 'Europe is the largest region', blocks: [grid('$100m')] }])), 'X-PART-WHOLE')).toBe(false);
    });
    it('is silent for parts with another unit dimension or period', () => {
        const mixed = { kind: 'stat-grid', cards: [{ value: '$100m', label: 'Total revenue 2025' }, { value: '$120m', label: 'Europe revenue 2024' }] };
        expect(fired(runIrChecks(ir([{ id: 'a', title: 'Europe is the largest region', blocks: [mixed] }])), 'X-PART-WHOLE')).toBe(false);
    });
    it('reads a table with a Total row on the storyline path', () => {
        const table = (europe: string): VisualData => ({
            type: 'table', columns: ['Region', 'Revenue 2025'],
            rows: [{ cells: [{ text: 'Europe' }, { text: europe }] }, { cells: [{ text: 'Asia' }, { text: '$30m' }] }, { cells: [{ text: 'Total' }, { text: '$100m' }] }],
        });
        expect(fired(run([slide('s1', 'Europe is the largest region', 'x.', table('$140m'))]), 'X-PART-WHOLE')).toBe(true);
        expect(fired(run([slide('s1', 'Europe is the largest region', 'x.', table('$70m'))]), 'X-PART-WHOLE')).toBe(false);
    });
});

// ── X-RANK ───────────────────────────────────────────────────────────────────

describe('X-RANK', () => {
    const regions = bar([['Europe', 40], ['Asia', 60], ['Africa', 10]]);
    it('fires when the title ranks an item that is not the maximum', () => {
        expect(fired(run([slide('s1', 'Europe leads all regions', 'x.', regions)]), 'X-RANK')).toBe(true);
    });
    it('is silent when the named item is the maximum (clean twin)', () => {
        const r = run([slide('s1', 'Asia leads all regions', 'x.', regions)]);
        expect(fired(r, 'X-RANK')).toBe(false);
        expect(passed(r, 'X-RANK')).toBe(true);
    });
    it('handles the lowest end and ties', () => {
        expect(fired(run([slide('s1', 'Africa is the smallest region', 'x.', regions)]), 'X-RANK')).toBe(false);
        expect(fired(run([slide('s1', 'Europe is the smallest region', 'x.', regions)]), 'X-RANK')).toBe(true);
        expect(fired(run([slide('s1', 'Europe leads all regions', 'x.', bar([['Europe', 60], ['Asia', 60]]))]), 'X-RANK')).toBe(false);
    });
    it('skips without scores or without exactly one named item', () => {
        expect(fired(run([slide('s1', 'Europe leads all regions', 'x.')]), 'X-RANK')).toBe(false);
        expect(fired(run([slide('s1', 'Europe and Asia lead all regions', 'x.', regions)]), 'X-RANK')).toBe(false);
        expect(fired(run([slide('s1', 'Growth is leading everywhere', 'x.', regions)]), 'X-RANK')).toBe(false);
    });
    it('works on the direct path from a table column', () => {
        const table = { kind: 'table', headers: ['Region', 'Revenue'], rows: [['Europe', '40'], ['Asia', '60']] };
        expect(fired(runIrChecks(ir([{ id: 'a', title: 'Europe leads all regions', blocks: [table] }])), 'X-RANK')).toBe(true);
        expect(fired(runIrChecks(ir([{ id: 'a', title: 'Asia leads all regions', blocks: [table] }])), 'X-RANK')).toBe(false);
    });
});

// ── V-LINE-UNORDERED ─────────────────────────────────────────────────────────

describe('V-LINE-UNORDERED', () => {
    it('fires over categories that are not periods', () => {
        expect(fired(run([slide('s1', 'Orders rose in every channel', 'x.', line(['Retail', 'Online', 'Wholesale']))]), 'V-LINE-UNORDERED')).toBe(true);
    });
    it('fires on periods out of order', () => {
        expect(fired(run([slide('s1', 'Orders rose in every year', 'x.', line(['2024', '2023']))]), 'V-LINE-UNORDERED')).toBe(true);
    });
    it('is silent on ordered periods (clean twins)', () => {
        for (const xs of [['Q1 2024', 'Q2 2024', 'Q3 2024'], ['2022', '2023', '2024'], ['Jan', 'Feb', 'Mar'], ['FY23', 'FY24'], ['Week 1', 'Week 2', 'Week 10']]) {
            const r = run([slide('s1', 'Orders rose in every period', 'x.', line(xs))]);
            expect(fired(r, 'V-LINE-UNORDERED')).toBe(false);
            expect(passed(r, 'V-LINE-UNORDERED')).toBe(true);
        }
    });
    it('works on the direct path', () => {
        const chart = (xs: string[]) => ({ kind: 'line-chart', series: [{ label: 'Orders', points: xs.map((x, i) => ({ x, y: i })) }] });
        expect(fired(runIrChecks(ir([{ id: 'a', title: 'Orders rose in every channel', blocks: [chart(['Retail', 'Online'])] }])), 'V-LINE-UNORDERED')).toBe(true);
        expect(fired(runIrChecks(ir([{ id: 'a', title: 'Orders rose in every channel', blocks: [chart(['2023', '2024'])] }])), 'V-LINE-UNORDERED')).toBe(false);
    });
});

// ── V-SHARE-SUM ──────────────────────────────────────────────────────────────

describe('V-SHARE-SUM', () => {
    const shares = (...values: number[]): VisualData => bar(values.map((v, i) => [`Region ${i + 1}`, v] as [string, number]), '%');
    const title = 'Revenue share by region';
    it('fires when shares do not sum to 100', () => {
        expect(fired(run([slide('s1', title, 'x.', shares(50, 30, 10))]), 'V-SHARE-SUM')).toBe(true);
    });
    it('is silent when they sum to 100 (clean twin)', () => {
        const r = run([slide('s1', title, 'x.', shares(50, 30, 20))]);
        expect(fired(r, 'V-SHARE-SUM')).toBe(false);
        expect(passed(r, 'V-SHARE-SUM')).toBe(true);
    });
    it('boundary: 100 ± 1 passes, beyond fires', () => {
        expect(fired(run([slide('s1', title, 'x.', shares(50, 30, 21))]), 'V-SHARE-SUM')).toBe(false);
        expect(fired(run([slide('s1', title, 'x.', shares(50, 30, 19))]), 'V-SHARE-SUM')).toBe(false);
        expect(fired(run([slide('s1', title, 'x.', shares(50, 30, 22))]), 'V-SHARE-SUM')).toBe(true);
        expect(fired(run([slide('s1', title, 'x.', shares(50, 30, 18))]), 'V-SHARE-SUM')).toBe(true);
    });
    it('skips shares marked partial, and charts that are not shares', () => {
        expect(fired(run([slide('s1', 'Top 3 regions by revenue share', 'x.', shares(50, 30, 10))]), 'V-SHARE-SUM')).toBe(false);
        expect(fired(run([slide('s1', 'Growth by region', 'x.', shares(50, 30, 10))]), 'V-SHARE-SUM')).toBe(false);
    });
    it('reads a percent table column', () => {
        const table = (a: string, b: string): VisualData => ({ type: 'table', columns: ['Region', 'Share'], rows: [{ cells: [{ text: 'Europe' }, { text: a }] }, { cells: [{ text: 'Asia' }, { text: b }] }] });
        expect(fired(run([slide('s1', 'Revenue by region', 'x.', table('60%', '30%'))]), 'V-SHARE-SUM')).toBe(true);
        expect(fired(run([slide('s1', 'Revenue by region', 'x.', table('60%', '40%'))]), 'V-SHARE-SUM')).toBe(false);
    });
    it('works on the direct path', () => {
        const chart = (a: number, b: number) => ({ kind: 'bar-chart', bars: [{ label: 'Europe', pct: a }, { label: 'Asia', pct: b }], axisLabel: 'Share of revenue (%)' });
        expect(fired(runIrChecks(ir([{ id: 'a', title: 'Regions split the revenue', blocks: [chart(60, 30)] }])), 'V-SHARE-SUM')).toBe(true);
        expect(fired(runIrChecks(ir([{ id: 'a', title: 'Regions split the revenue', blocks: [chart(60, 40)] }])), 'V-SHARE-SUM')).toBe(false);
    });
});

// ── Contract ─────────────────────────────────────────────────────────────────

describe('finding contract', () => {
    const bad = run([slide('s1', 'Key findings', 'x.')]);
    it('every code finding is shadow, failed, predicate = code, with a fix hint', () => {
        const f = bad.findings.find((x) => x.ruleId === 'TI-TOPIC')!;
        expect(f).toMatchObject({ source: 'code', family: 'slide-defect', status: 'shadow', predicate: 'TI-TOPIC', coverage: 'failed', fixHint: 'rewrite-as-claim', path: 'storyline' });
        expect(f.evidence.kind).toBe('storyboard');
        expect(f.id).toBe('TI-TOPIC:s1:0');
        expect(f.evidence.detail.length).toBeLessThanOrEqual(200);
    });
    it('is deterministic', () => {
        expect(run([slide('s1', 'Key findings', 'x.')])).toEqual(bad);
    });
    it('direct findings carry path direct and ir-text evidence', () => {
        const r = runIrChecks(ir([{ id: 'a', title: 'Overview', blocks: [] }]));
        const f = r.findings.find((x) => x.ruleId === 'TI-TOPIC')!;
        expect(f.path).toBe('direct');
        expect(f.evidence.kind).toBe('ir-text');
    });
    it('never throws: malformed input yields no findings', () => {
        expect(runStoryboardChecks({} as ConsultantStoryboard)).toEqual({ findings: [], passes: [] });
        expect(runIrChecks({ slides: [{ type: 'content', blocks: [null] }] } as unknown as SlideDeckIr)).toEqual({ findings: [], passes: [] });
    });
});

describe('audit A-r2 H1: identifiers never yield a number', () => {
    it('reads no figure from inside FY24 or v2025', async () => {
        const { NUMERIC_RE } = await import('../src/services/presentationIr/evidenceGrounding');
        expect('FY24 and v2025'.match(NUMERIC_RE)).toBeNull();
        expect('grew 12% in 2024'.match(NUMERIC_RE)?.map((m) => m.trim())).toEqual(['12%', '2024']);
    });
});
