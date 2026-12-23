/**
 * The app's own line of the top section, made at every write from the action lines as they will stand. Pure. A brief note's Bottom line
 * gets "Your move"; the In short of a note in levels gets what is still needed and the next meeting.
 */
import { err, ok, type Result } from '../../core/result';
import { isStoredExecBrief, type ExecBriefV1 } from './execBrief';
import { BRIEF_HEADING, LEVELS_HEADING, YOUR_MOVE_PREFIX, type StoredLayout } from './execBriefShape';
import { dayName } from './leanMinutes';
import { layoutOf, parseMeetingActions } from './meetingActions';
import { GLANCE_CLOSE, GLANCE_OPEN, fencedLines, hasStoredBrief, plainLine, sectionEnd } from './meetingNoteFormat';
import { countOf, oneAtATimeByKey } from '../../utils/smallHelpers';
import { isRecord } from '../../utils/typeGuards';
import { logger } from '../../utils/logger';

// ---- Your move -----------------------------------------------------------------------------------------------------------------

const ONE_ACTION_CHARS = 120;

/** The Bottom line's own line for the reader, from their unticked actions; null when they own none. */
export function yourMove(note: string, myNames: readonly string[]): string | null {
    const mine = parseMeetingActions(note, myNames, false).lines.filter((l) => l.ownerKind === 'mine' && !l.ticked);
    if (mine.length === 0) return null;
    const text = plainLine(mine[0].text);
    if (mine.length === 1 && text !== '' && text.length <= ONE_ACTION_CHARS) return `${YOUR_MOVE_PREFIX}${text}`;
    const due = mine.map((l) => l.due).filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()[0];
    const first = due !== undefined && dayName(due) !== '' ? `, the first due ${dayName(due)}` : '';
    return `${YOUR_MOVE_PREFIX}${mine.length} ${mine.length === 1 ? 'action' : 'actions'}${first}`;
}

const NEEDED_PREFIX = '- Still needed: ';
const NEXT_PREFIX = '- Next meeting: ';

/**
 * The In short line made by code: the next meeting, and for a brief made before the page carried its day also how many open actions have
 * no owner or no date; null when there is nothing to say.
 */
export function stillNeeded(note: string, next: string | undefined, myNames: readonly string[], gapsCounted = true): string | null {
    const open = parseMeetingActions(note, myNames, false).lines.filter((l) => !l.ticked);
    // An information meeting tracks no gaps
    const gaps = gapsCounted && layoutOf(note) === 'levels';
    const owners = gaps ? open.filter((l) => l.ownerKind === 'unassigned').length : 0;
    const dates = gaps ? open.filter((l) => l.dueNeeded).length : 0;
    const needed = [owners > 0 ? `an owner for ${countOf(owners, 'action', 'actions')}` : '', dates > 0 ? `a date for ${owners > 0 ? dates : countOf(dates, 'action', 'actions')}` : ''].filter((x) => x !== '').join(', ');
    const day = next !== undefined ? dayName(next) : '';
    if (needed !== '') return `${NEEDED_PREFIX}${needed}.${day !== '' ? ` Next meeting: ${day}.` : ''}`;
    return day !== '' ? `${NEXT_PREFIX}${day}.` : null;
}

/** The app's own line of the top section of a note in this layout, from the actions as they stand in `note` */
const appLine = (note: string, layout: StoredLayout, brief: ExecBriefV1, myNames: readonly string[]): string | null =>
    (layout === 'brief' ? yourMove(note, myNames) : stillNeeded(note, brief.levels?.next, myNames, brief.levels?.day === undefined));
const isAppLine = (line: string, layout: StoredLayout): boolean =>
    (layout === 'brief' ? line.startsWith(YOUR_MOVE_PREFIX) : line.startsWith(NEEDED_PREFIX) || line.startsWith(NEXT_PREFIX));

/** Where the top section of a brief glance block stands: 'none' when the note has no such glance block, 'invalid' when it is not whole. */
type BottomSection = { lines: string[]; ends: string[]; eol: string; open: number; head: number; end: number; close: number };
function bottomSection(note: string, layout: StoredLayout): BottomSection | 'none' | 'invalid' {
    const heading = layout === 'brief' ? BRIEF_HEADING.bottom : LEVELS_HEADING.inShort;
    // Each line keeps its own ending; only the rebuilt section takes the note's most common one
    const parts = note.split(/(\r?\n)/);
    const lines = parts.filter((_, i) => i % 2 === 0);
    const ends = parts.filter((_, i) => i % 2 === 1);
    const crlf = ends.filter((e) => e === '\r\n').length;
    const eol = crlf * 2 > ends.length ? '\r\n' : '\n';
    const fenced = fencedLines(lines);
    const open = lines.findIndex((l, i) => !fenced[i] && l.startsWith(GLANCE_OPEN) && l.includes(` layout=${layout} `));
    if (open < 0) return 'none';
    const close = lines.findIndex((l, i) => i > open && !fenced[i] && l.trim() === GLANCE_CLOSE);
    if (close < 0) return 'invalid';
    const heads = lines.flatMap((l, i) => (i > open && i < close && !fenced[i] && l.trim() === heading ? [i] : []));
    if (heads.length !== 1) return 'invalid';
    const head = heads[0];
    return { lines, ends, eol, open, head, end: Math.min(close, sectionEnd(lines, fenced, head + 1)), close };
}

/** The note with the section's lines replaced by `body` (each line takes the note's most common ending) */
function withSection(at: BottomSection, body: readonly string[]): string {
    const { lines, ends, eol, head, end } = at;
    const kept = (from: number, to: number): string => lines.slice(from, to).map((l, i) => `${l}${ends[from + i] ?? ''}`).join('');
    return `${kept(0, head + 1)}${body.map((l) => `${l}${eol}`).join('')}${kept(end, lines.length)}`;
}

/**
 * The one way the top section of a brief note is written after its body is: the section is rendered again from `bullets` (the brief's own,
 * without the app's line) and the app's `line`, made from the action lines as they now stand (ticked lines are done and left out). Nothing else of the old section is kept: every line from the Bottom line heading up to the next heading outside fenced code, or
 * the glance block's end, is replaced, fenced code and comments included, so no line placed there by hand or by a bug can survive.
 */
function rebuildBottom(at: BottomSection, bullets: readonly string[], line: string | null): string {
    // As the note format renders a section: a blank line, the bullets, and a blank line before a next section (none before the block's end)
    return withSection(at, ['', ...bullets.map((b) => `- ${b}`), ...(line ? [line] : []), ...(at.end < at.close ? [''] : [])]);
}

/**
 * The note with its Bottom line rendered again from the brief being written (a first write or a remake), through `rebuildBottom`.
 *
 * A note that is not a brief note, or has no brief glance block, is returned as it is. `plaud-process-render-invalid`, and nothing is
 * written, when the brief is missing or not a valid stored brief, or the block is not whole or holds other than one Bottom line.
 */
export function finalizeBrief(note: string, brief: unknown, myNames: readonly string[]): Result<string> {
    const layout = layoutOf(note);
    if (!hasStoredBrief(layout)) return ok(note);
    const at = bottomSection(note, layout);
    if (at === 'none') return ok(note);
    if (!isStoredExecBrief(brief) || at === 'invalid') return err('plaud-process-render-invalid');
    return ok(rebuildBottom(at, brief.bottom.map((b) => b.text), appLine(note, layout, brief, myNames)));
}

// ---- the stored brief ---------------------------------------------------------------------------------------------------------

/**
 * The briefs a meeting's notes were written with, newest first, one per brief write (a first write or a remake), keyed by the write id
 * the glance marker carries. Kept in the plugin data folder beside the generated content; the note stays the source of truth: a brief
 * is used only for the write whose id the note's glance block carries.
 */
export interface ExecBriefStoreV1 { v: 1; meetingId: string; briefs: Array<{ writeId: string; brief: ExecBriefV1 }> }
/** Writes kept: the newest, and nine before it: a note that was not replaced after all, or one put back to an earlier version, still finds the brief its glance was written with (a remake carries its matters forward) */
export const BRIEF_STORE_KEEP = 10;

export function isExecBriefStore(v: unknown): v is ExecBriefStoreV1 {
    return isRecord(v) && v.v === 1 && typeof v.meetingId === 'string' && Array.isArray(v.briefs)
        && v.briefs.every((b) => isRecord(b) && typeof b.writeId === 'string' && b.writeId !== '' && isStoredExecBrief(b.brief));
}
/**
 * The stored briefs in this text, or null when it does not parse or is not this meeting's store. One brief that is not valid (written by
 * another version, or damaged) is left out alone: the others still serve their notes, and the next write keeps them.
 */
export function parseBriefStore(text: string, meetingId: string): ExecBriefStoreV1 | null {
    try {
        const parsed: unknown = JSON.parse(text);
        if (!isRecord(parsed) || parsed.v !== 1 || parsed.meetingId !== meetingId || !Array.isArray(parsed.briefs)) return null;
        const briefs = parsed.briefs.filter((b): b is ExecBriefStoreV1['briefs'][number] => isRecord(b) && typeof b.writeId === 'string' && b.writeId !== '' && isStoredExecBrief(b.brief));
        // Reading never rewrites the store: the entry is left out only from what is read, and from the next brief kept, which says so too
        if (briefs.length < parsed.briefs.length) logger.warn('MeetingPipeline', `${parsed.briefs.length - briefs.length} stored brief(s) of a meeting are not valid and were left out`);
        return { v: 1, meetingId, briefs };
    } catch {
        return null;
    }
}

/** The file access keeping a brief needs: the vault adapter's */
export interface BriefStoreFiles {
    exists(path: string): Promise<boolean>; read(path: string): Promise<string>; write(path: string, text: string): Promise<void>; mkdir(path: string): Promise<void>;
}
const storeTurns = oneAtATimeByKey();

/**
 * Keeps `brief` under `writeId` in the meeting's store at `path`. The read, the merge and the write are one turn per store file: two writes of
 * one meeting that finish together (a remake and a names answer, two remakes) each add their brief, and neither drops the other's, so the
 * brief whose write id ends in the note is always there. Damaged content is replaced: it could serve no write (a damaged entry alone is
 * dropped, the others kept). A file that only could not be read this time throws and keeps its older briefs.
 */
export function keepBriefIn(files: BriefStoreFiles, dir: string, path: string, meetingId: string, writeId: string, brief: ExecBriefV1): Promise<void> {
    return storeTurns(path, async () => {
        if (!(await files.exists(dir))) await files.mkdir(dir);
        const old = (await files.exists(path)) ? parseBriefStore(await files.read(path), meetingId) : null;
        await files.write(path, JSON.stringify(withStoredBrief(old, meetingId, writeId, brief)));
    });
}

/** Keeps a copy of a note's text at `path` in the plugin folder (one per meeting: a later copy takes its place), before a fresh start replaces its summary */
export async function keepNoteCopyIn(files: BriefStoreFiles, dir: string, path: string, text: string): Promise<void> {
    if (!(await files.exists(dir))) await files.mkdir(dir);
    await files.write(path, text);
}

/** The store with this write's brief first, any older entry of the same write replaced, and at most BRIEF_STORE_KEEP kept */
export function withStoredBrief(store: ExecBriefStoreV1 | null, meetingId: string, writeId: string, brief: ExecBriefV1): ExecBriefStoreV1 {
    const old = store !== null && store.meetingId === meetingId ? store.briefs.filter((b) => b.writeId !== writeId) : [];
    return { v: 1, meetingId, briefs: [{ writeId, brief }, ...old].slice(0, BRIEF_STORE_KEEP) };
}

/** An error code of the brief store's reader: the file is there but cannot be read or is not a valid store. Never shown: it means "unchecked". */
export const BRIEF_STORE_UNREADABLE = 'meeting-brief-store-unreadable';

/** Why the Bottom line was left as it is: the person changed it, or it could not be checked against the brief it was written with */
export type BottomKept = 'edited' | 'unchecked';

/**
 * The note's Bottom line made again, through the same `rebuildBottom`, for a write that moves or changes actions without remaking the
 * note (a names answer, the Update box). The bullets come from the stored brief of the write the glance block carries, never from the
 * note's text. The section is rebuilt only while it is exactly what that brief rendered (the one "Your move" line aside, which is the
 * app's own and is made again): anything else in it is the person's edit and is left as it is, like a touched action list, with
 * `kept: 'edited'`. No stored brief for that write, an invalid one, or a block that is not whole: left as it is, `kept: 'unchecked'`.
 * Never refuses: the action change itself is always written. Not a brief note, or no brief glance block: returned as it is.
 */
export function refreshYourMove(note: string, store: ExecBriefStoreV1 | null, myNames: readonly string[], before: string = note): { text: string; kept?: BottomKept } {
    const layout = layoutOf(note);
    if (!hasStoredBrief(layout)) return { text: note };
    const at = bottomSection(note, layout);
    if (at === 'none') return { text: note };
    if (at === 'invalid') return { text: note, kept: 'unchecked' };
    const writeId = writeIdAt(at);
    const stored = writeId !== undefined && store !== null ? store.briefs.find((b) => b.writeId === writeId) : undefined;
    if (!stored) return { text: note, kept: 'unchecked' };
    const bullets = stored.brief.bottom.map((b) => `- ${b.text}`);
    // What that brief rendered, without the app's line (which sits right after the bullets when there is one)
    const expected = ['', ...bullets, ...(at.end < at.close ? [''] : [])];
    const found = at.lines.slice(at.head + 1, at.end);
    const mine = found.filter((l, i) => !(i === 1 + bullets.length && isAppLine(l, layout)));
    if (mine.length !== expected.length || mine.some((l, i) => l !== expected[i])) return { text: note, kept: 'edited' };
    // In levels, a line the note should have had before this change and has not was taken out by the person: the section stays theirs
    if (layout !== 'brief' && mine.length === found.length && appLine(before, layout, stored.brief, myNames) !== null) return { text: note, kept: 'edited' };
    return { text: rebuildBottom(at, stored.brief.bottom.map((b) => b.text), appLine(note, layout, stored.brief, myNames)) };
}

/** The marker the fence-aware `bottomSection` found: an example marker in fenced code is never the note's own */
const writeIdAt = (at: BottomSection): string | undefined => /\bwrite=([^\s>]+)/.exec(at.lines[at.open])?.[1];

/** The write id a brief note's glance block carries: which stored brief rendered it. Undefined for any other note or a block that is not whole. */
export function glanceWriteId(note: string): string | undefined {
    const layout = layoutOf(note);
    if (!hasStoredBrief(layout)) return undefined;
    const at = bottomSection(note, layout);
    return at === 'none' || at === 'invalid' ? undefined : writeIdAt(at);
}

/**
 * The same, from what the store reader returned: a store that could not be read or is not valid (`err`) leaves a brief note's Bottom
 * line as it is, `kept: 'unchecked'`, exactly as no brief for the note's write would; anything else goes to `refreshYourMove`.
 */
export function refreshFromStore(note: string, store: Result<ExecBriefStoreV1 | null>, myNames: readonly string[], before: string = note): { text: string; kept?: BottomKept } {
    const layout = layoutOf(note);
    if (!store.ok) return hasStoredBrief(layout) && bottomSection(note, layout) !== 'none' ? { text: note, kept: 'unchecked' } : { text: note };
    return refreshYourMove(note, store.value, myNames, before);
}
