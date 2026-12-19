/**
 * Filing one note: the single function behind the filing window, the waiting page and the note button. It moves the note into a
 * folder (with the link-keeping rename) or puts it in the trash, through `moveCore`, so the checks are the sweep's own. Never rejects:
 * every failure is a `Result.err` with a stable guidance code. One filing runs at a time (`runExclusive`, shared with the sweep).
 *
 * Before a move `aio-later` is taken off, so a filed note is not "set aside"; when the move is then refused it is put back. A meeting
 * still being made, and a meeting with actions to decide whose new folder the meeting guard leaves out, are not filed. After a move the
 * meeting's records follow the note (`followMove`); the receipt lets the person put it back (`undoMove`).
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { runExclusive } from '../inboxSweep/sweepCommit';
import { exclusionReason } from '../inboxSweep/sweepGuard';
import { meetingGuardPolicy } from '../meetingPipeline/meetingPolicy';
import { isUnderWay } from '../meetingPipeline/processingJournal';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { moveNoteToFolder, trashNoteIfUnchanged, type MoveSkipReason } from './moveCore';
import { pluginArchiveFolder } from '../inboxSweep/sweepFiling';
import { followNoteMove } from './followMove';
import { renamesOf } from './renameLog';
import { LATER_KEY, removeLaterText, setLaterText, writtenDay } from './laterDate';

export type FileRequest = { path: string; to: { type: 'move'; folder: string } | { type: 'trash'; expectedHash: string } };

export interface Receipt { file: TFile; from: string; to: string; later: string | null; /** Renames of the file before this filing */ renames: number }

export type Filed = { kind: 'moved'; receipt: Receipt } | { kind: 'trashed' };

export type FilingCode = 'filing-changed' | 'filing-protected' | 'filing-name-taken' | 'filing-folder-gone' | 'filing-gone' | 'filing-failed'
    | 'filing-in-progress' | 'filing-left-out' | 'filing-undo-unavailable' | 'filing-undecided-actions';

/** What filing needs from the rest of the plugin; the real ones are `filingDeps(plugin)`. */
export interface FilingDeps {
    /** True while the meeting is still being made */
    busy(path: string): boolean;
    /** True for a meeting with actions to decide whose new folder the meeting guard leaves out */
    leftOut(file: TFile, folder: string): Promise<boolean>;
    /** True for a meeting whose actions are not decided yet: it is never trashed */
    undecided(file: TFile): Promise<boolean>;
    /** Takes `aio-later` off and returns what it was (null when there was none) */
    takeLater(file: TFile): Promise<Result<string | null>>;
    /** Puts `aio-later` back; false when it could not be written */
    putLater(file: TFile, day: string): Promise<boolean>;
    /** The records that name the path follow the note */
    moved(from: string, to: string): Promise<void>;
}

const REASON: Record<MoveSkipReason, FilingCode> = {
    changed: 'filing-changed', protected: 'filing-protected', 'name-taken': 'filing-name-taken', 'folder-gone': 'filing-folder-gone',
};

export function filingDeps(plugin: AIOrganiserPlugin): FilingDeps {
    return {
        busy: (path) => (plugin.plaudImport?.processing.entries() ?? []).some((e) => e.notePath === path && isUnderWay(e)),
        leftOut: async (file, folder) => {
            const text = await plugin.app.vault.read(file);
            if (readFrontmatterRecord(text)?.['aio-actions'] !== 'pending') return false;
            return exclusionReason(`${folder}/${file.name}`, text, meetingGuardPolicy(plugin)) !== null;
        },
        undecided: async (file) => readFrontmatterRecord(await plugin.app.vault.read(file))?.['aio-actions'] === 'pending',
        takeLater: async (file) => {
            const text = await plugin.app.vault.read(file);
            const value = readFrontmatterRecord(text)?.[LATER_KEY];
            if (value === undefined) return ok(null);
            const done = await applyNoteEdit(plugin, {
                kind: 'composite', filePath: file.path, baseline: text,
                recompute: (current) => ok({ content: removeLaterText(current) }),
            }, { review: false });
            return done.ok ? ok(writtenDay(value)) : err(done.error);
        },
        putLater: async (file, day) => {
            const text = await plugin.app.vault.read(file);
            const done = await applyNoteEdit(plugin, {
                kind: 'composite', filePath: file.path, baseline: text,
                recompute: (current) => { const next = setLaterText(current, day); return next.ok ? ok({ content: next.value }) : err(next.error); },
            }, { review: false });
            if (!done.ok) logger.warn('Filing', `aio-later could not be put back on ${file.path} (${done.error})`);
            return done.ok;
        },
        moved: (from, to) => followNoteMove(plugin, from, to),
    };
}

const fail = (code: FilingCode): Result<never> => err(code);

export function fileNote(plugin: AIOrganiserPlugin, req: FileRequest, deps: FilingDeps = filingDeps(plugin)): Promise<Result<Filed>> {
    return runExclusive(async () => {
        try {
            const file = plugin.app.vault.getAbstractFileByPath(req.path);
            if (!(file instanceof TFile)) return fail('filing-gone');
            if (deps.busy(file.path)) return fail('filing-in-progress');
            if (req.to.type === 'trash') {
                // Decided here too, not only by what the window showed when it opened: a meeting with actions still to decide is never trashed.
                if (await deps.undecided(file)) return fail('filing-undecided-actions');
                const out = await trashNoteIfUnchanged(plugin, file, req.to.expectedHash);
                if (out.kind === 'skipped') return fail(REASON[out.reason]);
                return ok({ kind: 'trashed' as const });
            }
            if (await deps.leftOut(file, req.to.folder)) return fail('filing-left-out');
            const taken = await deps.takeLater(file);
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

/** Put a filed note back where it was: only when the entry at its new path is still that same note and the old name is free. */
export function undoMove(plugin: AIOrganiserPlugin, receipt: Receipt, deps: FilingDeps = filingDeps(plugin)): Promise<Result<void>> {
    return runExclusive(async () => {
        try {
            const { vault } = plugin.app;
            // Any later rename of the note, even back to the same place, makes the receipt invalid (the filing's own move is the one allowed).
            if (vault.getAbstractFileByPath(receipt.to) !== receipt.file || vault.getAbstractFileByPath(receipt.from) || renamesOf(receipt.file) > receipt.renames + 1) return fail('filing-undo-unavailable');
            const back = await moveNoteToFolder(plugin, receipt.file, receipt.from.slice(0, Math.max(0, receipt.from.lastIndexOf('/'))), null);
            if (back.kind !== 'moved') return fail('filing-undo-unavailable');
            await deps.moved(receipt.to, receipt.from);
            if (receipt.later !== null && !(await deps.putLater(receipt.file, receipt.later))) return fail('filing-failed');
            return ok(undefined);
        } catch (e) {
            logger.error('Filing', 'Undo failed', e);
            return fail('filing-failed');
        }
    });
}
