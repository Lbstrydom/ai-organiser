/** A request needs its own words in the talk and a day only where the quote speaks of time; a section taken out stays out. Invented. */
import { describe, expect, it } from 'vitest';
import { buildLevels, codeLevelsBrief, type LevelsInput } from '../src/services/meetingPipeline/levelsBuild';
import { keepLevelsSections } from '../src/services/meetingPipeline/levelsKeep';
import type { BriefInput, ExecBriefV1 } from '../src/services/meetingPipeline/execBrief';

const LINES = [{ at: 60, speaker: 'Ben', text: 'Please send your gardening hours to the club secretary.' }];
const INPUT: BriefInput = { rows: [{ id: 'D1', kind: 'decision', text: 'The hedge is planted', at: '01:00' }], later: [], agenda: [], header: { attendees: ['Anna Berg'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Anna Berg'] };
const x: LevelsInput = { input: INPUT, source: { actionIds: [], unsure: [], briefParts: [] }, actions: [], lines: LINES, kind: 'info', day: '2026-12-10' };
const ask = (text: string, by = ''): Array<{ text: string; due?: string }> => {
    const made = buildLevels(x, { asks: [{ text, who: 'everyone', by, at: '01:00', quote: 'send your gardening hours to the club secretary' }] });
    if (!made.ok) throw new Error(made.error);
    return made.value.actions;
};

describe('a request of an information meeting', () => {
    it('is dropped when its words are not those of the quote', () => {
        expect(ask('Approve the supplier contract')).toHaveLength(0);
        expect(ask('Send your gardening hours to the secretary')).toHaveLength(1);
    });
    it('gets no day the quote does not speak of', () => {
        expect(ask('Send your gardening hours to the secretary', 'Friday')[0].due).toBeUndefined();
        const next = buildLevels({ ...x, lines: [{ at: 60, speaker: 'Ben', text: 'Please send your gardening hours next month.' }] },
            { asks: [{ text: 'Send your gardening hours', who: 'everyone', by: 'Friday', at: '01:00', quote: 'send your gardening hours next month' }] });
        expect(next.ok && next.value.actions[0].due).toBeUndefined();
    });
});

describe('a section taken out of the note', () => {
    const made = codeLevelsBrief(INPUT, 'info');
    const prior: ExecBriefV1 = { ...(made as { ok: true; value: ExecBriefV1 }).value };
    prior.levels = { kind: 'info', topics: [], also: [], terms: [{ term: 'Mulch', text: 'Cover for the soil', at: '01:00' }] };
    it('stays out, also with a part changed, and the block keeps its end', () => {
        const rendered = '<!-- aio:meeting-glance layout=info write=w -->\n## In short\n\n- A\n\n## Terms explained\n\n- **Mulch:** Cover (01:00)\n<!-- /aio:meeting-glance -->\n';
        const note = '<!-- aio:meeting-glance layout=info write=v -->\n## In short\n\n- A\n<!-- /aio:meeting-glance -->\n';
        for (const changed of [[], [{ title: 'Soil', spans: [] }]]) {
            const out = keepLevelsSections(note, rendered, { prior, changed });
            expect(out).not.toContain('Terms explained');
            expect(out).toContain('<!-- /aio:meeting-glance -->');
        }
    });
});
