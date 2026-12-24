/**
 * A picture or file the person dropped into a part the app writes (the summary, the minutes) is theirs: when that part is written again, its
 * line goes right below the part instead of away (pure).
 */
import { BLOCKS, blockSpan } from '../meetingNoteWriter';
import { isEmbedOnly } from './placeholderText';

export function keepEmbeds(current: string, next: string): string {
    const there = new Set(next.split(/\r?\n/).map((l) => l.trim()));
    let out = next;
    for (const [open, close] of BLOCKS) {
        const old = blockSpan(current, open, close);
        const now = blockSpan(out, open, close);
        if (!old) continue;
        const mine = current.slice(old.start, old.end).split(/\r?\n/).map((l) => l.trim()).filter((l) => isEmbedOnly(l) && !there.has(l) && there.add(l));
        if (mine.length === 0) continue;
        const eol = out.includes('\r\n') ? '\r\n' : '\n';
        // The part is not written any more: at the end, rather than gone
        if (!now) { out = `${out.trimEnd()}${eol}${eol}${mine.join(eol)}${eol}`; continue; }
        out = `${out.slice(0, now.end)}${eol}${eol}${mine.join(eol)}${out.slice(now.end)}`;
    }
    return out;
}
