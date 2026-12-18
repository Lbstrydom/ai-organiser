/**
 * "Your move", the Bottom line's line for the reader, made at every write of a brief note from the action lines as they will stand. Pure.
 */
import { err, ok, type Result } from '../../core/result';
import { isExecBrief } from './execBrief';
import { BRIEF_HEADING, YOUR_MOVE_PREFIX } from './execBriefShape';
import { dayName } from './leanMinutes';
import { layoutOf, parseMeetingActions } from './meetingActions';
import { GLANCE_CLOSE, GLANCE_OPEN, fencedLines, plainLine } from './meetingNoteFormat';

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

/** Where the Bottom line of a brief glance block stands: 'none' when the note has no brief glance block, 'invalid' when it is not whole. */
type BottomSection = { lines: string[]; ends: string[]; eol: string; head: number; end: number; close: number };
function bottomSection(note: string): BottomSection | 'none' | 'invalid' {
    // Each line keeps its own ending; only the rebuilt section takes the note's most common one
    const parts = note.split(/(\r?\n)/);
    const lines = parts.filter((_, i) => i % 2 === 0);
    const ends = parts.filter((_, i) => i % 2 === 1);
    const crlf = ends.filter((e) => e === '\r\n').length;
    const eol = crlf * 2 > ends.length ? '\r\n' : '\n';
    const fenced = fencedLines(lines);
    const open = lines.findIndex((l, i) => !fenced[i] && l.startsWith(GLANCE_OPEN) && /\blayout=brief\b/.test(l));
    if (open < 0) return 'none';
    const close = lines.findIndex((l, i) => i > open && !fenced[i] && l.trim() === GLANCE_CLOSE);
    if (close < 0) return 'invalid';
    const heads = lines.flatMap((l, i) => (i > open && i < close && !fenced[i] && l.trim() === BRIEF_HEADING.bottom ? [i] : []));
    if (heads.length !== 1) return 'invalid';
    const head = heads[0];
    // The section ends at the next heading outside fenced code, or the block's end
    let end = head + 1;
    while (end < close && (fenced[end] || !/^#{1,6} /.test(lines[end]))) end++;
    return { lines, ends, eol, head, end, close };
}

/** The note with the section's lines replaced by `body` (each line takes the note's most common ending) */
function withSection(at: BottomSection, body: readonly string[]): string {
    const { lines, ends, eol, head, end } = at;
    const kept = (from: number, to: number): string => lines.slice(from, to).map((l, i) => `${l}${ends[from + i] ?? ''}`).join('');
    return `${kept(0, head + 1)}${body.map((l) => `${l}${eol}`).join('')}${kept(end, lines.length)}`;
}

/**
 * The one way a brief note's Bottom line is written after its body is: the section is rendered again from `bullets` (the brief's own
 * Bottom line, without "Your move") and the one "Your move" made from the action lines as they now stand (ticked lines are done and left
 * out). Nothing else of the old section is kept: every line from the Bottom line heading up to the next heading outside fenced code, or
 * the glance block's end, is replaced, fenced code and comments included, so no line placed there by hand or by a bug can survive.
 */
function rebuildBottom(note: string, at: BottomSection, bullets: readonly string[], myNames: readonly string[]): string {
    const move = yourMove(note, myNames);
    // As the note format renders a section: a blank line, the bullets, and a blank line before a next section (none before the block's end)
    return withSection(at, ['', ...bullets.map((b) => `- ${b}`), ...(move ? [move] : []), ...(at.end < at.close ? [''] : [])]);
}

/**
 * The note with its Bottom line rendered again from the brief being written (a first write or a remake), through `rebuildBottom`.
 *
 * A note that is not a brief note, or has no brief glance block, is returned as it is. `plaud-process-render-invalid`, and nothing is
 * written, when the brief is missing or not a valid stored brief, or the block is not whole or holds other than one Bottom line.
 */
export function finalizeBrief(note: string, brief: unknown, myNames: readonly string[]): Result<string> {
    if (layoutOf(note) !== 'brief') return ok(note);
    const at = bottomSection(note);
    if (at === 'none') return ok(note);
    if (!isExecBrief(brief) || at === 'invalid') return err('plaud-process-render-invalid');
    return ok(rebuildBottom(note, at, brief.bottom.map((b) => b.text), myNames));
}

/**
 * The note's Bottom line rendered again, through the same `rebuildBottom`, for a write that moves or changes actions without remaking the
 * note (a names answer, the Update box). The brief's bullets are the ones the note's section holds as the write found it: its top-level
 * bullets outside fenced code, without "Your move". No stored brief is read, because a remake renders its brief into the note without
 * storing it, so the note is the only record of the brief that note was written with. A fenced line, a comment or a line placed there by
 * hand goes, as at every brief write. Not a brief note, or no brief glance block: returned as it is. `plaud-process-render-invalid`, and
 * nothing is written, when the block is not whole, holds other than one Bottom line, or that section holds no bullet of the brief.
 */
export function refreshYourMove(note: string, myNames: readonly string[]): Result<string> {
    if (layoutOf(note) !== 'brief') return ok(note);
    const at = bottomSection(note);
    if (at === 'none') return ok(note);
    if (at === 'invalid') return err('plaud-process-render-invalid');
    const fenced = fencedLines(at.lines);
    const bullets: string[] = [];
    for (let i = at.head + 1; i < at.end; i++) {
        const l = at.lines[i];
        if (fenced[i] || !l.startsWith('- ') || l.startsWith(YOUR_MOVE_PREFIX)) continue;
        bullets.push(l.slice(2));
    }
    if (bullets.length === 0) return err('plaud-process-render-invalid');
    return ok(rebuildBottom(note, at, bullets, myNames));
}
