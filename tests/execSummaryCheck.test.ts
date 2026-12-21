import { describe, it, expect } from 'vitest';
import { runExecSummaryCheck } from '../src/services/presentationIr/execSummaryCheck';
import type { ConsultantStoryboard, StoryboardSlide } from '../src/services/presentationIr/consultantStoryboard';

function slide(id: string, title: string, message: string, role: StoryboardSlide['role'] = 'insight'): StoryboardSlide {
    return { id, role, action_title: title, core_message: message, evidence_span_ids: [], suggested_visual: 'bullets', visual_data: { type: 'bullets' } } as StoryboardSlide;
}
function board(slides: StoryboardSlide[], sections?: Array<{ label: string; slide_ids: string[] }>): ConsultantStoryboard {
    return { schemaVersion: 1, thesis: 'Thesis', slides, sections } as ConsultantStoryboard;
}

const body = [
    slide('s2', 'Harbor Freight Co cut delivery costs 18%', 'Harbor Freight Co delivery costs fell 18% after the routing change.'),
    slide('s3', 'Northwind churn stays low', 'Northwind customer churn stayed at 3% through the year.'),
];
const summary = (message: string): StoryboardSlide => slide('s1', 'Executive summary', message, 'context');
const codes = (r: ReturnType<typeof runExecSummaryCheck>): string[] => r.findings.map((f) => f.ruleId);

describe('runExecSummaryCheck', () => {
    it('returns nothing when no slide reads as a summary', () => {
        const r = runExecSummaryCheck(board([slide('s1', 'Costs fell', 'Delivery costs fell.'), ...body]));
        expect(r).toEqual({ findings: [], passes: [] });
    });

    it('detects the summary by its title (at a glance, summary) near the front of the deck', () => {
        for (const title of ['Executive summary', 'The plan at a glance', 'Summary of results']) {
            const sb = board([slide('s1', title, 'Delivery costs fell 18% after the routing change.', 'context'), ...body]);
            expect(runExecSummaryCheck(sb).passes.length).toBeGreaterThan(0);
        }
    });

    it('clean twin: every line maps, every number is present, every section is mentioned', () => {
        const sb = board(
            [summary('Delivery costs fell 18% after the routing change. Northwind customer churn stayed at 3%.'), ...body],
            [{ label: 'Costs', slide_ids: ['s2'] }, { label: 'Customers', slide_ids: ['s3'] }],
        );
        const r = runExecSummaryCheck(sb);
        expect(r.findings).toEqual([]);
        expect(r.passes.map((p) => p.predicate)).toEqual(expect.arrayContaining(['ES-UNMAPPED', 'ES-NUMBER-ABSENT', 'ES-GAP']));
    });

    it('ES-UNMAPPED fires for a line that maps to no body slide', () => {
        const r = runExecSummaryCheck(board([summary('Delivery costs fell 18% after the routing change. Hiring plans were paused in the autumn.'), ...body]));
        expect(codes(r)).toEqual(['ES-UNMAPPED']);
        expect(r.findings[0]).toMatchObject({ family: 'exec-summary', status: 'shadow', coverage: 'failed', predicate: 'ES-UNMAPPED', fixHint: 'reorder-or-retitle', path: 'storyline' });
        expect(r.findings[0].subject).toMatchObject({ slideId: 's1', path: 'core_message.1' });
        expect(r.findings[0].id).toBe('ES-UNMAPPED:s1:0');
    });

    it('a line that cites a slide id maps even without word overlap', () => {
        const r = runExecSummaryCheck(board([summary('Hiring plans were paused (s3).'), ...body]));
        expect(codes(r)).not.toContain('ES-UNMAPPED');
    });

    it('mapping boundary: one shared content word is not enough, two plus a number is', () => {
        const one = runExecSummaryCheck(board([summary('Delivery was reviewed again.'), ...body]));
        expect(codes(one)).toContain('ES-UNMAPPED');
        const two = runExecSummaryCheck(board([summary('Delivery costs fell 18%.'), ...body]));
        expect(codes(two)).not.toContain('ES-UNMAPPED');
    });

    it('mapping needs a shared number or named entity, not only words', () => {
        const noAnchor = runExecSummaryCheck(board([summary('Delivery costs fell sharply again.'), ...body]));
        expect(codes(noAnchor)).toContain('ES-UNMAPPED');
    });

    it('ES-NUMBER-ABSENT fires for a figure that is on none of the mapped slides', () => {
        const r = runExecSummaryCheck(board([summary('At Harbor Freight Co, delivery costs fell 25% after the routing change.'), ...body]));
        expect(codes(r)).toEqual(['ES-NUMBER-ABSENT']);
        expect(r.findings[0].subject.occurrence).toBe('25%');
        expect(r.findings[0].subject.relatedSlideIds).toEqual(['s2']);
        expect(r.findings[0].fixHint).toBe('reconcile-value');
    });

    it('numbers compare after magnitude normalisation, ignoring years', () => {
        const sb = board([summary('Harbor Freight Co delivery costs fell to $1.2bn in 2025.'), slide('s2', 'Harbor Freight Co delivery costs', 'Delivery costs fell to $1,200m last year.')]);
        const r = runExecSummaryCheck(sb);
        expect(codes(r)).toEqual([]);
    });

    it('ES-GAP fires for a section no summary line mentions', () => {
        const sb = board(
            [summary('Delivery costs fell 18% after the routing change.'), ...body],
            [{ label: 'Costs', slide_ids: ['s2'] }, { label: 'Customers', slide_ids: ['s3'] }],
        );
        const r = runExecSummaryCheck(sb);
        expect(codes(r)).toEqual(['ES-GAP']);
        expect(r.findings[0].subject.relatedSlideIds).toEqual(['s3']);
        expect(r.findings[0].evidence.detail).toContain('Customers');
    });

    it('ES-GAP is silent without sections, and skips the summary slide\'s own section', () => {
        expect(codes(runExecSummaryCheck(board([summary('Delivery costs fell 18% after the routing change.'), ...body])))).toEqual([]);
        const sb = board([summary('Delivery costs fell 18% after the routing change.'), ...body], [{ label: 'Opening', slide_ids: ['s1'] }, { label: 'Costs', slide_ids: ['s2'] }]);
        expect(codes(runExecSummaryCheck(sb))).toEqual([]);
    });

    it('never throws on malformed input', () => {
        expect(runExecSummaryCheck({} as ConsultantStoryboard)).toEqual({ findings: [], passes: [] });
    });
});
