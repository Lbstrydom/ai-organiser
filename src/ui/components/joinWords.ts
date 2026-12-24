/** What is said about a note that joins its meeting: what is in it, what a join did, what taking it back did. One wording for every window. */
import type AIOrganiserPlugin from '../../main';
import type { Joined, Undone } from '../../services/meetingPipeline/join/joinNote';
import type { Evidence } from '../../services/meetingPipeline/join/placeholders';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { plural } from '../../utils/plural';

type T = AIOrganiserPlugin['t'];

export function noteSays(t: T, n: { files: number; /** Of these, not on this device yet */ missing?: number; lines: number; tasks: number; by: Evidence | null; sameDay?: boolean }): string {
    const j = t.meetingJoin;
    const counts = [[n.files, j.fileCount], [n.lines, j.lineCount], [n.tasks, j.taskCount]] as const;
    return [...counts.filter(([c]) => c > 0).map(([c, text]) => plural(text, c)), n.missing ? plural(j.notHereYet, n.missing) : '', n.sameDay ? j.madeSameDay : n.by === null ? '' : j.by[n.by]].filter(Boolean).join(' · ');
}

/** `written`: the note has its summary already, so nothing more comes with it. */
export function joinedSays(t: T, done: Joined, written: boolean): string[] {
    const j = t.meetingJoin;
    const title = (text: string): string => text.replace('{title}', () => done.title);
    const tasks = done.tasks.length > 0 ? plural(j.joinedTasks, done.tasks.length) : plural(written ? j.tasksInNotes : j.tasksLater, done.found);
    return [
        done.trashed ? title(done.again === 'nothing' ? j.joinedNothing : done.again === 'more' ? j.joinedMore : j.joined) : title(j.joinedKept).replace('{reason}', () => formatGuidance(describeError(t, done.why ?? ''))),
        ...(done.found === 0 ? [] : [tasks]),
    ];
}

export const undoneSays = (t: T, u: Undone): string =>
    [u.left > 0 ? plural(t.meetingJoin.undoneLeft, u.left) : t.meetingJoin.undone, u.kept ? t.meetingJoin.undoneKept : ''].filter(Boolean).join(' ');

/** "Done": what of the note is on this device, and what is still on its way from another one. */
export function doneSays(t: T, files: { here: number; missing: number }): string {
    const j = t.meetingJoin;
    return [files.here > 0 ? j.doneHere.replace('{files}', () => plural(j.fileCount, files.here)) : j.done, files.missing > 0 ? plural(j.doneMissing, files.missing) : ''].filter(Boolean).join(' ');
}
