/**
 * The person's notes file of a meeting (`myNotes.ts`), in the vault: found beside the transcript or by its `aio-notes-of` property, read,
 * and added to. An addition is written only while the file is still what was read, and only when what is written can be read back; a
 * failed write leaves the file as it was. One addition at a time per meeting. Every effect is a port, and a port that throws becomes an
 * error Result here: both public methods always resolve, never reject.
 */
import { Result, err, ok } from '../../../core/result';
import { logger } from '../../../utils/logger';
import { appendEntries, notesPath, parseMyNotes, type MyNoteEntry, type MyNotes } from './myNotes';

export const NOTES_UNREADABLE = 'meeting-notes-unreadable';
export const NOTES_CHANGED = 'meeting-notes-changed';
export const NOTES_WRITE_FAILED = 'meeting-notes-write-failed';

export interface MyNotesPorts {
    readText(path: string): Promise<Result<string | null>>;
    exists(path: string): Promise<boolean>;
    /** Asks whether the folder is protected, at that moment; refuses a path that exists */
    create(path: string, text: string): Promise<Result<void>>;
    /** Only while the text is still `baseline` */
    change(path: string, baseline: string, text: string): Promise<Result<void>>;
    /** Paths whose properties say they hold the notes of the meeting: for a file that was renamed or moved */
    found(meetingId: string): string[];
}

export interface MyNotesFile { path: string; text: string; value: MyNotes }
export interface NotesMeeting { meetingId: string; transcriptPath: string }

export class MyNotesStore {
    private readonly running = new Map<string, Promise<unknown>>();

    constructor(private readonly p: MyNotesPorts) {}

    /** The notes of a meeting, or null when there are none. Two files for one meeting is an error: which one counts cannot be said. */
    async read(m: NotesMeeting): Promise<Result<MyNotesFile | null>> {
        try {
            return await this.readNow(m);
        } catch (e) {
            logger.warn('MeetingPipeline', `Could not read the notes of a meeting: ${e instanceof Error ? e.message : String(e)}`);
            return err(NOTES_UNREADABLE);
        }
    }

    private async readNow({ meetingId, transcriptPath }: NotesMeeting): Promise<Result<MyNotesFile | null>> {
        const own = notesPath(transcriptPath);
        const paths = [...new Set([...((await this.p.exists(own)) ? [own] : []), ...this.p.found(meetingId)])];
        const files: MyNotesFile[] = [];
        for (const path of paths) {
            const text = await this.p.readText(path);
            if (!text.ok) return err(NOTES_UNREADABLE);
            if (text.value === null) continue;
            const value = parseMyNotes(text.value);
            // Beside the transcript but not a notes file of this meeting: not ours, and never overwritten.
            if (value === null) { if (path === own) return err(NOTES_UNREADABLE); continue; }
            if (value.meetingId === meetingId) files.push({ path, text: text.value, value });
            else if (path === own) return err(NOTES_UNREADABLE);
        }
        if (files.length > 1) return err(NOTES_UNREADABLE);
        return ok(files[0] ?? null);
    }

    /** Where the notes of a meeting stand, or will: links written into the file lead from there. */
    async pathOf(m: NotesMeeting): Promise<Result<string>> {
        const now = await this.read(m);
        return now.ok ? ok(now.value?.path ?? notesPath(m.transcriptPath)) : err(now.error);
    }

    /** Add entries at the end. One already there (by id) is skipped, so a retry adds nothing twice. `added`: how many were new. */
    append(m: NotesMeeting, entries: readonly MyNoteEntry[]): Promise<Result<{ added: number; path: string }>> {
        return this.inTurn(m, () => this.appendNow(m, entries));
    }

    /**
     * Change the file as a whole: `next` gets its text (null: there is none yet) and gives the new one, or null for no change. Used for a note
     * that joins the meeting, whose text goes in as it is. Read back before it counts: `text` is the file as it stands afterwards.
     */
    rewrite(m: NotesMeeting, next: (text: string | null) => string | null): Promise<Result<{ path: string; text: string | null }>> {
        return this.inTurn(m, async () => {
            const now = await this.read(m);
            if (!now.ok) return err(now.error);
            const path = now.value?.path ?? notesPath(m.transcriptPath);
            const text = next(now.value?.text ?? null);
            if (text === null || text === now.value?.text) return ok({ path, text: now.value?.text ?? null });
            if (parseMyNotes(text)?.meetingId !== m.meetingId) return err(NOTES_UNREADABLE);
            const written = now.value === null ? await this.p.create(path, text) : await this.p.change(path, now.value.text, text);
            if (!written.ok) return err(['exists', 'stale', 'baseline-changed'].includes(written.error) ? NOTES_CHANGED : written.error);
            const back = await this.p.readText(path);
            return back.ok && back.value === text ? ok({ path, text }) : err(NOTES_CHANGED);
        });
    }

    private inTurn<T>(m: NotesMeeting, job: () => Promise<Result<T>>): Promise<Result<T>> {
        const before = this.running.get(m.meetingId) ?? Promise.resolve();
        const run = before.catch(() => undefined).then(async (): Promise<Result<T>> => {
            try {
                return await job();
            } catch (e) {
                logger.warn('MeetingPipeline', `Could not add to the notes of a meeting: ${e instanceof Error ? e.message : String(e)}`);
                return err(NOTES_WRITE_FAILED);
            }
        });
        this.running.set(m.meetingId, run);
        return run.finally(() => { if (this.running.get(m.meetingId) === run) this.running.delete(m.meetingId); });
    }

    private async appendNow(m: NotesMeeting, entries: readonly MyNoteEntry[]): Promise<Result<{ added: number; path: string }>> {
        const now = await this.read(m);
        if (!now.ok) return err(now.error);
        const path = now.value?.path ?? notesPath(m.transcriptPath);
        const next = appendEntries(now.value?.text ?? null, m.meetingId, entries);
        if (next === null) return err(NOTES_UNREADABLE);
        if (next.added.length === 0) return ok({ added: 0, path });
        // What cannot be read back must not be written.
        const check = parseMyNotes(next.text);
        if (check === null || next.added.some((e) => !check.entries.some((c) => c.id === e.id))) return err(NOTES_UNREADABLE);
        const written = now.value === null ? await this.p.create(path, next.text) : await this.p.change(path, now.value.text, next.text);
        // The write seam may refuse a changed file before its recompute runs ('baseline-changed'): changed all the same.
        if (!written.ok) return err(['exists', 'stale', 'baseline-changed'].includes(written.error) ? NOTES_CHANGED : written.error);
        return ok({ added: next.added.length, path });
    }
}
