/**
 * One pass over the notes the metadata cache already knows: which plain notes in the inbox folders are waiting to be filed, and which
 * notes (of any kind) the person set aside until a later day. Pure: no file is read, nothing is written. While filing is off it returns
 * nothing at all, and `aio-later` means nothing: the page, the count and the timer are exactly what they were. With the weekly rhythm on, a return
 * date counts on any note in the vault: the notes whose day has come are handed back as `due` for the Back today group.
 */
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { isPeopleFile } from '../../core/peopleFiles';
import type { ProcessItem } from '../process/processProjection';
import { startsWithDate } from '../../utils/dateInTitle';
import { LATER_KEY, isDue, isSetAside, nextDueAt, writtenDay } from './laterDate';
import type { DueNote } from '../rhythm/backToday';
import { isHandled } from './handledNote';

/** A note carrying one of these belongs to a meeting or a recording: it is filed with its meeting, never as a plain note. */
export const COMPANION_KEYS: readonly string[] = ['aio-meeting-id', 'aio-transcript-of', 'aio-added-transcript-of', 'aio-notes-of', 'plaud-id'];

/** A Handoff section, from the headings the metadata cache knows. */
export const hasHandoffHeading = (headings: ReadonlyArray<{ level: number; heading: string }> | undefined): boolean =>
    (headings ?? []).some((h) => h.level <= 3 && h.heading.trim().toLowerCase() === 'handoff');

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
    /** Notes whose return date has come, anywhere in the vault (the rhythm on only) */
    due: DueNote[];
    /** The moment the earliest set-aside day starts, for the day timer */
    dueAt: number | null;
}

export interface ScanOptions {
    inboxFolders: readonly string[];
    now: number;
    filingOn: boolean;
    /** The weekly rhythm is on: a return date counts on any note, not only in the inbox */
    rhythmOn?: boolean;
    /** Protected folders by path (a due note there is listed, never written) */
    isProtected?: (path: string) => boolean;
    /** Paths other owners already list: captures in the queue, the sweep report, transcripts and recordings */
    claimed: ReadonlySet<string>;
    /** The review's path guard: protected and left-out folders */
    excluded: (path: string) => boolean;
}

/** A plain note waiting in the inbox: not a people file, not in a left-out folder, no hand-back, not marked as handled, nothing another owner already lists, no meeting or recording companion key. */
export function isPlainInboxNote(f: ScanFile, inInbox: (path: string) => boolean, o: Pick<ScanOptions, 'claimed' | 'excluded'>): boolean {
    if (isPeopleFile(f.path) || o.excluded(f.path) || !inInbox(f.path) || f.hasHandoff || o.claimed.has(f.path) || isHandled(f.frontmatter)) return false;
    return !COMPANION_KEYS.some((k) => f.frontmatter?.[k] !== undefined);
}

export function scanInbox(files: readonly ScanFile[], o: ScanOptions): InboxScan {
    const none: InboxScan = { toFile: [], setAside: [], setAsidePaths: new Set(), due: [], dueAt: null };
    if (!o.filingOn && o.rhythmOn !== true) return none;
    const folders = o.inboxFolders.map(normalisePath).filter(Boolean);
    const inInbox = (path: string): boolean => folders.some((f) => isInsideOrEqual(normalisePath(path), f));
    const waiting: Array<{ file: ScanFile; row: ProcessItem }> = [];
    const setAside: SetAsideRow[] = [];
    const later: unknown[] = [];
    const due: DueNote[] = [];
    for (const f of files) {
        if (isPeopleFile(f.path)) continue;
        if (o.excluded(f.path)) {
            // Only a due note in a protected folder is listed (to open); a left-out folder, or a date still ahead, is none of the page's business.
            const held = f.frontmatter?.[LATER_KEY];
            if (o.rhythmOn === true && o.isProtected?.(f.path) === true && held !== undefined && held !== null) {
                if (!isSetAside(held, o.now)) due.push({ path: f.path, title: f.basename, day: writtenDay(held) ?? '', protected: true });
                // A date still ahead is not listed, but its day is on the timer: the note appears (to open) the moment it comes.
                else later.push(held);
            }
            continue;
        }
        const value = f.frontmatter?.[LATER_KEY];
        if (value !== undefined) later.push(value);
        if (isSetAside(value, o.now)) { setAside.push({ path: f.path, title: f.basename, until: writtenDay(value) ?? String(value) }); continue; }
        // An unreadable date counts as due (day ''), so a typo never hides a note.
        if (o.rhythmOn === true && isDue(value, o.now)) due.push({ path: f.path, title: f.basename, day: writtenDay(value) ?? '', protected: false });
        if (!o.filingOn) continue;
        if (!isPlainInboxNote(f, inInbox, o)) continue;
        const day = new Date(f.ctime).toISOString().slice(0, 10);
        waiting.push({ file: f, row: { sourceId: `file:${f.path}`, group: 'filing', title: f.basename, ...(startsWithDate(f.basename, day) ? {} : { detail: day }), actions: ['file', 'open'], route: { type: 'file-note', path: f.path }, path: f.path } });
    }
    waiting.sort((a, b) => a.file.ctime - b.file.ctime || a.file.path.localeCompare(b.file.path));
    setAside.sort((a, b) => a.until.localeCompare(b.until) || a.path.localeCompare(b.path));
    return { toFile: waiting.map((w) => w.row), setAside, setAsidePaths: new Set(setAside.map((s) => s.path)), due, dueAt: nextDueAt(later, o.now) };
}
