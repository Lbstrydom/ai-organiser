/**
 * "Your move", the Bottom line's line for the reader, made at every write of a brief note from the action lines as they will stand. Pure.
 */
import { BRIEF_HEADING } from './execBriefShape';
import { dayName } from './leanMinutes';
import { layoutOf, parseMeetingActions } from './meetingActions';
import { GLANCE_CLOSE, GLANCE_OPEN, fencedLines, plainLine } from './meetingNoteFormat';

// ---- Your move -----------------------------------------------------------------------------------------------------------------

const YOUR_MOVE = '- Your move: ';
const ONE_ACTION_CHARS = 120;

/** The Bottom line's own line for the reader, from their unticked actions; null when they own none. */
export function yourMove(note: string, myNames: readonly string[]): string | null {
    const mine = parseMeetingActions(note, myNames, false).lines.filter((l) => l.ownerKind === 'mine' && !l.ticked);
    if (mine.length === 0) return null;
    const text = plainLine(mine[0].text);
    if (mine.length === 1 && text !== '' && text.length <= ONE_ACTION_CHARS) return `${YOUR_MOVE}${text}`;
    const due = mine.map((l) => l.due).filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()[0];
    const first = due !== undefined && dayName(due) !== '' ? `, the first due ${dayName(due)}` : '';
    return `${YOUR_MOVE}${mine.length} ${mine.length === 1 ? 'action' : 'actions'}${first}`;
}

/**
 * The note with its Bottom line's "Your move" made from the action lines as they now stand (ticked lines are done and left out). Only
 * the glance block of a brief note changes; any other note is returned as it is.
 */
export function finalizeBrief(note: string, myNames: readonly string[]): string {
    if (layoutOf(note) !== 'brief') return note;
    const eol = note.includes('\r\n') ? '\r\n' : '\n';
    const lines = note.split(/\r?\n/);
    const fenced = fencedLines(lines);
    const open = lines.findIndex((l, i) => !fenced[i] && l.startsWith(GLANCE_OPEN) && /\blayout=brief\b/.test(l));
    if (open < 0) return note;
    const close = lines.findIndex((l, i) => i > open && !fenced[i] && l.trim() === GLANCE_CLOSE);
    // Only inside a whole glance block, and only lines outside fenced code: an example in a code block is the person's text
    if (close < 0) return note;
    const inside = (i: number): boolean => i > open && i < close && !fenced[i];
    const heads = lines.flatMap((l, i) => (inside(i) && l.trim() === BRIEF_HEADING.bottom ? [i] : []));
    if (heads.length !== 1) return note;
    // The Bottom line's bullets: from the first line after the blank ones to the last bullet in a row, all inside the block
    let from = heads[0] + 1;
    while (inside(from) && lines[from].trim() === '') from++;
    if (!inside(from)) return note;
    let to = from;
    while (inside(to) && lines[to].startsWith('- ')) to++;
    const bullets = lines.slice(from, to).filter((l) => !l.startsWith(YOUR_MOVE));
    // A Bottom line of more than two bullets of its own (not one this code writes) gets no move, and loses an old one: it never
    // grows past three
    const move = bullets.length > 2 ? null : yourMove(note, myNames);
    const next = [...lines.slice(0, from), ...bullets, ...(move ? [move] : []), ...lines.slice(to)];
    return next.join(eol);
}
