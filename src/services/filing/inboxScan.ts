/**
 * One pass over the notes the metadata cache already knows: which plain notes in the inbox folders are waiting to be filed, and which
 * notes (of any kind) the person set aside until a later day. Pure: no file is read, nothing is written. While filing is off it returns
 * nothing at all, and `aio-later` means nothing: the page, the count and the timer are exactly what they were.
 */
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { isPeopleFile } from '../../core/peopleFiles';
import type { ProcessItem } from '../process/processProjection';
import { startsWithDate } from '../../utils/dateInTitle';
import { LATER_KEY, isSetAside, nextDueAt } from './laterDate';

/** A note carrying one of these belongs to a meeting or a recording: it is filed with its meeting, never as a plain note. */
export const COMPANION_KEYS: readonly string[] = ['aio-meeting-id', 'aio-transcript-of', 'aio-added-transcript-of', 'aio-notes-of', 'plaud-id'];

export interface ScanFile {
    path: string;
    basename: string;
    ctime: number;
    mtime: number;
    frontmatter: Record<string, unknown> | undefined;
    /** A "Handoff" heading: a hand-back belongs to its own review */
    hasHandoff: boolean;
}

export interface SetAsideRow { path: string; title: string; until: string }

export interface InboxScan {
    toFile: ProcessItem[];
    setAside: SetAsideRow[];
    setAsidePaths: Set<string>;
    /** The moment the earliest set-aside day starts, for the day timer */
    dueAt: number | null;
}

export interface ScanOptions {
    inboxFolders: readonly string[];
    now: number;
    filingOn: boolean;
    /** Paths other owners already list: captures in the queue, the sweep report, transcripts and recordings */
    claimed: ReadonlySet<string>;
    /** The review's path guard: protected and left-out folders */
    excluded: (path: string) => boolean;
}

/** A plain note waiting in the inbox: not a people file, not in a left-out folder, no hand-back, nothing another owner already lists, no meeting or recording companion key. */
export function isPlainInboxNote(f: ScanFile, inInbox: (path: string) => boolean, o: Pick<ScanOptions, 'claimed' | 'excluded'>): boolean {
    if (isPeopleFile(f.path) || o.excluded(f.path) || !inInbox(f.path) || f.hasHandoff || o.claimed.has(f.path)) return false;
    return !COMPANION_KEYS.some((k) => f.frontmatter?.[k] !== undefined);
}

export function scanInbox(files: readonly ScanFile[], o: ScanOptions): InboxScan {
    const none: InboxScan = { toFile: [], setAside: [], setAsidePaths: new Set(), dueAt: null };
    if (!o.filingOn) return none;
    const folders = o.inboxFolders.map(normalisePath).filter(Boolean);
    const inInbox = (path: string): boolean => folders.some((f) => isInsideOrEqual(normalisePath(path), f));
    const waiting: Array<{ file: ScanFile; row: ProcessItem }> = [];
    const setAside: SetAsideRow[] = [];
    const later: unknown[] = [];
    for (const f of files) {
        if (isPeopleFile(f.path) || o.excluded(f.path)) continue;
        const value = f.frontmatter?.[LATER_KEY];
        if (value !== undefined) later.push(value);
        if (isSetAside(value, o.now)) { setAside.push({ path: f.path, title: f.basename, until: String(value) }); continue; }
        if (!isPlainInboxNote(f, inInbox, o)) continue;
        const day = new Date(f.ctime).toISOString().slice(0, 10);
        waiting.push({ file: f, row: { sourceId: `file:${f.path}`, group: 'filing', title: f.basename, ...(startsWithDate(f.basename, day) ? {} : { detail: day }), actions: ['file', 'open'], route: { type: 'file-note', path: f.path }, path: f.path } });
    }
    waiting.sort((a, b) => a.file.ctime - b.file.ctime || a.file.path.localeCompare(b.file.path));
    setAside.sort((a, b) => a.until.localeCompare(b.until) || a.path.localeCompare(b.path));
    return { toFile: waiting.map((w) => w.row), setAside, setAsidePaths: new Set(setAside.map((s) => s.path)), dueAt: nextDueAt(later, o.now) };
}
