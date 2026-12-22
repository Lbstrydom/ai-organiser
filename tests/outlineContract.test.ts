import { describe, it, expect, vi } from 'vitest';
import { readOutlineLine, outlineFromMarkdown, outlineItems, normaliseOutline, outlineToMarkdownLines } from '../src/services/presentationIr/outlineItems';
import { outlineBlocks } from '../src/services/presentationIr/outlineBlocks';
import { validateStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import type { ConsultantStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import { storyboardToMarkdown } from '../src/services/presentationIr/dotDashSerializer';
import { markdownToStoryboard } from '../src/services/presentationIr/dotDashParser';
import { buildStoryboardPrompt, buildStoryboardRevisionPrompt } from '../src/services/presentationIr/storyboardPrompts';
import { translateStoryboardToIr } from '../src/services/presentationIr/storyboardService';
import { resolvePolicy } from '../src/services/presentationIr/featurePolicy';
import { CallBudget, planSlides, runDesignerPass, splitSlide } from '../src/services/presentationIr/designerPass';
import type { DesignerLlm } from '../src/services/presentationIr/designerPass';
import { ok, err } from '../src/core/result';
import { slideItems } from '../src/services/presentationIr/designerItems';
import { auditStoryboard } from '../src/services/chat/consultantAuditService';
import { registerInternalText, findInternalText } from '../src/services/presentationIr/displayText';

const on = resolvePolicy({ framework: true, overrides: { timeline: true, tree: true } }, { planMode: 'storyline' }).policy;

function sb(slides: unknown[]): ConsultantStoryboard {
    const v = validateStoryboard({ schemaVersion: 1, thesis: 'Brightwell should open the northern depot', slides });
    if (!v.ok) throw new Error(v.error);
    return v.value;
}
const slide = (id: string, title: string, points: unknown[], extra: Record<string, unknown> = {}) => ({
    id, role: 'recommendation', action_title: title, evidence_span_ids: [], suggested_visual: 'none', visual_data: { type: 'none' }, points, ...extra,
});

describe('one line, one item: the grammar', () => {
    it('reads each kind, its fields and its status', () => {
        expect(readOutlineLine('Figure: 70% — of depots run over capacity')).toEqual({ kind: 'figure', value: '70%', text: 'of depots run over capacity' });
        expect(readOutlineLine('Step: Map the depots — two weeks')).toEqual({ kind: 'step', text: 'Map the depots', detail: 'two weeks' });
        expect(readOutlineLine('Milestone: Mar 2027 — Pilot the northern depot [planned]')).toEqual({ kind: 'milestone', when: 'Mar 2027', text: 'Pilot the northern depot', status: 'planned' });
        expect(readOutlineLine('Owner: Ines Marlowe — Sign the lease')).toEqual({ kind: 'action', owner: 'Ines Marlowe', text: 'Sign the lease' });
        expect(readOutlineLine('Action: Brief the board')).toEqual({ kind: 'action', text: 'Brief the board' });
        expect(readOutlineLine('Risk: Lease delay — start talks now')).toEqual({ kind: 'risk', text: 'Lease delay', detail: 'start talks now' });
        expect(readOutlineLine('Option: Lease — lowest upfront cost')).toEqual({ kind: 'option', text: 'Lease', detail: 'lowest upfront cost' });
    });
    it('is tolerant: case, bold prefixes and the common separators', () => {
        expect(readOutlineLine('**Figure:** 42 units - North sales').kind).toBe('figure');
        expect(readOutlineLine('figure: $1.2bn -- revenue').value).toBe('$1.2bn');
        expect(readOutlineLine('Milestone: Phase 1 – Map the depots').when).toBe('Phase 1');
    });
    it('a line that does not fit its kind is a plain point, its words kept as written', () => {
        expect(readOutlineLine('Figure: most depots — over capacity')).toEqual({ kind: 'point', text: 'Figure: most depots — over capacity' });
        expect(readOutlineLine('Milestone: soon')).toEqual({ kind: 'point', text: 'Milestone: soon' });
        expect(readOutlineLine('Note: this is plain')).toEqual({ kind: 'point', text: 'Note: this is plain' });
        expect(readOutlineLine('Costs fell - margins rose')).toEqual({ kind: 'point', text: 'Costs fell - margins rose' });
    });
});

describe('nesting and wrapped lines in the note', () => {
    it('reads tabs and spaces alike, joins a wrapped line, ignores comments', () => {
        const tabs = outlineFromMarkdown('- Why is cost rising?\n\t- Rent\n\t\t- New lease terms\n\t- Labour\n<!-- comment: check this -->\n- Last');
        const spaces = outlineFromMarkdown('- Why is cost rising?\n  - Rent\n    - New lease terms\n  - Labour\n- Last');
        expect(tabs).toEqual(spaces);
        expect(tabs[0].children?.[0].children?.[0].text).toBe('New lease terms');
        expect(outlineFromMarkdown('- First part\n  of a wrapped line\n- Next')).toEqual([{ text: 'First part of a wrapped line' }, { text: 'Next' }]);
    });
    it('item ids come from lines, in reading order', () => {
        const items = outlineItems('s1', [{ text: 'Root', children: [{ text: 'A' }, { text: 'B' }] }, { text: 'Tail' }]);
        expect(items.map((i) => [i.id, i.depth, i.parentId])).toEqual([['s1.p1', 0, undefined], ['s1.p2', 1, 's1.p1'], ['s1.p3', 1, 's1.p1'], ['s1.p4', 0, undefined]]);
    });
    it('degrades, never rejects: too deep kept one level up, too many dropped, bullets and newlines cleaned', () => {
        const deep = normaliseOutline([{ text: 'L1', children: [{ text: 'L2', children: [{ text: 'L3', children: [{ text: 'L4' }] }] }] }]);
        expect(outlineToMarkdownLines(deep.lines)).toEqual(['- L1', '\t- L2', '\t\t- L3', '\t\t- L4']);
        expect(normaliseOutline(Array.from({ length: 25 }, (_, i) => ({ text: `x${i}` }))).lines).toHaveLength(20);
        expect(normaliseOutline(['- a\nb', { text: '<!-- x -->' }]).lines).toEqual([{ text: 'a b' }, { text: '< !-- x -- >' }]);
    });
});

describe('the outline note round-trips', () => {
    const board = sb([
        slide('s1', 'A four-step rollout gets Brightwell live by spring', [{ text: 'The plan needs no new hires.' }, { text: 'Step: Map the depots — two weeks' }, { text: 'Step: Rank by cost' }, { text: 'Step: Pilot two depots' }]),
        slide('s2', 'Depot cost rises for three reasons', [{ text: 'Why is depot cost rising?', children: [{ text: 'Rent', children: [{ text: 'New lease terms' }] }, { text: 'Labour' }] }]),
    ]);
    it('serialize -> parse -> serialize is byte-stable', () => {
        const md = storyboardToMarkdown(board);
        expect(md).toContain('\n- Step: Map the depots — two weeks\n');
        expect(md).toContain('\n\t\t- New lease terms\n');
        const back = markdownToStoryboard(md, { items: true });
        expect(back.ok).toBe(true);
        if (!back.ok) return;
        expect(storyboardToMarkdown(back.value.storyboard)).toBe(md);
        expect(back.value.storyboard.slides[0].points).toEqual(board.slides[0].points);
    });
    it('a hand edit survives: a changed line, a new child, a removed line', () => {
        const md = storyboardToMarkdown(board)
            .replace('- Step: Rank by cost', '- Step: Rank the depots by cost — one week')
            .replace('\t- Labour\n', '\t- Labour\n\t\t- Overtime\n')
            .replace('- Step: Pilot two depots\n', '');
        const back = markdownToStoryboard(md, { items: true });
        expect(back.ok).toBe(true);
        if (!back.ok) return;
        expect(storyboardToMarkdown(back.value.storyboard)).toBe(md);
        const items = outlineItems('s1', back.value.storyboard.slides[0].points);
        expect(items.map((i) => i.kind)).toEqual(['point', 'step', 'step']);
        expect(items[2]).toMatchObject({ text: 'Rank the depots by cost', detail: 'one week' });
    });
    it('off: the same note reads as one message per slide, exactly as before', () => {
        const back = markdownToStoryboard(storyboardToMarkdown(board));
        expect(back.ok).toBe(true);
        if (!back.ok) return;
        expect(back.value.storyboard.slides[0].points).toBeUndefined();
        expect(back.value.storyboard.slides[0].core_message).toBe('The plan needs no new hires. Step: Map the depots — two weeks Step: Rank by cost Step: Pilot two depots');
    });
});

describe('storyboard schema', () => {
    it('derives the message from the items, so the two cannot disagree, even when the model omits it', () => {
        const s = sb([slide('s1', 'Title', [{ text: 'Figure: 70% — over capacity' }, { text: 'Owner: Ines Marlowe — Sign the lease' }])]).slides[0];
        expect(s.core_message).toBe('70% — over capacity\nSign the lease — Ines Marlowe');
        const s2 = sb([slide('s1', 'Title', [{ text: 'A point' }], { core_message: 'something else' })]).slides[0];
        expect(s2.core_message).toBe('A point');
    });
    it('a slide without points is exactly as before (no points key)', () => {
        const s = sb([{ id: 's1', role: 'insight', action_title: 'T', core_message: 'M.', evidence_span_ids: [], suggested_visual: 'none', visual_data: { type: 'none' } }]).slides[0];
        expect('points' in s).toBe(false);
    });
});

describe('the storyboard prompt asks for items only under the contract', () => {
    it('off: no items wording; on: items rules and the points example', () => {
        const off = buildStoryboardPrompt('Brief', []);
        expect(off).toContain('core_message is a TIGHT 2–3 sentence');
        expect(off).not.toContain('SUPPORT AS ITEMS');
        const onP = buildStoryboardPrompt('Brief', [], { outlineItems: true });
        expect(onP).toContain('SUPPORT AS ITEMS');
        expect(onP).toContain('"points":[');
        expect(onP).not.toContain('core_message is a TIGHT');
        expect(buildStoryboardRevisionPrompt('{}', 'x', [], [], { outlineItems: true })).toContain('Keep "points" on every slide');
        expect(buildStoryboardRevisionPrompt('{}', 'x', [], [])).not.toContain('SUPPORT AS ITEMS');
    });
});

describe('plain layout of typed items (no silent paragraph)', () => {
    it('steps become a process with their own titles, figures cards, a leading point stays the line above', () => {
        const blocks = outlineBlocks(outlineItems('s', [{ text: 'Three steps get us live.' }, { text: 'Step: Map — two weeks' }, { text: 'Step: Rank' }]));
        expect(blocks).toEqual([{ kind: 'paragraph', text: 'Three steps get us live.' }, { kind: 'process-flow', steps: [{ title: 'Map', sub: 'two weeks' }, { title: 'Rank' }] }]);
        expect(outlineBlocks(outlineItems('s', [{ text: 'Figure: 70% — busy' }, { text: 'Figure: 12 — sites' }]))).toEqual([{ kind: 'stat-grid', cards: [{ value: '70%', label: 'busy' }, { value: '12', label: 'sites' }] }]);
    });
    it('the translator shows typed slides by kind, and a status as a fixed word', () => {
        const ir = translateStoryboardToIr(sb([slide('s1', 'Pilot then roll out', [{ text: 'Milestone: Mar 2027 — Pilot [planned]' }, { text: 'Milestone: Sep 2027 — Roll out' }])]));
        expect(ir.ok).toBe(true);
        if (!ir.ok) return;
        expect(ir.value.slides[1].blocks).toEqual([{ kind: 'process-flow', steps: [{ title: 'Mar 2027', sub: 'Pilot · Planned' }, { title: 'Sep 2027', sub: 'Roll out' }] }]);
    });
});

function llm(reply: object): DesignerLlm {
    const fn = vi.fn();
    fn.mockResolvedValueOnce(ok(JSON.stringify(reply)));
    fn.mockResolvedValue(err('no more'));
    return fn as unknown as DesignerLlm;
}
const menuOf = (s: ConsultantStoryboard) => planSlides(s, on)[0].menu.map((m) => m.id);

describe('the designer is offered patterns by the kind of the lines', () => {
    it('steps -> chevron; actions -> next steps; milestones -> roadmap; a breakdown -> issue tree; figures -> stat grid', () => {
        expect(menuOf(sb([slide('s1', 'T', [{ text: 'Step: Map' }, { text: 'Step: Rank' }, { text: 'Step: Pilot' }])]))).toContain('chevron-process');
        expect(menuOf(sb([slide('s1', 'T', [{ text: 'Owner: Ines Marlowe — Sign the lease' }, { text: 'Action: Brief the board' }])]))).toContain('next-steps');
        expect(menuOf(sb([slide('s1', 'T', [{ text: 'Milestone: Phase 1 — Map' }, { text: 'Milestone: Phase 2 — Pilot' }])]))).toContain('roadmap');
        expect(menuOf(sb([slide('s1', 'T', [{ text: 'Why is cost rising?', children: [{ text: 'Rent' }, { text: 'Labour' }] }])]))).toContain('issue-tree');
        expect(menuOf(sb([slide('s1', 'T', [{ text: 'Figure: 70% — busy' }, { text: 'Figure: 12 — sites' }])]))).toContain('stat-grid');
    });
    it('a caveat point is never made a next step: next steps take only the actions, the caveat stays above', async () => {
        const s = sb([slide('s1', 'Two actions open the depot', [{ text: 'This depends on board approval.' }, { text: 'Owner: Ines Marlowe — Sign the lease' }, { text: 'Owner: Odo Brandt — Hire the crew' }])]);
        const r = await runDesignerPass(s, [], on, { llm: llm({ answers: [{ slideId: 's1', outcome: 'pattern', entryId: 'next-steps', slots: { steps: [{ itemRef: 's1.p2' }, { itemRef: 's1.p3' }] } }] }), budget: new CallBudget(1) });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const blocks = r.value.deck.slides.find((x) => x.id === 's1')!.blocks as unknown as Array<Record<string, unknown>>;
        expect(blocks[0]).toEqual({ kind: 'paragraph', text: 'This depends on board approval.' });
        expect(blocks[1]).toMatchObject({ kind: 'pattern', pattern: 'next-steps', steps: [{ action: { text: 'Sign the lease' }, owner: { text: 'Ines Marlowe' } }, { action: { text: 'Hire the crew' }, owner: { text: 'Odo Brandt' } }] });
        expect(blocks).toHaveLength(2);
    });
    it('a roadmap from milestone lines is a timeline in the final deck, with the stated status', async () => {
        const s = sb([slide('s1', 'Brightwell opens in two phases', [{ text: 'Milestone: Phase 1 — Map the depots [done]' }, { text: 'Milestone: Phase 2 — Pilot the north [planned]' }])]);
        const r = await runDesignerPass(s, [], on, { llm: llm({ answers: [{ slideId: 's1', outcome: 'pattern', entryId: 'roadmap', slots: {} }] }), budget: new CallBudget(1) });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const b = r.value.deck.slides.find((x) => x.id === 's1')!.blocks[0] as unknown as { kind: string; milestones: Array<{ label: string; status?: string }> };
        expect(b.kind).toBe('timeline');
        expect(b.milestones.map((m) => [m.label, m.status])).toEqual([['Map the depots', 'done'], ['Pilot the north', 'planned']]);
    });
    it('a tree over twelve lines is not offered (never shrunk, never a list)', () => {
        const kids = Array.from({ length: 12 }, (_, i) => ({ text: `Driver ${i + 1}` }));
        expect(menuOf(sb([slide('s1', 'T', [{ text: 'Why?', children: kids }])]))).not.toContain('issue-tree');
    });
});

describe('an outline visual is never silently lost (outline check)', () => {
    const grounding = { blockers: [], danglingSpanIds: [], inferential: [] } as unknown as Parameters<typeof auditStoryboard>[1];
    it('a chart with unusable data says so; a stat grid with no Figure lines says so', () => {
        const s = sb([
            slide('s1', 'North leads sales', [{ text: 'North sells most.' }], { suggested_visual: 'bar', visual_data: { type: 'bar', items: [] } }),
            slide('s2', 'Three numbers matter', [{ text: 'Costs fell.' }], { suggested_visual: 'stat-grid', visual_data: { type: 'stat-grid' } }),
        ]);
        expect(s.slides[0].visual_dropped).toBe('bar');
        const msgs = auditStoryboard(s, grounding, { outlineItems: true }).findings.map((f) => `${f.slideId}: ${f.message}`);
        expect(msgs).toContain('s1: The bar chart had no usable data, so it was left out. Add its figures or choose another visual.');
        expect(msgs.some((m) => m.startsWith('s2: Stat cards were asked for'))).toBe(true);
    });
    it('off (no points): the same slide is exactly as before, with no new finding', () => {
        const s = sb([{ id: 's1', role: 'insight', action_title: 'North leads sales', core_message: 'North sells most.', evidence_span_ids: [], suggested_visual: 'bar', visual_data: { type: 'bar', items: [] } }]);
        expect('visual_dropped' in s.slides[0]).toBe(false);
        expect(auditStoryboard(s, grounding).findings).toEqual([]);
    });
});

describe('audit round 1: nothing is lost by an edit or a split', () => {
    it('an emptied parent keeps its children (note and model input alike)', () => {
        expect(outlineFromMarkdown('- \n\t- Owner: Ines Marlowe — Sign the lease\n- Next')).toEqual([{ text: 'Owner: Ines Marlowe — Sign the lease' }, { text: 'Next' }]);
        expect(normaliseOutline([{ text: '', children: [{ text: 'Kept child' }] }]).lines).toEqual([{ text: 'Kept child' }]);
    });
    it('past the line cap the rest is not read', () => {
        const big = Array.from({ length: 5000 }, (_, i) => `line ${i}`);
        const r = normaliseOutline(big);
        expect(r.lines).toHaveLength(20);
        expect(r.warnings).toContain('outline: lines past 20 dropped');
    });
    it('a split after a parent keeps its whole subtree on the first slide', () => {
        const lines = [{ text: 'Phase 1 of the plan', children: [{ text: 'Phase 1 detail one' }, { text: 'Phase 1 detail two' }] }, { text: 'Phase 2 of the plan' }, { text: 'Phase 3 of the plan' }];
        const s = sb([slide('s1', 'Three phases take us live', lines)]).slides[0];
        const items = slideItems(s);
        for (const pivot of ['s1.p1', 's1.p2', 's1.p3']) {
            const [a, b] = splitSlide(s, items, pivot, new Set(['s1']));
            expect(a.points).toEqual([lines[0]]);
            expect(b.points).toEqual(lines.slice(1));
        }
        const [a2, b2] = splitSlide(s, items, 's1.p4', new Set(['s1']));
        expect(a2.points).toEqual(lines.slice(0, 2));
        expect(b2.points).toEqual([lines[2]]);
    });
});

describe('audit round 1: a dropped visual is still reported after the note is read back', () => {
    it('visual_dropped rides the slide anchor under the contract', () => {
        const s = sb([slide('s1', 'North leads sales', [{ text: 'North sells most.' }], { suggested_visual: 'bar', visual_data: { type: 'bar', items: [] } })]);
        const back = markdownToStoryboard(storyboardToMarkdown(s), { items: true });
        expect(back.ok && back.value.storyboard.slides[0].visual_dropped).toBe('bar');
    });
});

describe('audit round 1: a pattern takes its own lines and leaves the rest in place', () => {
    it('steps with a trailing risk: chevron offered, the risk stays after it', async () => {
        const s = sb([slide('s1', 'Three steps take us live', [{ text: 'Step: Map' }, { text: 'Step: Rank' }, { text: 'Step: Pilot' }, { text: 'Risk: Lease delay — start talks now' }])]);
        expect(menuOf(s)).toContain('chevron-process');
        const r = await runDesignerPass(s, [], on, { llm: llm({ answers: [{ slideId: 's1', outcome: 'pattern', entryId: 'chevron-process', slots: { steps: [{ itemRef: 's1.p1' }, { itemRef: 's1.p2' }, { itemRef: 's1.p3' }] } }] }), budget: new CallBudget(1) });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const blocks = r.value.deck.slides.find((x) => x.id === 's1')!.blocks as unknown as Array<Record<string, unknown>>;
        expect(blocks.map((b) => b.kind)).toEqual(['pattern', 'bullets']);
        expect(blocks[1]).toEqual({ kind: 'bullets', items: ['Lease delay — start talks now'] });
    });
    it('two separate runs of steps are not merged (that would reorder the slide)', () => {
        const s = sb([slide('s1', 'T', [{ text: 'Step: Map' }, { text: 'Step: Rank' }, { text: 'Costs fell.' }, { text: 'Step: Pilot' }, { text: 'Step: Roll out' }])]);
        expect(menuOf(s)).not.toContain('chevron-process');
    });
});

describe('persona run: nothing shows twice, trade-offs read by code', () => {
    it('Pro: / Con: lines are their own kinds; pros and cons are sorted by code, without the prefix on the slide', async () => {
        expect(readOutlineLine('Pro: reduces dependence on one carrier')).toEqual({ kind: 'pro', text: 'reduces dependence on one carrier' });
        const s = sb([slide('s1', 'The split trades overhead for resilience', [{ text: 'Pro: reduces dependence on one carrier' }, { text: 'Pro: keeps pressure on the incumbent' }, { text: 'Con: two carriers add management overhead' }])]);
        expect(menuOf(s)).toContain('pros-cons');
        const r = await runDesignerPass(s, [], on, { llm: llm({ answers: [{ slideId: 's1', outcome: 'pattern', entryId: 'pros-cons', slots: {} }] }), budget: new CallBudget(1) });
        expect(r.ok ? 'ok' : r.error).toBe('ok');
        if (!r.ok) return;
        const b = r.value.deck.slides.find((x) => x.id === 's1')!.blocks[0] as unknown as { pattern: string; pros: { text: string }[]; cons: { text: string }[] };
        expect(b.pattern).toBe('pros-cons');
        expect(b.pros.map((p) => p.text)).toEqual(['reduces dependence on one carrier', 'keeps pressure on the incumbent']);
        expect(b.cons.map((p) => p.text)).toEqual(['two carriers add management overhead']);
    });
    // Changed in audit round 3: word overlap cannot tell "launch" from "cancel", so a restating table is
    // kept and flagged by the outline check (see the round-3 describe), never removed by code.
    it('a table that restates the lines is still drawn (flagged, not removed); a table with its own numbers is drawn', () => {
        const restating = { type: 'table', columns: ['Pros', 'Cons'], rows: [
            { cells: [{ text: 'Less single-carrier dependence' }, { text: 'More management overhead' }] },
            { cells: [{ text: 'Keeps pressure on the incumbent' }, { text: 'Onboarding before renewal' }] },
        ] };
        const lines = [{ text: 'Pro: reduces dependence on a single carrier' }, { text: 'Pro: keeps pressure on the incumbent' }, { text: 'Con: two carriers add management overhead' }, { text: 'Con: the second carrier must be onboarded before renewal' }];
        const ir = translateStoryboardToIr(sb([slide('s1', 'Trade-off', lines, { suggested_visual: 'table', visual_data: restating })]));
        expect(ir.ok && ir.value.slides[1].blocks.map((b) => b.kind)).toEqual(['table', 'table']);
        expect(ir.ok && (ir.value.slides[1].blocks[0] as { headers: string[] }).headers).toEqual(['Pros', 'Cons']);
        const withData = { type: 'table', columns: ['Option', 'Cost'], rows: [{ cells: [{ text: 'Reduces dependence on a single carrier' }, { text: '€1.4m' }] }] };
        const ir2 = translateStoryboardToIr(sb([slide('s1', 'Trade-off', lines, { suggested_visual: 'table', visual_data: withData })]));
        expect(ir2.ok && ir2.value.slides[1].blocks.length).toBe(2);
    });
});

describe('audit round 2', () => {
    it('kpi-row takes one run of figures; a point between figures keeps it from being offered', () => {
        const run3 = sb([slide('s1', 'T', [{ text: 'Adoption is ahead.' }, { text: 'Figure: 70% (+5 pts) — adoption' }, { text: 'Figure: 15% → 20% — savings' }, { text: 'Figure: 90% (-1 pt) — satisfaction' }])]);
        expect(menuOf(run3)).toContain('kpi-row');
        const split = sb([slide('s1', 'T', [{ text: 'Figure: 70% (+5 pts) — adoption' }, { text: 'Adoption is ahead.' }, { text: 'Figure: 15% → 20% — savings' }, { text: 'Figure: 90% (-1 pt) — satisfaction' }])]);
        expect(menuOf(split)).not.toContain('kpi-row');
    });
    it('a chain of empty parents is bounded, never a stack overflow', () => {
        let node: Record<string, unknown> = { text: 'leaf' };
        for (let i = 0; i < 20000; i++) node = { text: '', children: [node] };
        const r = normaliseOutline([node]);
        expect(r.lines).toEqual([]);
        expect(r.warnings).toContain('outline: lines past 20 dropped');
    });
    it('a dropped visual is still reported when every line was removed by hand', () => {
        const s = sb([slide('s1', 'North leads sales', [{ text: 'North sells most.' }], { suggested_visual: 'bar', visual_data: { type: 'bar', items: [] } })]);
        const md = storyboardToMarkdown(s).replace('- North sells most.\n', '');
        const back = markdownToStoryboard(md, { items: true });
        expect(back.ok && back.value.storyboard.slides[0].visual_dropped).toBe('bar');
        const grounding = { blockers: [], danglingSpanIds: [], inferential: [] } as unknown as Parameters<typeof auditStoryboard>[1];
        expect(back.ok && auditStoryboard(back.value.storyboard, grounding).findings.some((f) => f.message.startsWith('The bar chart had no usable data'))).toBe(true);
    });
    it('steps with a status stay a list that shows it', () => {
        expect(outlineBlocks(outlineItems('s', [{ text: 'Step: Map [done]' }, { text: 'Step: Rank' }]))).toEqual([{ kind: 'bullets', items: ['Map · Done', 'Rank'] }]);
    });
    it('a table with one row of its own is kept beside the lines', () => {
        const lines = [{ text: 'Pro: reduces dependence on a single carrier' }, { text: 'Con: two carriers add management overhead' }];
        const table = { type: 'table', columns: ['Pros', 'Cons'], rows: [
            { cells: [{ text: 'Less single-carrier dependence' }, { text: 'More management overhead' }] },
            { cells: [{ text: 'Board approval needs legal sign-off first' }, { text: 'Union consultation lengthens notice' }] },
        ] };
        const ir = translateStoryboardToIr(sb([slide('s1', 'Trade-off', lines, { suggested_visual: 'table', visual_data: table })]));
        expect(ir.ok && ir.value.slides[1].blocks.length).toBe(2);
    });
});

describe('audit round 3: nothing typed is lost or silently removed', () => {
    it('a status survives the plain layout: a lone action with a status keeps it', () => {
        // Only steps, milestones and actions carry a status (the grammar); a figure's "[done]" stays its words.
        expect(JSON.stringify(outlineBlocks(outlineItems('s', [{ text: 'Action: pilot the north region [current]' }])))).toContain('Under way');
        expect(outlineItems('s', [{ text: 'Figure: 70% — adoption [done]' }])[0].text).toBe('adoption [done]');
    });
    it('typed patterns are not offered lines whose status they cannot show', () => {
        const s = sb([slide('s1', 'T', [{ text: 'Step: Discover [done]' }, { text: 'Step: Pilot [current]' }, { text: 'Step: Launch' }])]);
        expect(menuOf(s)).not.toContain('chevron-process');
        const plainSteps = sb([slide('s1', 'T', [{ text: 'Step: Discover' }, { text: 'Step: Pilot' }, { text: 'Step: Launch' }])]);
        expect(menuOf(plainSteps)).toContain('chevron-process');
    });
    it('a visual that looks like a restatement is kept and flagged, never removed by code', () => {
        const lines = [{ text: 'Launch the pilot in Europe' }, { text: 'Hire the regional team' }];
        const table = { type: 'table', columns: ['Plan'], rows: [{ cells: [{ text: 'Cancel the pilot in Europe' }] }, { cells: [{ text: 'Hire the regional team' }] }] };
        const s = sb([slide('s1', 'Plan', lines, { suggested_visual: 'table', visual_data: table })]);
        const ir = translateStoryboardToIr(s);
        expect(ir.ok && JSON.stringify(ir.value.slides[1].blocks)).toContain('Cancel the pilot');
        const grounding = { blockers: [], danglingSpanIds: [], inferential: [] } as unknown as Parameters<typeof auditStoryboard>[1];
        expect(auditStoryboard(s, grounding).findings.some((f) => f.message.includes('seems to repeat'))).toBe(true);
    });
});

describe('remediation final gate', () => {
    it('stat cards or a process asked for on a slide with no lines at all is a finding, not a silent paragraph', () => {
        const grounding = { blockers: [], danglingSpanIds: [], inferential: [] } as unknown as Parameters<typeof auditStoryboard>[1];
        for (const [type, word] of [['stat-grid', 'Figure:'], ['process-flow', 'Step:']] as const) {
            const s = sb([slide('s1', 'T', [], { core_message: 'Costs fell this year.', suggested_visual: type, visual_data: { type } })]);
            expect(auditStoryboard(s, grounding, { outlineItems: true }).findings.some((f) => f.message.includes(word))).toBe(true);
            // Contract off: today's audit, byte-identical (no new finding).
            expect(auditStoryboard(s, grounding).findings.some((f) => f.message.includes(word))).toBe(false);
        }
    });
    it('the display-text registry refuses a bare word, which would drop ordinary slides', () => {
        registerInternalText('test', ['planned', '(test-only phrase)']);
        expect(findInternalText('Planned rollout')).toBeNull();
        expect(findInternalText('a (test-only phrase) here')?.owner).toBe('test');
    });
});
