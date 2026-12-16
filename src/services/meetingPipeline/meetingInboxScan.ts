/**
 * One look at the meeting inbox folder: which files are complete, new and allowed, and what each becomes (a recording is claimed, a
 * transcript goes through the transcript import). It reads files and never changes one. Pure of Obsidian: every effect is a port.
 *
 * What each file came to is remembered for the session by path, size and modified time, so an unchanged file costs a map lookup. A look
 * reads at most `INBOX_READS_PER_LOOK` files; the rest follow in the next one.
 */
import type { Result } from '../../core/result';
import { logger } from '../../utils/logger';
import { assess } from '../captureInbox/stabilityTracker';
import type { FileObservation } from '../captureInbox/captureTypes';
import { classifyByExtension, isKnownUnsupportedMedia, matchesSignature } from '../captureInbox/mediaSignature';
import { INBOX_NOT_NOW, knownContent, type InboxFile } from './inboxRecording';
import { TRANSCRIPT_EXTENSIONS } from './meetingTranscriptParse';
import type { JournalEntry, ProcessingJournal } from './processingJournal';
import { DIARIZED_MAX_BYTES } from './transcribeRecording';
import { TRANSCRIPT_MAX_BYTES } from './transcriptImport';

export const INBOX_LOOK_MS = 60_000;
/** A file must be unchanged over two looks; a little under the interval, so timer jitter does not cost a third. */
export const INBOX_STABLE_MS = 50_000;
export const INBOX_READS_PER_LOOK = 20;
/** A file that could not be read (still downloading, locked) or imported for a passing reason is tried again after this. */
export const INBOX_RETRY_MS = 10 * 60_000;

export interface InboxIntake {
    /** Changes whenever anything that decides the intake changes */
    key: string;
    folder: string;
}

export interface InboxScanPorts {
    /** Null while the inbox is off, not set up, or not for this computer */
    intake(): InboxIntake | null;
    /** The files in the folder and its subfolders */
    listFiles(folder: string): InboxFile[];
    stat(path: string): { size: number; mtime: number } | null;
    journal: { isLoaded(): boolean; get(): ProcessingJournal };
    /** Not protected, not in a kept-out folder, no keep-out word in the path */
    pathAllowed(path: string): boolean;
    /** The queue is working on this entry right now */
    isRunning(key: string): boolean;
    /** For each of these files, the notes that link to it, with the meeting id a note carries. Asked once per look. */
    linkedFrom(paths: ReadonlySet<string>): ReadonlyMap<string, LinkingNote[]>;
    /** `ok(null)` when the file is gone */
    read(path: string): Promise<Result<Uint8Array | null>>;
    sha256(bytes: Uint8Array): Promise<string>;
    /** `still` is false once the settings this look started with no longer hold. `ok(null)`: the content is already known. */
    claimRecording(file: InboxFile, sha256: string, still: () => boolean): Promise<Result<{ notePath: string } | null>>;
    importTranscript(file: InboxFile, still: () => boolean): Promise<Result<{ notePath: string }>>;
    now(): number;
    onStarted(file: InboxFile, notePath: string): void;
    /** Files refused at this look that were not announced before */
    onRefused(refused: InboxRefusal[]): void;
}

/** A note that links to a file in the folder */
export interface LinkingNote { path: string; meetingId?: string }

/** `note`: the meeting note the file belongs to, when there is one */
export interface InboxRefusal { path: string; code: string; note?: string }

interface Judged { size: number; mtime: number; code?: string; retryAt?: number }

const isNoteOf = (e: JournalEntry, n: LinkingNote): boolean => e.notePath === n.path || e.meetingId === n.meetingId;
const isTranscript = (f: InboxFile): boolean => TRANSCRIPT_EXTENSIONS.includes(f.extension.toLowerCase());
const isAudio = (f: InboxFile): boolean => classifyByExtension(f.path) === 'audio';
/** A file this folder is for: a recording or an exported transcript. */
export const isInboxMaterial = (f: InboxFile): boolean => isTranscript(f) || isAudio(f);

/** The record shows this very file (path, size and time) was taken, so it need not be read to know it. A claim still `importing` counts: it is settled before each look. */
export const takenAsIs = (byPath: ReadonlyMap<string, JournalEntry[]>, f: InboxFile): boolean =>
    (byPath.get(f.path) ?? []).some((e) => e.inbox?.size === f.size && e.inbox.mtime === f.mtime);

/** This path was imported as a transcript before: its content is known, as far as can be said without reading it. */
export const importedTranscript = (byPath: ReadonlyMap<string, JournalEntry[]>, f: InboxFile): boolean => (byPath.get(f.path) ?? []).some((e) => e.source !== undefined);

export function entriesByAudioPath(journal: ProcessingJournal): Map<string, JournalEntry[]> {
    const map = new Map<string, JournalEntry[]>();
    for (const e of Object.values(journal.entries)) {
        const at = map.get(e.audioPath);
        if (at) at.push(e); else map.set(e.audioPath, [e]);
    }
    return map;
}

/** Refusals that only a change of the file (or of the settings) can lift. Anything else is tried again later. */
const FINAL = new Set([
    'meeting-inbox-kept-out', 'meeting-inbox-too-large', 'meeting-inbox-unreadable', 'meeting-inbox-name',
    'meeting-transcript-unreadable', 'meeting-transcript-empty', 'meeting-transcript-too-large', 'meeting-transcript-same-call',
]);

/** Nothing for the person to do: shown in the settings, not announced. */
const PASSING = /^(?:meeting-inbox-waiting|plaud-process-journal)/;

export class MeetingInboxScanner {
    private seen: Record<string, FileObservation> = {};
    private readonly judged = new Map<string, Judged>();
    /** The last refusal told for each file still in the folder */
    private readonly announced = new Map<string, string>();
    private key = '';

    constructor(private readonly p: InboxScanPorts) {}

    /** The files that could not be used, for the settings. */
    refusals(): InboxRefusal[] {
        return [...this.judged].flatMap(([path, j]) => (j.code ? [{ path, code: j.code }] : []));
    }

    async look(): Promise<void> {
        const p = this.p;
        const intake = p.intake();
        if (!intake || !p.journal.isLoaded()) return;
        if (intake.key !== this.key) {
            this.key = intake.key;
            for (const [path, j] of this.judged) if (j.code) this.judged.delete(path);
        }
        const still = (): boolean => p.intake()?.key === intake.key;

        const files = p.listFiles(intake.folder);
        const present = new Set(files.map((f) => f.path));
        for (const path of this.judged.keys()) if (!present.has(path)) this.judged.delete(path);
        for (const path of this.announced.keys()) if (!present.has(path)) this.announced.delete(path);
        const byPath = entriesByAudioPath(p.journal.get());
        const now = p.now();
        const seen: Record<string, FileObservation> = {};
        const ready: InboxFile[] = [];
        for (const f of files) {
            if (!isInboxMaterial(f) && !isKnownUnsupportedMedia(f.path)) continue;
            const own = byPath.get(f.path) ?? [];
            // Claimed but not settled yet, or being worked on: there is nothing to decide, and no reason to read it.
            if (own.some((e) => e.stage === 'importing' || p.isRunning(e.plaudId))) { this.judged.delete(f.path); continue; }
            if (takenAsIs(byPath, f)) { this.judged.set(f.path, { size: f.size, mtime: f.mtime }); continue; }
            const j = this.judged.get(f.path);
            if (j && j.size === f.size && j.mtime === f.mtime && (j.retryAt === undefined || now < j.retryAt)) continue;
            // An old modified time proves nothing: sync tools keep the one the phone wrote.
            const stable = assess(this.seen, { [f.path]: f }, now, INBOX_STABLE_MS, false);
            Object.assign(seen, stable.observed);
            if (stable.verdict.kind === 'ready') ready.push(f);
        }
        this.seen = seen;
        ready.sort((a, b) => a.mtime - b.mtime);

        const links = ready.length > 0 ? p.linkedFrom(new Set(ready.map((f) => f.path))) : new Map<string, LinkingNote[]>();
        const refused: InboxRefusal[] = [];
        let reads = 0;
        for (const f of ready) {
            if (reads >= INBOX_READS_PER_LOOK || !still()) break;
            const linked = links.get(f.path) ?? [];
            const early = this.refuseUnread(f, linked);
            if (early === null) reads++;
            const code = early ?? await this.take(f, linked, still);
            if (code === INBOX_NOT_NOW) continue;
            this.judged.set(f.path, { size: f.size, mtime: f.mtime, ...(code ? { code, ...(FINAL.has(code) ? {} : { retryAt: p.now() + INBOX_RETRY_MS }) } : {}) });
            const id = `${f.size}|${f.mtime}|${code ?? ''}`;
            if (code && !PASSING.test(code) && this.announced.get(f.path) !== id) { this.announced.set(f.path, id); refused.push({ path: f.path, code }); }
        }
        if (refused.length > 0) p.onRefused(refused);
    }

    /** What can be judged without reading the file; null = read it. */
    private refuseUnread(f: InboxFile, links: LinkingNote[]): string | null {
        if (!isInboxMaterial(f)) return 'meeting-inbox-unreadable';
        if (!this.p.pathAllowed(f.path)) return 'meeting-inbox-kept-out';
        if (f.size > (isTranscript(f) ? TRANSCRIPT_MAX_BYTES : DIARIZED_MAX_BYTES)) return 'meeting-inbox-too-large';
        if (links.length === 0) return null;
        // A file a note already links to belongs to that note. A note the record knows may be this file's own, under an earlier path: its
        // content says (see `take`).
        const known = Object.values(this.p.journal.get().entries);
        return links.some((n) => !known.some((e) => isNoteOf(e, n))) ? 'meeting-inbox-in-use' : null;
    }

    /** Null when the file was taken or is already known; else the code of what stood in the way. */
    private async take(f: InboxFile, links: LinkingNote[], still: () => boolean): Promise<string | null> {
        const p = this.p;
        try {
            const bytes = await p.read(f.path);
            if (!bytes.ok) return 'meeting-inbox-waiting';
            const after = p.stat(f.path);
            // Gone, not all there, or changed while it was read: it is still arriving. Like a failed read it waits its turn, so files that
            // never become readable cannot use up every look; a changed one is looked at afresh, because its size or time is new.
            if (bytes.value === null || !after || after.size !== f.size || after.mtime !== f.mtime || bytes.value.byteLength !== f.size) return 'meeting-inbox-waiting';
            const sha = await p.sha256(bytes.value);
            if (!still()) return INBOX_NOT_NOW;
            const record = p.journal.get();
            if (knownContent(record, sha)) return null;
            // New content that another meeting's note already links to: the person attached it there, so it is not a meeting of its own.
            const own = Object.values(record.entries).filter((e) => e.audioPath === f.path);
            if (links.some((n) => !own.some((e) => isNoteOf(e, n)))) return 'meeting-inbox-in-use';
            if (!isTranscript(f) && !matchesSignature(f.extension, bytes.value)) return 'meeting-inbox-unreadable';
            const done = isTranscript(f) ? await p.importTranscript(f, still) : await p.claimRecording(f, sha, still);
            if (!done.ok) {
                if (done.error === 'meeting-transcript-already-imported' || done.error === 'meeting-transcript-already-added') return null;
                if (done.error === 'meeting-transcript-off') return INBOX_NOT_NOW;
                return done.error === 'plaud-process-kept-out' ? 'meeting-inbox-kept-out' : done.error;
            }
            if (done.value) p.onStarted(f, done.value.notePath);
            return null;
        } catch (e) {
            // Not a file that is still arriving: the person is told, and it is tried again later.
            logger.error('MeetingPipeline', `The meeting inbox could not take ${f.path}`, e);
            return 'plaud-import-failed';
        }
    }
}
