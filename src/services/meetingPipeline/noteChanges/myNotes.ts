/**
 * The person's own notes about a meeting, kept after it: what they remembered, what was missed, a changed view. One readable file beside
 * the meeting's transcript, `<transcript> (my notes).md`, that belongs to the meeting by its `aio-notes-of` property. The body is a list of
 * dated entries, `- 2026-12-18 · text ^n-xxxxxx`; the id is a short hash of the day and the text, so saving the same entry twice adds it
 * once. The person may edit the file: a line without a day or an id is read with day '' and an id from its text. Pure.
 */
import { plainLine } from '../meetingNoteFormat';
import { archiveLines, isEmbedOnly, typedTask } from '../join/placeholderText';

export const NOTES_PROPERTY = 'aio-notes-of';
/** One entry, at most this long */
export const NOTE_MAX = 400;

export interface MyNoteEntry {
    id: string;
    /** YYYY-MM-DD, or '' for a line the person wrote without one */
    day: string;
    text: string;
}
export interface MyNotes { meetingId: string; entries: MyNoteEntry[] }

export const notesPath = (transcriptPath: string): string => transcriptPath.replace(/(?:\.md)?$/i, ' (my notes).md');

const ID = /\s\^(n-[a-z0-9]{6})\s*$/;
const SEP = ' · ';

/** FNV-1a over the day and the text, six base-36 characters: an entry's identity. */
export function entryId(day: string, text: string): string {
    let h = 0x811c9dc5;
    for (const ch of `${day}\n${text}`) {
        h ^= ch.codePointAt(0)!;
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `n-${h.toString(36).padStart(7, '0').slice(-6)}`;
}

/** One line that cannot open structure or forge an id: no newline, no list or heading marker, no block id. Never shortened. */
function cleanLine(raw: string): string {
    return plainLine(raw.replace(/\^n-[a-z0-9]+/g, ' ')).trim();
}

/** A new entry from a card: a clean line of at most 400 characters (`splitNote` makes long text fit first, so nothing is lost). */
export function noteText(raw: string): string {
    return cleanLine(raw).slice(0, NOTE_MAX).trim();
}

/**
 * A long text as notes that each fit: split at paragraphs, then sentences, then words, and only a word longer than a note is cut. Nothing
 * is dropped.
 */
export function splitNote(raw: string, max = NOTE_MAX): string[] {
    const out: string[] = [];
    /** Join units into notes of at most `max`; a unit longer than that goes to `finer` */
    const pack = (units: readonly string[], finer: (unit: string) => void): void => {
        let cur = '';
        for (const u of units) {
            if (u.length > max) { if (cur !== '') out.push(cur); cur = ''; finer(u); continue; }
            const joined = cur === '' ? u : `${cur} ${u}`;
            if (joined.length <= max) cur = joined;
            else { out.push(cur); cur = u; }
        }
        if (cur !== '') out.push(cur);
    };
    const cut = (word: string): void => { for (let i = 0; i < word.length; i += max) out.push(word.slice(i, i + max)); };
    const words = (text: string): void => pack(text.split(' ').filter((w) => w !== ''), cut);
    const sentences = (text: string): void => pack((text.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [text]).map((s) => s.trim()).filter((s) => s !== ''), words);
    for (const para of raw.split(/\n\s*\n/)) {
        const p = para.replace(/\s+/g, ' ').trim();
        if (p === '') continue;
        if (p.length <= max) out.push(p);
        else sentences(p);
    }
    return out;
}

export function makeEntry(day: string, raw: string): MyNoteEntry | null {
    const text = noteText(raw);
    return text === '' ? null : { id: entryId(day, text), day, text };
}

const entryLine = (e: MyNoteEntry): string => `- ${e.day === '' ? '' : `${e.day}${SEP}`}${e.text} ^${e.id}`;

/** `typed`: a line of a note that joined the meeting, where a heading or a line that begins with a tag is the person's words too. */
function readEntry(raw: string, typed = false): MyNoteEntry | null {
    const line = typed ? raw.trim().replace(/^#{1,6}\s+/, '') : raw.trim();
    if (line === '' || (!typed && /^#/.test(line))) return null;
    let body = line.replace(/^[-*+]\s+/, '');
    const id = ID.exec(` ${body}`)?.[1];
    if (id) body = ` ${body}`.replace(ID, '').trim();
    const dated = /^(\d{4}-\d{2}-\d{2})\s+·\s+(.*)$/.exec(body);
    const day = dated?.[1] ?? '';
    // What the person wrote in the file is read whole: the 400 limit is for new cards, and the remake has its own budget.
    const text = cleanLine(dated?.[2] ?? body);
    if (text === '') return null;
    return { id: id ?? entryId(day, text), day, text };
}

function frontmatterOf(text: string): { meetingId: string; end: number } | null {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    if (!fm) return null;
    const value = new RegExp(`^${NOTES_PROPERTY}:[ \\t]*(.*?)[ \\t]*\\r?$`, 'm').exec(fm[1])?.[1].replace(/^(["'])(.*)\1$/, '$2') ?? '';
    return value === '' ? null : { meetingId: value, end: fm[0].length };
}

/**
 * Null: not a notes file. Every line of the body that says something is an entry; an id seen twice counts once. In the part of a note that was
 * joined to the meeting, a picture's own line says nothing to a reader of words and an open task is an action of the note already: neither is one.
 */
export function parseMyNotes(text: string): MyNotes | null {
    const fm = frontmatterOf(text);
    if (!fm) return null;
    const seen = new Set<string>();
    const entries: MyNoteEntry[] = [];
    for (const { line, from, code } of archiveLines(text.slice(fm.end))) {
        if (from !== null && (isEmbedOnly(line) || (!code && typedTask(line) !== null))) continue;
        const e = readEntry(line, from !== null);
        if (from !== null && e?.text.replace(/[…\s]/g, '') === '') continue;
        if (!e || seen.has(e.id)) continue;
        seen.add(e.id);
        entries.push(e);
    }
    return { meetingId: fm.meetingId, entries };
}

export function renderMyNotes(n: MyNotes): string {
    return `---\n${NOTES_PROPERTY}: ${n.meetingId}\n---\n\n${n.entries.map(entryLine).join('\n')}${n.entries.length > 0 ? '\n' : ''}`;
}

/**
 * The file with `entries` added at its end, or the new file when there is none (`text` null). What the person wrote stays as it is; an
 * entry whose id is already there is not added again. `added`: the entries that were new.
 */
export function appendEntries(text: string | null, meetingId: string, entries: readonly MyNoteEntry[]): { text: string; added: MyNoteEntry[] } | null {
    const now = text === null ? { meetingId, entries: [] } : parseMyNotes(text);
    if (!now || now.meetingId !== meetingId) return null;
    const have = new Set(now.entries.map((e) => e.id));
    const added: MyNoteEntry[] = [];
    for (const e of entries) if (!have.has(e.id)) { have.add(e.id); added.push(e); }
    if (text === null) return { text: renderMyNotes({ meetingId, entries: added }), added };
    if (added.length === 0) return { text, added };
    const eol = /\r\n/.test(text) ? '\r\n' : '\n';
    const base = text.replace(/\s*$/, '');
    // Right after the properties, a blank line first, as a new file has.
    const gap = /(?:^|\n)---$/.test(base) ? eol : '';
    return { text: `${base}${eol}${gap}${added.map(entryLine).join(eol)}${eol}`, added };
}

/** What a remake may read of the notes, in characters */
export const NOTES_READ_MAX = 6_000;

/**
 * The entries a remake reads: the newest that fit in `budget` characters (an entry is added at the end of the file, so the last is the
 * newest), in the order of the file. The first that does not fit is cut at a word to the room left and ends the list, so one long entry
 * never leaves the reading empty. `left`: how many older ones were not read; `cut`: an entry was shortened.
 */
export function notesForReading(entries: readonly MyNoteEntry[], budget = NOTES_READ_MAX): { notes: MyNoteEntry[]; left: number; cut: boolean } {
    const kept: MyNoteEntry[] = [];
    let used = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        const size = e.text.length + e.day.length + 4;
        if (used + size > budget) {
            const room = budget - used - e.day.length - 4;
            // At the last word that fits; a text without a space is cut at the room itself
            const head = room > 0 ? e.text.slice(0, room + 1) : '';
            const part = (/\s/.test(head) ? head.replace(/\s+\S*$/, '') : head.slice(0, room)).trim();
            if (part !== '') kept.push({ ...e, text: part });
            return { notes: kept.reverse(), left: part !== '' ? i : i + 1, cut: part !== '' };
        }
        used += size;
        kept.push(e);
    }
    return { notes: kept.reverse(), left: 0, cut: false };
}
