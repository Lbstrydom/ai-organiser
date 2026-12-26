/**
 * The two sections the plugin keeps at the end of a note: References (what was used) and "Kept for later" (what the person put aside, mostly
 * other people's words). Older notes call the second one "Pending Integration"; it is read and used under that name for good.
 *
 * Pure text in, text out. One scanner finds the headings: outside code fences and outside the opening properties. A section ends at the next
 * heading of level 1 or 2. Everything that is not the plugin's own keeps its bytes, line ends included.
 */
import { withoutDataBlocks } from './hiddenBlocks';
import { Result, ok, err } from '../core/result';
import { FenceTracker } from './markdownFences';
import { eolOf, oneLine } from './smallHelpers';

export type OwnKind = 'references' | 'kept';

export const REFERENCES_HEADER = '## References';
export const KEPT_HEADER = '## Kept for later';
const FORMER_KEPT_HEADER = '## Pending Integration';
const NAMES: readonly (readonly [OwnKind, RegExp])[] = [
    ['references', /^##\s*references\s*$/i], ['kept', /^##\s*(?:kept\s+for\s+later|pending\s*integration)\s*$/i],
];
/** The headings exactly as the plugin writes or wrote them. */
const WRITTEN: readonly string[] = [REFERENCES_HEADER, KEPT_HEADER, FORMER_KEPT_HEADER];

interface Line { readonly text: string; readonly start: number; /** Where the next line starts */ readonly end: number; readonly code: boolean; /** 1 to 6 for a heading, else 0 */ readonly level: number; /** How many lines the heading takes: an underlined one has at least two */ readonly span: number }
type RawLine = Omit<Line, 'level' | 'span'>;
interface Scan { readonly lines: readonly Line[]; /** The first line after the properties */ readonly body: number; /** The line that opens a fence which never closes; -1 without one */ readonly openFence: number }

export interface OwnSection {
    readonly kind: OwnKind;
    /** Line numbers. `top` is the divider above the heading when there is one, else the heading. */
    readonly top: number;
    readonly header: number;
    /** The content, `[from, to)`, without the blank lines at its end and without the divider of what comes next. */
    readonly from: number;
    readonly to: number;
    /** The first line that is not this section's any more. */
    readonly end: number;
    /** Divider and heading stand there exactly as the plugin writes them. */
    readonly asWritten: boolean;
}

/** Whether the words of a heading of level 2 are one of the names of the kept section. */
export const isKeptHeading = (words: string): boolean => NAMES[1][1].test(`## ${words}`);

const blank = (l: Line | undefined): boolean => l === undefined || l.text.trim() === '';
const isDivider = (l: Line | undefined): boolean => l !== undefined && !l.code && l.text.trim() === '---';
const levelOf = (l: Line): number => l.level;
const hashes = (l: RawLine): number => (l.code ? 0 : /^ {0,3}(#{1,6})(?:\s|$)/.exec(l.text)?.[1].length ?? 0);
const kindOf = (l: RawLine): OwnKind | undefined => (l.code || !/^ {0,3}##/.test(l.text) ? undefined : NAMES.find(([, name]) => name.test(l.text.trim()))?.[0]);
const endsSection = (l: Line): boolean => [1, 2].includes(levelOf(l)) || kindOf(l) !== undefined;

/** The headings: with # in front, or underlined with = or -. A line --- right above one of the plugin's headings is a divider, also below a text. */
function withLevels(lines: readonly RawLine[]): Line[] {
    const out: Line[] = lines.map((l) => ({ ...l, level: hashes(l), span: 1 }));
    /** For each line the next one that is not blank. */
    const nextFilled: (Line | undefined)[] = [];
    for (let i = out.length - 1, next: Line | undefined; i >= 0; i--) { nextFilled[i] = next; if (!blank(out[i])) next = out[i]; }
    /** The underline of the last heading: the next one starts below it. */
    let used = -1;
    out.forEach((l, i) => {
        const under = l.code ? undefined : /^ {0,3}(?:(=+)|-+)\s*$/.exec(l.text);
        if (!under) return;
        let first = i;
        while (first - 1 > used && !blank(out[first - 1]) && !out[first - 1].code && out[first - 1].level === 0 && !isDivider(out[first - 1])) first--;
        // Below a list, a quote or a table --- is a divider, also when words stand right above them
        if (first === i || /^ {4}/.test(out[first].text) || out.slice(first, i).some((above) => /^\s*(?:[-*+](?:\s|$)|[>|]|\d{1,9}[.)]\s)/.test(above.text))) return;
        if (!under[1]) {
            const next = nextFilled[i];
            if (next && kindOf(next)) return;
        }
        out[first] = { ...out[first], level: under[1] ? 1 : 2, span: i - first + 1 };
        used = i;
    });
    return out;
}

function scan(text: string): Scan {
    const raw: Omit<RawLine, 'code'>[] = [];
    for (let start = 0; ;) {
        const nl = text.indexOf('\n', start);
        const end = nl === -1 ? text.length : nl + 1;
        raw.push({ text: text.slice(start, nl === -1 ? end : nl).replace(/\r$/, ''), start, end });
        if (nl === -1) break;
        start = end;
    }
    let body = 0;
    if (raw[0].text.replace(/^\uFEFF/, '').trimEnd() === '---') {
        const close = raw.findIndex((l, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(l.text));
        if (close !== -1) body = close + 1;
    }
    const fences = new FenceTracker();
    let openFence = -1;
    const lines = withLevels(raw.map((l, i): RawLine => {
        if (i < body) return { ...l, code: true };
        const code = fences.next(l.text);
        if (fences.justOpened) openFence = i;
        return { ...l, code };
    }));
    return { lines, body, openFence: fences.isOpen ? openFence : -1 };
}

function ownSections({ lines, body }: Scan): OwnSection[] {
    const out: OwnSection[] = [];
    for (let i = body; i < lines.length; i++) {
        const kind = kindOf(lines[i]);
        if (!kind) continue;
        let next = i + 1;
        while (next < lines.length && !endsSection(lines[next])) next++;
        const above = blank(lines[i - 1]) ? i - 2 : i - 1;
        const divided = above >= body && isDivider(lines[above]);
        let to = next;
        const back = (): void => { while (to > i + 1 && blank(lines[to - 1])) to--; };
        back();
        let end = next;
        if (next < lines.length && to > i + 1 && isDivider(lines[to - 1])) { end = --to; back(); }
        out.push({ kind, top: divided ? above : i, header: i, from: i + 1, to, end, asWritten: divided && WRITTEN.includes(lines[i].text.trimEnd()) });
        i = next - 1;
    }
    return out;
}

/** The plugin's own sections of a note, in their order. */
export const sectionsOf = (text: string): OwnSection[] => ownSections(scan(text));

/**
 * Where the main part of a note ends: at the first kept section, or at the run of own sections that ends the note, whichever comes first (a
 * "References" with the person's text after it is part of the main part). One span, the same for what is sent and what is replaced. Null
 * without such a section. `heading` is the offset of the heading line, `at` the one of the dividers above it.
 */
export function mainEnd(text: string): { at: number; heading: number; after: boolean } | null {
    const now = scan(text);
    const all = ownSections(now);
    let run = all.length;
    let below = now.lines.length;
    while (run > 0 && now.lines.slice(all[run - 1].end, below).every(blank)) below = all[--run].top;
    const kept = all.findIndex((s) => s.kind === 'kept');
    const first = kept === -1 ? run : Math.min(kept, run);
    if (first >= all.length) return null;
    let at = all[first].top;
    while (at > now.body && isDivider(now.lines[at - 1])) at--;
    return { at: now.lines[at].start, heading: now.lines[all[first].header].start, after: first < run };
}

/** What stands under the headings of a kind, without the blank lines around it; '' when there is nothing. */
export function sectionText(text: string, kind: OwnKind): string {
    const now = scan(text);
    return ownSections(now).filter((s) => s.kind === kind).map((s) => text.slice(offset(now.lines, s.from, text), offset(now.lines, s.to, text)).trim()).filter(Boolean).join('\n\n');
}

/** Cheap: whether a note can have such a section at all. */
const mayHold = (text: string): boolean => /kept\s+for\s+later|pending\s*integration/i.test(text);

const cut = (text: string, from: number, to: number): string => text.slice(0, from) + text.slice(to);
const offset = (lines: readonly Line[], line: number, text: string): number => (line < lines.length ? lines[line].start : text.length);

/**
 * The note without what was kept for later: that is not the person's own view. Every reader that gives a note to an AI or to a search takes
 * this text (through `toModelText`). A note without such a section comes back as the same string.
 */
export function withoutKept(noted: string): string {
    // The plugin's own blocks are no part of what a model or an index reads either.
    const text = withoutDataBlocks(noted);
    if (!mayHold(text)) return text;
    const { lines, ...rest } = scan(text);
    return ownSections({ lines, ...rest }).filter((s) => s.kind === 'kept').reverse()
        .reduce((now, s) => cut(now, lines[s.top].start, offset(lines, s.end, text)), text);
}

/** Whether something is kept for later in this note. */
export const holdsKept = (text: string): boolean => mayHold(text) && entriesOf(text).length > 0;

/** A heading with nothing under it goes, when divider and heading stand exactly as the plugin writes them. Any other heading is the person's. */
export function dropEmptyOwn(text: string): string {
    for (;;) {
        const { lines, body, ...rest } = scan(text);
        const s = ownSections({ lines, body, ...rest }).reverse().find((o) => o.asWritten && o.from === o.to);
        if (!s) return text;
        // At the end of the note the blank line that was put above the divider goes with it
        const alone = lines.slice(s.end).every(blank) && s.top > body && blank(lines[s.top - 1]);
        text = cut(text, lines[alone ? s.top - 1 : s.top].start, offset(lines, s.end, text));
    }
}

// ── What is kept ─────────────────────────────────────────────────────────────────────────────────────────────

export interface KeptEntry {
    /** Exactly as it stands in the note: what it is found by when it is taken out. */
    readonly raw: string;
    /** From its heading; null for loose text. */
    readonly title: string | null;
    /** What stands under the heading, without the "From" line. */
    readonly text: string;
    /** Address, or the target of a link to a file. */
    readonly link: string | null;
    readonly date: string | null;
}
interface Placed extends KeptEntry { readonly from: number; readonly to: number }

const LINE_OF_ITS_OWN = /^(?:[-*+]\s+|\d{1,9}[.)]\s+|!?\[|<?https?:\/\/)/;
const FROM_LINE = /^> From:\s*(.+)$/;

function placedEntries(text: string, { lines, ...rest }: Scan): Placed[] {
    const slices: [number, number][] = [];
    for (const s of ownSections({ lines, ...rest })) {
        if (s.kind !== 'kept') continue;
        const heads: number[] = [];
        for (let i = s.from; i < s.to; i++) if (levelOf(lines[i]) === 3) heads.push(i);
        // Loose text above the first heading: a paragraph each, and a line each where the lines are links or list items
        const loose = heads[0] ?? s.to;
        for (let i = s.from; i < loose;) {
            if (blank(lines[i]) || isDivider(lines[i])) { i++; continue; }
            let end = i + 1;
            while (end < loose && (!blank(lines[end]) || lines[end].code)) end++;
            const block = Array.from({ length: end - i }, (_, k) => i + k);
            const starts = block.filter((n) => !/^\s/.test(lines[n].text));
            if (block.every((n) => !lines[n].code) && starts[0] === i && starts.every((n) => LINE_OF_ITS_OWN.test(lines[n].text))) starts.forEach((n, k) => slices.push([n, starts[k + 1] ?? end]));
            else slices.push([i, end]);
            i = end;
        }
        heads.forEach((h, k) => slices.push([h, heads[k + 1] ?? s.to]));
    }
    return slices.map(([from, limit]) => {
        let to = limit;
        while (to > from + 1 && blank(lines[to - 1])) to--;
        const raw = text.slice(lines[from].start, lines[to - 1].end).replace(/\r?\n$/, '');
        const own = lines.slice(from, to).map((l) => l.text);
        if (levelOf(lines[from]) !== 3) return { raw, title: null, text: own.join('\n'), link: null, date: null, from, to };
        const head = /^###\s*(?:Source:\s*)?(.*?)(?:\s*\((\d{4}-\d{2}-\d{2})\))?\s*$/.exec(own[0].trim());
        const said = own.slice(1).find((l) => l.trim() !== '') ?? '';
        const link = FROM_LINE.exec(said.trim())?.[1].trim() ?? null;
        const words = link === null ? own.slice(1) : own.slice(own.indexOf(said, 1) + 1);
        return { raw, title: head?.[1] ?? '', date: head?.[2] ?? null, link: link && link.replace(/^\[\[|\]\]$/g, ''), text: words.join('\n').trim(), from, to };
    });
}

/** What is kept in a note, in the order it stands there. */
export function entriesOf(text: string): KeptEntry[] {
    return mayHold(text) ? placedEntries(text, scan(text)).map(({ from: _from, to: _to, ...entry }) => entry) : [];
}

const plainEnds = (text: string): string => text.replace(/\r\n/g, '\n');

/**
 * Take entries out, each found by its own text; of two with the same text one goes. What was typed right below an entry since stays. An entry
 * that was changed itself stays too and is named in `missing`. With its last entry gone, a heading the plugin wrote goes too.
 */
export function takeOut(text: string, raws: readonly string[]): { text: string; missing: string[] } {
    const missing: string[] = [];
    for (const raw of raws) {
        const now = scan(text);
        const asked = plainEnds(raw);
        const placed = placedEntries(text, now);
        const at = placed.find((e) => plainEnds(e.raw) === asked) ?? placed.find((e) => plainEnds(e.raw).startsWith(`${asked}\n`));
        if (!at) { missing.push(raw); continue; }
        let end = at.from + asked.split('\n').length;
        while (end < now.lines.length && blank(now.lines[end]) && now.lines[end].end > now.lines[end].start) end++;
        text = cut(text, now.lines[at.from].start, offset(now.lines, end, text));
    }
    return { text: missing.length < raws.length ? dropEmptyOwn(text) : text, missing };
}

// ── Writing ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Put a block between blank lines, adding only those that are not there. */
function between(text: string, at: number, block: string): string {
    const eol = eolOf(text);
    const before = text.slice(0, at), after = text.slice(at);
    const ends = (s: string): number => (s.match(/\n/g) ?? []).length;
    const gap = ends(/\s*$/.exec(before)?.[0] ?? ''), space = ends(/^\s*/.exec(after)?.[0] ?? '');
    const lead = before.trim() === '' ? '' : eol.repeat(Math.max(0, 2 - gap));
    const trail = eol.repeat(Math.max(0, (after.trim() === '' ? 1 : 2) - space));
    return before + lead + block.replace(/\r?\n/g, eol) + trail + after;
}

/** Put text into one of the two sections. Without the section it is made, References above what is kept. A code block the note leaves open is closed first: it would hold the section. */
export function putInto(text: string, kind: OwnKind, block: string): string {
    const now = scan(text);
    const { lines } = now;
    const all = ownSections(now);
    const there = all.find((s) => s.kind === kind);
    if (there && kind === 'references') {
        const at = offset(lines, there.from, text), eol = eolOf(text);
        // The heading can be the last line, without a line end
        return `${text.slice(0, at)}${at > 0 && text[at - 1] !== '\n' ? eol : ''}${block.replace(/\r?\n/g, eol)}${eol}${text.slice(at)}`;
    }
    if (there) {
        // Above the first entry, below loose text: that has no heading of its own and would become part of this one
        let at = there.from;
        while (at < there.to && levelOf(lines[at]) !== 3) at++;
        if (at === there.to) while (at > there.from && blank(lines[at - 1])) at--;
        return between(text, offset(lines, at, text), block);
    }
    const eol = eolOf(text);
    const kept = kind === 'references' ? all.find((s) => s.kind === 'kept') : undefined;
    const closer = kept ? '' : closerOf(lines[now.openFence]?.text);
    if (closer) text = `${text}${text.endsWith('\n') ? '' : eol}${closer}${eol}`;
    const at = kept ? lines[kept.top].start : text.length;
    const heading = kind === 'references' ? REFERENCES_HEADER : KEPT_HEADER;
    const section = `---${eol}${eol}${heading}${eol}${kind === 'kept' ? eol : ''}${block}`;
    // On the first line of a note a divider would open properties
    return between(at === 0 || text.slice(0, at).trim() === '' ? eol + text : text, at === 0 || text.slice(0, at).trim() === '' ? at + eol.length : at, section);
}

// ── Adding between the person's own blocks ───────────────────────────────────────────────────────────────────

const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/;

/** The line below the block (paragraph, heading, whole list, table, quote or code block) that holds these words; null when they do not stand exactly once in the main part. */
function lineBelow(text: string, { lines, body }: Scan, words: string): number | null {
    const parts = words.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return null;
    const from = offset(lines, body, text), end = mainEnd(text)?.at ?? text.length;
    const found = [...text.slice(from, Math.max(from, end)).matchAll(new RegExp(parts.map((w) => w.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('\\s+'), 'g'))];
    if (found.length !== 1) return null;
    const last = from + found[0].index + found[0][0].length - 1;
    const at = lines.findIndex((l) => l.end > last);
    const limit = lines.findIndex((l) => l.start >= end), stop = limit === -1 ? lines.length : limit;
    for (let h = at; h >= body; h--) if (lines[h].level > 0 && h + lines[h].span > at) return h + lines[h].span;
    const filled = (i: number): boolean => i >= body && i < stop && (lines[i].code || !blank(lines[i])) && !isDivider(lines[i]) && lines[i].level === 0;
    const inside = (i: number): boolean => filled(i) && (LIST_ITEM.test(lines[i].text) || /^(?: {2}|\t)/.test(lines[i].text));
    const past = (i: number, step: 1 | -1): number => { while (i >= body && i < stop && !lines[i].code && blank(lines[i])) i += step; return i; };
    let top = at;
    for (;;) {
        while (filled(top - 1)) top--;
        const above = past(top - 1, -1);
        if (LIST_ITEM.test(lines[top].text) || !inside(top) || !filled(above)) break;
        top = above;
    }
    const list = LIST_ITEM.test(lines[top].text) && !lines[top].code;
    let bottom = at;
    for (;;) {
        while (filled(bottom + 1)) bottom++;
        const below = past(bottom + 1, 1);
        if (!list || !inside(below)) return bottom + 1;
        bottom = below;
    }
}

/** Whether these words show one place in the main part of a note. */
export const hasPlace = (text: string, words: string): boolean => lineBelow(text, scan(text), words) !== null;

/** Put texts between the blocks of a note: each below the block with its words, or at the end of the main part. A place that is not there any more refuses them all. */
export function addBelow(text: string, additions: readonly { readonly after: string | null; readonly text: string }[]): Result<string> {
    const now = scan(text);
    const own = mainEnd(text);
    const end = own?.at ?? text.length;
    const places = new Map<number, string[]>();
    const atEnd: string[] = [];
    for (const a of additions) {
        const line = a.after === null ? undefined : lineBelow(text, now, a.after);
        if (line === null) return err('place-moved');
        // A code block the note leaves open goes on to the end
        const at = line === undefined || (now.openFence !== -1 && line > now.openFence) ? end : offset(now.lines, line, text);
        if (at >= end) atEnd.push(a.text);
        else places.set(at, [...places.get(at) ?? [], a.text]);
    }
    if (atEnd.length) {
        const closer = own ? '' : closerOf(now.lines[now.openFence]?.text);
        const eol = eolOf(text);
        const head = closer ? `${text}${text.endsWith('\n') ? '' : eol}${closer}${eol}` : text;
        text = between(head, closer ? head.length : end, atEnd.join('\n\n'));
    }
    for (const [at, texts] of [...places].sort(([a], [b]) => b - a)) text = between(text, at, texts.join('\n\n'));
    return ok(text);
}

/** A kept text, so that it cannot end its entry or its section: its headings go below level 3, and a fence it leaves open is closed. */
export function asEntryBody(text: string): string {
    const { lines, openFence } = scan(`\n${text.trim()}`);
    const own = lines.slice(1);
    const shift = Math.max(0, 4 - Math.min(4, ...own.flatMap((l) => l.level || [])));
    const out: string[] = [];
    for (let i = 0; i < own.length; i += own[i].span) {
        const { level, span, text: words } = own[i];
        const marks = '#'.repeat(Math.min(6, level + shift));
        if (span > 1) out.push(`${marks} ${own.slice(i, i + span - 1).map((l) => l.text.trim()).join(' ')}`);
        else out.push(level ? marks + words.trimStart().slice(level) : words);
    }
    return closed(out.join('\n'), openFence === -1 ? undefined : lines[openFence].text);
}

/** What closes the code block this line opens. One inside a list item ends with the item. */
const closerOf = (opener: string | undefined): string => /^ {0,3}(`{3,}|~{3,})/.exec(opener ?? '')?.[1] ?? '';
const closed = (text: string, opener: string | undefined): string => (closerOf(opener) ? `${text}\n${closerOf(opener)}` : text);

/** The text with a fence it leaves open closed, so it cannot swallow what stands after it. */
export function balanced(text: string): string {
    const { lines, openFence } = scan(`\n${text}`);
    return closed(text, lines[openFence]?.text);
}

// ── The next step ────────────────────────────────────────────────────────────────────────────────────────────

/** The first line after the properties and one title, and the next step when it stands there on a line of its own. */
function nextAt({ lines, body }: Scan): { at: number; titled: boolean; words: string | null } {
    let i = body;
    const skip = (): void => { while (i < lines.length && blank(lines[i])) i++; };
    skip();
    const titled = i < lines.length && levelOf(lines[i]) === 1;
    if (titled) { i += lines[i].span; skip(); }
    const words = i < lines.length && !lines[i].code && blank(lines[i + 1]) ? /^Next: (\S.*)$/.exec(lines[i].text)?.[1].trimEnd() ?? null : null;
    return { at: i, titled, words };
}

/** The `Next:` line at the top of a note, without its first word; null when there is none in exactly that place and form. */
export const nextStepOf = (text: string): string | null => nextAt(scan(text)).words;

/** Write the next step. `shown` is the one the person saw: when the note has another by now, nothing is replaced. */
export function withNextStep(text: string, words: string, shown: string | null): Result<string> {
    const now = scan(text);
    const { at, titled, words: old } = nextAt(now);
    if (old !== shown) return err('next-step-changed');
    const line = `Next: ${oneLine(words)}`;
    if (old !== null) {
        const l = now.lines[at];
        return ok(text.slice(0, l.start) + line + text.slice(l.start + l.text.length));
    }
    const eol = eolOf(text);
    if (at >= now.lines.length) return ok(titled ? between(text, text.length, line) : `${text}${text === '' || text.endsWith('\n') ? '' : eol}${line}${eol}`);
    const start = now.lines[at].start;
    // Right under the title there is a blank line first; the closing line of the properties needs none
    const lead = at > now.body && !blank(now.lines[at - 1]) ? eol : '';
    return ok(`${text.slice(0, start)}${lead}${line}${eol}${eol}${text.slice(start)}`);
}
