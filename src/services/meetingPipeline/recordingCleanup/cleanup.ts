/**
 * A meeting's recording goes to the bin once its speakers are named and its note is filed (recordings only serve to get a transcript).
 * `binRecording` is the only way a recording is binned by this. Every condition that cannot be established is a keep. The file goes to
 * the trash (never a permanent delete), and only then is the note's player line taken out, so no crash leaves a note that claims a
 * removal which did not happen. All vault access is behind `CleanupPorts` (`ports.ts`).
 */
import { Result, ok, err } from '../../../core/result';
import { readFrontmatterRecord } from '../../../utils/frontmatterKeys';
import { insertAtTop } from '../namesWaitingBlock';
import { sha256Hex } from '../../attachmentDuplicateService';
import { distinctSpeakers } from '../transcriptFile';
import { parseTranscriptFile, type TranscriptLine } from '../transcriptFile';
import type { JournalEntry } from '../processingJournal';

export const KEEP_PROPERTY = 'aio-keep-recording';
/** Stands where the player line was until the edited note is worked out; never written */
const GONE = '\u0000gone';
export const MAX_RECORDING_BYTES = 300 * 1024 * 1024;
/** Without words for longer than this, the person is asked */
const SILENT_GAP_SEC = 5 * 60;
const SILENT_END_SEC = 3 * 60;
/** Line times are whole seconds and the measured length is not */
const CLOCK_SLACK_SEC = 2;

/** `silent`: the message is not worth showing (there is nothing here a clean-up is about) */
export type KeepReason =
    | 'not-a-meeting' | 'no-recording' | 'no-embed'
    | 'no-summary' | 'not-finished' | 'not-filed' | 'marked' | 'unnamed-speakers' | 'no-transcript' | 'transcript-mismatch' | 'length-unknown' | 'too-large'
    | 'protected' | 'other-file' | 'in-use' | 'bin-off' | 'changed' | 'trash-failed';
export const SILENT_REASONS: ReadonlySet<KeepReason> = new Set(['not-a-meeting', 'no-recording', 'no-embed']);

/** A stretch of the recording with no words in the transcript. `end`: it runs to the end of the recording. */
export interface Silence { end: boolean; fromSec: number; lengthSec: number }

export interface FileStat { size: number; mtime: number; handle: unknown }

export interface CleanupPorts {
    /** The note's text as it is now; null when it cannot be read */
    noteText(path: string): Promise<string | null>;
    entries(): readonly JournalEntry[];
    /** True when the note lies in an inbox, the meeting inbox, the import folder or the Later folder */
    notYetFiled(path: string): boolean;
    /** True only when every speaker label has a name, or the person said they do not know who it is */
    speakersSettled(meetingId: string, lines: readonly TranscriptLine[]): Promise<boolean>;
    readText(path: string): Promise<string | null>;
    stat(path: string): FileStat | null;
    readBytes(path: string): Promise<Uint8Array | null>;
    durationSec(bytes: Uint8Array, ext: string): Promise<number | null>;
    /** Not in a protected or kept-out folder */
    mayRemove(path: string): boolean;
    /** True unless the app's "Deleted files" option is known to keep a copy */
    deletesForGood(): boolean;
    /** True only when the one reference to the recording in the whole vault is in this note, once */
    onlyThisNoteUses(path: string, notePath: string): Promise<boolean>;
    /** The text of the note with its line that is only the recording's embed replaced by `line`; null when it has no such line */
    replaceEmbed(text: string, notePath: string, audioPath: string, line: string): { next: string; embed: string } | null;
    /** Put the file in the trash. True when it is gone from the vault afterwards. */
    trash(path: string): Promise<boolean>;
    /** Write `next` over `baseline` through the note-write seam; false when the note changed or may not be written */
    editNote(path: string, baseline: string, next: string): Promise<boolean>;
    /** Write the file again, only where nothing is */
    restore(path: string, bytes: Uint8Array): Promise<boolean>;
}

/** What one recording looks like now. `silences` non-empty: the person is asked before it is binned. */
export interface Eligible { notePath: string; audioPath: string; noteText: string; next: string; embed: string; bytes: Uint8Array; stat: FileStat; silences: Silence[] }

export type Check = { kind: 'eligible'; found: Eligible } | { kind: 'keep'; why: KeepReason };

const keep = (why: KeepReason): Check => ({ kind: 'keep', why });

export function silencesIn(lines: readonly TranscriptLine[], durationSec: number): Silence[] {
    const out: Silence[] = [];
    let last = 0;
    for (const line of lines) {
        if (line.at - last > SILENT_GAP_SEC) out.push({ end: false, fromSec: last, lengthSec: line.at - last });
        last = Math.max(last, line.at);
    }
    if (durationSec - last > Math.max(SILENT_END_SEC, durationSec * 0.1)) out.push({ end: true, fromSec: last, lengthSec: durationSec - last });
    return out;
}

/** The person's yes is for exactly these stretches */
export const sameSilences = (a: readonly Silence[], b: readonly Silence[]): boolean => JSON.stringify(a) === JSON.stringify(b);

export async function checkRecording(ports: CleanupPorts, notePath: string): Promise<Check> {
    const noteText = await ports.noteText(notePath);
    if (noteText === null) return keep('not-a-meeting');
    const front = readFrontmatterRecord(noteText) ?? {};
    const meetingId = front['aio-meeting-id'];
    if (typeof meetingId !== 'string' || meetingId === '') return keep('not-a-meeting');
    const entry = ports.entries().find((e) => e.meetingId === meetingId);
    // A transcript import has no recording of its own
    if (!entry || entry.source) return keep('no-recording');
    // A voice note counts as a meeting only when more than one person speaks in it. Asked first: one person's own recording is never
    // said to be kept for some other reason.
    if (entry.kind !== 'meeting') {
        const said = entry.transcriptPath === undefined ? null : await ports.readText(entry.transcriptPath);
        const lines = said === null ? undefined : parseTranscriptFile(said)?.lines;
        if (distinctSpeakers(lines ?? []).length < 2) return keep('no-recording');
    }
    const audioPath = entry.audioPath;
    const stat = ports.stat(audioPath);
    if (!stat) return keep('no-recording');
    const marked = front[KEEP_PROPERTY];
    if (marked !== undefined && marked !== false && marked !== 'false') return keep('marked');
    if (entry.stage !== 'written') return keep('not-finished');
    // Written once is not written still: with no section that says anything, no minutes stand for the recording
    if (!/^## .*\r?\n(?:[ \t]*\r?\n)*[ \t]*[^#\s]/m.test(noteText)) return keep('no-summary');
    if (front['aio-later'] !== undefined || ports.notYetFiled(notePath)) return keep('not-filed');
    const edit = ports.replaceEmbed(noteText, notePath, audioPath, GONE);
    if (!edit) return keep('no-embed');
    if (!ports.mayRemove(audioPath)) return keep('protected');
    if (ports.deletesForGood()) return keep('bin-off');
    if (ports.entries().some((e) => e.plaudId !== entry.plaudId && (e.audioPath === audioPath))) return keep('in-use');

    const transcript = entry.transcriptPath === undefined ? null : await ports.readText(entry.transcriptPath);
    const parsed = transcript === null ? null : parseTranscriptFile(transcript);
    if (!parsed || parsed.lines.length === 0) return keep('no-transcript');
    if (parsed.meetingId !== meetingId) return keep('transcript-mismatch');
    if (!(await ports.speakersSettled(meetingId, parsed.lines))) return keep('unnamed-speakers');

    // The size is known before a byte is read
    if (stat.size > MAX_RECORDING_BYTES) return keep('too-large');
    const bytes = await ports.readBytes(audioPath);
    if (!bytes) return keep('other-file');
    if ((await sha256Hex(bytes.slice().buffer)) !== entry.audioSha256) return keep('other-file');
    const duration = await ports.durationSec(bytes, audioPath.slice(audioPath.lastIndexOf('.') + 1));
    if (duration === null || !Number.isFinite(duration) || duration <= 0) return keep('length-unknown');
    if (parsed.lines.some((l) => l.at > duration + CLOCK_SLACK_SEC)) return keep('transcript-mismatch');
    if (!(await ports.onlyThisNoteUses(audioPath, notePath))) return keep('in-use');
    return { kind: 'eligible', found: { notePath, audioPath, noteText, next: withoutLine(edit.next, GONE), embed: edit.embed, bytes, stat, silences: silencesIn(parsed.lines, duration) } };
}

/** The note without that line, and without the second blank line it would leave */
function withoutLine(text: string, line: string): string {
    const lines = text.split('\n');
    const at = lines.findIndex((l) => l.replace(/\r$/, '') === line);
    const blank = (l: string | undefined): boolean => l !== undefined && l.trim() === '';
    lines.splice(at, blank(lines[at - 1]) && blank(lines[at + 1]) ? 2 : 1);
    return lines.join('\n');
}

/** `notePath`: where the note is now, when it has been moved since */
export type Undo = (notePath?: string) => Promise<Restored>;

/** What Undo could do */
export interface Restored { file: boolean; line: boolean }

export type Binned =
    | { kind: 'binned'; undo: Undo }
    /** The note could not be changed, so the recording was written back */
    | { kind: 'restored' }
    /** The note could not be changed and the file could not be written back: it is in the bin and the note still shows it */
    | { kind: 'note-unchanged' }
    | { kind: 'ask'; silences: Silence[] }
    | { kind: 'keep'; why: KeepReason };

function undoOf(ports: CleanupPorts, f: Eligible): Undo {
    return async (notePath = f.notePath) => {
        const file = await ports.restore(f.audioPath, f.bytes);
        if (!file) return { file: false, line: false };
        const now = await ports.noteText(notePath);
        if (now === null) return { file: true, line: false };
        // Unchanged since: exactly as before. Otherwise the player goes back under the title.
        const back = now === f.noteText ? null : now === f.next ? f.noteText : insertAtTop(now, f.embed);
        const restored = back === null || await ports.editNote(notePath, now, back).catch(() => false);
        return { file: true, line: restored };
    };
}

/** `accepted`: the silent stretches the person said yes to */
export async function binRecording(ports: CleanupPorts, notePath: string, accepted: readonly Silence[] = []): Promise<Result<Binned>> {
    try {
        const check = await checkRecording(ports, notePath);
        if (check.kind === 'keep') return ok({ kind: 'keep', why: check.why });
        const f = check.found;
        if (f.silences.length > 0 && !sameSilences(f.silences, accepted)) return ok({ kind: 'ask', silences: f.silences });
        // The last look, with nothing awaited between it and the trash
        const now = ports.stat(f.audioPath);
        if (!now || now.handle !== f.stat.handle || now.size !== f.stat.size || now.mtime !== f.stat.mtime) return ok({ kind: 'keep', why: 'changed' });
        if (!ports.mayRemove(f.audioPath)) return ok({ kind: 'keep', why: 'protected' });
        if (ports.deletesForGood()) return ok({ kind: 'keep', why: 'bin-off' });
        if (!(await ports.trash(f.audioPath))) return ok({ kind: 'keep', why: 'trash-failed' });
        if (await ports.editNote(f.notePath, f.noteText, f.next).catch(() => false)) return ok({ kind: 'binned', undo: undoOf(ports, f) });
        return ok({ kind: (await ports.restore(f.audioPath, f.bytes)) ? 'restored' : 'note-unchanged' });
    } catch (e) {
        return err(e instanceof Error ? e.message : 'recording-cleanup-failed');
    }
}
