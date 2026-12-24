/** The shorter short page: what stands on an action line and what a topic holds. Invented data. */
import { describe, expect, it } from 'vitest';
import { buildLevels, type LevelsInput } from '../src/services/meetingPipeline/levelsBuild';
import { keepLevelsBrief, keepLevelsSections } from '../src/services/meetingPipeline/levelsKeep';

const talk = [
    { at: 60, speaker: 'Anna', text: 'The fence posts are rotten so we replace them before the frost.' },
    { at: 70, speaker: 'Ben', text: 'The pump leaks and floods the lower beds every night.' },
    { at: 500, speaker: 'Cara', text: 'The seed order is late because the supplier moved warehouse.' },
];
const row = (id: string, text: string, at: string, owner: string) => ({ id, kind: 'action' as const, text, at, owner });
const act = (text: string, owner: string, at: string) => ({ text, owner, at });
const rows = [row('A1', 'Replace the fence posts', '1:00', 'Anna'), row('A2', 'Mend the pump', '1:10', 'Ben'), row('A3', 'Chase the seed order', '8:20', 'Cara')];
const input = (): LevelsInput => ({
    input: { rows, later: [], agenda: [], header: { attendees: ['Anna', 'Ben', 'Cara'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Anna'] },
    source: { actionIds: ['A1', 'A2', 'A3'], unsure: [], briefParts: [] },
    actions: [act('Replace the fence posts', 'Anna', '1:00'), act('Mend the pump', 'Ben', '1:10'), act('Chase the seed order', 'Cara', '8:20')], lines: talk as never, day: '2026-12-10',
});
const why = {
    A1: 'The fence posts are rotten before the frost.',
    A2: 'The pump leaks and floods the lower beds.',
    A3: 'The supplier moved warehouse so the seed order is late.',
};
const reply = (bullets: object[]) => ({ why, topics: [{ title: 'Water in the beds', at: '1:00', bullets }] });
const build = (r: Record<string, unknown>) => { const m = buildLevels(input(), r); if (!m.ok) throw new Error('not built'); return m.value; };
const topicText = (m: ReturnType<typeof build>) => m.brief.levels!.topics.flatMap((t) => t.bullets.map((b) => `${b.lead ?? ''}|${b.text}`));

describe('why lines', () => {
    it('stand on the action they explain, never as a bullet of a topic', () => {
        const m = build(reply([{ lead: 'Ben', text: 'Water stood in the lower beds every night.', at: '1:10', ids: ['A2'] }]));
        expect(m.actions.map((a) => a.why)).toEqual([why.A1, why.A2, why.A3]);
        expect(topicText(m).filter((t) => t.startsWith('Why|'))).toEqual([]);
    });
    it('adds nothing when a bullet says the reason already', () => {
        const m = build(reply([{ lead: 'Ben', text: why.A2, at: '1:10', ids: [] }]));
        expect(m.actions[1].why).toBeUndefined();
        expect(topicText(m).filter((t) => t.includes('floods'))).toEqual([`Ben|${why.A2}`]);
    });
    it('keeps a reason on the line when two topics were running then', () => {
        const topic = (title: string, from: string, to: string, text: string) => ({ title, at: from, bullets: [{ lead: '', text, at: to, ids: [] }] });
        const m = build({ why, topics: [topic('Seed order', '1:00', '8:20', 'The seed order is late.'), topic('Warehouse', '1:05', '8:20', 'The supplier moved warehouse.')] });
        expect(m.actions[1].why).toBe(why.A2);
    });
    it('keeps a reason on the line when no topic fits', () => { expect(build(reply([{ lead: 'Ben', text: 'Water stood in the lower beds every night.', at: '1:10', ids: [] }])).actions[2].why).toBe(why.A3); });
});

describe('no cap costs content', () => {
    it('keeps every bullet of a topic and every summary sentence', () => {
        const lines = ['Roses need pruning before March.', 'Beans climb the western trellis.', 'Onions rot in waterlogged clay.', 'Herbs prefer the sunny windowsill.', 'Potatoes blighted last August.', 'Carrots fork in stony ground.', 'Melons demand a heated frame.', 'Leeks tolerate hard winter frost.'];
        const x = input();
        x.lines = [...talk, ...lines.map((text, i) => ({ at: 600 + i, speaker: 'Ben', text }))] as never;
        const m = buildLevels(x, { topics: [{ title: 'The beds', at: '10:00', bullets: lines.map((text, i) => ({ lead: '', text, at: `10:0${i}`, ids: [] })) }], in_short: lines.map((text) => ({ text, ids: [] })) });
        if (!m.ok) throw new Error('not built');
        expect(m.value.brief.bottom.map((b) => b.text)).toEqual(lines);
        expect(m.value.brief.levels!.topics[0].bullets.map((b) => b.text)).toEqual(lines);
    });

});

describe('a remake that keeps the note\'s topics', () => {
    const prior = build(reply([])).brief;
    const note = (body: string) => `<!-- aio:meeting-minutes -->\n## Topics\n\n${body}\n<!-- /aio:meeting-minutes -->\n`;
    const callout = (lines: string[]) => ['> [!note]- Water in the beds (1:00)', ...lines].join('\n');
    it('adds a reason moved off a line to the topic of the same title, once', () => {
        const kept = { prior, changed: [] };
        const rendered = note(callout([`> - **Why:** ${why.A2}`]));
        const out = keepLevelsSections(note(callout(['> - Water stood in the beds.'])), rendered, kept, false, [why.A2]);
        expect(out).toContain('> - Water stood in the beds.\n> - **Why:** ' + why.A2);
        expect(keepLevelsSections(out, rendered, kept, false, [why.A2]).split(why.A2)).toHaveLength(2);
    });
    it('loses no reason when the list is kept at one remake and replaced at the next', () => {
        const made = build(reply([])).brief;
        const moved = { ...made, levels: { ...made.levels!, moved: [why.A2] } };
        const stored = keepLevelsBrief(moved, { prior, changed: [] }, note(callout(['> - Water stood in the beds.'])));
        const out = keepLevelsSections(note(callout(['> - Water stood in the beds.'])), note(callout([`> - ${why.A2}`])), { prior: stored, changed: [] }, false, [why.A2]);
        expect(out).toContain(why.A2);
    });
    it('keeps a reason that only an ordinary bullet of the new topics tells', () => {
        const rendered = note(callout([`> - ${why.A2}`]));
        const out = keepLevelsSections(note(callout(['> - Water stood in the beds.'])), rendered, { prior, changed: [] }, false, [why.A2]);
        expect(out).toContain('> - Water stood in the beds.\n> - **Why:** ' + why.A2);
    });
    it('adds none that a kept action line says, nor one the reader took out', () => {
        const rendered = note(callout([`> - **Why:** ${why.A2}`]));
        const shown = note(callout(['> - Water stood in the beds.']));
        expect(keepLevelsSections(`  - Why: ${why.A2}\n${shown}`, rendered, { prior, changed: [] }, true, [why.A2])).not.toContain(why.A2);
        const had = build(reply([{ lead: 'Ben', text: why.A2, at: '1:10', ids: [] }])).brief;
        expect(keepLevelsSections(shown, rendered, { prior: had, changed: [] }, false, [why.A2])).not.toContain(why.A2);
    });
});
