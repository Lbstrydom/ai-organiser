/**
 * "Your move", the Bottom line's line for the reader, made at every write of a brief note from the action lines as they will stand. Pure.
 */
import { err, ok, type Result } from '../../core/result';
import { BOTTOM_OWN_MAX, BRIEF_HEADING, YOUR_MOVE_PREFIX, bottomCounts } from './execBriefShape';
import { dayName } from './leanMinutes';
import { layoutOf, parseMeetingActions } from './meetingActions';
import { GLANCE_CLOSE, GLANCE_OPEN, fencedLines, plainLine } from './meetingNoteFormat';

// ---- Your move -----------------------------------------------------------------------------------------------------------------

const YOUR_MOVE = YOUR_MOVE_PREFIX;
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
 * The note with its Bottom line's "Your move" made from the action lines as they now stand (ticked lines are done and left out): any
 * old one goes, and the new one follows the section's last bullet of its own. Only the glance block of a brief note changes; any other
 * note, or one without a whole glance block holding one Bottom line outside fenced code, is returned as it is.
 * `plaud-process-render-invalid` when the Bottom line holds more than two bullets of its own (only a bug or an edit inside the owned
 * block makes one): the write stops and nothing is written, rather than a Bottom line of more than three bullets.
 */
export function finalizeBrief(note: string, myNames: readonly string[]): Result<string> {
    if (layoutOf(note) !== 'brief') return ok(note);
    const eol = note.includes('\r\n') ? '\r\n' : '\n';
    const lines = note.split(/\r?\n/);
    const fenced = fencedLines(lines);
    const open = lines.findIndex((l, i) => !fenced[i] && l.startsWith(GLANCE_OPEN) && /\blayout=brief\b/.test(l));
    if (open < 0) return ok(note);
    const close = lines.findIndex((l, i) => i > open && !fenced[i] && l.trim() === GLANCE_CLOSE);
    // Only inside a whole glance block, and only lines outside fenced code: an example in a code block is the person's text
    if (close < 0) return ok(note);
    const inside = (i: number): boolean => i > open && i < close && !fenced[i];
    const heads = lines.flatMap((l, i) => (inside(i) && l.trim() === BRIEF_HEADING.bottom ? [i] : []));
    if (heads.length !== 1) return ok(note);
    // The whole section: up to the next heading, block marker or fence, or the block's end
    const head = heads[0];
    let end = head + 1;
    while (inside(end) && !/^#{1,6} /.test(lines[end]) && !lines[end].startsWith('<!--')) end++;
    const section = lines.slice(head + 1, end);
    if (bottomCounts(section).own > BOTTOM_OWN_MAX) return err('plaud-process-render-invalid');
    const kept = section.filter((l) => !l.startsWith(YOUR_MOVE_PREFIX));
    const move = yourMove(note, myNames);
    if (move) {
        const last = kept.map((l, i) => (l.startsWith('- ') ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
        const firstText = kept.findIndex((l) => l.trim() !== '');
        const at = last >= 0 ? last + 1 : firstText >= 0 ? firstText : kept.length;
        kept.splice(at, 0, move);
    }
    return ok([...lines.slice(0, head + 1), ...kept, ...lines.slice(end)].join(eol));
}
