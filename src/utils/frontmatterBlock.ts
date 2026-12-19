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

/** The property is not in a form a list can safely be added to (a mapping, a block scalar, a number, a damaged block). */
export const LIST_UNWRITABLE = 'frontmatter-list-unwritable';

/** A comment inside the key's own lines (a `#` after a space, or at the start of a line) would be lost when the list is written again. */
function listHoldsComment(lines: readonly string[], head: RegExp): boolean {
    const at = lines.findIndex((l) => head.test(l));
    if (at < 0) return false;
    const block = [lines[at].replace(head, '')];
    for (let i = at + 1; i < lines.length && /^(?:[ \t]+|-[ \t])/.test(lines[i]); i++) block.push(lines[i]);
    // A `#` inside a quoted string is text, not a comment.
    return block.some((l) => /(^|\s)#/.test(l.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, '')));
}

/**
 * The list property `key` without `item`; the property goes when it was the only item. Unchanged when the item is not there. Refused, nothing
 * written, for any form a list is not safely written from (as {@link addListItem}), and for a list that holds a comment.
 */
export function removeListItem(text: string, key: string, item: string): Result<string> {
    const split = splitFrontmatter(text);
    if (split === null) return /^---[ \t]*\r?\n/.test(text) ? err(LIST_UNWRITABLE) : ok(text);
    const record = split.lines.every((l) => l.trim() === '') ? {} : readFrontmatterRecord(text);
    if (record === null) return err(LIST_UNWRITABLE);
    const current = Object.hasOwn(record, key) ? record[key] : undefined;
    if (current === undefined || current === null) return ok(text);
    const head = new RegExp(`^["']?${escape(key)}["']?\\s*:`);
    if (split.lines.filter((l) => head.test(l)).length !== 1 || listHoldsComment(split.lines, head)) return err(LIST_UNWRITABLE);
    if (!Array.isArray(current) || !current.every((v) => typeof v === 'string')) return err(LIST_UNWRITABLE);
    if (!current.includes(item)) return ok(text);
    const items = current.filter((v) => v !== item);
    const next = items.length === 0 ? removePropertyChecked(text, key) : replacePropertyChecked(text, key, [`${key}:`, ...items.map((v) => `  - ${yamlListValue(v)}`)]);
    if (!next.ok) return err(LIST_UNWRITABLE);
    const after = readFrontmatterRecord(next.value)?.[key];
    const left = Array.isArray(after) ? after : after === undefined ? [] : null;
    return left !== null && left.length === items.length && left.every((v, i) => v === items[i]) ? next : err(LIST_UNWRITABLE);
}

/**
 * Add `item` to the list property `key`, written as a list in the block form (`key:` and `  - item` lines). Takes the properties as they stand:
 * none, empty, a one-line list, a multi-line list, or one plain one-line value (it becomes the first item). Every other form is refused with
 * nothing written, and so is an unreadable block. An item already there (the same characters) leaves the text unchanged. The result must read
 * back as the same list with the item added, the same other properties and the same body, or it is refused.
 */
export function addListItem(text: string, key: string, item: string): Result<string> {
    const split = splitFrontmatter(text);
    const opens = /^---[ \t]*\r?\n/.test(text);
    if (opens && split === null) return err(LIST_UNWRITABLE);
    const empty = split === null || split.lines.every((l) => l.trim() === '');
    const record = empty ? {} : readFrontmatterRecord(text);
    if (record === null) return err(LIST_UNWRITABLE);
    const head = new RegExp(`^["']?${escape(key)}["']?\\s*:`);
    const own = split ? split.lines.filter((l) => head.test(l)) : [];
    if (own.length > 1) return err(LIST_UNWRITABLE);
    // The list is written again from its items, so a comment inside it would be lost: the write is refused instead (a `#` after a space, or at the start of a line, in the list's own lines).
    if (split && own.length === 1 && listHoldsComment(split.lines, head)) return err(LIST_UNWRITABLE);
    const current = Object.hasOwn(record, key) ? record[key] : undefined;
    let items: string[];
    if (current === undefined || current === null) items = [];
    else if (typeof current === 'string') {
        // One plain value on its own line: a block scalar or a value continued on the next lines is another form.
        const at = split ? split.lines.findIndex((l) => head.test(l)) : -1;
        const next = split && at >= 0 ? split.lines[at + 1] : undefined;
        if (!split || at < 0 || /^["']?[^:]*["']?\s*:\s*[|>]/.test(split.lines[at]) || (next !== undefined && /^[ \t]/.test(next))) return err(LIST_UNWRITABLE);
        items = [current];
    } else if (Array.isArray(current) && current.every((v) => typeof v === 'string')) items = [...current];
    else return err(LIST_UNWRITABLE);
    if (items.includes(item)) return ok(text);
    const lines = [`${key}:`, ...[...items, item].map((v) => `  - ${yamlListValue(v)}`)];
    const next = replacePropertyChecked(text, key, lines);
    if (!next.ok) return err(LIST_UNWRITABLE);
    const after = readFrontmatterRecord(next.value)?.[key];
    const want = [...items, item];
    return Array.isArray(after) && after.length === want.length && after.every((v, i) => v === want[i]) ? next : err(LIST_UNWRITABLE);
}

/** A list value written so it reads back as the same string. */
const yamlListValue = (v: string): string => (/^[A-Za-z0-9_][A-Za-z0-9_ .'-]*$/.test(v) && !/\s$/.test(v) && !/^(?:true|false|null|yes|no|on|off|y|n|~)$/i.test(v) && !/^\d/.test(v) ? v : JSON.stringify(v));

/** The name of a person added as an alias: the list property `aliases`. */
export const addAlias = (text: string, alias: string): Result<string> => addListItem(text, 'aliases', alias);
