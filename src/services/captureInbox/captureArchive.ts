/**
 * "Move originals to the archive": the one time a capture's own files are moved, and only when the user chooses it after
 * Create note. The note (the original, or the companion of a bare media capture) and the capture's audio and images that
 * sit in an inbox folder are moved with Obsidian's own rename, which rewrites the links to them. Nothing is trashed,
 * nothing is overwritten and no text is written.
 *
 * Order: judge every file first (a refusal moves nothing), journal the plan, move the media, then the note. While the
 * note is still in the inbox it keeps claiming its media, so a half-done move never offers the audio as a new capture.
 * Running it again finishes what is left; a move that landed before the journal heard of it is recognised from the plan.
 *
 * A media file moves only when no note or canvas other than this capture's own two refers to it; otherwise it stays
 * where it is, so every link keeps working.
 */
import { TFile, type App } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { assertWritable, isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { referrersProtectedActive } from '../../utils/protectedGuard';
import { ensureFolderExists } from '../../utils/minutesUtils';
import { logger } from '../../utils/logger';
import { findOccurrences } from '../offload/referenceOccurrences';
import { getEntry, pruneFinished, rekey, upsertEntry } from './captureJournal';
import { createWriterPort, exclusive, ORGANISED_FROM_KEY, type JournalAccess } from './captureWriter';
import { uniquePath } from './titleSanitiser';
import { readCaptureId, readFrontmatterString } from './frontmatterKey';
import { openTaskLines } from './spokenTasks';
import type { CaptureConfig, CaptureEntry, CaptureJournal } from './captureTypes';

export interface ArchivePort {
    /** A file or folder is at this path */
    exists(path: string): boolean;
    /** sha256 of a file's bytes now, or null when it cannot be read */
    digestOf(path: string): Promise<string | null>;
    readNote(path: string): Promise<string | null>;
    /** The organised note of this capture, wherever it is now, or null */
    findOrganisedNote(uid: string): string | null;
    /** Create the folder (and its parents) when it is missing */
    ensureFolder(path: string): Promise<Result<void>>;
    /** Obsidian's own move, so links to the file follow. Never overwrites. */
    move(from: string, to: string): Promise<Result<void>>;
    /** Notes and canvases that link or embed the file, as of now */
    referrersOf(path: string): Promise<string[]>;
    /** The notes a move of this file would rewrite include a protected one, or cannot be established */
    blocked(path: string): boolean;
    /** True once the link index has read this note, so a move now also rewrites its links */
    waitUntilIndexed(path: string): Promise<boolean>;
}

export interface ArchiveDeps {
    port: ArchivePort;
    journal: JournalAccess;
    config(): CaptureConfig;
    archiveFolder(): string;
    protectedFolders(): readonly string[];
    now(): number;
}

export interface ArchiveOutcome {
    /** The capture's journal id now: the note's new path */
    id: string;
    /** New paths of the files this run moved */
    moved: string[];
    /** Inbox files left where they are because something else refers to them */
    kept: string[];
}

type Move = NonNullable<CaptureEntry['archive']>['moves'][number];

const REFUSED = 'capture-archive-refused';

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The entry for a capture whatever its id is now: a rename (ours, or the user's) re-keys it. */
function byUid(journal: CaptureJournal, uid: string): CaptureEntry | undefined {
    return Object.values(journal.entries).find((e) => (e.uid ?? e.id) === uid);
}

/**
 * Is the file at the destination the one this move took there? Its bytes as recorded just before the move, or, for a note,
 * this capture's own id (a link update may have rewritten it). Anything else is somebody else's file.
 */
async function landed(port: ArchivePort, uid: string, move: Move): Promise<boolean> {
    if (port.exists(move.from) || !port.exists(move.to) || !move.digest) return false;
    if ((await port.digestOf(move.to)) === move.digest) return true;
    if (!move.to.toLowerCase().endsWith('.md')) return false;
    const text = await port.readNote(move.to);
    return text !== null && readCaptureId(text) === uid;
}

/** Record that a file now lives somewhere else: the journal id, the companion path, the attachments. Idempotent. */
function relocate(journal: CaptureJournal, uid: string, move: Move): CaptureJournal {
    const next = rekey(journal, move.from, move.to);
    const e = byUid(next, uid);
    if (!e) return next;
    return upsertEntry(next, {
        ...e,
        companionPath: e.companionPath === move.from ? move.to : e.companionPath,
        attachments: e.attachments?.map((a) => (a.path === move.from ? { ...a, path: move.to } : a)),
    });
}

export interface PendingTaskDeps {
    /** The inbox sweep is on: without it nothing is waiting to read the note */
    sweepOn(): boolean;
    isSwept(path: string, text: string): Promise<boolean>;
    readNote(path: string): Promise<string | null>;
}

/**
 * Open tasks in the capture note that the inbox sweep has not processed: archiving the note would take them out of its
 * reach. A note that cannot be checked is an error, never "none".
 */
export async function unsweptTaskCount(deps: PendingTaskDeps, journal: CaptureJournal, id: string): Promise<Result<number>> {
    try {
        const entry = getEntry(journal, id);
        // Before a bare media capture is accepted there is no note, so no task in one.
        if (!deps.sweepOn() || !entry || entry.archivedAt !== undefined || !entry.id.toLowerCase().endsWith('.md')) return ok(0);
        const text = await deps.readNote(entry.id);
        if (text === null) return err('capture-changed');
        if (await deps.isSwept(entry.id, text)) return ok(0);
        return ok(openTaskLines(text).length);
    } catch (e) {
        logger.warn('CaptureInbox', 'Could not check a note for open tasks', e);
        return err('capture-changed');
    }
}

export async function archiveOriginals(deps: ArchiveDeps, id: string): Promise<Result<ArchiveOutcome>> {
    return exclusive(id, err<ArchiveOutcome>('capture-busy'), () => archiveLocked(deps, id), err<ArchiveOutcome>('capture-archive-failed'));
}

async function archiveLocked(deps: ArchiveDeps, id: string): Promise<Result<ArchiveOutcome>> {
    const first = getEntry(deps.journal.get(), id);
    // Only after the new note exists: the originals are never moved out from under a capture that still needs them.
    if (!first || first.state !== 'organised') return err('capture-changed');
    if (first.archivedAt !== undefined) {
        // A repeat after a failed save: success only once it is on disk.
        const kept = await deps.journal.mutate((j) => j, { durable: true });
        return kept.ok ? ok({ id: first.id, moved: [], kept: [] }) : err('capture-write-failed');
    }
    const uid = first.uid ?? first.id;

    // A move that landed before the journal was told (a crash) is recorded now, once the file is shown to be the one moved.
    for (const move of first.archive?.moves ?? []) {
        if (!(await landed(deps.port, uid, move))) continue;
        const saved = await deps.journal.mutate((j) => relocate(j, uid, move), { durable: true });
        if (!saved.ok) return err('capture-write-failed');
    }

    const entry = byUid(deps.journal.get(), uid);
    const recorded = entry?.organise?.createdPath;
    // The new note is the one that carries this capture's `capture-from`: the recorded path is only where to look first
    // (the user may have renamed it, and another note may sit there now). Its links are the ones ignored below.
    const isOurs = async (path: string): Promise<boolean> => {
        const text = await deps.port.readNote(path);
        return text !== null && readFrontmatterString(text, ORGANISED_FROM_KEY) === uid;
    };
    const found = recorded && (await isOurs(recorded)) ? recorded : deps.port.findOrganisedNote(uid);
    const created = found && (await isOurs(found)) ? found : null;
    if (!entry || !recorded || !created) return err('capture-changed');

    const inboxes = deps.config().inboxFolders.map(normalisePath).filter(Boolean);
    const inInbox = (path: string): boolean => inboxes.some((f) => isInsideOrEqual(path, f));
    const folder = normalisePath(deps.archiveFolder());
    // An archive inside the inbox would empty nothing, and an inbox inside it would re-offer everything.
    if (folder === '' || inboxes.some((f) => isInsideOrEqual(folder, f) || isInsideOrEqual(f, folder))) return err(REFUSED);
    if (!assertWritable(deps.protectedFolders(), 'create', folder).ok) return err(REFUSED);
    // The link index must know the new note, or its links would not follow the move.
    if (!(await deps.port.waitUntilIndexed(created))) return err('capture-archive-not-ready');

    const note = entry.id;
    // An original that is gone was not archived: nothing else of the capture is moved on its behalf.
    if (!deps.port.exists(note)) return err('capture-changed');
    const taken = new Set<string>();
    const target = (path: string): string => {
        const name = basename(path);
        const dot = name.lastIndexOf('.');
        const to = uniquePath(folder, dot > 0 ? name.slice(0, dot) : name, dot > 0 ? name.slice(dot + 1) : 'md', (p) => taken.has(p.toLowerCase()) || deps.port.exists(p));
        taken.add(to.toLowerCase());
        return to;
    };
    const allowed = async (move: Move, referrers?: string[]): Promise<boolean> =>
        !deps.port.blocked(move.from) && assertWritable(deps.protectedFolders(), 'rename', [move.from, move.to, ...(referrers ?? (await deps.port.referrersOf(move.from)))]).ok;

    const moves: Move[] = [];
    const kept: string[] = [];
    const own = new Set([note, created]);
    for (const att of entry.attachments ?? []) {
        // Only the audio and images the capture was read from: anything else stays where it is.
        if (att.kind !== 'audio' && att.kind !== 'image') continue;
        if (!inInbox(att.path) || !deps.port.exists(att.path) || moves.some((m) => m.from === att.path)) continue;
        const move = { from: att.path, to: target(att.path) };
        const referrers = await deps.port.referrersOf(att.path);
        if (referrers.some((r) => !own.has(r)) || !(await allowed(move, referrers))) kept.push(att.path);
        else moves.push(move);
    }
    if (inInbox(note)) {
        const move = { from: note, to: target(note) };
        // A note that may not move stops everything: nothing is half-archived by choice.
        if (!(await allowed(move))) return err(REFUSED);
        moves.push(move);
    }

    const moved: string[] = [];
    if (moves.length > 0) {
        const planned = await deps.journal.mutate((j) => {
            const e = byUid(j, uid);
            return e ? upsertEntry(j, { ...e, archive: { moves }, updatedAt: deps.now() }) : j;
        }, { durable: true });
        // Without the plan on disk a crash could not be finished: nothing moves.
        if (!planned.ok) return err('capture-write-failed');
        const ready = await deps.port.ensureFolder(folder);
        if (!ready.ok) return err('capture-archive-failed');
        for (const [index, move] of moves.entries()) {
            // What is about to move is recorded first, so a crash can tell this file from another that turns up there.
            const digest = await deps.port.digestOf(move.from);
            if (digest === null) return err('capture-archive-failed');
            moves[index] = { ...move, digest };
            const noted = await deps.journal.mutate((j) => {
                const e = byUid(j, uid);
                return e ? upsertEntry(j, { ...e, archive: { moves: [...moves] } }) : j;
            }, { durable: true });
            if (!noted.ok) return err('capture-write-failed');
            // Judged again at the moment of the move: a folder may have been protected, a file arrived, or the media been linked elsewhere since the plan.
            const referrers = await deps.port.referrersOf(move.from);
            if (move.from !== note && referrers.some((r) => !own.has(r))) {
                kept.push(move.from);
                continue;
            }
            if (deps.port.exists(move.to) || !(await allowed(move, referrers))) return err('capture-archive-failed');
            const done = await deps.port.move(move.from, move.to);
            if (!done.ok) {
                logger.warn('CaptureInbox', `Could not move ${move.from} to the archive: ${done.error}`);
                return err('capture-archive-failed');
            }
            moved.push(move.to);
            // Not recorded: stop here. The plan on disk lets the next run finish.
            const recorded = await deps.journal.mutate((j) => relocate(j, uid, moves[index]), { durable: true });
            if (!recorded.ok) return err('capture-write-failed');
        }
    }

    const finished = await deps.journal.mutate((j) => {
        const e = byUid(j, uid);
        return e ? pruneFinished(upsertEntry(j, { ...e, archivedAt: deps.now(), updatedAt: deps.now() }), deps.now()) : j;
    }, { durable: true });
    if (!finished.ok) return err('capture-write-failed');
    return ok({ id: byUid(deps.journal.get(), uid)?.id ?? moves.find((m) => m.from === note)?.to ?? note, moved, kept });
}

// ── Production port ──────────────────────────────────────────────────────────────────────────

const INDEX_POLL_MS = 100;
const INDEX_POLLS = 50;

/** Canvases that refer to the file. One that mentions it but cannot be read counts: it cannot be shown not to. */
async function canvasReferrers(app: App, path: string): Promise<string[]> {
    const target = { path, name: basename(path), resolve: (link: string, from: string) => app.metadataCache.getFirstLinkpathDest(link, from)?.path ?? null };
    const out: string[] = [];
    for (const file of app.vault.getFiles()) {
        if (file.extension !== 'canvas') continue;
        const text = await app.vault.cachedRead(file);
        if (!text.includes(target.name)) continue;
        const found = findOccurrences(file.path, text, 'canvas', target);
        if (!found.ok || found.value.length > 0) out.push(file.path);
    }
    return out;
}

export function createArchivePort(plugin: AIOrganiserPlugin): ArchivePort {
    const { app } = plugin;
    return {
        exists: (path) => app.vault.getAbstractFileByPath(path) !== null,
        digestOf: (path) => createWriterPort(plugin).fileDigest(path),
        readNote: (path) => createWriterPort(plugin).readNote(path),
        findOrganisedNote: (uid) => createWriterPort(plugin).findNoteByFrontmatter(ORGANISED_FROM_KEY, uid),
        async ensureFolder(path) {
            if (!assertWritable(plugin.settings, 'create', path).ok) return err('protected-path');
            try {
                await ensureFolderExists(app.vault, path);
                return ok(undefined);
            } catch (e) {
                logger.warn('CaptureInbox', `Could not create the archive folder ${path}`, e);
                return err('capture-archive-failed');
            }
        },
        async move(from, to) {
            const file = app.vault.getAbstractFileByPath(from);
            if (!(file instanceof TFile) || app.vault.getAbstractFileByPath(to)) return err('capture-archive-failed');
            if (!assertWritable(plugin.settings, 'rename', [from, to]).ok || referrersProtectedActive(app, from)) return err('protected-path');
            try {
                await app.fileManager.renameFile(file, to);
                return ok(undefined);
            } catch (e) {
                logger.warn('CaptureInbox', `Could not move ${from}`, e);
                return err('capture-archive-failed');
            }
        },
        async referrersOf(path) {
            const notes = Object.entries(app.metadataCache.resolvedLinks ?? {}).filter(([, targets]) => targets[path]).map(([source]) => source);
            return [...notes, ...(await canvasReferrers(app, path))];
        },
        blocked: (path) => referrersProtectedActive(app, path),
        async waitUntilIndexed(path) {
            for (let i = 0; i < INDEX_POLLS; i++) {
                if (app.metadataCache.resolvedLinks?.[path] !== undefined) return true;
                await new Promise<void>((resolve) => window.setTimeout(resolve, INDEX_POLL_MS));
            }
            return false;
        },
    };
}
