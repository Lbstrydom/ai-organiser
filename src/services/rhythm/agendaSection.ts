/**
 * The Agenda section of a person's note (pure). The first heading whose text is "Agenda" (any level, never inside code or the properties)
 * runs to the next heading of the same or a higher level. Its topics are the top-level checkbox lines; only an unticked one is open.
 * Every function reads the text it is given and returns text: nothing here knows a vault, so a write can recompute on the live text.
 */
import { nonBodyLines } from '../../utils/markdownRegions';

export interface AgendaTopic {
    /** Zero-based line index in the text */
    line: number;
    /** The line without its line end */
    raw: string;
    /** What follows `- [ ] ` */
    text: string;
    open: boolean;
}

export type AgendaRead =
    | { found: false }
    | { found: true; heading: number; end: number; topics: AgendaTopic[] };

const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const TOPIC = /^- \[([ xX])\] (.*)$/;

const stripCr = (l: string): string => l.replace(/\r$/, '');

/** Read the Agenda section, or `found: false` when the note has none. */
export function readAgenda(text: string): AgendaRead {
    const lines = text.split('\n').map(stripCr);
    const hidden = nonBodyLines(lines);
    let heading = -1;
    let level = 0;
    for (let i = 0; i < lines.length; i++) {
        if (hidden[i]) continue;
        const m = HEADING.exec(lines[i]);
        if (m && m[2].trim().toLowerCase() === 'agenda') { heading = i; level = m[1].length; break; }
    }
    if (heading === -1) return { found: false };
    let end = lines.length;
    for (let i = heading + 1; i < lines.length; i++) {
        if (hidden[i]) continue;
        const m = HEADING.exec(lines[i]);
        if (m && m[1].length <= level) { end = i; break; }
    }
    const topics: AgendaTopic[] = [];
    for (let i = heading + 1; i < end; i++) {
        if (hidden[i]) continue;
        const m = TOPIC.exec(lines[i]);
        if (m) topics.push({ line: i, raw: lines[i], text: m[2], open: m[1] === ' ' });
    }
    return { found: true, heading, end, topics };
}

/** The open topics (none when there is no Agenda section). */
export const openTopics = (text: string): AgendaTopic[] => {
    const read = readAgenda(text);
    return read.found ? read.topics.filter((t) => t.open) : [];
};

/** The topic lines in the Agenda section that read exactly `raw`, open or ticked. */
export function topicsEqual(text: string, raw: string): AgendaTopic[] {
    const read = readAgenda(text);
    return read.found ? read.topics.filter((t) => t.raw === raw) : [];
}

const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

/**
 * The text with one more open topic: after the last topic of the Agenda section (and the lines indented under it), else at the top of an
 * Agenda section with none, else under a new "Agenda" heading at the end. Everything else stays as it was, byte for byte.
 */
export function insertTopic(text: string, raw: string): { text: string; line: number } {
    const eol = eolOf(text);
    const lines = text.split('\n');
    const read = readAgenda(text);
    if (!read.found) {
        const body = text === '' || text.endsWith('\n') ? text : `${text}${eol}`;
        const gap = body === '' || /\n\r?\n$/.test(body) ? '' : eol;
        const next = `${body}${gap}## Agenda${eol}${eol}${raw}${eol}`;
        return { text: next, line: next.split('\n').length - 2 };
    }
    let at = read.heading + 1;
    const last = read.topics.at(-1);
    if (last) {
        at = last.line + 1;
        // Lines indented under the topic, and any code block among them (its blank lines included), stay with it.
        const hidden = nonBodyLines(lines.map(stripCr));
        let under = false;
        while (at < read.end) {
            if (/^[ \t]+\S/.test(stripCr(lines[at]))) under = true;
            else if (under && stripCr(lines[at]) === '') {
                // A blank line between two indented paragraphs of the same topic stays inside it.
                let next = at + 1;
                while (next < read.end && stripCr(lines[next]) === '') next++;
                if (!(next < read.end && /^[ \t]+\S/.test(stripCr(lines[next])))) break;
            } else if (!(under && hidden[at])) break;
            at++;
        }
    } else if (at < read.end && stripCr(lines[at]) === '') at++;
    const cr = eol === '\r\n' ? '\r' : '';
    const out = [...lines];
    // The note ends without a line end: the new topic follows on its own line and the note keeps ending as it did.
    if (at >= lines.length) {
        if (lines.length > 0) out[lines.length - 1] = `${lines[lines.length - 1]}${cr}`;
        out.push(raw);
        return { text: out.join('\n'), line: out.length - 1 };
    }
    out.splice(at, 0, `${raw}${cr}`);
    return { text: out.join('\n'), line: at };
}

/**
 * The text without the one open topic that reads exactly `raw`. Null when that line does not stand exactly once as an open topic: a line
 * that was edited, ticked, doubled or removed is never guessed at.
 */
export function removeOpenTopic(text: string, raw: string): string | null {
    const hits = topicsEqual(text, raw).filter((t) => t.open);
    if (hits.length !== 1 || topicsEqual(text, raw).length !== 1) return null;
    const lines = text.split('\n');
    lines.splice(hits[0].line, 1);
    return lines.join('\n');
}
