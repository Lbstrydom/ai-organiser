/**
 * A meeting transcript that Teams, Zoom or Meet exported becomes a meeting note through the same pipeline a Plaud recording uses. The
 * person chooses the file; it is read and parsed at once (a file that is not a transcript is refused before anything is written), its
 * transcript is published, and a claimed note is created. The journal entry then starts at `transcribed`: the queue guards, generates,
 * writes and renames exactly as for a recording, and no speech provider is ever asked.
 *
 * Write order: entry `importing` with the transcript intent -> transcript file (outside the inbox; harmless alone) -> claimed note ->
 * entry `transcribed`. `reconcileTranscriptImports` settles an import the app was closed in the middle of, from what is in the vault.
 * Pure of Obsidian: every effect is a port.
 */
import { Result, err, ok } from '../../core/result';
import { logger } from '../../utils/logger';
import { displayTitle, fileTitle } from '../plaudImport/plaudParse';
import { isMeetingNote } from './meetingClaim';
import { formatOfExtension, parseMeetingTranscript, type ParsedMeetingTranscript, type TranscriptFormat, type TranscriptPlatform } from './meetingTranscriptParse';
import { MAX_AUTO_ATTEMPTS, advance, hasAutoAttempts, type JournalEntry, type ProcessingJournal, type TranscriptSource } from './processingJournal';
import { parseTranscriptFile, renderTranscriptFile } from './transcriptFile';
import { pad2, isoDay } from '../../utils/smallHelpers';

/** An export larger than this is not a meeting transcript (a two-hour Teams VTT is well under 1 MB). */
export const TRANSCRIPT_MAX_BYTES = 20 * 1024 * 1024;

export interface TranscriptFileInfo {
    path: string;
    /** The file name without its extension */
    basename: string;
    extension: string;
    /** Last modified, ms since the epoch: the recorded date when nothing better is found */
    mtime: number;
    /** The file's size from its stat, when known: a file over the cap is refused before it is read. */
    size?: number;
    /** Copied from the call instead of exported: there is no file. An empty title or date is worked out as for a file. */
    pasted?: { bytes: Uint8Array; title: string; recorded: string };
    /** Chosen from the computer and already read. `path` is empty: where it lies is not kept. */
    outside?: { bytes: ArrayBuffer | Uint8Array };
}

/** A transcript that is about to become a note, for {@link TranscriptImportPorts.sameCall} */
export interface NewTranscript { key: string; text: string; format: TranscriptFormat; recorded: string }

export interface TranscriptImportPorts {
    /** The setting is on and the pipeline may run (automatic processing, its consent, this computer imports) */
    enabled(): boolean;
    journal: { isLoaded(): boolean; get(): ProcessingJournal; save(next: ProcessingJournal): Promise<Result<void>> };
    readSource(path: string): Promise<Result<Uint8Array>>;
    /** The file as text: UTF-8 for `.vtt`/`.txt`, the document's paragraphs for `.docx` */
    sourceText(bytes: Uint8Array, format: TranscriptFormat): Promise<Result<string>>;
    sha256(bytes: Uint8Array): Promise<string>;
    /** The source file may be read for a model at all: not in an excluded or kept-out folder */
    sourceAllowed(path: string): boolean;
    /** Protected folders and the keep-out rules allow writing and reading this note */
    notePathAllowed(path: string): boolean;
    /** The sweep guard on the transcript text (false = kept out) */
    textAllowed(notePath: string, text: string): boolean;
    importFolder(): string;
    transcriptFolder(): string;
    ensureFolder(folder: string): Promise<Result<void>>;
    exists(path: string): Promise<boolean>;
    /** Create a new note; `exists` when the path is taken. Refuses protected folders itself. */
    createNote(path: string, text: string): Promise<Result<void>>;
    readText(path: string): Promise<Result<string | null>>;
    uuid(): string;
    now(): Date;
    /** A file with the text of the Teams page is read as pasted text is: only while call transcripts are on */
    pageText?: boolean;
    /** The code when this call already has a note: these bytes were added to one, or a recording of it is there. Absent = not asked. */
    sameCall?(transcript: NewTranscript): Promise<string | null>;
    /** The person closed the window: nothing is claimed any more. What was claimed is finished. */
    cancelled?(): boolean;
}

export interface TranscriptImported {
    key: string;
    notePath: string;
    platform: TranscriptPlatform;
    lines: number;
    speakers: string[];
}

/** The journal key of a source file: by content, so the same export imported twice is recognised. */
export const transcriptKey = (sha256: string): string => `tx_${sha256.slice(0, 32)}`;
export const isTranscriptKey = (id: string): boolean => /^tx_[0-9a-f]{32}$/.test(id);

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** A day that exists, or null */
export const isoOf = (y: string, m: string, d: string): string | null => {
    const mm = Number(m), dd = Number(d), yy = Number(y);
    return yy >= 2000 && yy <= 2100 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= new Date(yy, mm, 0).getDate() ? `${y}-${pad2(mm)}-${pad2(dd)}` : null;
};

const PLATFORM_TITLE: Record<TranscriptPlatform, string> = { teams: 'Teams meeting', zoom: 'Zoom meeting', meet: 'Meet meeting', transcript: 'Meeting' };

/**
 * The note's title and recorded date, from the export's own file name where the platform puts them (Teams:
 * `Title-20241210_100000-Meeting Recording`; Zoom: `GMT20241210-100000_Recording`), else the document's date line (Teams docx:
 * `December 10, 2024, 10:00AM`), else the file's date. Pure.
 */
export function titleAndDate(basename: string, text: string, mtime: number, platform: TranscriptPlatform): { title: string; recorded: string } {
    let name = basename.replace(/\.transcript$/i, '');
    let recorded: string | null = null;
    const teams = /^(.*?)[\s_-]*(\d{4})(\d{2})(\d{2})_\d{6}[\s_-]*Meeting (?:Recording|Transcript)$/i.exec(name);
    if (teams) { name = teams[1]; recorded = isoOf(teams[2], teams[3], teams[4]); }
    const zoom = /GMT(\d{4})(\d{2})(\d{2})-\d{6}/i.exec(name);
    if (zoom) { recorded = recorded ?? isoOf(zoom[1], zoom[2], zoom[3]); name = name.replace(/GMT\d{8}-\d{6}/i, '').replace(/(^|[\s_-])(?:Recording|Audio Transcript)(?=$|[\s_-])/gi, '$1'); }
    const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(name);
    if (iso) { recorded = recorded ?? isoOf(iso[1], iso[2], iso[3]); name = name.replace(iso[0], ''); }
    name = name.replace(/[\s_-]*(?:meeting\s+)?(?:transcript|transcription)$/i, '').replace(/_/g, ' ').replace(/\s+/g, ' ').replace(/^[\s.,-]+|[\s.,-]+$/g, '');
    if (!recorded) {
        const head = text.slice(0, 2000);
        const spoken = new RegExp(`\\b(${MONTHS.join('|')})\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'i').exec(head);
        if (spoken) recorded = isoOf(spoken[3], String(MONTHS.indexOf(spoken[1].toLowerCase()) + 1), spoken[2]);
    }
    return { title: name === '' ? PLATFORM_TITLE[platform] : name, recorded: recorded ?? isoDay(new Date(mtime)) };
}

/** The note the import creates: claimed from its first byte (the capture inbox and the sweep leave it alone), a heading and nothing else. */
export function transcriptNoteText(source: TranscriptSource, meetingId: string): string {
    return `---\nsource: ${source.platform}\nrecorded: ${source.recorded}\naio-meeting-id: ${meetingId}\naio-note-type: meeting\n---\n\n# ${displayTitle(source.title)}\n`;
}

/** `<folder>/<stem>.md`, then ` (2)`..` (9)`, then the key's last six characters (the same rule the Plaud importer and the rename use). */
export async function uniquePath(folder: string, stem: string, tail: string, exists: (p: string) => Promise<boolean>): Promise<string | null> {
    const at = (name: string): string => (folder === '' ? `${name}.md` : `${folder}/${name}.md`);
    const names = [stem, ...Array.from({ length: 8 }, (_, k) => `${stem} (${k + 2})`), `${stem} ${tail}`];
    for (const n of names) if (!(await exists(at(n)))) return at(n);
    return null;
}

/** Stages with no work in flight: an entry in one of them whose note is gone may be replaced by a new import of the same bytes. */
const SETTLED = new Set(['written', 'failed', 'kept-out', 'released']);

/** No entry yet, or one that is settled and whose note the person deleted (they want the meeting made again). */
async function replaceable(existing: JournalEntry | undefined, p: Pick<TranscriptImportPorts, 'readText'>): Promise<boolean> {
    if (!existing) return true;
    // A failed entry the queue will still retry on its own is not settled: its worker could land on a new claim.
    if (!SETTLED.has(existing.stage) || hasAutoAttempts(existing)) return false;
    const note = await p.readText(existing.notePath);
    return note.ok && note.value === null;
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
/** What the keep-out guard reads: every speaker name and every spoken line, as the transcript file will hold them. */
export const guardTextOf = (parsed: ParsedMeetingTranscript): string => parsed.lines.map((l) => (l.speaker ? `${l.speaker}: ${l.text}` : l.text)).join('\n');

/** One import at a time: admission (the duplicate check) and the claim are one step, so the same export cannot be claimed twice. */
let importChain: Promise<unknown> = Promise.resolve();

export function importMeetingTranscript(file: TranscriptFileInfo, p: TranscriptImportPorts): Promise<Result<TranscriptImported>> {
    const prior = importChain;
    // A port that throws becomes a failure Result: the caller handles one failure shape.
    const safe = (): Promise<Result<TranscriptImported>> => importOne(file, p).catch((e: unknown): Result<TranscriptImported> => {
        logger.error('MeetingPipeline', 'A transcript import failed unexpectedly', e);
        return err('meeting-transcript-import-failed');
    });
    const run = prior.then(safe, safe);
    importChain = run.catch(() => undefined);
    return run;
}

async function importOne(file: TranscriptFileInfo, p: TranscriptImportPorts): Promise<Result<TranscriptImported>> {
    if (!p.enabled()) return err('meeting-transcript-off');
    if (!p.journal.isLoaded()) return err('plaud-process-journal-corrupt');
    const { pasted, outside } = file;
    const format = pasted ? 'text' : formatOfExtension(file.extension);
    if (!format) return err('meeting-transcript-unreadable');
    // Judged by path before a byte is read: a transcript in a kept-out folder never reaches the parser, the vault or a model.
    if (!pasted && !outside && !p.sourceAllowed(file.path)) return err('plaud-process-kept-out');
    if (file.size !== undefined && file.size > TRANSCRIPT_MAX_BYTES) return err('meeting-transcript-too-large');

    const held = pasted?.bytes ?? (outside ? new Uint8Array(outside.bytes) : null);
    const bytes = held ? ok(held) : await p.readSource(file.path);
    if (!bytes.ok) return err(bytes.error);
    if (bytes.value.byteLength > TRANSCRIPT_MAX_BYTES) return err('meeting-transcript-too-large');
    const sha = await p.sha256(bytes.value);
    const key = transcriptKey(sha);
    if (!(await replaceable(p.journal.get().entries[key], p))) return err('meeting-transcript-already-imported');

    const text = pasted ? ok(new TextDecoder().decode(pasted.bytes)) : await p.sourceText(bytes.value, format);
    if (!text.ok) return err(text.error);
    const strict = parseMeetingTranscript(text.value, format, pasted ? { split: true } : {});
    const parsed = strict.ok || !p.pageText ? strict : parseMeetingTranscript(text.value, format, { split: true });
    if (!parsed.ok) return err(parsed.error);

    const found = titleAndDate(file.basename, text.value, file.mtime, parsed.value.platform);
    const title = pasted?.title || found.title;
    const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(pasted?.recorded ?? '');
    const recorded = (day && isoOf(day[1], day[2], day[3])) ?? found.recorded;
    const source: TranscriptSource = { kind: 'transcript', platform: parsed.value.platform, format, title, recorded };
    const tail = key.slice(-6);
    const notePath = await uniquePath(p.importFolder(), `${recorded} ${fileTitle(title)}`, tail, (x) => p.exists(x));
    if (!notePath) return err('meeting-transcript-name-taken');
    // Nothing is written for a transcript the keep-out rules would hold back: the same checks the queue makes, made first.
    if (!p.notePathAllowed(notePath) || !p.textAllowed(notePath, guardTextOf(parsed.value))) return err('plaud-process-kept-out');

    const same = await p.sameCall?.({ key, text: text.value, format, recorded });
    if (same) return err(same);

    const meetingId = p.uuid();
    const opId = p.uuid();
    const folder = p.transcriptFolder();
    const madeFolder = await p.ensureFolder(folder);
    if (!madeFolder.ok) return err(madeFolder.error);
    const transcriptPath = await uniquePath(folder, `${baseName(notePath)} (transcript)`, tail, (x) => p.exists(x));
    if (!transcriptPath) return err('meeting-transcript-name-taken');
    const transcriptText = renderTranscriptFile(meetingId, opId, parsed.value.lines);

    const now = p.now();
    const claim: JournalEntry = {
        plaudId: key, meetingId, kind: 'meeting', kindSource: 'chosen', notePath, audioPath: held ? transcriptPath : file.path, audioSha256: sha,
        stage: 'importing', attempts: 0, at: now.toISOString(), transcriptIntent: { path: transcriptPath, opId }, source,
    };
    // Checked again: a second import of the same bytes may have started meanwhile. The check reads a note, so the record is taken after
    // it and must still hold the entry that was judged. From there to the save there is no await: whatever the queue saved is kept.
    const judged = p.journal.get().entries[key];
    if (!(await replaceable(judged, p))) return err('meeting-transcript-already-imported');
    const j = p.journal.get();
    const live = j.entries[key];
    if (live?.meetingId !== judged?.meetingId || live?.stage !== judged?.stage) return err('meeting-transcript-already-imported');
    // Turned off (or, for the meeting inbox, its settings changed) while the file was read: nothing is claimed, and nothing was written yet.
    if (!p.enabled()) return err('meeting-transcript-off');
    if (p.cancelled?.()) return err('cancelled');
    j.entries[key] = claim;
    const claimed = await p.journal.save(j);
    if (!claimed.ok) return err(claimed.error);

    // The transcript file, then the note that makes it a meeting.
    // Each write starts only while the import is still on.
    const whileOn = (write: () => Promise<Result<void>>): Promise<Result<void>> => (p.enabled() ? write() : Promise.resolve(err('meeting-transcript-off')));
    const published = await whileOn(() => p.createNote(transcriptPath, transcriptText));
    const madeNoteFolder = published.ok ? await whileOn(() => p.ensureFolder(p.importFolder())) : published;
    const created = madeNoteFolder.ok ? await whileOn(() => p.createNote(notePath, transcriptNoteText(source, meetingId))) : madeNoteFolder;
    if (!created.ok) {
        // No note, no meeting: the claim goes (a transcript file already written stays, outside the inbox; it carries no meeting key).
        const back = p.journal.get();
        if (back.entries[key]?.meetingId === meetingId) delete back.entries[key];
        const released = await p.journal.save(back);
        // The claim could not be taken back: say so (a retry would be refused); the next start drops it, as its note does not exist.
        if (!released.ok) return err(released.error);
        return err(created.error === 'exists' ? 'meeting-transcript-name-taken' : created.error);
    }

    const transcribed = advance(claim, 'transcribed', p.now(), { transcriptPath, transcriptSha256: await p.sha256(new TextEncoder().encode(transcriptText)) });
    delete transcribed.transcriptIntent;
    const promoted = await promote(key, claim, transcribed, p);
    // Not saved: the note exists, but the meeting is not queued. The entry stays `importing` and the next start settles it from the
    // vault (both files are there); the person is told now, not shown a success.
    if (!promoted.ok) return err(promoted.error);
    const speakers = [...new Set(parsed.value.lines.map((l) => l.speaker).filter((s): s is string => !!s))];
    return ok({ key, notePath, platform: parsed.value.platform, lines: parsed.value.lines.length, speakers });
}

/**
 * Record `transcribed` over this import's own claim. A save the store refused because the record changed underneath is tried once more
 * on the state it now holds, still only while the entry there is this claim (same meeting, still `importing`).
 */
async function promote(key: string, claim: JournalEntry, transcribed: JournalEntry, p: TranscriptImportPorts): Promise<Result<void>> {
    let last: Result<void> = err('plaud-process-journal-corrupt');
    for (let attempt = 0; attempt < 2; attempt++) {
        const j = p.journal.get();
        const current = j.entries[key];
        if (!current || current.meetingId !== claim.meetingId || current.stage !== 'importing') return err('plaud-process-note-changed');
        j.entries[key] = transcribed;
        last = await p.journal.save(j);
        if (last.ok || last.error !== 'plaud-process-journal-conflict') return last;
    }
    return last;
}

/**
 * Transcript imports the app was closed in the middle of. The vault decides: this meeting's note and its own transcript file are both
 * there = the import finished (`transcribed`); no note = it never happened (the entry is dropped; a transcript file left behind sits
 * outside the inbox and claims nothing); anything else (an unreadable note, a note without its transcript) = `failed`, never retried on
 * its own, for the person to look at. A read that failed decides nothing.
 */
export async function reconcileTranscriptImports(
    journal: ProcessingJournal, p: Pick<TranscriptImportPorts, 'readText' | 'sha256' | 'now'>,
): Promise<{ journal: ProcessingJournal; changed: string[] }> {
    const changed: string[] = [];
    for (const [id, e] of Object.entries(journal.entries)) {
        if (!e.source || e.stage !== 'importing') continue;
        const note = await p.readText(e.notePath);
        if (!note.ok) continue;
        if (note.value === null) { delete journal.entries[id]; changed.push(id); continue; }
        const intent = e.transcriptIntent;
        const file = intent ? await p.readText(intent.path) : null;
        if (file && !file.ok) continue;
        const parsed = file?.ok && file.value !== null ? parseTranscriptFile(file.value) : null;
        const holds = isMeetingNote(note.value)?.meetingId === e.meetingId;
        if (holds && intent && parsed && parsed.meetingId === e.meetingId && parsed.opId === intent.opId && file?.ok && file.value !== null) {
            const next = advance(e, 'transcribed', p.now(), { transcriptPath: intent.path, transcriptSha256: await p.sha256(new TextEncoder().encode(file.value)) });
            delete next.transcriptIntent;
            journal.entries[id] = next;
        } else {
            journal.entries[id] = advance(e, 'failed', p.now(), { failedStage: 'importing', code: 'meeting-transcript-import-interrupted', attempts: MAX_AUTO_ATTEMPTS });
        }
        changed.push(id);
    }
    return { journal, changed };
}
