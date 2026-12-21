import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ok, err } from '../src/core/result';
import type { LLMFacadeContext } from '../src/services/llmFacade';
import type { ConsultantStoryboard, EvidenceSpan } from '../src/services/presentationIr/consultantStoryboard';
import { storyboardToMarkdown } from '../src/services/presentationIr/dotDashSerializer';

// Mock the LLM-calling generators; keep the real deterministic translate/audit/ground.
vi.mock('../src/services/presentationIr/storyboardService', async (importActual) => {
    const actual = await importActual<typeof import('../src/services/presentationIr/storyboardService')>();
    return { ...actual, generateStoryboard: vi.fn(), generateRevisedStoryboard: vi.fn() };
});
import { generateStoryboard, generateRevisedStoryboard } from '../src/services/presentationIr/storyboardService';
import { runStoryboardStage, buildDeckFromStoryline, buildDeckFromStoryboard, reviseStoryboard, looksLikeBuildCommand } from '../src/services/chat/consultantStoryboardPipeline';
import { sb } from './helpers/storyboardFixtures';

const catalog: EvidenceSpan[] = [{ id: 'e1', source_ref: 'q3.md', text: 'EMEA was 60% and APAC 30% of growth in Q3.' }];
const storyboard = sb({
    schemaVersion: 1,
    thesis: 'Growth was regionally concentrated',
    slides: [{
        id: 's1', role: 'insight', action_title: 'EMEA drove 60% of Q3 growth',
        core_message: 'EMEA led every region', evidence_span_ids: ['e1'],
        suggested_visual: 'bar',
        visual_data: { type: 'bar', unit: '%', items: [{ label: 'EMEA', value: 60, evidence_span_id: 'e1' }, { label: 'APAC', value: 30, evidence_span_id: 'e1' }] },
    }],
});
const ctx = {} as unknown as LLMFacadeContext;

describe('runStoryboardStage', () => {
    beforeEach(() => vi.mocked(generateStoryboard).mockReset());

    it('generates → grounds → audits → renders the storyline markdown', async () => {
        vi.mocked(generateStoryboard).mockResolvedValue(ok(storyboard));
        const r = await runStoryboardStage(ctx, 'Summarise Q3', catalog, {});
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.storyboard).toEqual(storyboard);
            expect(r.value.storylineMarkdown).toContain('## EMEA drove 60% of Q3 growth');
            expect(r.value.grounding.danglingSpanIds).toHaveLength(0);
        }
    });

    it('threads the injected judge into the audit', async () => {
        vi.mocked(generateStoryboard).mockResolvedValue(ok(storyboard));
        const judge = vi.fn().mockResolvedValue({ findings: [{ dimension: 'mece', severity: 'major', message: 'overlap' }] });
        const r = await runStoryboardStage(ctx, 'Summarise Q3', catalog, { judge });
        expect(judge).toHaveBeenCalledOnce();
        if (r.ok) expect(r.value.audit.findings.some((f) => f.dimension === 'mece')).toBe(true);
    });

    it('propagates a generation failure as err', async () => {
        vi.mocked(generateStoryboard).mockResolvedValue(err('LLM offline'));
        const r = await runStoryboardStage(ctx, 'x', catalog);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toBe('LLM offline');
    });
});

describe('buildDeckFromStoryboard (auto-build path)', () => {
    it('translates a storyboard straight to a valid SlideDeckIr', () => {
        const r = buildDeckFromStoryboard(storyboard);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value.slides[0].type).toBe('title');
    });
    it('re-validates the storyboard at the boundary (audit H5) — rejects a malformed one', () => {
        // A restored/persisted storyboard could be malformed; don't trust the TS type.
        const bad = { thesis: 'x', slides: [{ id: 's1', role: 'not-a-role', action_title: 't' }] } as unknown as Parameters<typeof buildDeckFromStoryboard>[0];
        const r = buildDeckFromStoryboard(bad);
        expect(r.ok).toBe(false);
    });
});

describe('buildDeckFromStoryline (review path)', () => {
    it('parses the edited storyline → re-grounds → re-audits → translates', () => {
        const md = storyboardToMarkdown(storyboard, {});
        const r = buildDeckFromStoryline(md, catalog);
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value.deck.slides.some((s) => s.title === 'EMEA drove 60% of Q3 growth')).toBe(true);
            expect(r.value.comments).toHaveLength(0);
            expect(r.value.grounding.danglingSpanIds).toHaveLength(0);
        }
    });

    it('surfaces a parse error from a corrupt storyline', () => {
        const r = buildDeckFromStoryline('garbage with no thesis', catalog);
        expect(r.ok).toBe(false);
    });

    it('carries user comments through for targeted revision', () => {
        let md = storyboardToMarkdown(storyboard);
        md = md.replace('- EMEA led every region', '- EMEA led every region\n<!-- comment: add YoY -->');
        const r = buildDeckFromStoryline(md, catalog);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value.comments[0]).toEqual({ slideId: 's1', comment: 'add YoY' });
    });
});

describe('looksLikeBuildCommand', () => {
    it('builds only on an exact build word (the button is the usual way)', () => {
        for (const m of ['build', 'Build.', 'create deck', 'Create slides', 'build slides', '  build   deck! ']) {
            expect(looksLikeBuildCommand(m)).toBe(true);
        }
    });
    it('treats approvals as a revision, never a build', () => {
        for (const m of ['yes', 'ok', 'OK', 'okay', 'done', 'looks good', 'go ahead', 'perfect', 'approve', 'ship it', 'build it']) {
            expect(looksLikeBuildCommand(m)).toBe(false);
        }
    });
    it('treats a build phrase with a change after it as a revision', () => {
        for (const m of ['create slides but drop slide 4', 'Build slides from this storyline', 'create deck with a 2x2 on slide 3', 'build the slides', 'generate the presentation please']) {
            expect(looksLikeBuildCommand(m)).toBe(false);
        }
    });
    it('treats change requests as NOT build (→ revise)', () => {
        for (const m of ['make slide 2 a 2x2', 'sharpen the thesis', 'add a slide on risks', 'build a stronger argument for EMEA', 'tighten slide 3', 'create a 2x2 deck of the options']) {
            expect(looksLikeBuildCommand(m)).toBe(false);
        }
    });
});

describe('reviseStoryboard', () => {
    beforeEach(() => vi.mocked(generateRevisedStoryboard).mockReset());

    it('revises → re-grounds → re-audits → re-renders the storyline markdown', async () => {
        const revised = sb({
            schemaVersion: 1, thesis: 'Growth was regionally concentrated',
            slides: [{
                id: 's1', role: 'insight', action_title: 'EMEA drove 60% of Q3 growth — double down',
                core_message: 'EMEA led every region', evidence_span_ids: ['e1'], suggested_visual: 'bar',
                visual_data: { type: 'bar', unit: '%', items: [{ label: 'EMEA', value: 60, evidence_span_id: 'e1' }, { label: 'APAC', value: 30, evidence_span_id: 'e1' }] },
            }],
        });
        vi.mocked(generateRevisedStoryboard).mockResolvedValue(ok(revised));
        const r = await reviseStoryboard(ctx, storyboard, 'sharpen the title', [], catalog, {});
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(generateRevisedStoryboard).toHaveBeenCalledOnce();
            expect(r.value.storylineMarkdown).toContain('double down');
            expect(r.value.grounding.danglingSpanIds).toHaveLength(0);
        }
    });

    it('propagates a revision failure as err', async () => {
        vi.mocked(generateRevisedStoryboard).mockResolvedValue(err('LLM offline'));
        const r = await reviseStoryboard(ctx, storyboard, 'change it', [], catalog);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toBe('LLM offline');
    });
});
