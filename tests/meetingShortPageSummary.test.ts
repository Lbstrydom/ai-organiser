/** The short page as a summary to come back to: date and people on top, how each topic ended, own actions first. Invented data. */
import { describe, expect, it } from 'vitest';
import { finalizeBrief } from '../src/services/meetingPipeline/execBriefFinish';
import { buildLevels, type LevelsInput } from '../src/services/meetingPipeline/levelsBuild';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { renderLevelsBody } from '../src/services/meetingPipeline/levelsRender';
import { renderActions } from '../src/services/meetingPipeline/meetingNoteFormat';
import { actionLine } from '../src/services/meetingPipeline/meetingNoteFormat';
import { meetingTaskWire } from '../src/services/meetingPipeline/reviewModel';
import { readMeetingNote } from '../src/services/rhythm/openPoints';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { LEVELS_HEAD } from '../src/services/prompts/meetingLevelsPrompts';
import { getStyleSystemPrompt } from '../src/services/prompts/minutesPrompts';

const LINES = [
    { at: 60, speaker: 'Anna', text: 'We agreed the pilot site moves to the new supplier in spring.' },
    { at: 120, speaker: 'Ben', text: 'The budget for the workshop is still unclear and nobody has a figure.' },
    { at: 180, speaker: 'Anna', text: 'I will send the supplier list to Ben for the pilot.' },
];
const x = (rows: LevelsInput['input']['rows']): LevelsInput => ({
    input: { rows, later: [], agenda: [], header: { attendees: ['Anna', 'Ben'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Anna'] },
    source: { actionIds: [], unsure: [], briefParts: [] }, actions: [], lines: LINES as never, day: '2026-12-10',
});
const ROWS = [{ id: 'D1', kind: 'decision' as const, text: 'The pilot site moves to the new supplier', at: '1:00' }];
const REPLY = {
    in_short: [
        { text: 'The meeting settled the supplier for the pilot site.', ids: ['D1'] },
        { text: 'The workshop budget is still unclear.', ids: [] },
        { text: 'Penguins fly over Mars every Tuesday afternoon.', ids: [] },
    ],
    topics: [
        { title: 'Supplier', at: '1:00', end: { state: 'decided', text: 'The pilot site moves to the new supplier.', at: '1:00', ids: ['D1'] }, bullets: [{ lead: 'Anna', text: 'The move happens in spring.', at: '1:00', ids: [] }] },
        { title: 'Workshop budget', at: '2:00', end: { state: 'decided', text: 'The budget is settled.', at: '2:00', ids: [] }, bullets: [{ lead: 'Ben', text: 'Nobody has a figure for the workshop budget.', at: '2:00', ids: [] }] },
        { title: 'Lists', at: '3:00', end: { state: 'none' }, bullets: [{ lead: 'Anna', text: 'The supplier list goes to Ben.', at: '3:00', ids: [] }] },
    ],
};
const made = () => { const r = buildLevels(x(ROWS), REPLY); if (!r.ok) throw new Error(r.error); return r.value; };
const body = () => renderLevelsBody({ layout: 'levels', brief: made().brief, actions: [] }, { writeId: 'w1', myNames: ['Anna'] });

describe('the short page as a summary', () => {
    it('keeps each sentence of In short the talk bears out, and no other', () => {
        expect(made().brief.bottom.map((b) => b.text)).toEqual(['The meeting settled the supplier for the pilot site.', 'The workshop budget is still unclear.']);
    });
    it('puts the date and the people on top, once', () => {
        const md = body();
        expect(md.indexOf('**Attendees:** Anna, Ben')).toBeLessThan(md.indexOf('## In short'));
        expect(md.match(/\*\*Attendees:\*\*/g)).toHaveLength(1);
        expect(md).toContain('10 December 2026');
    });
    it('starts a topic with how it ended, never a decision the reading does not have', () => {
        const md = body();
        expect(md).not.toContain('The budget is settled');
        expect(md).toContain('> **No outcome stated.**');
    });
    const one = (end: object, bullet: string) => {
        const r = buildLevels(x(ROWS), { topics: [{ title: 'Supplier', at: '1:00', end, bullets: [{ lead: 'Anna', text: bullet, at: '1:00', ids: [] }] }] });
        return r.ok ? r.value.brief.levels!.topics : [];
    };
    it('says an outcome once: no outcome line when the matter stands decided above', () => {
        const md = body();
        expect(md).toContain('> [!note]- Supplier (01:00)\n> - **Anna:** The move happens in spring.');
        expect(md).not.toContain('**Decided.**');
        expect(md.match(/The pilot site moves to the new supplier/g)).toHaveLength(1);
    });
    it('marks a decision the meeting was only told about, not one it took', () => {
        const rows = [...ROWS, { id: 'D2', kind: 'announced' as const, text: 'The offer may go out with a disclaimer', at: '3:00' }];
        const r = buildLevels(x(rows), null);
        expect(r.ok && r.value.brief.sections.decided.map((l) => [l.id, l.label])).toEqual([['D1', undefined], ['D2', 'Decided before']]);
    });
    it('asks for no date where the action already says when', () => {
        const line = (text: string) => actionLine({ text, owner: 'Ben', awaited: true }, 'abc123', 'levels').includes('[due:: needed]');
        expect(['Map the sites, starting in January', 'Send the plan in Q3', 'Decide at the beginning of 2027', 'Call them next week'].map(line)).toEqual([false, false, false, false]);
        expect(['Send the supplier list', 'Tell Ben who joins the February visit'].map(line)).toEqual([true, true]);
    });
    it('does not say a label twice', () => {
        const rows = [...ROWS, { id: 'P1', kind: 'proposed' as const, text: 'Proposed to hold the workshop in spring', at: '2:00' }, { id: 'R1', kind: 'risk' as const, text: 'Risk: the budget is unclear', at: '2:00' }];
        const r = buildLevels(x(rows), null);
        const lines = r.ok ? [...r.value.brief.sections.open, ...r.value.brief.levels!.also] : [];
        expect(lines.map((l) => `${l.label}: ${l.text}`)).toEqual(expect.arrayContaining(['Proposed: To hold the workshop in spring', 'Risk: The budget is unclear']));
    });
    it('keeps a topic whose only line is its outcome', () => {
        const end = { state: 'open', text: 'The budget for the workshop is still unclear.', at: '2:00' };
        expect(one(end, end.text).map((t) => [t.title, t.bullets.length, t.end?.state])).toEqual([['Supplier', 0, 'open']]);
    });
    it('keeps a topic that came with an outcome and no line', () => {
        const r = buildLevels(x(ROWS), { topics: [{ title: 'Supplier', at: '1:00', end: { state: 'open', text: 'The budget for the workshop is still unclear.', at: '2:00' }, bullets: [] }] });
        expect(r.ok && r.value.brief.levels!.topics.map((t) => t.title)).toEqual(['Supplier']);
    });
    it('never calls open what only says a decision again', () => {
        const end = { state: 'open', text: 'The pilot site moves to the new supplier in spring.', at: '1:00' };
        expect(one(end, 'Nobody has a figure yet.')[0]?.end).toBeUndefined();
    });
    it('does not print again a row whose line the outcome took over', () => {
        const rows = [...ROWS, { id: 'P1', kind: 'inform-point' as const, text: 'The workshop budget is still unclear', at: '2:00' }];
        const text = 'The budget for the workshop is still unclear.';
        const r = buildLevels(x(rows), { topics: [{ title: 'Budget', at: '2:00', end: { state: 'open', text, at: '2:00' }, bullets: [{ lead: 'Ben', text, at: '2:00', ids: ['P1'] }] }] });
        expect(r.ok && r.value.brief.levels!.also.map((l) => l.id)).not.toContain('P1');
    });
    it('keeps no sentence of In short that is a decision word for word', () => {
        const r = buildLevels(x(ROWS), { in_short: [{ text: 'The pilot site moves to the new supplier.', ids: ['D1'] }, { text: 'The workshop budget is still unclear.', ids: [] }] });
        expect(r.ok && r.value.brief.bottom.map((b) => b.text)).toEqual(['The workshop budget is still unclear.']);
    });
    it('takes "decided" only from a decision about the same matter', () => {
        const end = { state: 'decided', text: 'The budget for the workshop is still unclear.', at: '2:00', ids: ['D1'] };
        expect(one(end, 'The move happens in spring.')[0].end).toBeUndefined();
    });
    it('counts no missing owner or date', () => {
        const note = `---\naio-layout: levels\n---\n${body()}`.replace('## Actions', '## Actions\n\n- [ ] **Book the room** [due:: needed] ^aio-abc123');
        const done = finalizeBrief(note, made().brief, ['Anna']);
        expect(done.ok).toBe(true);
        expect(done.ok ? done.value : '').not.toContain('Still needed');
    });
    it('lists own actions first, then those without an owner, then the others', () => {
        const md = renderActions([{ text: 'Theirs', owner: 'Ben' }, { text: 'Open', owner: '' }, { text: 'Mine', owner: 'Anna' }], { writeId: 'w', myNames: ['Anna'], grouped: true, lean: true, layout: 'levels' });
        expect(md.indexOf('Mine')).toBeLessThan(md.indexOf('Open'));
        expect(md.indexOf('Open')).toBeLessThan(md.indexOf('Theirs'));
    });
    it('asks for a date only when somebody waits for the task', () => {
        const md = renderActions([{ text: 'Waited for', owner: 'Ben', awaited: true }, { text: 'Own pace', owner: 'Ben' }], { writeId: 'w', myNames: ['Anna'], grouped: true, lean: true, layout: 'levels' });
        expect(md).toContain('**Waited for** [due:: needed]');
        expect(md).not.toContain('**Own pace** [due:: needed]');
        const settled = settleEvidence({ actions: [{ text: 'Send the supplier list to Ben', owner: 'Anna', state: 'agreed', awaited: 'yes', quote: 'I will send the supplier list to Ben', source_timecodes: ['3:00'] }] }, LINES as never, { levels: true });
        expect(settled.evidence.A1.awaited).toBe(true);
    });
    it('puts the why into the notes of the Google task', () => {
        const wire = meetingTaskWire({ text: 'Send the list', owner: 'Anna', kind: 'next_action', title: 'Pilot', recorded: '', noteLink: null, today: '2026-12-10', why: 'Ben cannot order without it' });
        expect(wire.notes).toContain('Why: Ben cannot order without it');
    });
    it('asks the model for the summary, the outcome, a task that stands alone and who waits', () => {
        for (const words of ['as many as the meeting needs and no more', '"end"']) expect(LEVELS_HEAD).toContain(words);
        const reading = (levels: boolean): string => getStyleSystemPrompt({ minutesStyle: 'standard', outputLanguage: 'English', evidence: true, ...(levels ? { levels: true } : {}) } as never);
        for (const words of ['understood on its own', '"awaited"']) { expect(reading(true)).toContain(words); expect(reading(false)).not.toContain(words); }
    });
});

describe('the exported document', () => {
    it('opens In short with the date and the people, and leaves nothing out', () => {
        const note = `---\naio-layout: levels\n---\n# Pilot\n\n${body()}`;
        const doc = parseMeetingDocument(note, { kind: 'meeting', basename: 'x', myNames: ['Anna'] });
        expect(doc.ok && doc.value.leftOut).toEqual([]);
        expect(doc.ok && JSON.stringify(doc.value.sections.find((s) => s.id === 'inShort'))).toContain('Attendees');
        const typed = parseMeetingDocument(note.replace('10 December 2026 ·', '### Private notes\n\n11 December 2026 · Mine alone\n\n10 December 2026 ·'), { kind: 'meeting', basename: 'x', myNames: ['Anna'] });
        expect(typed.ok && JSON.stringify(typed.value.sections)).not.toContain('Mine alone');
        expect(typed.ok && typed.value.leftOut).not.toEqual([]);
    });
});

describe('open from last time reads the new page', () => {
    it('gets the open points and the actions, and nothing from the top line or a topic', async () => {
        const open = { id: 'Q1', kind: 'question' as const, text: 'Who pays for the workshop room', at: '2:00' };
        const r = buildLevels(x([...ROWS, open]), REPLY);
        if (!r.ok) throw new Error(r.error);
        const actions = [{ text: 'Send the supplier list', owner: 'Anna' }, { text: 'Book the room', owner: '' }];
        const note = `---\naio-layout: levels\n---\n# Pilot\n\n${renderLevelsBody({ layout: 'levels', brief: r.value.brief, actions }, { writeId: 'w1', myNames: ['Anna'] })}`;
        const read = await readMeetingNote({ path: 'm.md', title: 'Pilot', day: '2026-12-10' }, 'm1', note);
        expect(read.points.map((p) => p.text)).toEqual(['Who pays for the workshop room']);
        expect(read.decided).toEqual(['The pilot site moves to the new supplier']);
        expect(read.actions.map((a) => [a.text, a.owner])).toEqual([['Send the supplier list', 'Anna'], ['Book the room', '']]);
    });
});
