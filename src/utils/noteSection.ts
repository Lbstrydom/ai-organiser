/**
 * One section of a note, by its heading (pure). The first heading with that text (any level, never inside code or the properties) runs to the
 * next heading of the same or a higher level. Its items are the top-level lines the caller's pattern matches.
 */
import { nonBodyLines } from './markdownRegions';
import { eolOf } from './smallHelpers';

export interface SectionSpec {
    /** The heading's words, compared without regard to case */
    heading: string;
    /** Matches a whole top-level item line */
    item: RegExp;
}

export interface SectionItem { line: number; raw: string; match: RegExpExecArray }

export type SectionRead =
    | { found: false }
    | { found: true; heading: number; end: number; items: SectionItem[] };

const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;

const stripCr = (l: string): string => l.replace(/\r$/, '');

export function readSection(text: string, spec: SectionSpec): SectionRead {
    const lines = text.split('\n').map(stripCr);
    const hidden = nonBodyLines(lines);
    const wanted = spec.heading.toLowerCase();
    let heading = -1;
    let level = 0;
    for (let i = 0; i < lines.length; i++) {
        if (hidden[i]) continue;
        const m = HEADING.exec(lines[i]);
        if (m && m[2].trim().toLowerCase() === wanted) { heading = i; level = m[1].length; break; }
    }
    if (heading === -1) return { found: false };
    let end = lines.length;
    for (let i = heading + 1; i < lines.length; i++) {
        if (hidden[i]) continue;
        const m = HEADING.exec(lines[i]);
        if (m && m[1].length <= level) { end = i; break; }
    }
    const items: SectionItem[] = [];
    for (let i = heading + 1; i < end; i++) {
        if (hidden[i]) continue;
        const match = spec.item.exec(lines[i]);
        if (match) items.push({ line: i, raw: lines[i], match });
    }
    return { found: true, heading, end, items };
}

/**
 * The text with one more line in the section: after its last item (and the lines indented under it), else at the top of a section with
 * none, else under a new level-2 heading at the end. Everything else stays as it was, byte for byte.
 */
export function insertItem(text: string, spec: SectionSpec, raw: string): { text: string; line: number } {
    const eol = eolOf(text);
    const lines = text.split('\n');
    const read = readSection(text, spec);
    if (!read.found) {
        const body = text === '' || text.endsWith('\n') ? text : `${text}${eol}`;
        const gap = body === '' || /\n\r?\n$/.test(body) ? '' : eol;
        const next = `${body}${gap}## ${spec.heading}${eol}${eol}${raw}${eol}`;
        return { text: next, line: next.split('\n').length - 2 };
    }
    let at = read.heading + 1;
    const last = read.items.at(-1);
    if (last) {
        at = last.line + 1;
        // Lines indented under the item, and any code block among them (its blank lines included), stay with it.
        const hidden = nonBodyLines(lines.map(stripCr));
        let under = false;
        while (at < read.end) {
            if (/^[ \t]+\S/.test(stripCr(lines[at]))) under = true;
            else if (under && !hidden[at] && stripCr(lines[at]) === '') {
                // A blank line between two indented paragraphs of the same item stays inside it.
                let next = at + 1;
                while (next < read.end && stripCr(lines[next]) === '') next++;
                if (!(next < read.end && /^[ \t]+\S/.test(stripCr(lines[next])))) break;
            } else if (!(under && hidden[at])) break;
            at++;
        }
    } else if (at < read.end && stripCr(lines[at]) === '') at++;
    const cr = eol === '\r\n' ? '\r' : '';
    const out = [...lines];
    // The note ends without a line end: the new line follows on its own line and the note keeps ending as it did.
    if (at >= lines.length) {
        if (lines.length > 0) out[lines.length - 1] = `${lines[lines.length - 1]}${cr}`;
        out.push(raw);
        return { text: out.join('\n'), line: out.length - 1 };
    }
    out.splice(at, 0, `${raw}${cr}`);
    return { text: out.join('\n'), line: at };
}
