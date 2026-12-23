/**
 * Which lines of a meeting note the app wrote, so the window that shows a remade note can say which lines that go may be the person's.
 * Kept beside the other work files as words with their count, never in the note. It counts only for the very write whose id the note's own
 * marker carries: a record that was not saved, is of another write or came from another computer says nothing, and the window then says
 * that it cannot tell. Nothing here can fail the note.
 */
import { countWords } from '../../utils/changeResult';
import { isRecord } from '../../utils/typeGuards';
import { GLANCE_OPEN, VOICE_OPEN } from './meetingNoteFormat';
import { linesOutsideCode } from './meetingNoteWriter';
import { kindOf, parseObject, writeWhole, type RecordPorts } from './meetingRecord';

/** More lines than any real note; one with more is not recorded */
const MAX_LINES = 5000;
const linesName = (meetingId: string): string => `${meetingId}.lines.json`;

/** The id of the write that made the note's own block, in any layout */
export function noteWriteId(note: string): string | null {
    const open = linesOutsideCode(note).find((l) => l.startsWith(GLANCE_OPEN) || l.startsWith(VOICE_OPEN));
    return open === undefined ? null : /\bwrite=([^\s>]+)/.exec(open)?.[1] ?? null;
}

/** How often the app wrote each line of this note, or null when that is not known. */
export async function appLinesOf(p: Pick<RecordPorts, 'files'>, meetingId: string, note: string): Promise<Map<string, number> | null> {
    try {
        const writeId = noteWriteId(note);
        const r = parseObject(await p.files.read(linesName(meetingId)));
        if (writeId === null || !r || r.v !== 1 || r.meetingId !== meetingId || r.writeId !== writeId || !isRecord(r.lines)) return null;
        const lines = Object.entries(r.lines);
        return lines.every(([, n]) => Number.isInteger(n) && (n as number) > 0) ? new Map(lines as Array<[string, number]>) : null;
    } catch { return null; }
}

/**
 * After a write of the app: what it added is the app's, and what stood there already stays whose it was. Of a line that stood there more
 * often before, the app's are taken to be the ones that went. `old`: what was known of `before`.
 */
export function appLinesAfter(before: string, after: string, old: ReadonlyMap<string, number> | null): Map<string, number> {
    const was = countWords(before);
    const out = new Map<string, number>();
    for (const [words, n] of countWords(after)) {
        const had = was.get(words) ?? 0;
        const known = old?.get(words) ?? 0;
        const mine = n > had ? known + n - had : Math.max(0, known - (had - n));
        if (mine > 0) out.set(words, Math.min(mine, n));
    }
    return out;
}

export async function keepAppLines(p: Omit<RecordPorts, 'sha'>, meetingId: string, before: string, after: string): Promise<void> {
    try {
        const writeId = noteWriteId(after);
        if (writeId === null || before === after) return;
        const lines = appLinesAfter(before, after, await appLinesOf(p, meetingId, before));
        if (lines.size > MAX_LINES) { await p.files.remove(linesName(meetingId)); return; }
        await writeWhole(p.files, linesName(meetingId), JSON.stringify({ v: 1, meetingId, writeId, lines: Object.fromEntries(lines) }));
    } catch (e) { p.log(`The lines the app wrote could not be kept (${kindOf(e)})`); }
}
