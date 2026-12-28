/**
 * Finds captures in the configured inbox folders. Read-only: it never writes, never calls a provider
 * and reads a note's text only AFTER the note's path passed the exclusion guard.
 *
 * File events are only hints that this should run; the scan itself is the truth. One pass over the
 * in-memory file list filtered by prefix, then text reads for candidates only (mobile-friendly).
 */
import { Result, ok, err } from '../../core/result';
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { logger } from '../../utils/logger';
import { exclusionReason, policyRevisionOf, type SweepPolicy } from '../inboxSweep/sweepGuard';
import { looksLikeHandback } from '../aiWorkspaces/handoffParser';
import { alreadyHandled } from './captureJournal';
import { computeFingerprint } from './enrichmentBlock';
import { classifyByExtension, extensionOf, isKnownUnsupportedMedia, type AttachmentKind } from './mediaSignature';
import { linkTargetPath, readPlaudBlock } from '../plaudImport/plaudBlock';
import { pathExclusion } from './capturePolicy';
import { CAPTURE_STATUS_PROCESSED, type CaptureConfig, type CaptureJournal, type SkipReason } from './captureTypes';
import { readCaptureStatus } from './frontmatterKey';
import { hasMeetingClaim } from '../meetingPipeline/meetingClaim';

/** The file is not in the vault (any more). Distinct from a read that failed: a gone file is a settled fact, a failed read may pass. */
export const CAPTURE_FILE_MISSING = 'capture-file-missing';
/** The file exists but could not be read right now. */
export const CAPTURE_READ_FAILED = 'capture-read-failed';

export interface VaultFileInfo {
    path: string;
    extension: string;
    ctime: number;
    mtime: number;
    size: number;
}

export interface ResolvedAttachments {
    /** Vault paths of files the note embeds or links that exist */
    resolved: string[];
    /** Embedded or linked media names that do not resolve (yet): an attachment may arrive after its note */
    unresolvedMedia: string[];
}

/** The slice of the vault the scanner needs. The production port wraps Obsidian; tests fake it. */
export interface CaptureVaultPort {
    listFiles(): VaultFileInfo[];
    /** err = the note cannot be read right now (`capture-file-missing` or `capture-read-failed`): it is left for the next scan. */
    readText(path: string): Promise<Result<string>>;
    /**
     * The media a note embeds or links. `text` is omitted for a note that is not being read (a kept-out
     * note): the port then answers from Obsidian's link index alone, so nothing is read.
     */
    resolveAttachments(notePath: string, text?: string): ResolvedAttachments;
    /**
     * sha256 of a file's bytes, cached by (path, size, mtime) so an unchanged file is read once. Called only for
     * attachments that already passed the exclusion guard and the size cap. err = unreadable.
     */
    digestOf(path: string, size: number, mtime: number): Promise<Result<string>>;
    /** Notes anywhere in the vault that embed or link this file (from the link index; no reads) */
    referrersOf(path: string): string[];
}

export interface ScannedAttachment {
    path: string;
    ext: string;
    kind: AttachmentKind | null;
    size: number;
    /** sha256 of the bytes (media attachments only) */
    digest?: string;
}

export interface ScannedCapture {
    /** The note path, or the media path of a bare capture */
    id: string;
    notePath: string | null;
    text: string;
    attachments: ScannedAttachment[];
    /** Media referenced but not resolvable yet: the capture must wait */
    missingAttachments: string[];
    fingerprint: string;
    ctime: number;
}

export interface ScanSkip {
    id: string;
    reason: SkipReason;
}

export interface ScanOutcome {
    captures: ScannedCapture[];
    skipped: ScanSkip[];
    /** Notes older than the setup cutoff that were ignored (shown in the confirmation, never listed) */
    olderIgnored: number;
}

export interface ScanDeps {
    config: CaptureConfig;
    /** The BASE sweep policy (never the held-paths one: the capture feature must see its own captures) */
    policy: SweepPolicy;
    journal: CaptureJournal;
    /** Has the inbox sweep already read this note at exactly this text? */
    isSwept(path: string, text: string): Promise<boolean>;
    /** The user chose "Process all existing": ignore the setup cutoff */
    includeExisting?: boolean;
    /**
     * AI hand-backs belong to Review AI hand-back (true only while that review exists). Omitted or false: every note is
     * read as a capture, exactly as before.
     */
    skipHandbacks?(): boolean;
    /**
     * The folders a linked Plaud transcript may be read from (`[]` or omitted: none, and the scan takes no Plaud branch at all). A note whose
     * `aio:plaud` block links to a file inside one of them has that file as a `transcript` attachment.
     */
    transcriptRoots?(): string[];
    /** The note waits for a meeting (its own meeting takes it in, or the person says it belongs to none). Omitted: no note does. */
    forMeeting?(path: string): boolean;
}

/**
 * Never rejects: a failure outside what a single note or file can explain (the file list, the policy revision, the
 * swept check) is `capture-scan-failed`, and the caller treats the scan as not having happened.
 */
export async function scanInbox(port: CaptureVaultPort, deps: ScanDeps): Promise<Result<ScanOutcome>> {
    try {
        return ok(await scan(port, deps));
    } catch (e) {
        logger.warn('CaptureInbox', 'The inbox scan failed', e);
        return err('capture-scan-failed');
    }
}

/**
 * The transcript file an inbox note's `aio:plaud` block links to, when it lies inside a transcript root: present (the link resolved) or
 * missing (not there yet: the capture waits). A damaged block, or a link outside the roots, is never read as a transcript, and
 * never read as if the note had none either: accepting it would settle the note without the meeting's words and tasks.
 */
function plaudTranscriptOf(text: string, resolved: readonly string[], roots: readonly string[]): { state: 'present' | 'missing' | 'damaged' | 'outside'; path: string } | null {
    const block = readPlaudBlock(text);
    // A damaged block is not read as plain text: the note waits (and is set aside with a reason after a day) instead of losing its transcript.
    if (!block.ok) return { state: 'damaged', path: '' };
    if (block.value === null) return null;
    const target = normalisePath(linkTargetPath(block.value.link));
    if (!roots.some((r) => isInsideOrEqual(target, normalisePath(r)))) return { state: 'outside', path: target };
    return { state: resolved.includes(target) ? 'present' : 'missing', path: target };
}

async function scan(port: CaptureVaultPort, deps: ScanDeps): Promise<ScanOutcome> {
    const { config, policy, journal } = deps;
    const inbox = config.inboxFolders.map(normalisePath).filter((p) => p !== '');
    const outcome: ScanOutcome = { captures: [], skipped: [], olderIgnored: 0 };
    if (inbox.length === 0) return outcome;

    const revision = await policyRevisionOf(policy);
    const files = port.listFiles();
    const info = new Map(files.map((f) => [f.path, f]));
    const inInbox = files.filter((f) => inbox.some((i) => isInsideOrEqual(f.path, i)) && !(config.leftAlone ?? []).some((i) => isInsideOrEqual(f.path, i)));
    const notes = inInbox.filter((f) => f.extension.toLowerCase() === 'md').sort((a, b) => a.path.localeCompare(b.path));
    const referenced = new Set<string>();

    const skip = (id: string, reason: SkipReason): void => {
        outcome.skipped.push({ id, reason });
    };
    /** Creation time, falling back to the modification time when the platform gives none. */
    const created = (f: VaultFileInfo): number => (f.ctime > 0 ? f.ctime : f.mtime);
    const tooLarge = (atts: ScannedAttachment[]): boolean => atts.some((a) => a.kind !== null && a.size > config.maxAttachmentBytes);
    // An accepted or organised capture is never offered again, whether it is still a journal entry
    // (kept so the organised note can be created) or already a tombstone.
    const settled = (id: string): boolean => {
        const e = journal.entries[id];
        if (e && (e.state === 'accepted' || e.state === 'organised')) return true;
        const t = journal.tombstones[id];
        return !!t && (t.state === 'accepted' || t.state === 'organised');
    };

    for (const note of notes) {
        const id = note.path;
        // Whatever happens to a note below (accepted, kept out, ignored as old, too large), the media it
        // embeds belongs to it: it must never turn up as a bare capture and be uploaded on its own. The
        // link index answers this without reading the note.
        for (const path of port.resolveAttachments(id).resolved) referenced.add(path);
        if (settled(id)) continue;
        if (pathExclusion(id, policy)) {
            skip(id, 'excluded');
            continue;
        }
        if (!deps.includeExisting && created(note) < config.since && !journal.entries[id]) {
            outcome.olderIgnored++;
            continue;
        }
        const read = await port.readText(id);
        // An unreadable note is not judged on text nobody saw: it waits for the next scan (its media stays claimed above).
        if (!read.ok) continue;
        const text = read.value;
        const refs = port.resolveAttachments(id, text);
        for (const path of refs.resolved) referenced.add(path);
        if (exclusionReason(id, text, policy)) {
            skip(id, 'excluded');
            continue;
        }
        // Handled already, here or on another computer: it is not a new capture.
        if (readCaptureStatus(text) === CAPTURE_STATUS_PROCESSED) {
            skip(id, 'already-captured');
            continue;
        }
        // Accepting a hand-back as a capture would change its text, and so its hand-back id and item ids: a later review
        // would then add its decisions and questions a second time. Its media stays claimed above.
        if (deps.skipHandbacks?.() === true && looksLikeHandback(text)) {
            skip(id, 'handback');
            continue;
        }
        // A note the meeting pipeline owns (its key is in the frontmatter) is never read here: the pipeline transcribes it, and its
        // tasks reach the sweep only through Review meeting actions. Key-based, so it holds while the feature is off.
        if (hasMeetingClaim(text)) {
            skip(id, 'meeting-pipeline');
            continue;
        }
        if (deps.forMeeting?.(id) === true) {
            skip(id, 'for-meeting');
            continue;
        }
        const attachments: ScannedAttachment[] = [];
        let excluded = false;
        for (const path of refs.resolved) {
            const kind = classifyByExtension(path);
            // Only media is a capture attachment; an ordinary link to another note is just a link.
            if (kind === null && !isKnownUnsupportedMedia(path)) continue;
            // Judge every attachment (no early exit), so none is left unshielded above.
            if (pathExclusion(path, policy)) excluded = true;
            const meta = info.get(path);
            // A file the snapshot does not list yet is still arriving: the capture waits rather than guessing a size.
            if (!meta) {
                refs.unresolvedMedia.push(path);
                continue;
            }
            attachments.push({ path, ext: extensionOf(path), kind, size: meta.size });
        }
        const roots = deps.transcriptRoots?.() ?? [];
        if (roots.length > 0) {
            const linked = plaudTranscriptOf(text, refs.resolved, roots);
            if (linked?.state === 'damaged') refs.unresolvedMedia.push(`${id} (damaged Plaud link block)`);
            else if (linked?.state === 'outside') refs.unresolvedMedia.push(`${linked.path} (outside the transcript folders)`);
            else if (linked?.state === 'missing') refs.unresolvedMedia.push(linked.path);
            else if (linked) {
                const meta = info.get(linked.path);
                // Judged like any attachment: kept-out folders exclude the note, a file the snapshot does not list yet is still arriving.
                if (pathExclusion(linked.path, policy)) excluded = true;
                else if (!meta) refs.unresolvedMedia.push(linked.path);
                else attachments.push({ path: linked.path, ext: 'md', kind: 'transcript', size: meta.size });
            }
        }
        if (excluded) {
            skip(id, 'excluded');
            continue;
        }
        if (tooLarge(attachments)) {
            skip(id, 'too-large');
            continue;
        }
        const missing = [...refs.unresolvedMedia];
        for (const a of attachments) {
            if (a.kind === null) continue;
            // No digest means the file cannot be read yet: the capture waits (nothing is judged or sent on an unknown identity).
            const digest = await port.digestOf(a.path, a.size, info.get(a.path)?.mtime ?? 0);
            if (!digest.ok) missing.push(a.path);
            else a.digest = digest.value;
        }
        const entry = journal.entries[id];
        const fingerprint = await computeFingerprint(text, attachments, entry?.inserted);
        if (alreadyHandled(journal, id, fingerprint, revision)) continue;
        if (!entry && (await deps.isSwept(id, text))) {
            skip(id, 'already-swept');
            continue;
        }
        outcome.captures.push({ id, notePath: id, text, attachments, missingAttachments: missing, fingerprint, ctime: note.ctime });
    }

    for (const file of inInbox) {
        const id = file.path;
        if (file.extension.toLowerCase() === 'md' || referenced.has(id)) continue;
        if (journal.aliases[id] || (journal.entries[id] === undefined && settled(id))) continue;
        const kind = classifyByExtension(id);
        if (kind === null && !isKnownUnsupportedMedia(id)) continue;
        // Media that any note embeds belongs to that note, wherever the note lives and whatever its content:
        // it is not a bare capture (fail closed: a kept-out referrer is never read, so it cannot be judged).
        if (port.referrersOf(id).length > 0) continue;
        if (pathExclusion(id, policy)) {
            skip(id, 'excluded');
            continue;
        }
        if (!deps.includeExisting && created(file) < config.since && !journal.entries[id]) {
            outcome.olderIgnored++;
            continue;
        }
        if (kind === null) {
            skip(id, 'unsupported');
            continue;
        }
        const att: ScannedAttachment = { path: id, ext: extensionOf(id), kind, size: file.size };
        if (tooLarge([att])) {
            skip(id, 'too-large');
            continue;
        }
        const digest = await port.digestOf(id, file.size, file.mtime);
        if (!digest.ok) continue; // unreadable for now: not offered until it can be read
        att.digest = digest.value;
        const fingerprint = await computeFingerprint('', [att], journal.entries[id]?.inserted);
        if (alreadyHandled(journal, id, fingerprint, revision)) continue;
        outcome.captures.push({ id, notePath: null, text: '', attachments: [att], missingAttachments: [], fingerprint, ctime: file.ctime });
    }
    return outcome;
}
