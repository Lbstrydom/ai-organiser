/**
 * The Later folder: a set-aside inbox note leaves the inbox for `laterFolder` and comes back to the first inbox folder on its day. Off (the
 * folder empty) every function here is today's behaviour: the date is written and the note stays where it is.
 *
 *   - `laterFolderState`: the one validity check (disjoint from the inbox, the Feeds folder, protected and output folders; an inbox to return to).
 *   - `setLaterAndPark` / `undoLater`: Later from the filing window, with a receipt and an Undo that checks the note is still the same file.
 *   - `bringBackNow`: the person's own Bring back; a note inside the folder is moved first, then its date goes.
 *   - `returnDue`: the scheduled return, on the one computer that owns it; `emptyLaterFolder`: the rescue when the rhythm was switched off.
 * Every move is `moveNoteToFolder` and `followNoteMove`, under the filing lock (`runExclusive`, taken once per note, never across a batch).
 * The lock is not re-entrant, so inside it only the `…Live` writers of `laterNote.ts` are used.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettings } from '../../core/settings';
import { feedsConfiguredPaths, getPluginManagedFolders } from '../../core/settings';
import { BatchResult, Result, ok, err } from '../../core/result';
import { isInsideOrEqual, normalisePath, resolveProtectedFolders } from '../../core/protectedPaths';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { logger } from '../../utils/logger';
import { runExclusive } from '../inboxSweep/sweepCommit';
import { deviceId } from '../operations/operationIndex';
import { weeklyRhythmOn } from '../rhythm/rhythmGate';
import { readLaterDay } from '../rhythm/bringBackOn';
import { LATER_KEY, isDue } from './laterDate';
import { bringBack, bringBackLive, setLaterLive, type BringBackItem } from './laterNote';
import { moveNoteToFolder } from './moveCore';
import { filingDeps, REASON, type FilingDeps } from './fileNote';
import { readLive } from './liveText';
import { getNotesInScope } from '../../utils/folderContextUtils';

export type LaterFolderCode = 'later-folder-invalid' | 'later-folder-no-inbox';
export type LaterFolderState = { off: true } | { ok: true; folder: string; home: string } | { ok: false; code: LaterFolderCode };

type StateSettings = Pick<AIOrganiserSettings, 'laterFolder' | 'sweepInboxFolders' | 'protectedFolders' | 'feedsFolder'> & Parameters<typeof getPluginManagedFolders>[0];

const clashes = (a: string, b: string): boolean => isInsideOrEqual(a, b) || isInsideOrEqual(b, a);

/**
 * Off (no folder set), valid (the folder and `home`, the first inbox folder, where notes come back), or invalid with the check that failed. The
 * folder may not equal, sit inside or contain an inbox folder, the Feeds folder (or one of its destinations), a protected folder or a plugin
 * output folder, and there must be an inbox to return to.
 */
export function laterFolderState(settings: StateSettings): LaterFolderState {
    const raw = typeof settings.laterFolder === 'string' ? settings.laterFolder.trim() : '';
    const folder = normalisePath(raw);
    if (folder === '') return { off: true };
    if (/^[a-zA-Z]:/.test(raw) || raw.split(/[\\/]/).includes('..')) return { ok: false, code: 'later-folder-invalid' };
    const all = (settings.sweepInboxFolders ?? []).map(normalisePath);
    const inbox = all.filter(Boolean);
    if (all.length === 0) return { ok: false, code: 'later-folder-no-inbox' };
    // An inbox folder that is the vault root contains every folder, so no Later folder can be disjoint from it.
    if (all.includes('')) return { ok: false, code: 'later-folder-invalid' };
    const others = [...inbox, ...resolveProtectedFolders(settings), ...feedsConfiguredPaths(settings as AIOrganiserSettings), ...getPluginManagedFolders(settings as AIOrganiserSettings).map(normalisePath)].filter(Boolean);
    if (others.some((o) => clashes(folder, o))) return { ok: false, code: 'later-folder-invalid' };
    return { ok: true, folder, home: inbox[0] };
}

export type ValidLater = { folder: string; home: string };

/** The folder to use for a Later now: the weekly rhythm is on and the folder is valid; otherwise null and Later is the date alone. */
export function activeLaterFolder(settings: StateSettings & Parameters<typeof weeklyRhythmOn>[0]): ValidLater | null {
    if (!weeklyRhythmOn(settings)) return null;
    const state = laterFolderState(settings);
    return 'folder' in state ? { folder: state.folder, home: state.home } : null;
}

const insideInbox = (settings: StateSettings, path: string): boolean => (settings.sweepInboxFolders ?? []).map(normalisePath).filter(Boolean).some((f) => isInsideOrEqual(path, f));

// ---- who brings notes back -------------------------------------------------------------------------------------------------------

export type LaterOwnership = 'this' | 'other' | 'none';

export function laterOwnership(plugin: AIOrganiserPlugin): LaterOwnership {
    const owner = plugin.settings.laterDeviceId;
    if (!owner) return 'none';
    return owner === deviceId(plugin) ? 'this' : 'other';
}

/** Make this computer the one that brings notes back (the settings button, and the first time the folder is set). A save that fails puts the old owner back. */
export async function claimLaterDevice(plugin: AIOrganiserPlugin): Promise<Result<void>> {
    const before = plugin.settings.laterDeviceId;
    const mine = deviceId(plugin);
    plugin.settings.laterDeviceId = mine;
    try {
        await plugin.saveSettings();
        return ok(undefined);
    } catch (e) {
        logger.error('Filing', 'Could not save which computer brings notes back', e);
        if (plugin.settings.laterDeviceId === mine) plugin.settings.laterDeviceId = before;
        return err('later-claim-failed');
    }
}

// ---- Later with a move, and its Undo ---------------------------------------------------------------------------------------------

/** What a Later did, kept in memory for the Undo button only. `to` is null when the note stayed where it was. */
export interface LaterReceipt { file: TFile; from: string; to: string | null; dayBefore: string | null; daySet: string; /** Why the note stayed in the inbox, when parking was refused */ parkRefused?: string }

const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/**
 * Set the note aside until `day` and, when it is in an inbox folder and the Later folder is in use, move it there. The date comes first and is
 * verified; a refused or failed move leaves the date set and the note where it was (`parkRefused` says why). Runs under the filing lock.
 */
export function setLaterAndPark(plugin: AIOrganiserPlugin, path: string, day: string, now: number = Date.now(), deps: FilingDeps = filingDeps(plugin)): Promise<Result<LaterReceipt>> {
    return runExclusive(async () => {
        try {
            const file = plugin.app.vault.getAbstractFileByPath(path);
            if (!(file instanceof TFile)) return err('filing-gone');
            const set = await setLaterLive(plugin, path, day, now);
            if (!set.ok) return err(set.error);
            const receipt: LaterReceipt = { file, from: path, to: null, dayBefore: set.value, daySet: day };
            // From here the date is written: nothing below may turn this into a failure, only into a note that stayed (`parkRefused`).
            try {
            const gate = activeLaterFolder(plugin.settings);
            if (!gate || !insideInbox(plugin.settings, normalisePath(path))) return ok(receipt);
            if (deps.busy(path)) { receipt.parkRefused = 'filing-in-progress'; return ok(receipt); }
            if (await deps.leftOut(file, gate.folder)) { receipt.parkRefused = 'filing-left-out'; return ok(receipt); }
            let out;
            try {
                out = await moveNoteToFolder(plugin, file, gate.folder, gate.folder);
            } catch (e) {
                logger.error('Filing', 'The note could not be moved to the Later folder', e);
                receipt.parkRefused = 'filing-failed';
                return ok(receipt);
            }
            if (out.kind !== 'moved') { receipt.parkRefused = out.kind === 'skipped' ? REASON[out.reason] : 'filing-failed'; return ok(receipt); }
            // The move happened; a record that could not follow is logged, never reported as a failed Later.
            if (!out.same) await deps.moved(out.from, out.to).catch((e: unknown) => logger.warn('Filing', 'The meeting records could not follow the move', e));
            receipt.to = out.to;
            return ok(receipt);
            } catch (e) {
                logger.error('Filing', 'The note could not be moved to the Later folder', e);
                receipt.parkRefused = 'filing-failed';
                return ok(receipt);
            }
        } catch (e) {
            logger.error('Filing', 'Later failed', e);
            return err('filing-failed');
        }
    });
}

const failedBatch = (path: string, error: string): BatchResult<BringBackItem> => ({ items: [{ path, state: 'failed' }], errors: [{ source: path, error }], warnings: [], isPartial: false });

/**
 * Take a Later back. Preflight, changing nothing: the live file at the expected path must be the file the Later acted on, and (after a move) its
 * date must still be the one that was set. Without a move this is today's Undo (the guarded `bringBack`). After a move the note goes back to its
 * old folder first, only when no different file holds the old name, and then its date is restored; if that fails the note is back and the
 * receipt says the move is done, so a second Undo restores only the date.
 */
export function undoLater(plugin: AIOrganiserPlugin, receipt: LaterReceipt, deps: FilingDeps = filingDeps(plugin)): Promise<BatchResult<BringBackItem>> {
    return runExclusive(async () => {
        const at = receipt.to ?? receipt.from;
        try {
            const { vault } = plugin.app;
            if (vault.getAbstractFileByPath(at) !== receipt.file) return failedBatch(at, 'filing-undo-unavailable');
            if (receipt.to === null) return await bringBackLive(plugin, [receipt.from], receipt.dayBefore, receipt.daySet);
            const live = await readLaterDay(plugin, receipt.to);
            if (!live.ok) return failedBatch(at, live.error);
            if (live.value === null) return failedBatch(at, 'filing-undo-unavailable');
            if (live.value !== receipt.daySet) return failedBatch(at, 'filing-undo-newer-date');
            if (deps.busy(receipt.to)) return failedBatch(at, 'filing-in-progress');
            const occupant = vault.getAbstractFileByPath(receipt.from);
            if (occupant && occupant !== receipt.file) return failedBatch(at, 'later-undo-taken');
            const back = await moveNoteToFolder(plugin, receipt.file, folderOf(receipt.from), null);
            if (back.kind !== 'moved') return failedBatch(at, back.kind === 'skipped' && back.reason === 'name-taken' ? 'later-undo-taken' : 'filing-undo-unavailable');
            const wasAt = receipt.to;
            receipt.to = null;
            await deps.moved(wasAt, receipt.from).catch((e: unknown) => logger.warn('Filing', 'The meeting records could not follow the undo', e));
            const restored = await bringBackLive(plugin, [receipt.from], receipt.dayBefore, receipt.daySet);
            const failed = restored.errors.length > 0 || restored.items.some((i) => i.state === 'failed');
            return failed ? failedBatch(receipt.from, 'later-undo-date') : restored;
        } catch (e) {
            logger.error('Filing', 'Undo of Later failed', e);
            return failedBatch(at, 'filing-failed');
        }
    });
}

// ---- moving a note from the Later folder back to the inbox -----------------------------------------------------------------------------

/** Move `file` to `home` under the lock already held: the same guarded move as filing, then the records follow. A taken name is `later-return-taken`. */
async function moveHome(plugin: AIOrganiserPlugin, file: TFile, home: string, deps: FilingDeps): Promise<Result<string>> {
    if (deps.busy(file.path)) return err('filing-in-progress');
    try {
        const out = await moveNoteToFolder(plugin, file, home, null);
        if (out.kind === 'skipped') return err(out.reason === 'name-taken' ? 'later-return-taken' : REASON[out.reason]);
        if (out.kind !== 'moved') return err('filing-failed');
        if (!out.same) await deps.moved(out.from, out.to).catch((e: unknown) => logger.warn('Filing', 'The meeting records could not follow the move', e));
        return ok(out.to);
    } catch (e) {
        logger.error('Filing', 'The note could not be moved back to the inbox', e);
        return err('filing-failed');
    }
}

/**
 * The person's own Bring back. Outside a valid Later folder (or with none) it is `bringBack`, unchanged. Inside it the note moves to the inbox
 * first and its date goes after: a refused move changes nothing, so the note stays listed as set aside; a date that cannot be removed after
 * the move leaves the note in the inbox with its date (`later-bring-date`). Runs on any computer and allows a date still ahead.
 */
export async function bringBackNow(plugin: AIOrganiserPlugin, paths: readonly string[], deps: FilingDeps = filingDeps(plugin)): Promise<BatchResult<BringBackItem>> {
    // No Later folder set: exactly today's batch.
    if (typeof plugin.settings.laterFolder !== 'string' || plugin.settings.laterFolder.trim() === '') return bringBack(plugin, paths);
    const all: BatchResult<BringBackItem> = { items: [], errors: [], warnings: [], isPartial: false };
    for (const path of paths) {
        // The folder, its validity and `home` are read under this note's own lock, so a settings change while it waited, or between two notes, counts.
        const one = await runExclusive(async () => {
            const state = laterFolderState(plugin.settings);
            const live = plugin.app.vault.getAbstractFileByPath(path);
            if ('folder' in state && live instanceof TFile && isInsideOrEqual(normalisePath(live.path), state.folder)) return bringOneHome(plugin, live, state, deps);
            return bringBackLive(plugin, [path]);
        });
        all.items.push(...one.items);
        all.errors.push(...one.errors);
        all.warnings.push(...one.warnings);
    }
    all.isPartial = all.errors.length > 0 && all.errors.length < all.items.length;
    return all;
}

async function bringOneHome(plugin: AIOrganiserPlugin, file: TFile, state: { folder: string; home: string }, deps: FilingDeps): Promise<BatchResult<BringBackItem>> {
    const path = file.path;
    const moved = await moveHome(plugin, file, state.home, deps);
    if (!moved.ok) return failedBatch(path, moved.error);
    const back = await bringBackLive(plugin, [moved.value]);
    if (back.errors.length > 0 || back.items.some((i) => i.state === 'failed')) return failedBatch(moved.value, 'later-bring-date');
    return back;
}

// ---- the scheduled return --------------------------------------------------------------------------------------------------------

/** How many notes wait in the Later folder (the settings line, and the rescue button's count). */
export function laterFolderCount(plugin: AIOrganiserPlugin): number {
    return laterRescueState(plugin).count;
}

export type RescueState =
    | { kind: 'off'; count: 0 }
    | { kind: 'ready'; folder: string; home: string; count: number }
    | { kind: 'blocked'; code: 'later-folder-protected' | 'later-folder-invalid' | 'later-folder-no-inbox'; count: number };

/**
 * What the rescue can do, by the CONFIGURED folder and whatever else is valid, independent of why the folder stopped being usable (an inbox list
 * that now contains it, a protected overlap elsewhere): `home` is the first inbox folder that does not overlap it. A protected Later folder is
 * never emptied; with no usable inbox there is nowhere to go.
 */
export function laterRescueState(plugin: AIOrganiserPlugin): RescueState {
    const raw = typeof plugin.settings.laterFolder === 'string' ? plugin.settings.laterFolder.trim() : '';
    const folder = normalisePath(raw);
    if (folder === '' || /^[a-zA-Z]:/.test(raw) || raw.split(/[\\/]/).includes('..')) return { kind: 'off', count: 0 };
    const count = getNotesInScope(plugin.app, folder).length;
    if (resolveProtectedFolders(plugin.settings).some((p) => clashes(folder, p))) return { kind: 'blocked', code: 'later-folder-protected', count };
    // Feeds and plugin output folders are never emptied into or around: an overlap in either direction blocks the rescue.
    const owned = [...feedsConfiguredPaths(plugin.settings), ...getPluginManagedFolders(plugin.settings)].map(normalisePath).filter(Boolean);
    if (owned.some((o) => clashes(folder, o))) return { kind: 'blocked', code: 'later-folder-invalid', count };
    const home = (plugin.settings.sweepInboxFolders ?? []).map(normalisePath).find((f) => f !== '' && !clashes(folder, f));
    return home === undefined ? { kind: 'blocked', code: 'later-folder-no-inbox', count } : { kind: 'ready', folder, home, count };
}

/** The error of a run that failed as a whole (not one note): its source is empty. */
export const RETURN_FAILED = 'later-return-failed';

export interface ReturnControl { stopped(): boolean }

const batch = (): BatchResult<string> => ({ items: [], errors: [], warnings: [], isPartial: false });
const finish = (r: BatchResult<string>): BatchResult<string> => { r.isPartial = r.errors.length > 0 && r.items.length > 0; return r; };

/**
 * Bring every due note in the Later folder back to the inbox. Does nothing unless the rhythm is on, the folder is valid and this computer owns
 * the return. Each note is looked at again under the lock (still in the folder, still due, owner unchanged) and the run stops at once when the
 * owner moves or `ctl.stopped()`. The date stays on the note, so it is due in the inbox and shows under Back today. Never rejects.
 */
export async function returnDue(plugin: AIOrganiserPlugin, now: number = Date.now(), ctl: ReturnControl = { stopped: () => false }, deps: FilingDeps = filingDeps(plugin)): Promise<BatchResult<string>> {
    const result = batch();
    try {
        const first = activeLaterFolder(plugin.settings);
        if (!first || laterOwnership(plugin) !== 'this') return result;
        const due = getNotesInScope(plugin.app, first.folder).filter((f) => isDue((plugin.app.metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined)?.[LATER_KEY], now));
        for (const candidate of due) {
            if (ctl.stopped()) break;
            let stop = false;
            try {
              await runExclusive(async () => {
                const gate = activeLaterFolder(plugin.settings);
                if (!gate || laterOwnership(plugin) !== 'this' || ctl.stopped()) { stop = true; return; }
                const live = plugin.app.vault.getAbstractFileByPath(candidate.path);
                if (!(live instanceof TFile) || !isInsideOrEqual(live.path, gate.folder)) return;
                if (!isDue(readFrontmatterRecord(await readLive(plugin, live))?.[LATER_KEY], now)) return;
                // After the await: the owner, the switch, the folder and `home` are read again, right before the move.
                const again = activeLaterFolder(plugin.settings);
                if (!again || laterOwnership(plugin) !== 'this' || ctl.stopped()) { stop = true; return; }
                if (plugin.app.vault.getAbstractFileByPath(candidate.path) !== live || !isInsideOrEqual(live.path, again.folder)) return;
                const moved = await moveHome(plugin, live, again.home, deps);
                if (moved.ok) result.items.push(moved.value);
                else { result.errors.push({ source: candidate.path, error: moved.error }); logger.warn('Filing', `${candidate.path} could not come back (${moved.error})`); }
              });
            } catch (e) {
                // One note's unexpected failure is its own stable error; the others still get their turn.
                logger.error('Filing', `${candidate.path} could not come back`, e);
                result.errors.push({ source: candidate.path, error: 'filing-failed' });
            }
            if (stop) break;
        }
    } catch (e) {
        logger.error('Filing', 'The return from the Later folder failed', e);
        result.errors.push({ source: '', error: RETURN_FAILED });
    }
    return finish(result);
}

/**
 * The rescue: every note in the Later folder goes to the inbox, whatever its date, which each note keeps. Independent of the weekly rhythm and
 * of who owns the return; it needs only a folder that is still valid. A name that is taken or a protected note stays and is listed.
 */
export async function emptyLaterFolder(plugin: AIOrganiserPlugin, deps: FilingDeps = filingDeps(plugin)): Promise<BatchResult<string>> {
    const result = batch();
    const state = laterRescueState(plugin);
    if (state.kind === 'blocked' && state.count > 0) { result.errors.push({ source: plugin.settings.laterFolder, error: state.code }); return finish(result); }
    if (state.kind !== 'ready') return result;
    for (const candidate of getNotesInScope(plugin.app, state.folder)) {
        try {
            await runExclusive(async () => {
                // Under the lock: still the note that was listed, and still inside the folder as it is configured now.
                const now = laterRescueState(plugin);
                const live = plugin.app.vault.getAbstractFileByPath(candidate.path);
                if (now.kind !== 'ready' || live !== candidate || !isInsideOrEqual(candidate.path, now.folder)) return;
                const moved = await moveHome(plugin, candidate, now.home, deps);
                if (moved.ok) result.items.push(moved.value);
                else { result.errors.push({ source: candidate.path, error: moved.error }); logger.warn('Filing', `${candidate.path} could not be brought back (${moved.error})`); }
            });
        } catch (e) {
            logger.error('Filing', `${candidate.path} could not be brought back`, e);
            result.errors.push({ source: candidate.path, error: 'filing-failed' });
        }
    }
    return finish(result);
}

export type LaterFolderChange = { kind: 'unchanged' } | { kind: 'saved'; claimFailed: boolean } | { kind: 'not-empty'; count: number; folder: string } | { kind: 'invalid'; code: LaterFolderCode } | { kind: 'failed' };

/**
 * The person's committed edit of the Later folder setting. A change (or clearing) is refused, nothing changed, while the old folder still holds
 * notes: they would be stranded with no way back. A new folder that fails the checks is refused too. The first folder set on a computer with
 * no owner makes it the owner.
 */
export function changeLaterFolder(plugin: AIOrganiserPlugin, value: string, save: (v: string) => Promise<'saved' | 'failed' | 'overtaken'>): Promise<LaterFolderChange> {
    // The filing lock: it waits for a Later or a return still in flight, so the old folder is counted after they land.
    return runExclusive(() => changeLaterFolderLocked(plugin, value, save));
}

async function changeLaterFolderLocked(plugin: AIOrganiserPlugin, value: string, save: (v: string) => Promise<'saved' | 'failed' | 'overtaken'>): Promise<LaterFolderChange> {
    const old = plugin.settings.laterFolder ?? '';
    const next = value.trim();
    if (normalisePath(next) === normalisePath(old)) return { kind: 'unchanged' };
    const oldFolder = normalisePath(old);
    const count = oldFolder === '' ? 0 : getNotesInScope(plugin.app, oldFolder).length;
    if (count > 0) return { kind: 'not-empty', count, folder: oldFolder };
    const checked = laterFolderState({ ...plugin.settings, laterFolder: next });
    if ('ok' in checked && !checked.ok) return { kind: 'invalid', code: checked.code };
    const first = old.trim() === '' && next !== '' && !plugin.settings.laterDeviceId;
    if (await save(next) !== 'saved') return { kind: 'failed' };
    const claimed = first ? await claimLaterDevice(plugin) : null;
    return { kind: 'saved', claimFailed: claimed !== null && !claimed.ok };
}
