/** Someone who gets a task without being in the meeting stays its owner in everything made from the note. */
import { vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { actionsOf } from '../src/services/meetingPipeline/meetingDocs/meetingDocumentsService';
import { promptOf } from '../src/services/meetingPipeline/meetingDocs/taskCompare';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { renderNoteBody } from '../src/services/meetingPipeline/meetingNoteFormat';
import { speakersOfActions } from '../src/services/meetingPipeline/people/namesForMeeting';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import { validateMinutesJSON } from '../src/services/validators/minutesValidator';

const LINES = [
    { at: 10, speaker: 'Speaker 3', text: "Viktor will draw the plan and we'll go through." },
    { at: 20, speaker: 'Speaker 3', text: 'Right now, Viktor is busy with the pond.' },
];

it('the validator, the note, the list of my actions, the task comparison and Word all keep the name', () => {
    const settled = settleEvidence({ actions: [{ text: 'Draw the plan', owner: 'Speaker 3', quote: LINES[0].text, source_timecodes: ['00:10'], state: 'agreed' }] }, LINES, { participants: ['Speaker 3'] });
    const checked = validateMinutesJSON(settled.json, { useGTD: false, participants: ['Speaker 3'] });
    const actions = checked.data.actions.map((a) => ({ text: a.text, owner: a.owner }));
    expect(actions).toEqual([{ text: 'Draw the plan', owner: 'Viktor' }]);

    const note = `---\naio-meeting-id: 00000000-0000-4000-8000-000000000001\naio-note-type: meeting\nsource: plaud\nrecorded: 2026-03-04\n---\n\n# Garden\n\n${renderNoteBody({
        kind: 'meeting', glance: { purpose: 'Plan', coreIssue: 'Pond', keyFacts: [], options: [], nextSteps: [] } as never, actions, minutes: '',
    }, { writeId: 'w1', myNames: ['Anna'], newId: () => 'abc123' })}`;
    expect(parseMeetingActions(note, ['Anna'], false).lines.map((l) => [l.heading, l.ownerKind])).toEqual([['Viktor', 'other']]);
    const read = actionsOf(note);
    if (!read.ok) throw new Error(read.error);
    const open = read.value;
    expect(open.map((a) => a.owner)).toEqual(['Viktor']);
    expect(promptOf({ kind: 'pairs', actions: open, rows: [] } as never)).toContain('| for: Viktor');
    const doc = parseMeetingDocument(note, { kind: 'meeting', basename: 'Garden', myNames: ['Anna'] });
    expect(doc.ok && doc.value.sections.flatMap((s) => (s.id === 'actions' ? s.actions.map((a) => a.owner) : []))).toEqual(['Viktor']);

    // Naming the speaker who said it later does not take the task along.
    expect(speakersOfActions(actions, [{ label: 'Speaker 3', name: 'Ben' }] as never)).toEqual([[]]);
});
