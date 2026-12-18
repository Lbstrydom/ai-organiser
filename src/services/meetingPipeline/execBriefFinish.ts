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

/**
 * The note with its Bottom line rendered again from the brief being written: the brief's own bullets and the one "Your move" made from
 * the action lines as they now stand (ticked lines are done and left out). Nothing of the old section is read or kept: every line from
 * the Bottom line heading up to the next heading outside fenced code, or the glance block's end, is replaced, fenced code and comments
 * included, so no line placed there by hand or by a bug can survive into the section.
 *
 * A note that is not a brief note, or has no brief glance block, is returned as it is. `plaud-process-render-invalid`, and nothing is
 * written, when the brief is missing or not a valid stored brief, or the block is not whole or holds other than one Bottom line.
 */
export function finalizeBrief(note: string, brief: unknown, myNames: readonly string[]): Result<string> {
    if (layoutOf(note) !== 'brief') return ok(note);
    const invalid: Result<string> = err('plaud-process-render-invalid');
    // Each line keeps its own ending; only the rebuilt section takes the note's most common one
    const parts = note.split(/(\r?\n)/);
    const lines = parts.filter((_, i) => i % 2 === 0);
    const ends = parts.filter((_, i) => i % 2 === 1);
    const crlf = ends.filter((e) => e === '\r\n').length;
    const eol = crlf * 2 > ends.length ? '\r\n' : '\n';
    const fenced = fencedLines(lines);
    const open = lines.findIndex((l, i) => !fenced[i] && l.startsWith(GLANCE_OPEN) && /\blayout=brief\b/.test(l));
    if (open < 0) return ok(note);
    if (!isExecBrief(brief)) return invalid;
    const close = lines.findIndex((l, i) => i > open && !fenced[i] && l.trim() === GLANCE_CLOSE);
    if (close < 0) return invalid;
    const heads = lines.flatMap((l, i) => (i > open && i < close && !fenced[i] && l.trim() === BRIEF_HEADING.bottom ? [i] : []));
    if (heads.length !== 1) return invalid;
    const head = heads[0];
    // The section ends at the next heading outside fenced code, or the block's end; everything between goes
    let end = head + 1;
    while (end < close && (fenced[end] || !/^#{1,6} /.test(lines[end]))) end++;
    const move = yourMove(note, myNames);
    // As the note format renders a section: a blank line, the bullets, and a blank line before a next section (none before the block's end)
    const body = ['', ...brief.bottom.map((b) => `- ${b.text}`), ...(move ? [move] : []), ...(end < close ? [''] : [])];
    const kept = (from: number, to: number): string => lines.slice(from, to).map((l, i) => `${l}${ends[from + i] ?? ''}`).join('');
    return ok(`${kept(0, head + 1)}${body.map((l) => `${l}${eol}`).join('')}${kept(end, lines.length)}`);
}
