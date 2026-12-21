import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { LLMFacadeContext } from '../src/services/llmFacade';
import type { EvidenceSpan } from '../src/services/presentationIr/consultantStoryboard';

vi.mock('../src/services/llmFacade', () => ({ summarizeText: vi.fn() }));
import { summarizeText } from '../src/services/llmFacade';
import { buildStoryboardJudge } from '../src/services/chat/consultantCriticService';
import { reviewerFindingToFinding, verifyingPredicateFor, isVerifiable, arbitrate } from '../src/services/presentationIr/findings';
import type { Finding } from '../src/services/presentationIr/findings';
import { sb } from './helpers/storyboardFixtures';

const ctx = {} as unknown as LLMFacadeContext;
const catalog: EvidenceSpan[] = [{ id: 'e1', source_ref: 'q3.md', text: 'EMEA was 60% of growth in Q3.' }];
const storyboard = sb({
    schemaVersion: 1, thesis: 'Growth was strong',
    slides: [
        { id: 's1', role: 'insight', action_title: 'EMEA hit 99% adoption', core_message: 'm', evidence_span_ids: ['e1'], suggested_visual: 'none', visual_data: { type: 'none' } },
        { id: 's2', role: 'recommendation', action_title: 'Double down on EMEA', core_message: 'm', evidence_span_ids: [], suggested_visual: 'none', visual_data: { type: 'none' } },
    ],
});
const promptOf = async (options?: Parameters<typeof buildStoryboardJudge>[2]): Promise<string> => {
    vi.mocked(summarizeText).mockResolvedValue({ success: true, content: '[]' } as never);
    await buildStoryboardJudge(ctx, catalog, options)(storyboard);
    return vi.mocked(summarizeText).mock.calls[0][1] as string;
};

describe('critic prompt, checklist off (pinned bytes)', () => {
    beforeEach(() => vi.mocked(summarizeText).mockReset());
    it('is today\'s prompt', async () => {
        expect(await promptOf()).toMatchInlineSnapshot(`
          "You are an INDEPENDENT review consultant pressure-testing a colleague's deck storyline before it ships. Be skeptical and specific.

          <thesis>Growth was strong</thesis>

          <slides>
          1. [insight] id=s1 — EMEA hit 99% adoption
          2. [recommendation] id=s2 — Double down on EMEA
          </slides>

          <numeric_claims_to_verify>
          N1 (slide s1): claim="EMEA hit 99% adoption" | cited_sources=["EMEA was 60% of growth in Q3."]
          </numeric_claims_to_verify>

          <task>
          1. GROUNDING: for each numeric claim, decide whether the cited_sources ACTUALLY support that exact number. If a claim is NOT supported by its cited sources, flag it (dimension "grounding", severity "blocker", slideId = the claim's slide).
          2. MECE: do the slides overlap or leave gaps in the argument? Flag overlaps/gaps (dimension "mece", severity "major", slideId null).
          3. LADDERING: does every slide ladder up to the thesis (pyramid principle)? Flag any slide that doesn't follow (dimension "laddering", severity "major", slideId = the slide).
          </task>

          <output_format>
          Return ONLY a JSON array (no prose, no markdown fences):
          [{"slideId":"<slide id or null>","dimension":"grounding|mece|laddering","severity":"blocker|major|minor","message":"<specific, actionable>"}]
          Return [] when the storyline is sound.
          </output_format>"
        `);
    });
});

describe('critic prompt, checklist on', () => {
    beforeEach(() => vi.mocked(summarizeText).mockReset());

    it('adds the five closed kinds with their anchors and keeps today\'s three tasks', async () => {
        const off = await promptOf();
        vi.mocked(summarizeText).mockReset();
        const on = await promptOf({ criticChecklist: true });
        for (const kind of ['missing-what-has-to-be-true', 'title-overclaims-evidence', 'alternative-missing', 'figure-conflict', 'ranking-contradicts-values']) {
            expect(on).toContain(`dimension "${kind}"`);
            expect(off).not.toContain(kind);
        }
        expect(on).toContain('otherSlideId = the second slide');
        expect(on).toContain('"dimension":"grounding|mece|laddering|missing-what-has-to-be-true|');
        expect(on).toContain('3. LADDERING');
        expect(on).not.toBe(off);
    });

    it('false is byte-identical to absent', async () => {
        const absent = await promptOf();
        vi.mocked(summarizeText).mockReset();
        expect(await promptOf({ criticChecklist: false })).toBe(absent);
    });
});

describe('critic answers: closed kinds', () => {
    beforeEach(() => vi.mocked(summarizeText).mockReset());
    const answer = (items: unknown[], options?: Parameters<typeof buildStoryboardJudge>[2]) => {
        vi.mocked(summarizeText).mockResolvedValue({ success: true, content: JSON.stringify(items) } as never);
        return buildStoryboardJudge(ctx, catalog, options)(storyboard);
    };

    it('keeps a closed kind with its anchor when the checklist is on', async () => {
        const v = await answer([
            { slideId: 's1', dimension: 'title-overclaims-evidence', severity: 'major', message: '"99% adoption" is wider than the source' },
            { slideId: 's1', otherSlideId: 's2', dimension: 'figure-conflict', severity: 'major', message: 'adoption rate differs' },
            { slideId: null, dimension: 'missing-what-has-to-be-true', severity: 'major', message: 'No slide shows EMEA can absorb the spend' },
        ], { criticChecklist: true });
        expect(v.findings.map((f) => f.dimension)).toEqual(['title-overclaims-evidence', 'figure-conflict', 'missing-what-has-to-be-true']);
        expect(v.findings[1].relatedSlideIds).toEqual(['s2']);
    });

    it('drops answers outside the closed kinds', async () => {
        const v = await answer([{ slideId: 's1', dimension: 'vibes-are-off', severity: 'major', message: 'x' }], { criticChecklist: true });
        expect(v.findings).toEqual([]);
    });

    it('drops a kind without its anchor (no slide; a figure conflict naming one slide)', async () => {
        const v = await answer([
            { slideId: null, dimension: 'alternative-missing', severity: 'major', message: 'x' },
            { slideId: 's1', dimension: 'figure-conflict', severity: 'major', message: 'x' },
            { slideId: 's1', otherSlideId: 's1', dimension: 'figure-conflict', severity: 'major', message: 'x' },
        ], { criticChecklist: true });
        expect(v.findings).toEqual([]);
    });

    it('drops the argument-fault kinds when the checklist is off', async () => {
        const v = await answer([
            { slideId: 's1', dimension: 'alternative-missing', severity: 'major', message: 'x' },
            { slideId: 's1', dimension: 'laddering', severity: 'major', message: 'kept: today\'s kind' },
        ]);
        expect(v.findings.map((f) => f.dimension)).toEqual(['laddering']);
    });
});

describe('reviewerFindingToFinding', () => {
    it('maps a closed kind to the one Finding record', () => {
        const f = reviewerFindingToFinding({ slideId: 's1', dimension: 'figure-conflict', severity: 'major', message: 'rate differs', relatedSlideIds: ['s2'] }, 3);
        expect(f).toMatchObject({
            id: 'reviewer:figure-conflict:s1:3', source: 'reviewer', family: 'reviewer', ruleId: 'figure-conflict', status: 'enforced',
            subject: { slideId: 's1', relatedSlideIds: ['s2'] }, severity: 'major', evidence: { kind: 'opinion', detail: 'rate differs' },
        });
        expect(verifyingPredicateFor(f?.ruleId ?? '')).toBe('X-VALUE');
        expect(isVerifiable(f as Finding)).toBe(true);
    });

    it('ranking-contradicts-values is decided by X-RANK and names the title', () => {
        const f = reviewerFindingToFinding({ slideId: 's2', dimension: 'ranking-contradicts-values', severity: 'minor', message: 'x' });
        expect(f?.subject).toEqual({ slideId: 's2', path: 'title' });
        expect(verifyingPredicateFor('ranking-contradicts-values')).toBe('X-RANK');
        const dropped = arbitrate([f as Finding], [{ predicate: 'X-RANK', subject: { slideId: 's2', path: 'title' } }]);
        expect(dropped.dropped).toHaveLength(1);
    });

    it('kinds with no code predicate are never verifiable, so never auto-repaired', () => {
        const f = reviewerFindingToFinding({ slideId: 's1', dimension: 'title-overclaims-evidence', severity: 'major', message: 'x' });
        expect(isVerifiable(f as Finding)).toBe(false);
    });

    it('returns null for today\'s dimensions and a bad finding never throws', () => {
        expect(reviewerFindingToFinding({ slideId: 's1', dimension: 'mece', severity: 'major', message: 'x' })).toBeNull();
        expect(reviewerFindingToFinding({ dimension: 'alternative-missing', severity: 'minor', message: 'y' })?.subject).toEqual({});
    });
});

describe('checklist payload (audit B-r2 H4)', () => {
    it('shows the critic each slide message and exhibit only with the checklist on', async () => {
        vi.mocked(summarizeText).mockReset();
        const on = await promptOf({ criticChecklist: true });
        vi.mocked(summarizeText).mockReset();
        const off = await promptOf();
        expect(on).toContain('message: ');
        expect(on).toContain('exhibit: ');
        expect(off).not.toContain('exhibit: ');
    });
});
