/**
 * The Agenda section of a person's note (pure). The first heading whose text is "Agenda" (any level, never inside code or the properties)
 * runs to the next heading of the same or a higher level. Its topics are the top-level checkbox lines; only an unticked one is open.
 * Every function reads the text it is given and returns text: nothing here knows a vault, so a write can recompute on the live text.
 */
import { insertItem, readSection, type SectionSpec } from '../../utils/noteSection';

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

const SPEC: SectionSpec = { heading: 'Agenda', item: /^- \[([ xX])\] (.*)$/ };

/** Read the Agenda section, or `found: false` when the note has none. */
export function readAgenda(text: string): AgendaRead {
    const read = readSection(text, SPEC);
    if (!read.found) return { found: false };
    const topics = read.items.map((i): AgendaTopic => ({ line: i.line, raw: i.raw, text: i.match[2], open: i.match[1] === ' ' }));
    return { found: true, heading: read.heading, end: read.end, topics };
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


/**
 * The text with one more open topic: after the last topic of the Agenda section (and the lines indented under it), else at the top of an
 * Agenda section with none, else under a new "Agenda" heading at the end. Everything else stays as it was, byte for byte.
 */
export const insertTopic = (text: string, raw: string): { text: string; line: number } => insertItem(text, SPEC, raw);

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
