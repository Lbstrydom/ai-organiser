// @vitest-environment happy-dom
/**
 * Layout (render) checks measure every slide and never look like a silent pass.
 *
 * happy-dom has no layout, so the measurement itself is proven in Chromium
 * (tests/e2e/renderChecksAllSlides.spec.ts). Here: the report wording, the handler wiring
 * (every slide goes through `checkDeckLayout`, not the one on screen) and the off path.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/services/presentationIr/renderCheckHost', async (orig) => ({
    ...(await orig<typeof import('../src/services/presentationIr/renderCheckHost')>()),
    checkDeckLayout: vi.fn(),
}));

import { PresentationModeHandler } from '../src/ui/chat/PresentationModeHandler';
import { checkDeckLayout, measurementHtml } from '../src/services/presentationIr/renderCheckHost';
import { layoutCheckReport } from '../src/services/presentationIr/layoutCheckReport';
import { POLICY_ALL_OFF, type PresentationFeaturePolicy } from '../src/services/presentationIr/featurePolicy';
import { computeQualityScore, type QualityResult } from '../src/services/chat/presentationTypes';
import type { RenderCheckResult, RenderFinding } from '../src/services/presentationIr/renderChecks';
import { ok, err } from '../src/core/result';
import { en } from '../src/i18n/en';
import { coffeeDeckIr } from './fixtures/coffeeDeckIr';

const u = en.modals.unifiedChat;
const titleOnSlide3: RenderFinding = { slideId: 's3', slideIndex: 2, rule: 'title-too-long', severity: 'MEDIUM', issue: 'The title runs to 6 lines.', suggestion: 'Shorten the title to at most two lines.' };

describe('layoutCheckReport', () => {
    it('reports every finding and how many slides were checked', () => {
        const r = layoutCheckReport(ok<RenderCheckResult>({ outcome: 'complete', findings: [titleOnSlide3], slideCount: 3 }), u, false);
        expect(r.findings).toEqual([{ slideIndex: 2, category: 'typography', issue: titleOnSlide3.issue, suggestion: titleOnSlide3.suggestion, severity: 'MEDIUM' }]);
        expect(r.status).toBe('Layout checked on all 3 slides. Problems found: 1.');
    });

    it('a clean deck says it was checked, not nothing', () => {
        const r = layoutCheckReport(ok<RenderCheckResult>({ outcome: 'complete', findings: [], slideCount: 3 }), u, false);
        expect(r.findings).toEqual([]);
        expect(r.status).toBe('Layout checked on all 3 slides. No problems found.');
    });

    it('title rules make the long title HIGH', () => {
        const r = layoutCheckReport(ok<RenderCheckResult>({ outcome: 'complete', findings: [titleOnSlide3], slideCount: 3 }), u, true);
        expect(r.findings[0].severity).toBe('HIGH');
    });

    it('a partial measurement says how many slides were measured and adds a deck-wide note', () => {
        const r = layoutCheckReport(ok<RenderCheckResult>({ outcome: 'partial', findings: [titleOnSlide3], unmeasured: ['s2'], slideCount: 3 }), u, false);
        expect(r.status).toBe('Layout checked on 2 of 3 slides. Problems found: 1. The other slides could not be measured.');
        expect(r.findings.at(-1)).toEqual({ category: 'structure', severity: 'LOW', issue: u.layoutNotMeasuredIssue, suggestion: u.layoutNotMeasuredSuggestion });
    });

    it('a measurement that did not run says why, never an empty pass', () => {
        expect(layoutCheckReport(err('layout-timeout'), u, false).status).toBe(u.layoutChecksTimeout);
        expect(layoutCheckReport(err('layout-failed'), u, false).status).toBe(u.layoutChecksFailed);
        const none = layoutCheckReport(ok<RenderCheckResult>({ outcome: 'unavailable', findings: [], unmeasured: ['s1'], slideCount: 1 }), u, false);
        expect(none.status).toBe(u.layoutChecksFailed);
        expect(none.findings).toHaveLength(1);
    });
});

describe('measurementHtml', () => {
    it('removes the preview hide class from every slide and nothing else', () => {
        const doc = document.implementation.createHTMLDocument('x');
        doc.body.innerHTML = '<div class="deck"><section class="slide a">1</section><section class="slide pres-nav-hidden">2</section><section class="slide pres-nav-hidden">3</section></div>';
        const html = measurementHtml(doc, 'pres-nav-hidden');
        expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
        expect(html).not.toContain('pres-nav-hidden');
        expect(html).toContain('<section class="slide a">1</section>');
        // The source document is not touched.
        expect(doc.querySelectorAll('.pres-nav-hidden')).toHaveLength(2);
    });
});

type Priv = {
    deck: { html: string; deckIr: unknown; featurePolicy: PresentationFeaturePolicy | null; qualityResult: QualityResult | null };
    lastCtx: unknown;
    canvas: Record<string, unknown>;
    runQualityCheck: (n?: number) => void;
};

function harness(policy: PresentationFeaturePolicy): { p: Priv; setQuality: ReturnType<typeof vi.fn>; iframeDoc: Document } {
    const h = new PresentationModeHandler();
    const p = h as unknown as Priv;
    const iframeDoc = document.implementation.createHTMLDocument('preview');
    iframeDoc.body.innerHTML = '<div class="deck"><section class="slide"><h2>One</h2></section><section class="slide pres-nav-hidden"><h2>Two</h2></section><section class="slide pres-nav-hidden"><h2>Three</h2></section></div>';
    Object.defineProperty(iframeDoc, 'defaultView', { value: { frameElement: { ownerDocument: document } } });
    const setQuality = vi.fn();
    Object.assign(p.canvas, {
        isReady: () => true,
        getIframeDocument: () => iframeDoc,
        whenReady: async () => ({ revision: 0, ready: true }),
        setQuality,
    });
    Object.defineProperty(p.canvas, 'renderRevision', { get: () => 0 });
    p.deck.html = '<div class="deck"></div>';
    p.deck.deckIr = coffeeDeckIr;
    p.deck.featurePolicy = policy;
    p.lastCtx = { plugin: { t: en } };
    return { p, setQuality, iframeDoc };
}

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe('PresentationModeHandler render checks', () => {
    beforeEach(() => { vi.mocked(checkDeckLayout).mockReset(); });

    it('OFF (all members off): only the structure score, no layout status, no measurement', async () => {
        const { p, iframeDoc } = harness(POLICY_ALL_OFF);
        p.runQualityCheck(0);
        await flush();
        expect(checkDeckLayout).not.toHaveBeenCalled();
        // Byte-identical to the pre-framework result: exactly the structure score object.
        const { extractSlideInfo, runStructureChecks } = await import('../src/services/chat/presentationTypes');
        expect(p.deck.qualityResult).toEqual(computeQualityScore(runStructureChecks(extractSlideInfo(iframeDoc)), 0));
        expect(Object.keys(p.deck.qualityResult ?? {}).sort()).toEqual(['auditScore', 'findings', 'structureScore', 'totalScore']);
    });

    it('ON: every slide is measured through the off-screen host, and slide 3 (hidden) is reported', async () => {
        vi.mocked(checkDeckLayout).mockResolvedValue(ok({ outcome: 'complete', findings: [titleOnSlide3], slideCount: 3 }));
        const { p, setQuality, iframeDoc } = harness({ ...POLICY_ALL_OFF, renderChecks: true });
        p.runQualityCheck(0);
        await flush();
        expect(checkDeckLayout).toHaveBeenCalledTimes(1);
        expect(vi.mocked(checkDeckLayout).mock.calls[0][0]).toMatchObject({ sourceDoc: iframeDoc, hostDoc: document, revealClass: 'pres-nav-hidden' });
        const q = p.deck.qualityResult;
        expect(q?.findings.some((f) => f.slideIndex === 2 && f.issue === titleOnSlide3.issue)).toBe(true);
        expect(q?.layoutStatus).toBe('Layout checked on all 3 slides. Problems found: 1.');
        expect(setQuality).toHaveBeenLastCalledWith(q);
    });

    it('ON, clean deck: says the slides were checked (status set, no findings added)', async () => {
        vi.mocked(checkDeckLayout).mockResolvedValue(ok({ outcome: 'complete', findings: [], slideCount: 3 }));
        const { p } = harness({ ...POLICY_ALL_OFF, renderChecks: true });
        p.runQualityCheck(0);
        const before = p.deck.qualityResult?.findings.length;
        await flush();
        expect(p.deck.qualityResult?.findings.length).toBe(before);
        expect(p.deck.qualityResult?.layoutStatus).toBe('Layout checked on all 3 slides. No problems found.');
    });

    it('ON, measurement failed: says the checks did not run', async () => {
        vi.mocked(checkDeckLayout).mockResolvedValue(err('layout-timeout'));
        const { p } = harness({ ...POLICY_ALL_OFF, renderChecks: true });
        p.runQualityCheck(0);
        await flush();
        expect(p.deck.qualityResult?.layoutStatus).toBe(u.layoutChecksTimeout);
        expect(p.deck.qualityResult?.findings.some((f) => f.issue === u.layoutNotMeasuredIssue)).toBe(true);
    });

    it('slide checks shown but layout checks off: says so, measures nothing', async () => {
        const { p } = harness({ ...POLICY_ALL_OFF, slideChecks: 'shown' });
        p.runQualityCheck(0);
        await flush();
        expect(checkDeckLayout).not.toHaveBeenCalled();
        expect(p.deck.qualityResult?.layoutStatus).toBe(u.layoutChecksOff);
    });
});
