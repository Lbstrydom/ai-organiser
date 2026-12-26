/**
 * What the filing window offers for one note, as plain data: up to three suggested folders with their reasons, the archive, the Later
 * dates, whether Trash is offered, and whether the note has waited long enough to show the archive first. Pure, so a test reads it and the
 * window only draws it.
 */
import { laterChoices, isSetAside } from './laterDate';
import { suggestFolders, type Suggestion } from './suggestFolders';
import { isoDay } from '../../utils/smallHelpers';

/** A note that was set aside and has waited longer than this shows the archive first. */
export const STALE_DAYS = 14;
const DAY_MS = 86400000;

export interface PlanInput {
    title: string;
    created: number;
    /** The note's `aio-later` value as written, if any */
    later: unknown;
    now: number;
    projectFolder: string | null;
    earlier: ReadonlyArray<{ title: string; folder: string; mtime: number }>;
    folders: readonly string[];
    /** The archive folder to file into: the PARA archive root, or the plugin's own */
    archive: string | null;
    /** Actions of this meeting are still to decide */
    undecidedActions: boolean;
    /** The person has set PARA folders */
    haveRoots: boolean;
    /** The folder of the note this one was just added to, when it may be offered */
    beside?: string;
}

export interface FilingPlan {
    suggestions: Suggestion[];
    archive: string | null;
    archiveFirst: boolean;
    waitedSince: string | null;
    later: { tomorrow: string; nextWeek: string };
    trashOffered: boolean;
    chooseFoldersHint: boolean;
}

export function planFiling(i: PlanInput): FilingPlan {
    const cameBack = i.later !== undefined && !isSetAside(i.later, i.now);
    const old = i.now - i.created > STALE_DAYS * DAY_MS;
    const archiveFirst = cameBack && old && i.archive !== null && !i.beside;
    const d = new Date(i.created);
    const waitedSince = archiveFirst ? isoDay(d) : null;
    return {
        suggestions: suggestFolders({ title: i.title, projectFolder: i.projectFolder, earlier: i.earlier, folders: i.folders, ...(i.beside ? { beside: i.beside } : {}), ...(i.archive ? { archive: i.archive } : {}) }),
        archive: i.archive,
        archiveFirst,
        waitedSince,
        later: laterChoices(i.now),
        trashOffered: !i.undecidedActions,
        chooseFoldersHint: !i.haveRoots,
    };
}
