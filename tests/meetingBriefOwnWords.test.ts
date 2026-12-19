/**
 * The check of a rendered brief note judges what the render made, never what was said: whatever words a meeting, its agenda or the
 * person's notes use, the note is written. A moment of the recording that the render put at the top is still found, by the brief itself.
 */
import { describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en';
import { buildBrief, type BriefInput, type BriefReply, type ExecBriefV1, type Row } from '../src/services/meetingPipeline/execBrief';
import { lintBrief, renderBriefBody } from '../src/services/meetingPipeline/execBriefRender';
import type { MeetingAction } from '../src/services/meetingPipeline/meetingNoteFormat';
import { planWrite, type WritePlan } from '../src/services/meetingPipeline/meetingNoteWriter';

const ME = ['Louis'];
const BASE: Row = { id: 'D9', kind: 'decision', text: 'Ship the pilot in March', at: '04:10' };
const input = (over: Partial<BriefInput> = {}): BriefInput => ({ rows: [BASE], later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: ME, ...over });
const REPLY: BriefReply = { bullets: [], worth: [], figures: [], options: [], dropped: 0 };
const briefOf = (over: Partial<BriefInput> = {}, reply: Partial<BriefReply> = {}): ExecBriefV1 => {
    const b = buildBrief(input(over), { ...REPLY, ...reply });
    if (!b.ok) throw new Error(b.error);
    return b.value.brief;
};
const write = (brief: ExecBriefV1, actions: MeetingAction[] = []): WritePlan =>
    planWrite('---\naio-meeting-id: m\n---\n# M\n', { meetingId: 'm', kind: 'meeting' }, { kind: 'meeting', layout: 'brief', brief, actions }, { writeId: 'w1', myNames: ME });
const noteOf = (brief: ExecBriefV1, actions: MeetingAction[] = []): string => {
    const plan = write(brief, actions);
    if (plan.kind !== 'write') throw new Error(JSON.stringify(plan));
    return plan.text;
};
const row = (kind: Row['kind'], text: string, over: Partial<Row> = {}): Partial<BriefInput> => ({ rows: [BASE, { id: 'X1', kind, text, at: '01:00', ...over }] });

describe('a time in the words of a line', () => {
    const SAID = 'Lunch moves to noon (12:30)';
    it.each<[string, ExecBriefV1, string]>([
        ['Decided', briefOf(row('decision', SAID)), `- ${SAID}\n`],
        ['Decided, announced', briefOf(row('announced', SAID)), `- ${SAID}\n`],
        ['Still open', briefOf(row('question', SAID)), `- ${SAID}\n`],
        ['a risk', briefOf(row('risk', SAID)), `${SAID}\n`],
        ['the next meeting', briefOf(row('next', SAID)), `${SAID}\n`],
        ['told for others', briefOf(row('told', SAID, { owner: 'Anna' })), `- For Anna: ${SAID}\n`],
        ['options', briefOf({}, { options: [{ name: 'Late (12:30)', pros: ['quiet (13:00)'], cons: [] }, { name: 'Early', pros: [], cons: ['busy (11:30)'] }] }), '  - Late (12:30): Pro: quiet (13:00)\n'],
        ['a figure', briefOf({}, { figures: [{ label: 'Lunch', value: 'noon (12:30)', at: '01:00' }] }), '- Lunch: **noon (12:30)**\n'],
        ['the Bottom line', briefOf({}, { bullets: [{ kind: 'upshot', text: SAID, ids: ['D9'] }] }), `## Bottom line\n\n- ${SAID}\n`],
        ['an added note', briefOf({ later: [{ text: SAID, day: '2026-12-18' }] }), `- Added 18 Dec: ${SAID}\n`],
        ['an added note under its item', briefOf({ later: [{ text: SAID, day: '2026-12-18', about: 'D9' }] }), `  - Added 18 Dec: ${SAID}\n`],
    ])('never stops the note: %s', (_, brief, line) => {
        expect(noteOf(brief)).toContain(line);
    });
    it('also when it is the very moment the item was said', () => {
        expect(noteOf(briefOf(row('decision', 'Lunch moves (01:00)')))).toContain('- Lunch moves (01:00)\n');
    });
    it('a line under an item keeps its moment to itself', () => {
        const made = briefOf(row('question', 'Who signs'));
        const brief: ExecBriefV1 = { ...made, sections: { ...made.sections, open: made.sections.open.map((l) => ({ ...l, under: [{ label: 'Added 18 Dec', text: 'Ben signs', at: '09:30' }] })) } };
        expect(noteOf(brief)).toContain('  - Added 18 Dec: Ben signs\n');
    });
    it('a moment the render puts behind a line at the top is found, in every section and under an item', () => {
        const brief = briefOf({
            rows: [BASE, { id: 'Q1', kind: 'question', text: 'Who signs', at: '09:30' }, { id: 'A1', kind: 'action', text: 'Call the bank', owner: 'Anna' }, { id: 'T1', kind: 'told', text: 'The gate opens', owner: 'Anna', at: '10:00' }],
            later: [{ text: 'Ben signs', day: '2026-12-18', about: 'Q1' }, { text: 'Snow came early', day: '2026-12-18' }, { text: 'Anna has it', day: '2026-12-18', about: 'A1' }],
        });
        const body = renderBriefBody({ kind: 'meeting', layout: 'brief', brief, actions: [] }, { writeId: 'w1', myNames: ME });
        expect(lintBrief(body, brief)).toEqual([]);
        for (const line of [brief.bottom[0].text, 'Ship the pilot in March', 'Who signs', 'Added 18 Dec: Ben signs', 'The gate opens', 'Added 18 Dec: Snow came early', 'Added 18 Dec, on "Call the bank": Anna has it']) {
            const at = body.indexOf(`${line}\n`) + line.length;
            expect(lintBrief(`${body.slice(0, at)} (04:10)${body.slice(at)}`, brief).map((p) => p.code), line).toEqual(['time-at-top']);
        }
    });
});

describe('a checkbox in the words of a line', () => {
    it.each<[string, ExecBriefV1]>([
        ['a decision', briefOf(row('decision', '[x] Approved by Anna'))],
        ['a point', briefOf(row('inform-point', '[x] Approved by Anna'))],
        ['a small follow-up', briefOf(row('small', '[ ] Approved by Anna'))],
        ['what was dropped', briefOf(row('dropped', '[x] Approved by Anna'))],
        ['an agenda point', briefOf({ agenda: ['[ ] Approved by Anna'] })],
        ['a figure', briefOf({}, { figures: [{ label: '[x] Approved by Anna', value: '3', at: '01:00' }] })],
        ['a line to check', briefOf({ checks: '### Check these\n\n- [x] Approved by Anna' })],
    ])('makes no task and never stops the note: %s', (_, brief) => {
        const note = noteOf(brief);
        expect(note).toContain('Approved by Anna');
        expect(note).not.toMatch(/^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]?\]/m);
    });
});

describe('"Your move" in the words of a line', () => {
    const reply = { bullets: [{ kind: 'upshot' as const, text: 'Your move: decide on the pilot', ids: ['D9'] }] };
    it('a model bullet that opens as the app\'s own line is dropped', () => {
        expect(briefOf({}, reply).bottom).toEqual([{ text: '1 decided', ids: [], by: 'code' }]);
    });
    it('a stored brief that has one is still written', () => {
        const brief: ExecBriefV1 = { ...briefOf(), bottom: [{ text: 'Your move: decide on the pilot', ids: ['D9'], by: 'model' }] };
        expect(noteOf(brief, [{ text: 'Call Ben', owner: 'Louis' }])).toContain('## Bottom line\n\n- Your move: decide on the pilot\n- Your move: Call Ben\n');
    });
});

describe('words that look like structure', () => {
    const ODD = ['> quoted', '## Decided', '## Head · y', '# H', '```', '~~~js', 'a · b', '---', '- - [ ] z', '1. [x] a', 'a\n## Decided\n> b', '<!-- c', '<!-- /aio:meeting-glance -->', '## Next steps', '- [ ] d ^aio-aaaaaa'];
    const KINDS: Array<Row['kind']> = ['decision', 'announced', 'question', 'risk', 'proposed', 'later', 'next', 'told', 'inform-point', 'small', 'dropped'];
    it.each(ODD)('never stop the note, wherever they stand: %j', (odd) => {
        const header = { attendees: [odd], apologies: [odd], documents: [odd] };
        for (const kind of KINDS) expect(write(briefOf({ ...row(kind, odd, { owner: odd }), header })).kind, kind).toBe('write');
        expect(write(briefOf({ agenda: [odd, 'Pilot'], later: [{ text: odd, day: '2026-12-18' }, { text: odd, day: '', about: 'D9' }] }), [{ text: odd, owner: odd }, { text: odd, owner: 'Louis' }]).kind).toBe('write');
    });
});

describe('the guidance of an unclear layout', () => {
    it('says what to do for each cause', () => {
        const { nextStep } = en.guidance['meeting-note-layout-unclear'];
        const [two, lost, ...rest] = nextStep.split(/(?<=\.) /);
        expect(two).toMatch(/^If it has two Next steps headings, .*another name/);
        expect(lost).toMatch(/^If its properties lost aio-layout: brief, .*Repair/);
        expect(rest).toEqual([]);
    });
});
