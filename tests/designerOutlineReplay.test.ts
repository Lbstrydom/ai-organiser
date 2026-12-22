/**
 * Replay of the recorded outline-first runs (persona run of 2026-12-22, three outlines) through the
 * designer pass. The run's log recorded which slides were accepted and why the others were refused
 * (unknown-slot, missing-delta, off-menu), not the answers themselves, so each refused answer is
 * rebuilt here in the shape that gives the recorded refusal on the code of that day.
 *
 * The stand-in designer does what the prompt asks of the real one: it reads each slide's menu from
 * the request and takes its preferred entry only when that slide's menu offers it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { ok } from '../src/core/result';
import { markdownToStoryboard } from '../src/services/presentationIr/dotDashParser';
import { resolvePolicy } from '../src/services/presentationIr/featurePolicy';
import type { ConsultantStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import { CallBudget, planSlides, runDesignerPass } from '../src/services/presentationIr/designerPass';
import type { DesignerLlm } from '../src/services/presentationIr/designerPass';
import { slideItems } from '../src/services/presentationIr/designerItems';

const on = resolvePolicy({ framework: true, overrides: { timeline: true, tree: true } }, { planMode: 'storyline' }).policy;
const onDefaults = resolvePolicy({ framework: true }, { planMode: 'storyline' }).policy;

function outline(name: string, edit: (md: string) => string = (m) => m): ConsultantStoryboard {
    const r = markdownToStoryboard(edit(readFileSync(`tests/fixtures/designerReplay/outline-${name}.md`, 'utf8').replace(/\r\n/g, '\n')), { items: true });
    if (!r.ok) throw new Error(r.error);
    return r.value.storyboard;
}

interface Choice { readonly entryId: string; readonly outcome: 'visual' | 'pattern'; readonly slots?: Record<string, unknown> }
/** Per slide, what the designer would like, best first. */
type Wishes = Readonly<Record<string, readonly Choice[]>>;

const refs = (sb: ConsultantStoryboard, id: string, roles: readonly string[]) =>
    slideItems(sb.slides.find((s) => s.id === id)!).filter((i) => i.role && roles.includes(i.role)).map((i) => ({ itemRef: i.itemId }));

function designer(wishes: Wishes): DesignerLlm {
    return async (_prefix, body) => {
        const answers = [...body.matchAll(/<slide id="([^"]+)"[\s\S]*?<menu>([\s\S]*?)<\/menu>/g)].map(([, slideId, menu]) => {
            const offered = new Set([...menu.matchAll(/^ {2}- (\S+) \[/gm)].map((m) => m[1]));
            const pick = wishes[slideId]?.find((w) => offered.has(w.entryId));
            return pick ? { slideId, ...pick } : { slideId, outcome: 'keep' };
        });
        return ok(JSON.stringify({ answers }));
    };
}

/** The recorded choices: accepted ones as they were, refused ones in the shape the log's reason names. */
function recorded(n: 1 | 2 | 3, sb: ConsultantStoryboard): Wishes {
    const figures = (id: string): Choice[] => [
        { entryId: 'kpi-row', outcome: 'pattern', slots: { tiles: refs(sb, id, ['figure']) } },
        { entryId: 'stat-grid', outcome: 'visual' },
    ];
    const tradeOff = (id: string): Choice[] => [{ entryId: 'pros-cons', outcome: 'pattern', slots: { pros: refs(sb, id, ['pro']), cons: refs(sb, id, ['con']) } }];
    const milestones = (id: string): Choice[] => [{ entryId: 'roadmap', outcome: 'pattern', slots: { milestones: refs(sb, id, ['milestone']) } }];
    switch (n) {
        case 1: return { s3: figures('s3'), s6: tradeOff('s6'), s8: milestones('s8') };
        case 2: return {
            s2: figures('s2'), s3: [{ entryId: 'stat-grid', outcome: 'visual' }], s4: [{ entryId: 'comparison-columns', outcome: 'pattern', slots: {} }],
            s5: [{ entryId: 'next-steps', outcome: 'pattern', slots: { steps: refs(sb, 's5', ['action']) } }], s6: tradeOff('s6'), s7: figures('s7'),
            s8: [{ entryId: 'roadmap', outcome: 'pattern', slots: {} }],
        };
        case 3: return {
            s3: [{ entryId: 'stat-grid', outcome: 'visual' }],
            s6: [{ entryId: 'options-recommendation', outcome: 'pattern', slots: { recommended: refs(sb, 's6', ['option']).slice(1, 2) } }],
            s7: tradeOff('s7'),
            // Its only entry was process-flow, a visual: called a pattern, it was "off-menu".
            s8: [{ entryId: 'process-flow', outcome: 'pattern', slots: {} }],
        };
    }
}

const TEXT_KINDS = new Set(['paragraph', 'bullets', 'heading', 'subhead', 'caption']);

async function replay(n: 1 | 2 | 3) {
    const sb = outline(String(n));
    const r = await runDesignerPass(sb, [], on, { llm: designer(recorded(n, sb)), budget: new CallBudget(2) });
    if (!r.ok) throw new Error(r.error);
    const body = r.value.deck.slides.filter((s) => s.type === 'content');
    return {
        slides: sb.slides.length,
        accepted: r.value.outcome.accepted.map((a) => `${a.slideId}=${a.choice}`),
        refused: r.value.outcome.refused.map((x) => `${x.slideId}!${x.reason}`),
        exhibits: body.filter((s) => s.blocks.some((b) => !TEXT_KINDS.has(b.kind))).length,
    };
}

describe('the recorded outlines, replayed', () => {
    it('no slide is refused for a slot, a change or a name the menu did not explain', async () => {
        const runs = [await replay(1), await replay(2), await replay(3)];
        expect(runs.flatMap((r) => r.refused)).toEqual([]);
    });

    it('the share of designed slides and of slides with an exhibit', async () => {
        const runs = [await replay(1), await replay(2), await replay(3)];
        const total = (f: (r: typeof runs[number]) => number): number => runs.reduce((sum, r) => sum + f(r), 0);
        // On the code of the recorded run: 6 of 24 designed, 14 of 24 with an exhibit.
        expect({ slides: total((r) => r.slides), designed: total((r) => r.accepted.length), exhibits: total((r) => r.exhibits) })
            .toEqual({ slides: 24, designed: 13, exhibits: 16 });
    });
});

describe('the plan slide that came out as text (template run, 2026-12-22)', () => {
    const PROSE = '- The programme moves in clear stages: a survey, the pilot berth, a renewed crane contract, full rollout, then a board review. Most milestones are already delivered or contracted, which limits execution risk.';
    // The same plan written the way the outline contract asks for it.
    const TYPED = ['- Milestone: March 2026 — Pilot berth opened [done]', '- Milestone: January 2027 — Full rollout [planned]', '- Milestone: June 2027 — Board review [planned]'].join('\n');
    const typed = (): ConsultantStoryboard => outline('harbour-prose', (m) => { expect(m).toContain(PROSE); return m.replace(PROSE, TYPED); });
    const plan: Wishes = { s4: [{ entryId: 'roadmap', outcome: 'pattern', slots: { milestones: [{ itemRef: 's4.p1' }] } }] };

    it('as milestones it is a timeline, whatever the designer wrote in slots', async () => {
        const r = await runDesignerPass(typed(), [], on, { llm: designer(plan), budget: new CallBudget(2) });
        expect(r.ok && r.value.outcome.refused).toEqual([]);
        expect(r.ok && r.value.deck.slides.find((s) => s.id === 's4')!.blocks.map((b) => b.kind)).toEqual(['timeline']);
    });

    it('with timelines off (the framework default) it is a dated sequence with statuses, not a list', async () => {
        const r = await runDesignerPass(typed(), [], onDefaults, { llm: designer(plan), budget: new CallBudget(2) });
        expect(r.ok && r.value.deck.slides.find((s) => s.id === 's4')!.blocks).toEqual([{ kind: 'process-flow', steps: [
            { title: 'March 2026', sub: 'Pilot berth opened · Done' }, { title: 'January 2027', sub: 'Full rollout · Planned' }, { title: 'June 2027', sub: 'Board review · Planned' },
        ] }]);
    });

    it('as prose there is nothing to draw: code invents no milestones', () => {
        const p = planSlides(outline('harbour-prose'), on).find((x) => x.slide.id === 's4')!;
        expect(p.menu).toEqual([]);
    });
});
