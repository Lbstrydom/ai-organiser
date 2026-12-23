/** An invented meeting written as a note in levels, through the real writer. */
import { planWrite } from '../../src/services/meetingPipeline/meetingNoteWriter';
import { codeLevelsBrief } from '../../src/services/meetingPipeline/levelsBuild';
import type { BriefInput, ExecBriefV1, Row } from '../../src/services/meetingPipeline/execBrief';
import type { BriefMeetingContent, MeetingAction } from '../../src/services/meetingPipeline/meetingNoteFormat';

export const ID = '00000000-0000-4000-8000-000000000001';
export const MINE = ['Anna Berg'];
export const FRONT = `---\naio-meeting-id: ${ID}\naio-note-type: meeting\nsource: plaud\nrecorded: 2026-12-10\n---\n`;

export const ACTIONS: MeetingAction[] = [
    { text: 'Order the hedge plants', owner: 'Anna', due: '2026-12-18', awaited: true, at: '02:10', why: 'The planting window closes soon.' },
    { text: 'Ask for a quote on the fence', owner: 'Ben', at: '03:00', why: 'Ben knows the supplier.', away: true, awaited: true },
    { text: 'Book the hall', owner: '', at: '04:00', awaited: true },
    { text: 'Tidy the shed', owner: 'Ben', at: '05:00', dueSaid: true },
];
export const ROWS: Row[] = [
    { id: 'D1', kind: 'decision', text: 'The hedge is planted in spring', at: '01:00' },
    { id: 'Q1', kind: 'question', text: 'Who pays for the water', at: '01:30' },
    { id: 'P1', kind: 'inform-point', text: 'The shed roof leaks', at: '06:00' },
    ...ACTIONS.map((a, i): Row => ({ id: `A${i + 1}`, kind: 'action', text: a.text, owner: a.owner, at: a.at })),
];
export const INPUT: BriefInput = { rows: ROWS, later: [], agenda: [], header: { attendees: ['Anna Berg'], apologies: [], documents: [] }, checks: '', shape: '', reader: MINE };

export function briefOf(kind: 'levels' | 'info', input: BriefInput = INPUT, asked: ReadonlySet<string> = new Set()): ExecBriefV1 {
    const made = codeLevelsBrief(input, kind, asked);
    if (!made.ok) throw new Error(made.error);
    return made.value;
}

export function levelsNote(over: { layout?: 'levels' | 'info'; actions?: MeetingAction[]; brief?: ExecBriefV1; myNames?: string[] } = {}): string {
    const layout = over.layout ?? 'levels';
    const content: BriefMeetingContent = { kind: 'meeting', layout, brief: over.brief ?? briefOf(layout), actions: over.actions ?? ACTIONS };
    let n = 0;
    const plan = planWrite(`${FRONT}\n![[Recordings/x.mp3]]\n`, { meetingId: ID, kind: 'meeting' }, content,
        { writeId: 'w1', myNames: over.myNames ?? MINE, newId: () => `a0000${n++}`, transcriptPath: 'AI Organiser/Transcripts/x.md' });
    if (plan.kind !== 'write') throw new Error(JSON.stringify(plan));
    return plan.text;
}
