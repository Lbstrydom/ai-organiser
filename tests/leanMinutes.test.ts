import { describe, expect, it } from 'vitest';
import { leanMinutes, saysDay } from '../src/services/meetingPipeline/leanMinutes';
import { parseSections } from '../src/services/meetingPipeline/glanceSectionsParse';
import { buildMeetingSectionsPrompt } from '../src/services/prompts/meetingGlancePrompts';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { generateMeetingContent } from '../src/services/meetingPipeline/generateMeetingContent';
import { renderActions, renderMeetingBody, renderSectionsGlance, lintMeetingNote } from '../src/services/meetingPipeline/meetingNoteFormat';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { ok } from '../src/core/result';
import { getStyleSystemPrompt } from '../src/services/prompts/minutesPrompts';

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
    it('does not add to a name what the name says', () => {
        const people = leanMinutes(settled({ participants: [{ name: 'Ben (External) Berg', organisation: 'External', role: 'Chair' }] }), '').render(none);
        expect(people).toContain('**Attendees:** Ben (External) Berg (Chair)\n');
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
    it('keeps a point whose agenda number is no item of the agenda', () => {
        const odd = leanMinutes(settled({ agenda: ['Money', 'Garden'], notable_points: [{ text: 'Cash is low.', agenda_item_ref: 1 }, { text: 'Roses died.', agenda_item_ref: 2 }, { text: 'It rained.', agenda_item_ref: 1.5 }, { text: 'It snowed.', agenda_item_ref: 9 }] }), '').render(none);
        expect(odd).toContain('### Discussion\n- It rained.\n- It snowed.\n\n**Money**');
    });
    it('shows every risk, however many there are', () => {
        const many = leanMinutes(settled({ risks: Array.from({ length: 9 }, (_, i) => ({ text: `Risk number ${i}` })) }), '').render(none);
        expect(many.match(/Risk number/g)).toHaveLength(9);
    });
});

describe('a matter has one home', () => {
    const lean = leanMinutes(settled(), '### Smaller follow-ups\n- Ben: Share the photos');
    const said = (sections: object[]) => parseSections(JSON.stringify({ title: 'Pump', subtitle: 'The pump was chosen.', sections }), LINES, lean.items)!.said;

    it('leaves out what the summary shows, and says that there was more', () => {
        const text = lean.render(said([{ kind: 'risk', heading: 'Leak', at: '00:10', items: ['R1'] }, { kind: 'context', heading: 'Lost', at: '00:10', items: ['N1'] }]));
        expect(text).not.toMatch(/### Risks|Sixty/);
        expect(text).toContain('### Decisions\n- The Nordic pump');
        expect(text).toContain('### Smaller follow-ups');
    });
    it('keeps below what the summary tells in words of its own', () => {
        expect([...said([{ kind: 'risk', heading: 'Leak', at: '00:10', text: 'The leaking pump may flood the cellar again.', covers: ['R1'] }])]).toEqual([]);
    });
    it('does not count a section that was not kept', () => {
        expect([...said([{ kind: 'risk', heading: 'Leak', at: '59:00', items: ['R1'] }])]).toEqual([]);
    });
});

describe('the summary shows the items themselves', () => {
    const lean = leanMinutes(settled(), '');
    const parse = (sections: object[]) => parseSections(JSON.stringify({ title: 'Pump', subtitle: 'The pump was chosen.', sections }), LINES, lean.items)!;
    it('puts the decisions there in their own words, with their time, and only those it names', () => {
        const r = parse([{ kind: 'decision', heading: 'Pump', at: '00:40', points: ['D1'] }]);
        expect(r.glance.sections[0]).toMatchObject({ points: ['The Nordic pump is bought for 4200 euros. (00:40)'] });
        expect([...r.said]).toEqual(['D1']);
        expect(lean.render(r.said)).toContain('### Other decisions\n- The fence stays green, by 2027-01-15.');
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
    const render = (point: string, risk: string): string => leanMinutes(settled({ notable_points: [{ text: point }], risks: [{ text: risk }] }), '').render(none);
    it('drops a line that another list holds word for word', () => {
        const text = render('The truck waits for a part from Italy; a rented one covers the deliveries.', 'The truck waits for a part from Italy.');
        expect(text.match(/Italy/g)).toHaveLength(1);
        expect(text).toContain('a rented one covers');
    });
    it('never guesses: the opposite, a condition or other words stay', () => {
        for (const risk of ['The pump must not run during winter maintenance.', 'The pump must run during winter maintenance if it freezes.', 'During winter maintenance the pump must run.']) {
            expect(render('The pump must run during winter maintenance.', risk)).toContain(`### Risks\n- ${risk}`);
        }
    });
});

describe('a day a text names already', () => {
    it('is a full date, with its month', () => {
        for (const t of ['Ready on 7 January.', 'Ready by January 7th, 2027', 'Ready on 2027-01-07', 'Ready 07 Jan. at noon', 'Ready on the 7th of January']) expect(saysDay(t, '2027-01-07'), t).toBe(true);
    });
    it('is no bare number, other month or other year', () => {
        for (const t of ['Buy 7 pumps.', 'Not before 7 December', 'Ready on 17 January', 'Since 7 January 2026', 'Order 7 January-style lamps in 2027 for 7', '']) expect(saysDay(t, '2027-01-07'), t).toBe(t.includes('January-style'));
    });
    it('so a quantity never hides when a decision is due', () => {
        const text = leanMinutes(settled({ decisions: [{ text: 'Buy 15 pumps.', owner: 'Ben', due_date: '2027-01-15', state: 'agreed' }] }), '').render(none);
        expect(text).toContain('- Buy 15 pumps, by 2027-01-15.');
    });
});

describe('the summary prompt', () => {
    it('is what it was without the items', () => {
        const before = buildMeetingSectionsPrompt('[00:10] a', 'English');
        expect(before).not.toMatch(/<items>/);
        expect(buildMeetingSectionsPrompt('[00:10] a', 'English', [])).toBe(before);
    });
    it('gives the items after the transcript', () => {
        const p = buildMeetingSectionsPrompt('[00:10] a', 'English', leanMinutes(settled(), '').items);
        expect(p.indexOf('</transcript>')).toBeLessThan(p.indexOf('D1: The Nordic pump is bought for 4200 euros.'));
        expect(p).toContain('"items": ["R1"]');
    });
});

describe('the note', () => {
    const ports = (lean?: ReturnType<typeof leanMinutes>) => ({
        minutes: async () => ok({ actions: [{ text: 'Stop using the old pump.', owner: 'Anna' }], markdown: 'as before', ...(lean ? { lean } : {}) }),
        callLlm: async () => ok({ text: JSON.stringify({ title: 'Pump', subtitle: 'The pump was chosen.', sections: [{ kind: 'decision', heading: 'Nordic pump', at: '00:40', points: ['D1'] }] }), truncated: false }),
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
    it('the prompt stays in its budget, however many items there are', async () => {
        const long = Array.from({ length: 400 }, (_, i) => ({ at: i * 10, speaker: 'Anna', text: `Sentence number ${i} about the old pump in the garden.` }));
        const sizes = async (lean?: ReturnType<typeof leanMinutes>): Promise<number[]> => {
            let sent = '';
            const p = ports(lean);
            const r = await generateMeetingContent(long, { ...p, inputBudgetChars: 9_000, callLlm: async (text: string) => { sent = text; return p.callLlm(); } } as never, new AbortController().signal);
            if (lean && r.ok && r.value.kind === 'meeting') for (const i of lean.items) expect(renderMeetingBody(r.value, opts)).toContain(i.text);
            return ['transcript', 'items'].map((t) => new RegExp(`<${t}>\\n([\\s\\S]*?)</${t}>`).exec(sent)?.[1].length ?? 0);
        };
        for (const count of [30, 300]) {
            const many = leanMinutes(settled({ notable_points: Array.from({ length: count }, (_, i) => ({ text: `Point ${i} of the talk, with a good many words in it.` })) }), '');
            const [transcript, items] = await sizes(many);
            expect(items).toBeGreaterThan(1_000);
            expect(items).toBeLessThanOrEqual(4_600);
            expect(transcript + items).toBeLessThanOrEqual(9_200);
        }
        expect((await sizes())[1]).toBe(0);
    });
    it('a time stands once', () => {
        const glance = parseSections(JSON.stringify({ title: 'P', subtitle: 'S', sections: [{ kind: 'risk', heading: 'Open', at: '01:40', items: ['Q1'] }, { kind: 'context', heading: 'Lost', at: '00:10', items: ['N1'] }] }), LINES, leanMinutes(settled(), '').items)!.glance;
        expect(renderSectionsGlance(glance, 'w', true)).toMatch(/fence\? \(01:40\)\n[\s\S]*since Friday\. \(00:10\)\n/);
        expect(renderSectionsGlance(glance, 'w')).toContain('(01:40) (01:40)');
    });
    it('is as before for minutes without parts', async () => {
        const r = await generateMeetingContent(LINES, ports(), new AbortController().signal);
        if (!r.ok) throw new Error(r.error);
        expect(r.value).not.toHaveProperty('lean');
        expect(renderMeetingBody(r.value, opts)).toMatch(/Ticks mark done[\s\S]*as before/);
    });
});

describe('the answer format of a whole reading', () => {
    it.each([false, true])('is one valid object with the actions last (GTD %s)', (useGTD) => {
        const s = getStyleSystemPrompt({ minutesStyle: 'standard', outputLanguage: 'English', evidence: true, meaning: true, useGTD } as never);
        const from = s.lastIndexOf('{', s.indexOf('"understanding": {') - 1);
        let depth = 0, to = from;
        for (; to < s.length; to++) { if (s[to] === '{') depth++; if (s[to] === '}' && --depth === 0) break; }
        // `true | false | null` describes a value, it is none
        const keys = Object.keys(JSON.parse(s.slice(from, to + 1).replace(/: \w+( \| \w+)+/g, ': null')) as object);
        expect([keys[0], keys[keys.length - 1]]).toEqual(['understanding', 'actions']);
    });
});
