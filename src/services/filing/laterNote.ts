/**
 * Setting a note aside until a later day, and bringing it back. The rule for the property is `laterDate.ts`; these are the writes, each one
 * `applyNoteEdit` on the one frontmatter property. The decision is made inside `recompute(current)`, on the live text (an open editor can be
 * ahead of the file), and the result is checked on the live text afterwards: a write that did not change what it said is an error, never a success.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, BatchResult, ok, err } from '../../core/result';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { runExclusive } from '../inboxSweep/sweepCommit';
import { LATER_KEY, isSetAside, removeLaterChecked, setLaterText, validateLaterDay, writtenDay } from './laterDate';
import { readLive } from './liveText';
import { assertWritable, PROTECTED_PATH_ERROR, PROTECTION_UNREADABLE_ERROR } from '../../core/protectedPaths';
import { logger } from '../../utils/logger';

const laterOf = (text: string): unknown => readFrontmatterRecord(text)?.[LATER_KEY];

/** One edit of one note: `change` on the live text, then `verify` on the live text after the write. */
async function editLive(plugin: AIOrganiserPlugin, file: TFile, change: (current: string) => Result<string>, verify: (live: string) => boolean): Promise<Result<void>> {
    // Said here, before anything is read; the write seam checks again at the write itself.
    const allowed = assertWritable(plugin.settings.protectedFolders, 'modify', file.path);
    if (!allowed.ok) return allowed;
    try {
        const baseline = await readLive(plugin, file);
        const done = await applyNoteEdit(plugin, {
            kind: 'composite', filePath: file.path, baseline,
            recompute: (current) => { const next = change(current); return next.ok ? ok({ content: next.value }) : err(next.error); },
        }, { review: false });
        if (!done.ok) return err(done.error);
        return verify(await readLive(plugin, file)) ? ok(undefined) : err('filing-failed');
    } catch (e) {
        logger.error('Filing', 'The later date could not be written', e);
        return err('filing-failed');
    }
}

/**
 * Take `aio-later` off and say what it was (null when there was none): inside a filing, which already holds the lock. With `keepFuture` (the
 * weekly rhythm on) a date still ahead stays on the note and nothing is taken, so the filed note comes back on its day; one that has come is taken off.
 */
export async function takeLaterLive(plugin: AIOrganiserPlugin, file: TFile, keepFuture = false, now: number = Date.now()): Promise<Result<string | null>> {
    let old: string | null = null;
    let kept = false;
    const done = await editLive(plugin, file, (cur) => {
        const value = laterOf(cur);
        kept = keepFuture && isSetAside(value, now);
        old = value === undefined || kept ? null : writtenDay(value);
        return value === undefined || kept ? ok(cur) : removeLaterChecked(cur);
    }, (live) => kept || laterOf(live) === undefined);
    return done.ok ? ok(old) : err(done.error);
}

/**
 * Put `aio-later` back: inside a filing or an undo, which already hold the lock. A date the note has by now (set by hand, or Bring back on, after
 * it was filed) is newer than the one being restored and is never overwritten.
 */
export function putLaterLive(plugin: AIOrganiserPlugin, file: TFile, day: string): Promise<Result<void>> {
    return editLive(plugin, file, (cur) => (laterOf(cur) === undefined ? setLaterText(cur, day) : ok(cur)), (live) => laterOf(live) !== undefined);
}

/** Set the note aside until `day` (a real day after today). Returns what `aio-later` was before (null when it had none), for Undo. */
export function setLater(plugin: AIOrganiserPlugin, path: string, day: string, now: number = Date.now()): Promise<Result<string | null>> {
    return runExclusive(() => setLaterLive(plugin, path, day, now));
}

/** `setLater` inside a filing, an undo or a return, which already hold the lock (the lock is not re-entrant). */
export async function setLaterLive(plugin: AIOrganiserPlugin, path: string, day: string, now: number = Date.now()): Promise<Result<string | null>> {
    const valid = validateLaterDay(day, now);
    if (!valid.ok) return err('filing-later-invalid');
    const file = plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return err('filing-gone');
    let before: string | null = null;
    const done = await editLive(plugin, file, (cur) => { before = writtenDay(laterOf(cur)); return setLaterText(cur, day); }, (live) => writtenDay(laterOf(live)) === day);
    return done.ok ? ok(before) : err(done.error);
}

/** Failures a Bring back reports as they are, because each one tells the person what to do; any other failure of the write is `filing-failed`. */
const PRESERVED_ERRORS: ReadonlySet<string> = new Set([PROTECTED_PATH_ERROR, PROTECTION_UNREADABLE_ERROR, 'baseline-changed', 'target-missing']);

/** What happened to one note of a Bring back: its date was changed, it had none, it has a newer date that stays, it is not there, or the write did not take. */
export interface BringBackItem { path: string; state: 'changed' | 'unchanged' | 'newer' | 'missing' | 'failed' }

/** How many notes really changed. */
export const changedCount = (r: BatchResult<BringBackItem>): number => r.items.filter((i) => i.state === 'changed').length;
/** The first thing that went wrong: an error, or a note that was gone (nothing changed, so it is never reported as done). */
export const firstFailure = (r: BatchResult<BringBackItem>): string | null => r.errors[0]?.error
    ?? (r.items.some((i) => i.state === 'missing') ? 'filing-gone' : r.items.some((i) => i.state === 'newer') ? 'filing-undo-newer-date' : null);

/**
 * Take `aio-later` off one or more notes (Bring back, and Undo of Later), or put `restore` back, also on a note that has lost its date since. Every
 * note has its own outcome: one that already is as asked is `unchanged`, one that is gone `missing`, and one whose write did not take `failed` (an error). A failure never hides what the other notes
 * of the batch did, so a caller can say how far it got. `undoing` is the date an Undo takes back: a note that has another date by now keeps it (`newer`).
 */
export function bringBack(plugin: AIOrganiserPlugin, paths: readonly string[], restore?: string | null, undoing?: string): Promise<BatchResult<BringBackItem>> {
    return runExclusive(() => bringBackLive(plugin, paths, restore, undoing));
}

/** `bringBack` inside an undo, a return or a bring-back that already hold the lock (the lock is not re-entrant). */
export async function bringBackLive(plugin: AIOrganiserPlugin, paths: readonly string[], restore?: string | null, undoing?: string): Promise<BatchResult<BringBackItem>> {
    const items: BringBackItem[] = [];
    const errors: BatchResult<BringBackItem>['errors'] = [];
    const warnings: string[] = [];
    for (const path of paths) {
        const file = plugin.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) { items.push({ path, state: 'missing' }); warnings.push(`${path}: not found`); continue; }
        let changed = false;
        let newer = false;
        const wanted = restore === undefined || restore === null ? undefined : restore;
        const done = await editLive(plugin, file, (cur) => {
            const value = laterOf(cur);
            changed = wanted === undefined ? value !== undefined : writtenDay(value) !== wanted;
            newer = changed && undoing !== undefined && value !== undefined && writtenDay(value) !== undoing;
            if (!changed || newer) return ok(cur);
            return wanted === undefined ? removeLaterChecked(cur) : setLaterText(cur, wanted);
        }, (live) => newer || (wanted === undefined ? laterOf(live) === undefined : writtenDay(laterOf(live)) === wanted));
        if (!done.ok) { items.push({ path, state: 'failed' }); errors.push({ source: path, error: PRESERVED_ERRORS.has(done.error) ? done.error : 'filing-failed' }); }
        else items.push({ path, state: newer ? 'newer' : changed ? 'changed' : 'unchanged' });
    }
    return { items, errors, warnings, isPartial: errors.length > 0 && errors.length < items.length };
}
