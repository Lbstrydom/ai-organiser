/**
 * Filing one note: the single function behind the filing window, the waiting page and the note button. It moves the note into a
 * folder (with the link-keeping rename) or puts it in the trash, through `moveCore`, so the checks are the sweep's own. Never rejects:
 * every failure is a `Result.err` with a stable guidance code. One filing runs at a time (`runExclusive`, shared with the sweep).
 *
 * Before a move `aio-later` is taken off, so a filed note is not "set aside" (with the weekly rhythm on, a date still ahead stays, so the note comes
 * back on its day); when the move is then refused it is put back. A meeting
 * still being made, and a meeting with actions to decide whose new folder the meeting guard leaves out, are not filed. After a move the
 * meeting's records follow the note (`followMove`); the receipt lets the person put it back (`undoMove`).
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import { runExclusive } from '../inboxSweep/sweepCommit';
import { exclusionReason } from '../inboxSweep/sweepGuard';
import { meetingGuardPolicy } from '../meetingPipeline/meetingPolicy';
import { isUnderWay } from '../meetingPipeline/processingJournal';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { moveNoteToFolder, trashNoteIfUnchanged, type MoveSkipReason } from './moveCore';
import { pluginArchiveFolder } from '../inboxSweep/sweepFiling';
import { followNoteMove } from './followMove';
import { renamesOf } from './renameLog';
import { buildSnapshot } from '../inboxSweep/noteSnapshot';
import { assertWritable } from '../../core/protectedPaths';
import { putLaterLive, takeLaterLive } from './laterNote';
import { readLive } from './liveText';
import { readLaterDay } from '../rhythm/bringBackOn';
import { weeklyRhythmOn } from '../rhythm/rhythmGate';

export type FileRequest = { path: string; to: { type: 'move'; folder: string } | { type: 'trash'; expectedHash: string } };

export interface Receipt { file: TFile; from: string; to: string; later: string | null; /** Renames of the file before this filing */ renames: number; /** An Undo moved the note back but could not write its date: the next Undo does only that. */ dateOwed?: boolean }

/** What an Undo of a trash puts back: the note's own bytes, and the mark that keeps its meeting off the waiting page. */
export interface TrashReceipt {
    path: string;
    bytes: ArrayBuffer;
    /** The meeting this trash took off the list; null for another note, or when it was off already */
    marked: string | null;
    meeting: boolean;
    /** Other notes that link to it */
    links: number;
}

export type Filed = { kind: 'moved'; receipt: Receipt } | { kind: 'trashed'; receipt: TrashReceipt };

export type FilingCode = 'filing-changed' | 'filing-protected' | 'filing-name-taken' | 'filing-folder-gone' | 'filing-gone' | 'filing-failed'
    | 'filing-in-progress' | 'filing-left-out' | 'filing-undo-unavailable' | 'filing-undo-date' | 'filing-undecided-actions';

/** What filing needs from the rest of the plugin; the real ones are `filingDeps(plugin)`. */
export interface FilingDeps {
    /** True while the meeting is still being made */
    busy(path: string): boolean;
    /** True for a meeting with actions to decide whose new folder the meeting guard leaves out */
    leftOut(file: TFile, folder: string): Promise<boolean>;
    /** True for a meeting whose actions are not decided yet: it is never trashed */
    undecided(file: TFile): Promise<boolean>;
    /** Takes `aio-later` off and returns what it was (null when there was none); with `keepFuture` a date still ahead stays on the note (null) */
    takeLater(file: TFile, keepFuture?: boolean): Promise<Result<string | null>>;
    /** Puts `aio-later` back; false when it could not be written */
    putLater(file: TFile, day: string): Promise<boolean>;
    /** The records that name the path follow the note */
    moved(from: string, to: string): Promise<void>;
}

export const REASON: Record<MoveSkipReason, FilingCode> = {
    changed: 'filing-changed', protected: 'filing-protected', 'name-taken': 'filing-name-taken', 'folder-gone': 'filing-folder-gone',
};

export function filingDeps(plugin: AIOrganiserPlugin): FilingDeps {
    return {
        busy: (path) => (plugin.plaudImport?.processing.entries() ?? []).some((e) => e.notePath === path && isUnderWay(e)),
        leftOut: async (file, folder) => {
            const text = await readLive(plugin, file);
            if (readFrontmatterRecord(text)?.['aio-actions'] !== 'pending') return false;
            return exclusionReason(`${folder}/${file.name}`, text, meetingGuardPolicy(plugin)) !== null;
        },
        undecided: async (file) => readFrontmatterRecord(await readLive(plugin, file))?.['aio-actions'] === 'pending',
        takeLater: (file, keepFuture) => takeLaterLive(plugin, file, keepFuture === true),
        putLater: async (file, day) => {
            const done = await putLaterLive(plugin, file, day);
            if (!done.ok) logger.warn('Filing', `aio-later could not be put back on ${file.path} (${done.error})`);
            return done.ok;
        },
        moved: (from, to) => followNoteMove(plugin, from, to),
    };
}

const fail = (code: FilingCode): Result<never> => err(code);

/** The person is done with a meeting whose note they trash, so it does not come back as a meeting without a note. */
async function markMeeting(plugin: AIOrganiserPlugin, id: string, done: boolean): Promise<boolean> {
    const rest = plugin.settings.dismissedNoNoteMeetings.filter((x) => x !== id);
    plugin.settings.dismissedNoNoteMeetings = done ? [...rest, id] : rest;
    try {
        await plugin.saveSettings();
        return true;
    } catch (e) {
        logger.warn('Filing', 'The mark on a trashed meeting could not be saved', e);
        return false;
    }
}

/** What an Undo needs is read first; then the trash, only of the note as it was asked about. */
async function trash(plugin: AIOrganiserPlugin, file: TFile, expectedHash: string): Promise<Result<Filed>> {
    const { vault, metadataCache } = plugin.app;
    const path = file.path;
    const text = await readLive(plugin, file);
    // What Undo keeps is the text the person was shown, nothing read in between
    if ((await buildSnapshot(path, text, '')).contentHash !== expectedHash) return fail('filing-changed');
    const onDisk = await vault.readBinary(file);
    // The disk's own bytes, unless an open editor holds newer text than was saved
    const bytes = new TextDecoder().decode(onDisk) === text ? onDisk : new TextEncoder().encode(text).buffer;
    const id = readFrontmatterRecord(text)?.['aio-meeting-id'];
    const meeting = typeof id === 'string' && id !== '';
    const marked = meeting && !plugin.settings.dismissedNoNoteMeetings.includes(id) ? id : null;
    const links = Object.entries(metadataCache.resolvedLinks ?? {}).filter(([from, to]) => from !== path && path in to).length;
    // Marked before the note goes: the page reads again the moment it does.
    // Unsaved, the meeting would be back after a restart: the note stays then.
    if (marked && !(await markMeeting(plugin, marked, true))) {
        await markMeeting(plugin, marked, false);
        return fail('filing-failed');
    }
    let out;
    try {
        out = await trashNoteIfUnchanged(plugin, file, expectedHash);
    } catch (e) {
        if (marked) await markMeeting(plugin, marked, false);
        throw e;
    }
    if (out.kind === 'skipped') {
        if (marked) await markMeeting(plugin, marked, false);
        return fail(REASON[out.reason]);
    }
    return ok({ kind: 'trashed' as const, receipt: { path, bytes, marked, meeting, links } });
}

/** Write the trashed note again at its old path. Anything there now stays as it is. */
export function undoTrash(plugin: AIOrganiserPlugin, receipt: TrashReceipt): Promise<Result<void>> {
    return runExclusive(async () => {
        try {
            const { vault } = plugin.app;
            if (vault.getAbstractFileByPath(receipt.path) || await vault.adapter.exists(receipt.path)) return fail('filing-undo-unavailable');
            if (!assertWritable(plugin.settings, 'create', receipt.path).ok) return fail('filing-protected');
            await vault.createBinary(receipt.path, receipt.bytes);
            if (receipt.marked) await markMeeting(plugin, receipt.marked, false);
            return ok(undefined);
        } catch (e) {
            logger.error('Filing', 'Undo of a trash failed', e);
            return fail('filing-failed');
        }
    });
}

/** The last step of an Undo. A failure is kept on the receipt, so trying again does this step and not the move. */
async function putDateBack(receipt: Receipt, deps: FilingDeps): Promise<Result<void>> {
    receipt.dateOwed = receipt.later !== null && !(await deps.putLater(receipt.file, receipt.later));
    return receipt.dateOwed ? fail('filing-undo-date') : ok(undefined);
}

export function fileNote(plugin: AIOrganiserPlugin, req: FileRequest, deps: FilingDeps = filingDeps(plugin)): Promise<Result<Filed>> {
    return runExclusive(async () => {
        try {
            const file = plugin.app.vault.getAbstractFileByPath(req.path);
            if (!(file instanceof TFile)) return fail('filing-gone');
            if (deps.busy(file.path)) return fail('filing-in-progress');
            if (req.to.type === 'trash') {
                // Decided here too, not only by what the window showed when it opened: a meeting with actions still to decide is never trashed.
                if (await deps.undecided(file)) return fail('filing-undecided-actions');
                return await trash(plugin, file, req.to.expectedHash);
            }
            if (await deps.leftOut(file, req.to.folder)) return fail('filing-left-out');
            const taken = await deps.takeLater(file, weeklyRhythmOn(plugin.settings));
            // A note whose later date cannot be taken off would come back set aside after the move: nothing is moved.
            if (!taken.ok) return fail('filing-failed');
            const later = taken.value;
            let out;
            let renamesBefore = 0;
            try {
                renamesBefore = renamesOf(file);
                out = await moveNoteToFolder(plugin, file, req.to.folder, pluginArchiveFolder(plugin.settings));
            } catch (e) {
                if (later !== null) await deps.putLater(file, later);
                throw e;
            }
            if (out.kind !== 'moved') {
                // A date that could not be put back is a failure to say, whatever the refusal was.
                if (later !== null && !(await deps.putLater(file, later))) return fail('filing-failed');
                return fail(out.kind === 'skipped' ? REASON[out.reason] : 'filing-failed');
            }
            // The move happened; a record that could not follow is logged and repaired on the next start, never reported as a failed filing.
            if (!out.same) await deps.moved(out.from, out.to).catch((e: unknown) => logger.warn('Filing', 'The meeting records could not follow the move', e));
            return ok({ kind: 'moved' as const, receipt: { file, from: out.from, to: out.to, later, renames: renamesBefore } });
        } catch (e) {
            logger.error('Filing', 'Filing failed', e);
            return fail('filing-failed');
        }
    });
}

/**
 * Put a filed note back where it was: only when the entry at its new path is still that same note and the old name is free. Its date comes back
 * after the move; when that fails the note is back without it (`filing-undo-date`), and Undo with the same receipt finishes the job.
 */
export function undoMove(plugin: AIOrganiserPlugin, receipt: Receipt, deps: FilingDeps = filingDeps(plugin)): Promise<Result<void>> {
    return runExclusive(async () => {
        try {
            const { vault } = plugin.app;
            if (receipt.dateOwed) {
                if (deps.busy(receipt.from)) return fail('filing-in-progress');
                if (vault.getAbstractFileByPath(receipt.from) !== receipt.file) return fail('filing-undo-unavailable');
                // A date chosen since the first try is the newer choice and stays; the Undo has nothing left to do.
                const now = await readLaterDay(plugin, receipt.from);
                if (now.ok && now.value !== null) { receipt.dateOwed = false; return ok(undefined); }
                return await putDateBack(receipt, deps);
            }
            // As filing is: a note the pipeline is writing is not moved from under it.
            if (deps.busy(receipt.to)) return fail('filing-in-progress');
            // Any later rename of the note, even back to the same place, makes the receipt invalid (the filing's own move is the one allowed).
            if (vault.getAbstractFileByPath(receipt.to) !== receipt.file || vault.getAbstractFileByPath(receipt.from) || renamesOf(receipt.file) > receipt.renames + 1) return fail('filing-undo-unavailable');
            const back = await moveNoteToFolder(plugin, receipt.file, receipt.from.slice(0, Math.max(0, receipt.from.lastIndexOf('/'))), null);
            if (back.kind !== 'moved') return fail('filing-undo-unavailable');
            await deps.moved(receipt.to, receipt.from).catch((e: unknown) => logger.warn('Filing', 'The meeting records could not follow the undo', e));
            return await putDateBack(receipt, deps);
        } catch (e) {
            logger.error('Filing', 'Undo failed', e);
            return fail('filing-failed');
        }
    });
}
