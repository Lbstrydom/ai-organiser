/**
 * The file with what a person added to a meeting (`addedTranscript.ts`), in the vault of the computer that writes the note. Finds it,
 * writes it, and gives a summary its lines. While it is being changed together with the answer about the names, no summary starts and no
 * note is written; when the answer is not stored the file is put back. Every effect is a port.
 */
import { Result, err, ok } from '../../core/result';
import { addedPath, addedText, applyAdded, parseAdded, renderAdded, transcriptText, withoutApplied, type AddedTranscript } from './addedTranscript';
import type { Applied } from './confirmPlan';
import type { TranscriptLine } from './transcriptFile';
import { logger } from '../../utils/logger';

export const ADDED_UNREADABLE = 'meeting-transcript-added-unreadable';
export const ADDED_STALE = 'meeting-transcript-added-stale';
/** The file could not be put back: what was ticked is kept, the names are not */
export const NAMES_NOT_STORED = 'meeting-transcript-names-not-stored';
export const ADDED_CHANGED = 'meeting-names-transcript-changed';

export interface AddedPorts {
    readText(path: string): Promise<Result<string | null>>;
    exists(path: string): Promise<boolean>;
    /** Each of the three asks whether the folder is protected, at that moment */
    create(path: string, text: string): Promise<Result<void>>;
    /** Only while the text is still `baseline` */
    change(path: string, baseline: string, text: string): Promise<Result<void>>;
    /** Only while the text is still `baseline` */
    trash(path: string, baseline: string): Promise<Result<void>>;
    /** Paths whose properties say they belong to the meeting: for a file that was renamed or moved */
    found(meetingId: string): string[];
    /** The keep-out rules, for the note and this text */
    allowed(notePath: string, text: string): boolean;
    sha(text: string): Promise<string>;
}

/** `text`: exactly what is in the file. `sha256`: of all that a summary is made from, so without what the note was made with */
export interface AddedFile { path: string; text: string; sha256: string; value: AddedTranscript }
interface Meeting { meetingId: string; transcriptPath: string }

export class AddedTranscriptStore {
    /** Meetings whose file and answer are being stored right now */
    private readonly changing = new Map<string, Promise<unknown>>();
    /** What the file was when it was last looked at; undefined: there is none */
    private readonly last = new Map<string, string | undefined>();

    constructor(private readonly p: AddedPorts) {}

    private sha(text: string): Promise<string> { return this.p.sha(withoutApplied(text)); }

    /** The file of a meeting, or null. One that is there twice or cannot be understood is an error: half of it is never used. */
    async read({ meetingId, transcriptPath }: Meeting): Promise<Result<AddedFile | null>> {
        const own = addedPath(transcriptPath);
        const paths = [...new Set([...((await this.p.exists(own)) ? [own] : []), ...this.p.found(meetingId)])];
        const files: AddedFile[] = [];
        for (const path of paths) {
            const text = await this.p.readText(path);
            if (!text.ok) return err(ADDED_UNREADABLE);
            if (text.value === null) continue;
            const value = parseAdded(text.value);
            if (value === null) return err(ADDED_UNREADABLE);
            // Beside the transcript, but about another meeting: not ours.
            if (value.meetingId === meetingId) files.push({ path, text: text.value, sha256: await this.sha(text.value), value });
        }
        if (files.length > 1) return err(ADDED_UNREADABLE);
        this.last.set(meetingId, files[0]?.sha256);
        return ok(files[0] ?? null);
    }

    /** What a summary is made from. `used` goes with its text, so a later change of the file is seen before the note is written. */
    async apply(m: Meeting & { notePath: string }, lines: TranscriptLine[], readRaw: () => Promise<TranscriptLine[] | null>): Promise<Result<{ lines: TranscriptLine[]; used?: string }>> {
        await this.settled(m.meetingId);
        const file = await this.read(m);
        if (!file.ok) return err(file.error);
        if (file.value === null) return ok({ lines });
        const raw = await readRaw();
        if (raw === null) return err('plaud-process-transcribe-failed');
        const { value, sha256 } = file.value;
        if (raw.length !== lines.length || (await this.p.sha(transcriptText(raw))) !== value.transcriptSha256) return err(ADDED_STALE);
        if (!this.p.allowed(m.notePath, addedText(value))) return err('plaud-process-kept-out');
        return ok({ lines: applyAdded(value, raw, lines), used: sha256 });
    }

    /** Before a note is written: look again, so that `counts` speaks about now. */
    async refresh(m: Meeting): Promise<AddedFile | null> {
        await this.settled(m.meetingId);
        const file = await this.read(m);
        // Not readable now: no text made with it may be written.
        if (!file.ok) this.last.set(m.meetingId, ADDED_UNREADABLE);
        return file.ok ? file.value : null;
    }
    /**
     * The note was written with the file as it was at `used`: say so in it. Only while it still is that file. A failure loses nothing: the
     * next Confirm finds that the note is not known to have it, and does it again.
     */
    async noteMade(m: Meeting, used: string, applied: Applied): Promise<Result<void>> {
        await this.settled(m.meetingId);
        const file = await this.read(m);
        if (!file.ok) return err(file.error);
        if (file.value?.sha256 !== used) return err(ADDED_CHANGED);
        const text = renderAdded({ ...file.value.value, applied });
        // A file that was put in another form by hand stays as it is.
        if (text === file.value.text) return ok(undefined);
        return withoutApplied(text) === withoutApplied(file.value.text) ? this.p.change(file.value.path, file.value.text, text) : err(ADDED_CHANGED);
    }
    /** Whether a text made with `used` (undefined: without a file) is still the right one. Asked in the same step as the write. */
    counts(meetingId: string, used: string | undefined): boolean {
        return !this.changing.has(meetingId) && this.last.get(meetingId) === used;
    }
    private async settled(meetingId: string): Promise<void> {
        for (let now = this.changing.get(meetingId); now; now = this.changing.get(meetingId)) await now.catch(() => undefined);
    }

    /**
     * Store `next` (null: nothing is added any more) and then run `then`; when that fails the file is put back. `opened`: the text the
     * person was looking at, null when there was no file. `changed`: what a summary is made from is not the same any more.
     * One at a time for a meeting: the next waits for the one before it.
     */
    async change<T>(m: Meeting, opened: string | null, next: AddedTranscript | null, then: () => Promise<Result<T>>): Promise<Result<{ changed: boolean; value: T }>> {
        // In the list before anything is awaited, so two that start together cannot run together.
        const before = this.changing.get(m.meetingId) ?? Promise.resolve();
        const run = before.catch(() => undefined).then(() => this.changeOnce(m, opened, next, then));
        this.changing.set(m.meetingId, run);
        try { return await run; } finally { if (this.changing.get(m.meetingId) === run) this.changing.delete(m.meetingId); }
    }

    private async changeOnce<T>(m: Meeting, opened: string | null, next: AddedTranscript | null, then: () => Promise<Result<T>>): Promise<Result<{ changed: boolean; value: T }>> {
        const now = await this.read(m);
        if (!now.ok) return err(now.error);
        const there = now.value?.text ?? null;
        const same = (a: string | null, b: string | null): boolean => (a === null || b === null ? a === b : withoutApplied(a) === withoutApplied(b));
        if (!same(there, opened)) return err(ADDED_CHANGED);
        const path = now.value?.path ?? addedPath(m.transcriptPath);
        const text = next === null ? null : renderAdded({ ...next, applied: now.value?.value.applied });
        // What cannot be read back must not be written: the meeting would be stuck with it.
        if (text !== null && parseAdded(text) === null) return err(ADDED_UNREADABLE);
        const put = async (from: string | null, to: string | null): Promise<Result<void>> => {
            if (from === to) return ok(undefined);
            if (from === null) return to === null ? ok(undefined) : this.p.create(path, to);
            return to === null ? this.p.trash(path, from) : this.p.change(path, from, to);
        };
        const stored = await put(there, text);
        if (!stored.ok) return err(stored.error === 'exists' || stored.error === 'stale' ? ADDED_CHANGED : stored.error);
        const done = await then().catch((e: unknown): Result<T> => {
            logger.error('MeetingPipeline', 'The names of a meeting could not be stored', e);
            return err('meeting-people-not-saved');
        });
        const back = done.ok ? null : await put(text, there);
        const kept = back !== null && !back.ok ? text : done.ok ? text : there;
        this.last.set(m.meetingId, kept === null ? undefined : await this.sha(kept));
        if (back !== null && !back.ok) return err(NAMES_NOT_STORED);
        return done.ok ? ok({ changed: !same(text, there), value: done.value }) : err(done.error);
    }
}
