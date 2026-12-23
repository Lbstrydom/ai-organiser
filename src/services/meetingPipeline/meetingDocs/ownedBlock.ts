/**
 * A block of a meeting note that belongs to the plugin and has one part per file (pure). One engine for every kind of block: a part the
 * person changed by hand is never replaced or removed, and nothing outside the block is rewritten.
 */
import { err, ok, type Result } from '../../../core/result';
import { actionAreas, isOrderTwo } from '../meetingNoteOrder';
import { actionsBounds, actionsHeadingOf } from '../meetingActions';
import { GLANCE_CLOSE, VOICE_CLOSE } from '../meetingNoteFormat';
import { eolOf } from '../../../utils/smallHelpers';

export interface BlockKind {
    open: string;
    close: string;
    /** The two fixed lines at the top. */
    heading: string;
    /** Another heading a block of today may carry: the block's content decides which of the two it has. */
    alsoHeading?: string;
    /** The second fixed line; none: the heading is the only fixed line (the note never explains itself). */
    sentence?: string;
    partPrefix: string;
    /** Groups: id, talk, sum. */
    partOpen: RegExp;
    partClose: string;
    /** The code for a block or part that no longer is as the plugin wrote it. */
    changed: string;
    /** Heading and sentence of earlier versions, so a block written by one is still known as the plugin's. */
    earlier?: ReadonlyArray<readonly [string, string]>;
    /** The line this block stands behind, else at the end of the note: the notes come first, then what belongs to them. */
    below?: string;
    /** The line this block stands in front of (the minutes block's opening line): after the actions, else after the actions' section. */
    above?: string;
    /** Parts of today's version have no `###` line of their own: with this block's own heading, the checksum covers the whole part, so a line the person adds never goes unnoticed. */
    headless?: boolean;
}

/** One line of plain text: nothing in it can start a link, embed, tag, comment, HTML, formula, block id or inline field. */
export function harmless(text: string): string {
    return text.replace(/\r\n?|\n/g, ' / ')
        .replace(/[\\`*_[\]<>#^$%~=|!]/g, '\\$&')
        .replace(/::/g, ':\\:')
        // Web and mail addresses stay readable and are no longer clickable.
        .replace(/:\/\//g, ':\u200b//')
        .replace(/@/g, '\u200b@\u200b')
        .replace(/\bwww\./gi, (m) => `${m.slice(0, 3)}\u200b.`);
}

/** A checksum of a part's text below its heading, the same whatever the line ends. */
export function checksum(text: string): string {
    const data = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
    let a = 0x811c9dc5;
    let b = 0x01000193;
    for (let i = 0; i < data.length; i++) {
        const c = data.charCodeAt(i);
        a = Math.imul(a ^ c, 0x01000193) >>> 0;
        b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
    }
    return (a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')).slice(0, 12);
}

/** The `###` line of a part: a link for a file in the vault, unless its path could break out of the link (or the line). */
export const partHeading = (name: string, link?: string): string => (link !== undefined && !/[[\]|#^\r\n<>]/.test(link)
    ? `### [[${link}|${name.replace(/[[\]|#^\r\n<>%]/g, ' ')}]]` : `### ${harmless(name)}`);

/** Line numbers (0 based) of the lines outside fenced code, with their trimmed-right text. */
function plainLines(lines: readonly string[]): Array<[number, string]> {
    const out: Array<[number, string]> = [];
    let fence: { ch: string; len: number } | null = null;
    lines.forEach((line, i) => {
        const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
        if (fence !== null) {
            if (f && f[1][0] === fence.ch && f[1].length >= fence.len && line.trim() === f[1]) fence = null;
        } else if (f) {
            fence = { ch: f[1][0], len: f[1].length };
        } else {
            out.push([i, line.trimEnd()]);
        }
    });
    return out;
}

export interface FoundPart { id: string; talk: string; sum: string; start: number; end: number; name: string; changed: boolean; /** Written by an earlier version: its own `###` line comes first (a headless kind only) */ legacy: boolean }
export type FoundBlock =
    | { state: 'none' }
    | { state: 'broken' }
    | { state: 'ok'; start: number; end: number; parts: FoundPart[] };

/** The block by its marker lines. A doubled, unclosed or misplaced marker is `broken`: then nothing is written. */
export function findOwned(kind: BlockKind, lines: readonly string[]): FoundBlock {
    let start = -1;
    let end = -1;
    let open: { at: number; match: RegExpExecArray } | null = null;
    const parts: FoundPart[] = [];
    let marked = false;
    for (const [i, line] of plainLines(lines)) {
        if (line === kind.open) {
            if (start >= 0) return { state: 'broken' };
            start = i; marked = true;
        } else if (line === kind.close) {
            if (start < 0 || end >= 0 || open) return { state: 'broken' };
            end = i;
        } else if (line.startsWith(kind.partPrefix)) {
            const match = kind.partOpen.exec(line);
            marked = true;
            if (!match || start < 0 || end >= 0 || open) return { state: 'broken' };
            open = { at: i, match };
        } else if (line === kind.partClose) {
            if (!open) return { state: 'broken' };
            const [, id, talk, sum] = open.match;
            const inside = lines.slice(open.at + 1, i);
            // The rule follows the part's own format, never the block's heading: a headless kind's old part opens with its `###` line, today's has none.
            const first = inside.findIndex((l) => l.trim() !== '');
            const legacy = kind.headless === true && first >= 0 && inside[first].startsWith('### ');
            // An oldest-format part (under an earlier heading) may carry its `###` line anywhere; today's heading never does.
            const oldBlock = kind.headless === true && !todays(kind, lines, start);
            const head = kind.headless !== true || oldBlock ? inside.findIndex((l) => l.startsWith('### ')) : (legacy ? first : -1);
            const own = head >= 0 ? inside[head].slice(4) : [...inside].reverse().find((l) => /^\[\[[^\]]*\]\]$/.test(l.trim())) ?? [...inside].reverse().find((l) => l.trim() !== '') ?? '';
            const name = own.trim().replace(/^\[\[(?:[^\]|]*\|)?([^\]]*)\]\]$/, '$1').replace(/\\(.)/g, '$1').replace(/\u200b/g, '');
            if (parts.some((p) => p.id === id)) return { state: 'broken' };
            parts.push({ id, talk, sum, start: open.at, end: i, name, changed: checksum(inside.filter((_, k) => k !== head).join('\n')) !== sum, legacy: legacy || (oldBlock && head >= 0) });
            open = null;
        }
    }
    if (!marked) return { state: 'none' };
    return start >= 0 && end >= 0 && !open ? { state: 'ok', start, end, parts } : { state: 'broken' };
}

export const linesOf = (text: string): string[] => text.split(/\r?\n/);

/** Whether the block that starts at `start` has one of today's headings, not an earlier version's heading and sentence. */
function todays(kind: BlockKind, lines: readonly string[], start: number): boolean {
    const heading = lines[start + 1]?.trim();
    if (heading === kind.heading) return true;
    return heading === kind.alsoHeading && !(kind.earlier ?? []).some(([h, sentence]) => h === heading && lines[start + 3]?.trim() === sentence);
}

/** `block` set into `lines` with one empty line around it: behind the line it belongs to, or after "At a glance", else before the actions, else at the end. */
function insertBlock(kind: BlockKind, lines: string[], block: readonly string[]): string[] {
    const plain = plainLines(lines);
    const below = kind.below === undefined ? undefined : plain.find(([, l]) => l === kind.below);
    const above = kind.above === undefined ? undefined : plain.find(([, l]) => l.startsWith(kind.above!));
    const close = plain.find(([, l]) => l === GLANCE_CLOSE || l === VOICE_CLOSE);
    const areas = isOrderTwo(lines.join('\n')) ? actionAreas(lines) : [];
    const bounds = areas.length > 0 ? { start: areas[0].start, end: areas[areas.length - 1].end } : actionsBounds(lines, actionsHeadingOf(lines.join('\n')));
    const at = above ? above[0] : kind.above !== undefined ? (bounds ? bounds.end : lines.length)
        : below ? below[0] + 1 : kind.below !== undefined ? lines.length : close ? close[0] + 1 : bounds ? bounds.start : lines.length;
    const before = lines.slice(0, at);
    const after = lines.slice(at);
    while (before.length > 0 && before[before.length - 1].trim() === '') before.pop();
    while (after.length > 0 && after[0].trim() === '') after.shift();
    return [...before, ...(before.length > 0 ? [''] : []), ...block, ...(after.length > 0 ? ['', ...after] : [''])];
}

/** Takes out `from`..`to` and leaves one empty line where the text before and after meet. */
function cut(lines: string[], from: number, to: number): string[] {
    const before = lines.slice(0, from);
    const after = lines.slice(to + 1);
    while (before.length > 0 && before[before.length - 1].trim() === '') before.pop();
    while (after.length > 0 && after[0].trim() === '') after.shift();
    return [...before, ...(before.length > 0 && after.length > 0 ? [''] : []), ...after, ...(after.length === 0 ? [''] : [])];
}

/** One part out of the block, with the one empty line that set it apart. */
function dropPart(lines: string[], p: FoundPart): string[] {
    const blank = (i: number): boolean => lines[i]?.trim() === '';
    const from = blank(p.start - 1) && !blank(p.end + 1) ? p.start - 1 : p.start;
    const to = blank(p.start - 1) && blank(p.end + 1) ? p.end + 1 : p.end;
    return [...lines.slice(0, from), ...lines.slice(to + 1)];
}

/**
 * The note with `part` in it: in the place of the part with the same id (or `replaceId`), whose heading stays, else as one more.
 */
export function addOwnedPart(kind: BlockKind, note: string, part: string, id: string, replaceId?: string): Result<string> {
    const lines = linesOf(note);
    const block = findOwned(kind, lines);
    if (block.state === 'broken') return err(kind.changed);
    const fresh = part.split('\n');
    if (block.state === 'none') {
        return ok(insertBlock(kind, lines, [kind.open, kind.heading, '', ...fixedSentence(kind), ...fresh, kind.close]).join(eolOf(note)));
    }
    const wanted = [replaceId, id].filter((x): x is string => x !== undefined);
    const old = block.parts.filter((p) => wanted.includes(p.id));
    if (old.some((p) => p.changed)) return err(kind.changed);
    if (old.length === 0) {
        lines.splice(block.end, 0, ...(lines[block.end - 1]?.trim() === kind.partClose ? [''] : []), ...fresh);
        return ok(renewed(kind, lines).join(eolOf(note)));
    }
    const [first, ...others] = old;
    const kept = lines.slice(first.start, first.end).find((l) => l.startsWith('### '));
    if (kept !== undefined && first.id === id && fresh[1]?.startsWith('### ')) fresh[1] = kept;
    let out = lines;
    // From the bottom up, so the earlier line numbers stay true.
    for (const p of [...others, first].sort((a, b) => b.start - a.start)) {
        out = p === first ? [...out.slice(0, p.start), ...fresh, ...out.slice(p.end + 1)] : dropPart(out, p);
    }
    return ok(renewed(kind, out).join(eolOf(note)));
}

/** The second fixed line and the blank after it; nothing when the block has none. */
const fixedSentence = (kind: BlockKind): string[] => (kind.sentence === undefined ? [] : [kind.sentence, '']);

/** A block that still has the fixed lines of an earlier version gets today's, and today's place. */
function renewed(kind: BlockKind, lines: string[]): string[] {
    const block = findOwned(kind, lines);
    if (block.state !== 'ok') return lines;
    // One old part keeps the block as it is: the fixed lines are renewed together with the last of them, never ahead of it.
    if (block.parts.some((p) => p.legacy)) return lines;
    const old = kind.earlier?.find(([heading, sentence]) => lines[block.start + 1]?.trim() === heading && lines[block.start + 3]?.trim() === sentence);
    if (!old) return lines;
    const rest = lines.slice(block.start + 4, block.end + 1);
    while (rest.length > 0 && rest[0].trim() === '') rest.shift();
    const own = [kind.open, kind.heading, '', ...fixedSentence(kind), ...rest];
    return insertBlock(kind, cut(lines, block.start, block.end), own);
}

/** The note without one file's part; with the last one the whole block goes, unless the person added something of their own in it. */
export function removeOwnedPart(kind: BlockKind, note: string, id: string): Result<string> {
    const lines = linesOf(note);
    const block = findOwned(kind, lines);
    if (block.state !== 'ok') return err(kind.changed);
    const part = block.parts.find((p) => p.id === id);
    if (!part || part.changed) return err(kind.changed);
    if (block.parts.length > 1) return ok(dropPart(lines, part).join(eolOf(note)));
    const around = [...lines.slice(block.start + 1, part.start), ...lines.slice(part.end + 1, block.end)].map((l) => l.trim()).filter((l) => l !== '');
    const ours: Array<ReadonlyArray<string | undefined>> = [[kind.heading, kind.sentence], [kind.alsoHeading], ...(kind.earlier ?? [])];
    if (ours.some((fixed) => { const lines2 = fixed.filter((x): x is string => x !== undefined); return around.length === lines2.length && lines2.every((x, i) => around[i] === x); })) return ok(cut(lines, block.start, block.end).join(eolOf(note)));
    // Their text is in the block: only our part and the two outer markers go.
    const drop = new Set([block.start, block.end]);
    for (let i = part.start; i <= part.end; i++) drop.add(i);
    return ok(lines.filter((_, i) => !drop.has(i)).join(eolOf(note)));
}

/** The body without the block, and the block itself; a note without a whole block is returned as it is. */
export function takeOwned(kind: BlockKind, body: string): { rest: string; block: string } {
    const lines = linesOf(body);
    const found = findOwned(kind, lines);
    if (found.state !== 'ok') return { rest: body, block: '' };
    return { rest: cut(lines, found.start, found.end).join(eolOf(body)), block: lines.slice(found.start, found.end + 1).join(eolOf(body)) };
}

/** Puts a block taken out with {@link takeOwned} back into a note that was written meanwhile. */
export function putOwned(kind: BlockKind, note: string, block: string): string {
    return block === '' ? note : insertBlock(kind, linesOf(note), linesOf(block)).join(eolOf(note));
}
