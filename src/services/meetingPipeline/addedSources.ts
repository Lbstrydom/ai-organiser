/**
 * Reading the transcript a person adds to a meeting: pasted, from a file in the vault or on this computer, or from a note that was made
 * from it before. Every source is judged by its path before a byte is read and is only read, never moved or changed. All of it has
 * limits, because a packed file can be far larger than it looks.
 */
import { Result, err, ok } from '../../core/result';
import { ADDED_TOO_LARGE, MAX_ADDED_CHARS, type CallSource } from './addedEvidence';
import { BoundedZip, type ZipLimits } from './meetingDocs/boundedZip';
import type { SourceFile } from './meetingDocs/documentSources';
import { formatOfExtension, parseMeetingTranscript, type TranscriptFormat } from './meetingTranscriptParse';
import { TRANSCRIPT_MAX_BYTES, transcriptKey } from './transcriptImport';
import { parseTranscriptFile } from './transcriptFile';

const MB = 1024 * 1024;
export const WORD_LIMITS: ZipLimits = { maxFileBytes: TRANSCRIPT_MAX_BYTES, maxEntries: 20_000, maxXmlBytes: 8 * MB, maxPictureBytes: 30 * MB, maxTotalBytes: 30 * MB };
const WORD_TEXT = 'word/document.xml';
/** Closing the window is not a failure: nothing is said about it */
export const ADD_CANCELLED = 'cancelled';

export type SourcePick = { paste: string } | { vaultPath: string } | { diskPath: string } | { notePath: string };
export interface SourceInfo { source: string; meetingId: string; transcriptPath: string; /** Its journal key, where the journal is */ key?: string }

export interface SourcePorts {
    fromVault(path: string, signal: AbortSignal): Promise<Result<SourceFile>>;
    fromDisk(path: string, signal: AbortSignal): Promise<Result<SourceFile>>;
    /** The transcript a meeting note was made from; null when it was not made from one */
    noteInfo(path: string): SourceInfo | null;
    readText(path: string): Promise<Result<string | null>>;
    /** The keep-out rules, by path */
    allowed(path: string): boolean;
    wordText(bytes: Uint8Array, format: TranscriptFormat): Promise<Result<string>>;
    sha256(bytes: Uint8Array): Promise<string>;
    /** What a pasted transcript is called */
    pasted: string;
}

const CODES: Record<string, string> = {
    'meeting-docs-kept-out': 'plaud-process-kept-out', 'meeting-docs-too-large': ADDED_TOO_LARGE, 'meeting-docs-protected-file': 'meeting-transcript-protected',
    'meeting-docs-cancelled': ADD_CANCELLED, 'meeting-docs-folder-stuck': 'meeting-docs-folder-stuck',
};
const codeOf = (code: string, otherwise: string): string => CODES[code] ?? otherwise;

/** Unpacks everything once, counting what really comes out, before the Word reader sees the file. */
export async function checkWordFile(bytes: Uint8Array, signal?: AbortSignal, limits: ZipLimits = WORD_LIMITS): Promise<Result<void>> {
    const zip = await BoundedZip.open(bytes, limits, signal);
    if (!zip.ok) return err(codeOf(zip.error, 'meeting-transcript-unreadable'));
    if (!zip.value.has(WORD_TEXT)) return err('meeting-transcript-unreadable');
    for (const name of zip.value.names()) {
        const read = await zip.value.bytes(name, /\.(?:xml|rels)$/i.test(name) ? limits.maxXmlBytes : limits.maxTotalBytes);
        if (!read.ok) return err(codeOf(read.error, 'meeting-transcript-unreadable'));
    }
    return ok(undefined);
}

export async function readSource(pick: SourcePick, p: SourcePorts, signal: AbortSignal): Promise<Result<CallSource>> {
    if ('paste' in pick) return readPaste(pick.paste, p, signal);
    const r = 'notePath' in pick ? await readNote(pick.notePath, p, signal) : await readFile(pick, p, signal);
    return signal.aborted ? err(ADD_CANCELLED) : r;
}

async function readPaste(text: string, p: SourcePorts, signal: AbortSignal): Promise<Result<CallSource>> {
    if (text.length > MAX_ADDED_CHARS) return err(ADDED_TOO_LARGE);
    const sha256 = await p.sha256(new TextEncoder().encode(text));
    return signal.aborted ? err(ADD_CANCELLED) : parsed(text, 'text', p.pasted, sha256);
}

/** A transcript file, read and held to the limits, for a meeting that is there or for a new note. */
export async function readTranscriptFile(pick: { vaultPath: string } | { diskPath: string }, p: Pick<SourcePorts, 'fromVault' | 'fromDisk'>, signal: AbortSignal): Promise<Result<{ file: SourceFile; format: TranscriptFormat }>> {
    const path = 'vaultPath' in pick ? pick.vaultPath : pick.diskPath;
    const format = formatOfExtension(path.split('.').pop() ?? '');
    if (!format) return err('meeting-transcript-unreadable');
    const file = 'vaultPath' in pick ? await p.fromVault(path, signal) : await p.fromDisk(path, signal);
    if (!file.ok) return err(codeOf(file.error, 'meeting-transcript-file-gone'));
    if (file.value.bytes.length > TRANSCRIPT_MAX_BYTES) return err(ADDED_TOO_LARGE);
    if (format === 'docx') {
        const good = await checkWordFile(file.value.bytes, signal);
        if (!good.ok) return err(good.error);
    }
    return ok({ file: file.value, format });
}

async function readFile(pick: { vaultPath: string } | { diskPath: string }, p: SourcePorts, signal: AbortSignal): Promise<Result<CallSource>> {
    const read = await readTranscriptFile(pick, p, signal);
    if (!read.ok) return read;
    const { file, format } = read.value;
    const text = await p.wordText(file.bytes, format);
    if (signal.aborted) return err(ADD_CANCELLED);
    return text.ok ? parsed(text.value, format, file.name, await p.sha256(file.bytes)) : err(text.error);
}

function parsed(text: string, format: TranscriptFormat, label: string, sha256: string): Result<CallSource> {
    if (text.length > MAX_ADDED_CHARS) return err(ADDED_TOO_LARGE);
    const r = parseMeetingTranscript(text, format, { merge: false, split: true });
    return r.ok ? ok({ label, key: transcriptKey(sha256), platform: r.value.platform, lines: r.value.lines }) : err(r.error);
}

/** The note itself is not read: its transcript file is, and that must say it belongs to the same meeting. */
async function readNote(path: string, p: SourcePorts, signal: AbortSignal): Promise<Result<CallSource>> {
    const info = p.noteInfo(path);
    if (!info) return err('meeting-transcript-file-gone');
    if (!p.allowed(path) || !p.allowed(info.transcriptPath)) return err('plaud-process-kept-out');
    const text = await p.readText(info.transcriptPath);
    if (signal.aborted) return err(ADD_CANCELLED);
    if (text.ok && (text.value?.length ?? 0) > MAX_ADDED_CHARS) return err(ADDED_TOO_LARGE);
    const file = text.ok && text.value !== null ? parseTranscriptFile(text.value) : null;
    if (!text.ok || text.value === null || file?.meetingId !== info.meetingId) return err('meeting-transcript-file-gone');
    const platform = info.source === 'teams' || info.source === 'zoom' || info.source === 'meet' ? info.source : 'transcript';
    const key = info.key ?? transcriptKey(await p.sha256(new TextEncoder().encode(text.value)));
    return ok({ label: (path.split('/').pop() ?? path).replace(/\.md$/i, ''), key, platform, lines: file.lines, ownNote: path });
}
