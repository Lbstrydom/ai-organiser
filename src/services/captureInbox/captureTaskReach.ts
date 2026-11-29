/**
 * Will the inbox sweep read the tasks Accept is about to write? Asked before Accept, so the person is told plainly when
 * they will stay in the note and never be offered for Google Tasks. A keep-out match is not judged here: Accept refuses
 * those and writes nothing. Pure over what it is given.
 */
import { applyAccept, sectionBlocksTasks } from './enrichmentBlock';
import { sweepSkipReason, type SweepScope } from '../inboxSweep/sweepScope';
import { hasMachineText } from './captureJournal';
import { taskTexts } from './spokenTasks';
import type { CaptureEntry } from './captureTypes';

/** `section-exists`: the note already has a task section, so these would not be written at all. */
export type TaskReach = 'section-exists' | 'sweep-off' | 'too-long' | 'skip-folder' | 'source-link' | 'unknown';

export interface TaskReachDeps {
    sweepOn(): boolean;
    /** The longest note the sweep reads */
    maxChars(): number;
    scope(): SweepScope;
    readNote(path: string): Promise<string | null>;
}

/** Why the sweep will not read these tasks, or null when it will (or there is none). Never rejects. */
export async function taskReach(deps: TaskReachDeps, entry: CaptureEntry, tasks: readonly string[]): Promise<TaskReach | null> {
    const lines = taskTexts(tasks);
    if (!hasMachineText(entry) || lines.length === 0) return null;
    try {
        // A bare recording gets a companion note beside it, holding the embed and what Accept writes.
        const bare = entry.hasNote === false;
        const current = bare ? `![[${entry.id}]]\n` : await deps.readNote(entry.id);
        if (current !== null && sectionBlocksTasks(current, lines)) return 'section-exists';
        if (!deps.sweepOn()) return 'sweep-off';
        if (current === null) return 'unknown';
        const written = applyAccept(current, entry.uid ?? entry.id, { machineText: entry.text ?? '', proposal: entry.proposal ?? { title: '', tags: [], folder: null }, source: entry.source ?? 'transcript', tasks: lines });
        if (!written.ok) return 'unknown';
        if (written.value.text.length > deps.maxChars()) return 'too-long';
        return sweepSkipReason(bare ? `${entry.id}.md` : entry.id, written.value.text, deps.scope());
    } catch {
        return 'unknown';
    }
}
