/** The outbox task of the two choices, built from the same payload builder every meeting action uses. Pure. */
import { sweepLineText } from '../inboxSweep/sweepLineText';
import type { ApprovedTask } from '../inboxSweep/sweepLedger';
import { meetingTaskWire } from './reviewModel';

type Wire = ReturnType<typeof meetingTaskWire>;
type ChoiceTask = Pick<ApprovedTask, 'text' | 'kind' | 'wire' | 'sourcePath' | 'projectId'>;

/** Someday: the action's words with no date; the report line says so, and no reader takes it for a next action. */
export const somedayTask = (words: string, meetingPath: string, wire: Wire): ChoiceTask => ({
    text: sweepLineText({ kind: 'someday_maybe', text: words }, false), kind: 'someday_maybe', sourcePath: meetingPath, wire: { title: wire.title, notes: wire.notes },
});

/** A project's first step: only the step is the task; the project and the result it serves stand in its notes. */
export function stepTask(input: { step: string; words: string; project: { aioId: string; path: string; name: string }; wire: Wire }): ChoiceTask {
    const clean = (s: string, n: number): string => s.replace(/\s+/g, ' ').trim().slice(0, n);
    const notes = [`Project: ${clean(input.project.name, 120)}`, `Result: ${clean(input.words, 300)}`, input.wire.notes].join('\n');
    return { text: input.step, kind: 'next_action', sourcePath: input.project.path, projectId: input.project.aioId, wire: { title: input.wire.title, notes } };
}
