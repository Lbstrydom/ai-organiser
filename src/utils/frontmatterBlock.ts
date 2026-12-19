/**
 * Plain-text edits of ONE top-level frontmatter property, shared by every writer that must keep every other byte of a note (the later date,
 * the tags). The block is found in the text given (never at cached positions), the property is cut or replaced by lines, and the result is
 * refused unless it reads back as the same other properties and the same body.
 */
import { Result, ok, err } from '../core/result';
import { readFrontmatterRecord } from './frontmatterKeys';

export const EOL = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

export interface Block { eol: string; lines: string[]; after: string }

/** The frontmatter block of a note: its lines (without the delimiters) and the text from the end of the closing delimiter line. Null when there is none. */
export function splitFrontmatter(text: string): Block | null {
    // The block's own line ends are the ones its opening line has; the body may use others.
    const eol = text.startsWith('---\r\n') ? '\r\n' : '\n';
    if (!text.startsWith(`---${eol}`)) return null;
    const lines: string[] = [];
    let pos = 3 + eol.length;
    for (;;) {
        const end = text.indexOf(eol, pos);
        const line = text.slice(pos, end === -1 ? text.length : end);
        if (line === '---') return { eol, lines, after: end === -1 ? '' : text.slice(end) };
        if (end === -1) return null;
        lines.push(line);
        pos = end + eol.length;
    }
}

/** The text after the frontmatter (the whole note when it has none). */
export const bodyOf = (text: string): string => { const s = splitFrontmatter(text); return s ? (s.after.startsWith(s.eol) ? s.after.slice(s.eol.length) : s.after) : text; };

const escape = (key: string): string => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Line ranges `[from, to)` of every property called `key`: its line, then the indented, list and blank lines that belong to its value. */
function propertyRanges(lines: readonly string[], key: string): Array<[number, number]> {
    const head = new RegExp(`^["']?${escape(key)}["']?\\s*:`);
    const out: Array<[number, number]> = [];
    let i = 0;
    while (i < lines.length) {
        if (!head.test(lines[i])) { i++; continue; }
        let end = i + 1;
        for (;;) {
            let k = end;
            while (k < lines.length && lines[k].trim() === '') k++;
            if (k < lines.length && (/^[ \t]/.test(lines[k]) || /^-(\s|$)/.test(lines[k]))) end = k + 1; else break;
        }
        out.push([i, end]);
        i = end;
    }
    return out;
}

/** The other properties as a comparable string; null when the block cannot be read. A note with no properties is `{}`. */
export function propertiesWithout(text: string, key: string): string | null {
    const split = splitFrontmatter(text);
    if (!split || split.lines.every((l) => l.trim() === '')) return '{}';
    const rec = readFrontmatterRecord(text);
    if (!rec) return null;
    const rest = { ...rec };
    delete rest[key];
    return JSON.stringify(rest);
}

const assemble = (b: Block, lines: string[]): string => `---${b.eol}${lines.join(b.eol)}${b.eol}---${b.after}`;

/** The note without the property `key`; a block left with nothing in it goes too. Unchanged when the property is not there. */
export function removePropertyText(text: string, key: string): string {
    const split = splitFrontmatter(text);
    if (!split) return text;
    const ranges = propertyRanges(split.lines, key);
    if (ranges.length === 0) return text;
    const drop = new Set<number>();
    for (const [a, b] of ranges) for (let i = a; i < b; i++) drop.add(i);
    const kept = split.lines.filter((_, i) => !drop.has(i));
    if (kept.every((l) => l.trim() === '')) return split.after.startsWith(split.eol) ? split.after.slice(split.eol.length) : split.after;
    return assemble(split, kept);
}

/** The note with the property `key` written as `valueLines` (its key line and any lines under it): in the place of the old one, else last in the block, else in a new block. */
export function replacePropertyText(text: string, key: string, valueLines: readonly string[]): string {
    const split = splitFrontmatter(text);
    if (!split) return `---${EOL(text)}${valueLines.join(EOL(text))}${EOL(text)}---${EOL(text)}${text}`;
    const ranges = propertyRanges(split.lines, key);
    if (ranges.length === 0) return assemble(split, [...split.lines, ...valueLines]);
    const out: string[] = [];
    let i = 0;
    ranges.forEach(([a, b], n) => { out.push(...split.lines.slice(i, a)); if (n === 0) out.push(...valueLines); i = b; });
    out.push(...split.lines.slice(i));
    return assemble(split, out);
}

export const UNSAFE = 'frontmatter-write-unsafe';

/** Accept `next` only when it reads back as the same other properties and the same body (or, a block gone, nothing else in it). */
function sameOthers(text: string, next: string, key: string): boolean {
    const before = propertiesWithout(text, key);
    const after = propertiesWithout(next, key);
    if (before === null || after === null || before !== after) return false;
    return bodyOf(text) === bodyOf(next);
}

/** The property is in the block as the YAML reader sees it, however it was spelled (an escaped or quoted key, a flow mapping). */
const holds = (text: string, key: string): boolean => { const r = readFrontmatterRecord(text); return r !== null && Object.hasOwn(r, key); };

export function removePropertyChecked(text: string, key: string): Result<string> {
    const next = removePropertyText(text, key);
    // A property the line matcher did not recognise is refused, not reported as gone.
    if (holds(next, key)) return err(UNSAFE);
    if (next === text) return propertiesWithout(text, key) === null ? err(UNSAFE) : ok(text);
    return sameOthers(text, next, key) ? ok(next) : err(UNSAFE);
}

export function replacePropertyChecked(text: string, key: string, valueLines: readonly string[]): Result<string> {
    // A note that opens with `---` but whose block cannot be split (mixed line ends, never closed) is not a note without properties: no second block on top of it.
    if (/^---[ \t]*\r?\n/.test(text) && splitFrontmatter(text) === null) return err(UNSAFE);
    const next = replacePropertyText(text, key, valueLines);
    return sameOthers(text, next, key) ? ok(next) : err(UNSAFE);
}
