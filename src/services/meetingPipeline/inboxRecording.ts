/**
 * A recording found in the meeting inbox folder becomes a claimed note and a `queued` journal entry; from there it is a recording like
 * any other. The file itself is only ever read: never moved, renamed or deleted.
 *
 * Write order: entry `importing` -> claimed note -> entry `queued`. The queue never runs an `importing` entry, so nothing starts from a
 * state that was not saved, and `settleInboxClaims` settles one that was interrupted, from what is in the vault.
 * Pure of Obsidian: every effect is a port.
 */
import { Result, err, ok } from '../../core/result';
import { displayTitle, fileTitle } from '../plaudImport/plaudParse';
import { isMeetingNote } from './meetingClaim';
import { advance, isInboxKey, type InboxOrigin, type JournalEntry, type ProcessingJournal } from './processingJournal';
import { titleAndDate, uniquePath } from './transcriptImport';

/** A file in the folder, as the vault lists it. */
export interface InboxFile {
    path: string;
    /** The name without its extension */
    basename: string;
    extension: string;
    size: number;
    mtime: number;
}

export interface InboxRecordingPorts {
    journal: { get(): ProcessingJournal; save(next: ProcessingJournal): Promise<Result<void>> };
    /** The queue is working on this entry right now */
    isRunning(key: string): boolean;
    /** The settings this look started with still hold */
    still(): boolean;
    importFolder(): string;
    /** Protected folders and the keep-out rules allow writing and reading this note */
    notePathAllowed(path: string): boolean;
    ensureFolder(folder: string): Promise<Result<void>>;
    exists(path: string): Promise<boolean>;
    /** Create a new note; `exists` when the path is taken. Refuses protected folders itself. */
    createNote(path: string, text: string): Promise<Result<void>>;
    readText(path: string): Promise<Result<string | null>>;
    uuid(): string;
    now(): Date;
}

/** Not a fault: the settings changed, or the queue holds the entry. The next look decides again. */
export const INBOX_NOT_NOW = 'meeting-inbox-not-now';

/** The journal key of an inbox recording: by content, so a copy or a re-drop of the same file is recognised. */
export const inboxKey = (sha256: string): string => `ia_${sha256.slice(0, 32)}`;

/** Some entry, from any source, already has this content. */
export const knownContent = (journal: ProcessingJournal, sha256: string): boolean => Object.values(journal.entries).some((e) => e.audioSha256 === sha256);

const TEAMS_OR_ZOOM = /GMT\d{8}-\d{6}|\d{8}_\d{6}[\s_-]*Meeting (?:Recording|Transcript)$/i;
const BARE_DATE = /(^|\D)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/;

/** Title and date from the file name (phone recorders write `Recording_20261215_093000`), else the file's own date. */
export function recordingTitleAndDate(basename: string, mtime: number): { title: string; recorded: string } {
    const name = TEAMS_OR_ZOOM.test(basename) ? basename : basename.replace(BARE_DATE, '$1$2-$3-$4');
    return titleAndDate(name, '', mtime, 'transcript');
}

/** The note a recording starts as: claimed from its first byte, a heading, and the recording embedded from where it is. */
export function inboxNoteText(origin: Pick<InboxOrigin, 'title' | 'recorded'>, meetingId: string, audioPath: string): string {
    return `---\nsource: recording\nrecorded: ${origin.recorded}\naio-meeting-id: ${meetingId}\naio-note-type: meeting\n---\n\n# ${displayTitle(origin.title)}\n\n![[${audioPath}]]\n`;
}

/** Stages in which an entry without a transcript may be given other content: nothing is running and nothing was paid for. */
const REPLACEABLE = new Set(['queued', 'failed', 'kept-out']);

/** The live entry is still the claim that was judged, and still one that may be given other content. */
const stillIncomplete = (now: JournalEntry, before: JournalEntry): boolean => now.meetingId === before.meetingId && !now.transcriptPath && REPLACEABLE.has(now.stage);

/** An earlier, incomplete version of this file: claimed at the same path, never transcribed. */
const incompleteClaim = (journal: ProcessingJournal, path: string): JournalEntry | undefined =>
    Object.values(journal.entries).find((e) => isInboxKey(e.plaudId) && e.audioPath === path && !e.transcriptPath && REPLACEABLE.has(e.stage));

/**
 * Claim one recording whose content hash is `sha256`. `ok(null)` = its content is already known, nothing was done. A file that was
 * claimed while it was still arriving gives its note and meeting id to the complete one.
 */
export async function claimInboxRecording(file: InboxFile, sha256: string, p: InboxRecordingPorts): Promise<Result<{ notePath: string } | null>> {
    // The note embeds the file by its path: these characters would break the link.
    if (/[[\]|#^]/.test(file.path)) return err('meeting-inbox-name');
    const key = inboxKey(sha256);
    const origin: InboxOrigin = { ...recordingTitleAndDate(file.basename, file.mtime), size: file.size, mtime: file.mtime };

    const before = incompleteClaim(p.journal.get(), file.path);
    if (before) {
        const note = await p.readText(before.notePath);
        if (!note.ok) return err(note.error);
        if (note.value !== null && isMeetingNote(note.value)?.meetingId === before.meetingId) {
            // Protected or kept out since it was made: it is not taken up again.
            if (!p.notePathAllowed(before.notePath)) return err('meeting-inbox-kept-out');
            // From here to the save there is no await, and the queue marks an entry running the same way: one of the two comes first.
            const j = p.journal.get();
            const now = j.entries[before.plaudId];
            if (!p.still() || !now || !stillIncomplete(now, before) || p.isRunning(before.plaudId)) return err(INBOX_NOT_NOW);
            if (knownContent(j, sha256)) return ok(null);
            const taken: JournalEntry = {
                plaudId: key, meetingId: now.meetingId, kind: now.kind, kindSource: now.kindSource, notePath: now.notePath, audioPath: file.path, audioSha256: sha256,
                stage: 'importing', attempts: 0, at: p.now().toISOString(), inbox: origin,
            };
            delete j.entries[before.plaudId];
            j.entries[key] = taken;
            const saved = await p.journal.save(j);
            if (!saved.ok) return err(saved.error);
            const queued = await queueClaim(taken, p);
            return queued.ok ? ok({ notePath: taken.notePath }) : err(queued.error);
        }
    }

    const folder = p.importFolder();
    const notePath = await uniquePath(folder, `${origin.recorded} ${fileTitle(origin.title)}`, key.slice(-6), (x) => p.exists(x));
    if (!notePath) return err('meeting-transcript-name-taken');
    if (!p.notePathAllowed(notePath)) return err('meeting-inbox-kept-out');
    const made = await p.ensureFolder(folder);
    if (!made.ok) return err(made.error);

    // Decided against the live record, with no await before the save.
    const j = p.journal.get();
    if (!p.still()) return err(INBOX_NOT_NOW);
    if (knownContent(j, sha256)) return ok(null);
    if (before) {
        // Its note is gone (or is someone else's now): the incomplete claim ends here, and the complete file gets a note of its own.
        const now = j.entries[before.plaudId];
        if (p.isRunning(before.plaudId) || (now && !stillIncomplete(now, before))) return err(INBOX_NOT_NOW);
        delete j.entries[before.plaudId];
    }
    const claim: JournalEntry = {
        plaudId: key, meetingId: p.uuid(), kind: 'meeting', kindSource: 'guessed', notePath, audioPath: file.path, audioSha256: sha256,
        stage: 'importing', attempts: 0, at: p.now().toISOString(), inbox: origin,
    };
    j.entries[key] = claim;
    const claimed = await p.journal.save(j);
    if (!claimed.ok) return err(claimed.error);
    // Turned off while the claim was being saved: no write starts, and the claim is taken back below.
    const created = p.still() ? await p.createNote(notePath, inboxNoteText(origin, claim.meetingId, file.path)) : err<void>(INBOX_NOT_NOW);
    if (!created.ok) {
        // No note, no meeting: the claim goes. If that cannot be saved, the next start drops it, as its note does not exist.
        const back = p.journal.get();
        if (back.entries[key]?.meetingId === claim.meetingId) {
            delete back.entries[key];
            await p.journal.save(back);
        }
        return err(created.error === 'exists' ? 'meeting-transcript-name-taken' : created.error);
    }
    const queued = await queueClaim(claim, p);
    return queued.ok ? ok({ notePath }) : err(queued.error);
}

/** `importing` -> `queued`, tried once more when the record changed underneath. Not saved: it stays `importing` and the next look settles it. */
async function queueClaim(claim: JournalEntry, p: Pick<InboxRecordingPorts, 'journal' | 'now'>): Promise<Result<void>> {
    let last: Result<void> = err('plaud-process-journal-corrupt');
    for (let attempt = 0; attempt < 2; attempt++) {
        const j = p.journal.get();
        const current = j.entries[claim.plaudId];
        if (!current || current.meetingId !== claim.meetingId || current.stage !== 'importing') return err('plaud-process-note-changed');
        j.entries[claim.plaudId] = advance(current, 'queued', p.now());
        last = await p.journal.save(j);
        if (last.ok || last.error !== 'plaud-process-journal-conflict') return last;
    }
    return last;
}

/**
 * Settle inbox claims left `importing`: the app closed in the middle, or the last save failed. Run at start and before every look, when no
 * claim is being made. The note with this meeting's id is there = the claim finished (`queued`); it is not = it never happened (dropped; a
 * later look takes the file again). A read that failed decides nothing. Each entry is judged and saved against the live record, so
 * whatever the queue saved meanwhile stays. Returns how many were settled; on a failed save the rest waits for the next call.
 */
export async function settleInboxClaims(p: Pick<InboxRecordingPorts, 'journal' | 'readText' | 'now'>): Promise<Result<number>> {
    let settled = 0;
    const open = Object.values(p.journal.get().entries).filter((e) => isInboxKey(e.plaudId) && e.stage === 'importing');
    for (const e of open) {
        const note = await p.readText(e.notePath);
        if (!note.ok) continue;
        const j = p.journal.get();
        const current = j.entries[e.plaudId];
        if (!current || current.stage !== 'importing' || current.meetingId !== e.meetingId) continue;
        if (note.value !== null && isMeetingNote(note.value)?.meetingId === e.meetingId) j.entries[e.plaudId] = advance(current, 'queued', p.now());
        else delete j.entries[e.plaudId];
        const saved = await p.journal.save(j);
        if (!saved.ok) return err(saved.error);
        settled++;
    }
    return ok(settled);
}
