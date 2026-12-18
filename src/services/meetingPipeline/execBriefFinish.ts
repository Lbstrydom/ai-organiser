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
    const head = lines.findIndex((l, i) => i > open && (close < 0 || i < close) && l.trim() === BRIEF_HEADING.bottom);
    if (head < 0) return note;
    // The Bottom line's bullets: from the first bullet after its heading to the last one before a blank line that ends them
    let from = head + 1;
    while (from < lines.length && lines[from].trim() === '') from++;
    let to = from;
    while (to < lines.length && lines[to].startsWith('- ')) to++;
    const bullets = lines.slice(from, to).filter((l) => !l.startsWith(YOUR_MOVE));
    const move = yourMove(note, myNames);
    const next = [...lines.slice(0, from), ...bullets, ...(move ? [move] : []), ...lines.slice(to)];
    return next.join(eol);
}
