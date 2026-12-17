import { describe, expect, it } from 'vitest';
import { glanceText, leanMinutes, saidInFull } from '../src/services/meetingPipeline/leanMinutes';
import { parseSections } from '../src/services/meetingPipeline/glanceSectionsParse';
import { buildMeetingSectionsPrompt } from '../src/services/prompts/meetingGlancePrompts';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { generateMeetingContent } from '../src/services/meetingPipeline/generateMeetingContent';
import { renderActions, renderMeetingBody, lintMeetingNote } from '../src/services/meetingPipeline/meetingNoteFormat';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { ok } from '../src/core/result';

const LINES = [
    { at: 10, speaker: 'Anna', text: 'The pump is leaking since Friday, we lost sixty bookings.' },
    { at: 40, speaker: 'Ben', text: 'We take the Nordic pump for 4200 euros, that is decided.' },
    { at: 70, speaker: 'Anna', text: 'I will stop using the old pump from tomorrow.' },
    { at: 100, speaker: 'Ben', text: 'Who pays for the garden fence?' },
];
const RAW = {
    metadata: { title: 'Pump', date: '2026-12-16', confidentiality_level: 'internal', chair: 'TBC', location: '' },
    participants: [{ name: 'Anna', role: 'TBC' }, { name: 'Ben', organisation: 'Garden club' }, { name: 'Cleo', attendance: 'apologies' }],
    agenda: [],
    decisions: [
        { text: 'The Nordic pump is bought for 4200 euros.', owner: 'TBC', due_date: 'TBC', quote: 'We take the Nordic pump for 4200 euros', source_timecodes: ['00:40'], state: 'agreed' },
        { text: 'The fence stays green.', owner: 'Ben', due_date: '2027-01-15', state: 'agreed' },
    ],
    actions: [{ text: 'Stop using the old pump.', owner: 'Anna', due_date: '2026-12-17', quote: 'I will stop using the old pump from tomorrow', source_timecodes: ['01:10'], state: 'agreed', weight: 'main' }],
    risks: [{ text: 'The leaking pump may flood the cellar again.', impact: 'high' }],
    notable_points: [{ text: 'Sixty bookings were lost since Friday.' }, { text: 'Next meeting is on Tuesday.' }],
    open_questions: [{ text: 'Who pays for the garden fence?', quote: 'Who pays for the garden fence?', source_timecodes: ['01:40'] }],
    deferred_items: [],
};
const settled = (raw: object = {}) => settleEvidence({ ...RAW, ...raw }, LINES, { day: '2026-12-16' });
const none = new Set<string>();

describe('the minutes show only what the meeting gave', () => {
    const text = leanMinutes(settled(), '').render(none);
    it('has no placeholder, no empty column, no day and no label the note has already', () => {
        expect(text).not.toMatch(/TBC|\||Confidential|\*\*Date|2026-12-16|Chair|Location/);
        expect(text).toContain('**Attendees:** Anna, Ben (Garden club)\n\n**Apologies:** Cleo');
    });
    it('gives a decision its time, and its day only when there is one', () => {
        expect(text).toContain('### Decisions\n- The Nordic pump is bought for 4200 euros. (00:40)\n- The fence stays green, by 2027-01-15.');
    });
    it('keeps the next meeting apart from the points', () => {
        expect(text).toContain('### Discussion\n- Sixty bookings were lost since Friday.\n\n### Next meeting\nNext meeting is on Tuesday.');
    });
    it('has a heading only with something under it', () => {
        const small = leanMinutes(settled({ decisions: [], risks: [], notable_points: [], open_questions: [], participants: [] }), '').render(none);
        expect(small).toBe('');
        expect(text).not.toContain('Put off to later');
    });
    it('keeps the subjects of an agenda when there are two or more', () => {
        const agenda = leanMinutes(settled({ agenda: ['Money', 'Garden'], notable_points: [{ text: 'Cash is low.', agenda_item_ref: 1 }, { text: 'Roses died.', agenda_item_ref: 2 }, { text: 'It rained.' }] }), '').render(none);
        expect(agenda).toContain('### Discussion\n- It rained.\n\n**Money**\n\n- Cash is low.\n\n**Garden**\n\n- Roses died.');
    });
    it('shows every risk, however many there are', () => {
        const many = leanMinutes(settled({ risks: Array.from({ length: 9 }, (_, i) => ({ text: `Risk number ${i}` })) }), '').render(none);
        expect(many.match(/Risk number/g)).toHaveLength(9);
    });
});

describe('a matter has one home', () => {
    const lean = leanMinutes(settled(), '### Smaller follow-ups\n- Ben: Share the photos');
    const reply = (covers: unknown, text = 'The leaking pump may flood the cellar again; sixty bookings were lost since Friday.') => JSON.stringify({
        title: 'Pump', subtitle: 'The pump was chosen.', sections: [
            { kind: 'decision', heading: 'Nordic pump chosen', at: '00:40', points: ['The Nordic pump is bought for 4200 euros.'], covers: ['D1'] },
            { kind: 'risk', heading: 'Leak', at: '00:10', text, covers },
        ],
    });
    const said = (r: string) => [...parseSections(r, LINES, lean.items)!.said].sort();

    it('leaves out what the summary says in full, and says that there was more', () => {
        const s = parseSections(reply(['R1', 'N1']), LINES, lean.items)!;
        const text = lean.render(s.said);
        expect(text).toContain('### Other decisions\n- The fence stays green');
        expect(text).not.toMatch(/Nordic|### Risks|Sixty/);
        expect(text).toContain('### Smaller follow-ups');
    });
    it('believes no claim: what the summary does not say stays', () => {
        expect(said(reply(['R1', 'N1', 'Q1', 'D2', 'X9', 7]))).toEqual(['D1', 'N1', 'R1']);
        expect(said(reply(['R1'], 'There is a problem.'))).toEqual(['D1']);
        expect(said(reply('R1'))).toEqual(['D1']);
    });
    it('never leaves out an action', () => {
        expect(said(reply(['A1'], 'Anna will stop using the old pump from tomorrow.'))).toEqual(['D1']);
    });
    it('does not count a section that was not kept', () => {
        const r = JSON.stringify({ title: 'P', subtitle: 'The pump was chosen.', sections: [{ kind: 'risk', heading: 'Leak', at: '59:00', text: 'The leaking pump may flood the cellar again.', covers: ['R1'] }] });
        expect(said(r)).toEqual([]);
    });
});

describe('the summary shows the items themselves', () => {
    const lean = leanMinutes(settled(), '');
    const parse = (sections: object[]) => parseSections(JSON.stringify({ title: 'Pump', subtitle: 'The pump was chosen.', sections }), LINES, lean.items)!;
    it('puts the decisions there in their own words, with their time, and keeps a few together', () => {
        const r = parse([{ kind: 'decision', heading: 'Pump', at: '00:40', points: ['D1'] }]);
        expect(r.glance.sections[0]).toMatchObject({ points: ['The Nordic pump is bought for 4200 euros. (00:40)', 'The fence stays green, by 2027-01-15.'] });
        expect([...r.said]).toEqual(['D1', 'D2']);
        expect(lean.render(r.said)).not.toContain('ecisions');
    });
    it('puts a risk and a question about one matter in one section', () => {
        const r = parse([{ kind: 'risk', heading: 'Open', at: '01:40', items: ['Q1', 'R1'] }]);
        expect(r.glance.sections[0]).toMatchObject({ text: 'Who pays for the garden fence? (01:40) The leaking pump may flood the cellar again.' });
    });
    it('takes the time of the item when the section has none', () => {
        expect(parse([{ kind: 'risk', heading: 'Open', items: ['Q1'] }]).glance.sections[0]).toMatchObject({ at: '01:40' });
    });
    it('shows an item once, only where it belongs, and never an id', () => {
        const r = parse([
            { kind: 'risk', heading: 'Open', at: '01:40', items: ['Q1'] }, { kind: 'risk', heading: 'Again', at: '01:40', items: ['Q1', 'D1', 'A1'] },
            { kind: 'decision', heading: 'None', at: '00:40', points: ['D9', 'R1'] },
        ]);
        expect(r.glance.sections).toHaveLength(1);
        expect([...r.said]).toEqual(['Q1']);
    });
    it('leaves an item that is too long below, whole', () => {
        const long = leanMinutes(settled({ risks: [{ text: `The pump ${'may break down again and '.repeat(15)}stop.` }] }), '');
        const r = parseSections(JSON.stringify({ title: 'P', subtitle: 'S', sections: [{ kind: 'risk', heading: 'Pump', at: '00:10', items: ['R1'] }] }), LINES, long.items)!;
        expect(r.said.size).toBe(0);
        expect(long.render(r.said)).toContain('stop.');
    });
    it('accepts a number the minutes write in digits and the talk had in words', () => {
        const items = [{ id: 'N1', kind: 'point' as const, text: 'It costs 42,000.' }];
        const reply = JSON.stringify({ title: 'P', subtitle: 'The offer of 42,000 was taken.', sections: [] });
        expect(parseSections(reply, LINES, items)?.glance.subtitle).toBe('The offer of 42,000 was taken.');
        expect(parseSections(reply, LINES)).toBeNull();
    });
});

describe('the minutes hold a matter once', () => {
    it('drops a risk that a point already tells, and an item keeps its first home', () => {
        const lean = leanMinutes(settled({
            notable_points: [{ text: 'The third truck waits for a part from Italy, expected in January; a rented truck covers the deliveries.' }],
            risks: [{ text: 'The third truck waits for a part from Italy in January.' }, { text: 'Two drivers are ill.' }],
        }), '');
        expect(lean.items.map((i) => i.id)).not.toContain('R1');
        const text = lean.render(none);
        expect(text.match(/Italy/g)).toHaveLength(1);
        expect(text).toContain('### Risks\n- Two drivers are ill.');
    });
});

describe('saidInFull', () => {
    it('wants every number and name, and most of the words', () => {
        expect(saidInFull('The offer of Nordglas is 42,000 euros.', 'Nordglas was chosen; their offer is 42,000 euros.')).toBe(true);
        expect(saidInFull('The offer of Nordglas is 42,000 euros.', 'Nordglas was chosen; their offer is cheap in euros.')).toBe(false);
        expect(saidInFull('The offer from Nordglas is the best.', 'The best offer was chosen.')).toBe(false);
        expect(saidInFull('The boat needs paint before summer starts.', 'The boat is old.')).toBe(false);
    });
    it('says no when there is nothing to compare', () => {
        expect(saidInFull('会议决定购买新的水泵', '会议决定购买新的水泵')).toBe(false);
        expect(saidInFull('', 'x')).toBe(false);
    });
    it('reads what the reader sees, not the kinds and times', () => {
        const t = glanceText({ schemaVersion: 2, subtitle: 'Sub', sections: [{ kind: 'risk', tag: 'Cost', heading: 'H', at: '00:10', text: 'T' }] });
        expect(t).toBe('Sub \n H \n T');
    });
});

describe('the summary prompt', () => {
    it('is what it was without the items', () => {
        const before = buildMeetingSectionsPrompt('[00:10] a', 'English');
        expect(before).not.toMatch(/covers|<items>/);
        expect(buildMeetingSectionsPrompt('[00:10] a', 'English', [])).toBe(before);
    });
    it('gives the items after the transcript', () => {
        const p = buildMeetingSectionsPrompt('[00:10] a', 'English', leanMinutes(settled(), '').items);
        expect(p.indexOf('</transcript>')).toBeLessThan(p.indexOf('D1: The Nordic pump is bought for 4200 euros.'));
        expect(p).toContain('"covers"');
    });
});

describe('the note', () => {
    const ports = (lean?: ReturnType<typeof leanMinutes>) => ({
        minutes: async () => ok({ actions: [{ text: 'Stop using the old pump.', owner: 'Anna' }], markdown: 'as before', ...(lean ? { lean } : {}) }),
        callLlm: async () => ok({ text: JSON.stringify({ title: 'Pump', subtitle: 'The pump was chosen.', sections: [{ kind: 'decision', heading: 'Nordic pump', at: '00:40', points: ['The Nordic pump is bought for 4200 euros.'], covers: ['D1'] }] }), truncated: false }),
        spokenTasks: () => [], language: 'English', inputBudgetChars: 60_000, summaryStyle: 'sections' as const, log: () => undefined,
    });
    const opts = { writeId: 'w', myNames: ['Anna'], newId: () => 'abc123' };
    it('says plainly that there are no actions', () => {
        expect(renderActions([], { writeId: 'w', myNames: [], grouped: true, lean: true })).toBe('## Actions\n\nNo actions.\n');
    });
    it('"No actions." is no text of the person, so Word and Copy report nothing left out', () => {
        const md = renderMeetingBody({ kind: 'meeting', lean: true, actions: [], minutes: 'One point.', glance: { schemaVersion: 2, subtitle: 'All well.', sections: [] } } as never, opts);
        const doc = parseMeetingDocument(md, { kind: 'meeting', basename: 'n', myNames: [] });
        if (!doc.ok) throw new Error(doc.error);
        expect(doc.value.leftOut).toEqual([]);
    });
    it('does not explain itself, and passes the check of the writer', async () => {
        const r = await generateMeetingContent(LINES, ports(leanMinutes(settled(), '')), new AbortController().signal);
        if (!r.ok) throw new Error(r.error);
        const md = renderMeetingBody(r.value, opts);
        expect(md).toContain('## Actions\n\n### Anna\n- [ ] Stop using the old pump.');
        expect(md).not.toContain('Ticks mark done');
        expect(md.match(/Nordic pump is bought/g)).toHaveLength(1);
        expect(lintMeetingNote(md)).toEqual([]);
    });
    it('is as before for minutes without parts', async () => {
        const r = await generateMeetingContent(LINES, ports(), new AbortController().signal);
        if (!r.ok) throw new Error(r.error);
        expect(r.value).not.toHaveProperty('lean');
        expect(renderMeetingBody(r.value, opts)).toMatch(/Ticks mark done[\s\S]*as before/);
    });
});
