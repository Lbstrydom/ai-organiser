/**
 * A meeting or voice note as a document to send (pure): its own sections, read from the note's text as it stands, with everything that
 * belongs to Obsidian or to the pipeline taken out. Text that is not part of those sections is the person's own: it is left out of the
 * document and listed in `leftOut`, never dropped silently.
 */
import { REMOVED_LINE } from './recordingCleanup/cleanup';
import { toOrderOne } from './meetingNoteOrder';
import { err, ok, type Result } from '../../core/result';
import { AWAY_LINE, LAYOUT_KEY, NO_ACTIONS, GLANCE_CLOSE, GLANCE_OPEN, MINUTES_CLOSE, MINUTES_OPEN, VOICE_CLOSE, VOICE_OPEN, fenceCloses, fenceOpener, isActionsGuidance, isLevels, type Layout } from './meetingNoteFormat';
import { WHY_LINE, actionsHeadingFor, layoutOf, parseMeetingActions } from './meetingActions';
import { BRIEF_HEADING, LEVELS_HEADING, type SectionId } from './execBriefShape';

export interface Run { text: string; bold?: boolean; italic?: boolean; strike?: boolean; /** starts on a line of its own */ newLine?: true }

export type Block =
    | { type: 'heading'; level: number; runs: Run[] }
    | { type: 'paragraph'; runs: Run[]; quote?: boolean }
    /** `list` names the list the item belongs to (a new one restarts its numbers at `start`) */
    | { type: 'item'; ordered: boolean; level: number; list: number; start: number; runs: Run[] }
    | { type: 'box'; tone: string; title: Run[]; blocks: Block[] }
    | { type: 'table'; rows: Run[][][] }
    | { type: 'code'; lines: string[] };

/** `away`: the note says that its owner was not at the meeting */
export interface DocumentAction { owner: string; runs: Run[]; due?: string; done: boolean; why?: string; dueNeeded?: true; away?: true }
/** `bottom` … `added`: the sections of a brief note besides its actions and Detailed minutes (`minutes`) */
export type TextSectionId = 'glance' | 'minutes' | 'summary' | 'ideas' | 'bottom' | 'decided' | 'open' | 'agenda' | 'worth' | 'added' | 'inShort' | 'changes' | 'topics' | 'questions' | 'meaning' | 'terms';
export type Section = { id: TextSectionId; blocks: Block[] } | { id: 'actions'; actions: DocumentAction[] };

/** `above`: before the first section. `section`: a section of the person's own. `under`: own text inside a known section. `hidden`: after a comment that never closes. */
export interface LeftOut { where: 'above' | 'section' | 'under' | 'hidden'; heading: string }

/** `layout`: set for a note drawn from a stored brief (its actions section has that layout's name); absent for every other note */
export interface MeetingDocument { kind: 'meeting' | 'voice'; layout?: Exclude<Layout, 'classic'>; title: string; date?: string; sections: Section[]; leftOut: LeftOut[] }

/** Far above any real note (a four hour meeting is under 100,000). */
export const MAX_NOTE_CHARS = 1_000_000;
/** Deeper list items are drawn at this level (0 is the outermost) */
export const MAX_LIST_LEVEL = 3;
const MAX_BOX_DEPTH = 2;

// ---- inline text ------------------------------------------------------------------------------------------------------------

const MARKS = { '**': 'bold', '__': 'bold', '*': 'italic', '_': 'italic', '~~': 'strike', '==': null } as const;
type Mark = keyof typeof MARKS;
type Token = { text: string; mark?: Mark; opens?: boolean; closes?: boolean };

const isWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);
const isSpace = (c: string | undefined): boolean => c === undefined || /\s/.test(c);
/** Tags that only style text (and the line break); any other `<...>` is text. */
const TAG = /^<(?:(br)\s*\/?|\/?(?:b|i|u|s|em|strong|mark|sub|sup|span|small|del|font)(?:\s[^<>]{0,200})?)>/i;

/** `indexOf` from positions that only move forward: each needle scans the text once in total. */
function forwardFinder(s: string): (needle: string, from: number) => number {
    const at = new Map<string, number>();
    return (needle, from) => {
        let p = at.get(needle) ?? -2;
        if (p !== -1 && p < from) { p = s.indexOf(needle, from); at.set(needle, p); }
        return p;
    };
}

/** The end of a link target opened just before `from`, allowing one level of brackets inside it; -1 when it does not close nearby. */
function closeParen(s: string, from: number): number {
    let depth = 0;
    for (let i = from; i < s.length && i < from + 2000; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') { if (depth === 0) return i; depth--; }
    }
    return -1;
}

const linkName = (inner: string): string => {
    const bar = inner.indexOf('|');
    return bar >= 0 ? inner.slice(bar + 1) : inner.slice(inner.lastIndexOf('/') + 1);
};

function tokens(s: string): Token[] {
    const out: Token[] = [];
    const find = forwardFinder(s);
    let plain = '';
    const flush = (): void => { if (plain !== '') { out.push({ text: plain }); plain = ''; } };
    let i = 0;
    while (i < s.length) {
        const c = s[i];
        const embed = c === '!' && s[i + 1] === '[';
        const open = embed ? i + 1 : i;
        if (c === '\\' && i + 1 < s.length && /[!-/:-@[-`{-~]/.test(s[i + 1])) { plain += s[i + 1]; i += 2; continue; }
        if (c === '`') {
            let n = 1;
            while (s[i + n] === '`') n++;
            const end = find('`'.repeat(n), i + n);
            if (end > 0) { plain += s.slice(i + n, end).trim(); i = end + n; } else { plain += s.slice(i, i + n); i += n; }
            continue;
        }
        if (s[open] === '[' && s[open + 1] === '[') {
            const end = find(']]', open + 2);
            if (end > 0) {
                const all = s.slice(open + 2, end);
                const last = all.lastIndexOf('[[');
                if (last >= 0) plain += `[[${all.slice(0, last)}`;
                if (!embed) plain += linkName(all.slice(last < 0 ? 0 : last + 2));
                i = end + 2;
                continue;
            }
        } else if (s[open] === '[') {
            const end = find(']', open + 1);
            const close = end > 0 && s[end + 1] === '(' ? closeParen(s, end + 2) : -1;
            if (close > 0) {
                if (!embed) { flush(); out.push(...tokensOfLabel(s.slice(open + 1, end))); }
                i = close + 1;
                continue;
            }
        }
        if (c === '<') {
            const tag = TAG.exec(s.slice(i, i + 220));
            if (tag) { if (tag[1]) plain += ' '; i += tag[0].length; continue; }
        }
        if (c === '*' || c === '_' || ((c === '~' || c === '=') && s[i + 1] === c)) {
            let n = 1;
            while (s[i + n] === c) n++;
            const before = s[i - 1];
            const after = s[i + n];
            // An underscore inside a word is part of the word.
            const opens = !isSpace(after) && (c !== '_' || !isWord(before));
            const closes = !isSpace(before) && (c !== '_' || !isWord(after));
            const marks: Mark[] = n === 3 && (c === '*' || c === '_') ? [`${c}${c}` as Mark, c] : n === 2 ? [`${c}${c}` as Mark] : n === 1 ? [c as Mark] : [];
            if (marks.length === 0 || (!opens && !closes)) plain += s.slice(i, i + n);
            else { flush(); for (const mark of marks) out.push({ text: mark, mark, opens, closes }); }
            i += n;
            continue;
        }
        plain += c;
        i++;
    }
    flush();
    return out;
}

/** A link's label may carry emphasis but not another link, so this never recurses further. */
const tokensOfLabel = (label: string): Token[] => (label.includes('[') ? [{ text: label }] : tokens(label));

/** One line of Markdown as styled runs of plain text. A marker without its pair stays as it was typed. */
export function inlineRuns(line: string): Run[] {
    const list = tokens(line);
    const turns = new Map<number, 'on' | 'off'>();
    const waiting = new Map<Mark, number>();
    list.forEach((t, i) => {
        if (!t.mark) return;
        const from = waiting.get(t.mark);
        if (t.closes && from !== undefined) { turns.set(from, 'on'); turns.set(i, 'off'); waiting.delete(t.mark); } else if (t.opens) waiting.set(t.mark, i);
    });
    const depth = { bold: 0, italic: 0, strike: 0 };
    const out: Run[] = [];
    list.forEach((t, i) => {
        const turn = turns.get(i);
        if (t.mark && turn) {
            const style = MARKS[t.mark];
            if (style) depth[style] += turn === 'on' ? 1 : -1;
            return;
        }
        const run: Run = { text: t.text, ...(depth.bold > 0 ? { bold: true } : {}), ...(depth.italic > 0 ? { italic: true } : {}), ...(depth.strike > 0 ? { strike: true } : {}) };
        const last = out[out.length - 1];
        if (last && last.bold === run.bold && last.italic === run.italic && last.strike === run.strike) last.text += run.text;
        else out.push(run);
    });
    if (out.length > 0) { out[0].text = out[0].text.trimStart(); out[out.length - 1].text = out[out.length - 1].text.trimEnd(); }
    return out.filter((r) => r.text !== '');
}

export const plainText = (runs: readonly Run[]): string => runs.map((r) => r.text).join('');

// ---- blocks -----------------------------------------------------------------------------------------------------------------

const ITEM = /^(\s*)(?:[-*+]|(\d{1,9})[.)])\s+(?:\[([ xX])\]\s+)?(\S.*)$/;
const CALLOUT = /^\[!([\w-]+)\][+-]?(.*)$/;
const RULE = /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;

/** Without the recording time the pipeline ends a summary line with, such as `(12:03)`. */
function withoutTime(text: string): string {
    const t = text.trimEnd();
    if (!t.endsWith(')')) return t;
    const at = t.lastIndexOf('(');
    return at >= 0 && /^\((?:\d+:)?\d{1,2}:\d{2}\)$/.test(t.slice(at)) ? t.slice(0, at).trimEnd() : t;
}

/** Without a block id at the end (Obsidian hides it too). */
function withoutBlockId(text: string): string {
    const t = text.trimEnd();
    const at = t.lastIndexOf(' ^');
    return at >= 0 && /^ \^[A-Za-z0-9-]+$/.test(t.slice(at)) ? t.slice(0, at).trimEnd() : t;
}

function tableCells(line: string): string[] {
    const cells: string[] = [];
    let cell = '';
    const t = line.trim();
    for (let i = t.startsWith('|') ? 1 : 0; i < t.length; i++) {
        if (t[i] === '\\' && t[i + 1] === '|') { cell += '|'; i++; } else if (t[i] === '|') { cells.push(cell.trim()); cell = ''; } else cell += t[i];
    }
    if (cell.trim() !== '' || !t.endsWith('|')) cells.push(cell.trim());
    return cells;
}
const isSeparator = (line: string | undefined): boolean => line !== undefined && line.includes('-') && line.includes('|') && tableCells(line).every((c) => /^:?-+:?$/.test(c));

interface BlockOptions { times: boolean; nextList: () => number }

function parseBlocks(lines: readonly string[], opts: BlockOptions, depth = 0): Block[] {
    const out: Block[] = [];
    const runsOf = (text: string): Run[] => { const t = withoutBlockId(text); return inlineRuns(opts.times ? withoutTime(t) : t); };
    const push = (make: (runs: Run[]) => Block, text: string): void => { const runs = runsOf(text); if (plainText(runs).trim() !== '') out.push(make(runs)); };
    /** The open lists, outermost first */
    let lists: Array<{ indent: number; ordered: boolean; list: number; start: number }> = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const text = line.trim();
        if (text === '') continue;
        const item = ITEM.exec(line);
        if (!item || RULE.test(text)) lists = [];
        const fence = fenceOpener(line);
        if (fence !== null) {
            const code: string[] = [];
            for (i++; i < lines.length && !fenceCloses(lines[i], fence); i++) code.push(lines[i]);
            if (code.some((l) => l.trim() !== '')) out.push({ type: 'code', lines: code });
        } else if (RULE.test(text)) {
            continue;
        } else if (/^\s{0,3}#{1,6}\s/.test(line)) {
            const level = text.length - text.replace(/^#+/, '').length;
            push((runs) => ({ type: 'heading', level, runs }), text.slice(level));
        } else if (text.startsWith('>')) {
            const inner: string[] = [];
            for (; i < lines.length && lines[i].trim().startsWith('>'); i++) inner.push(lines[i].trim().slice(1).replace(/^ /, ''));
            i--;
            const callout = CALLOUT.exec(inner[0].trim());
            if (depth >= MAX_BOX_DEPTH) {
                for (const l of inner) push((runs) => ({ type: 'paragraph', runs }), l.replace(/^[>\s]+/, '').replace(/^\[![\w-]+\][+-]?/, ''));
            } else if (callout) {
                const blocks = parseBlocks(inner.slice(1), opts, depth + 1);
                const title = runsOf(callout[2].trim());
                if (blocks.length > 0 || title.length > 0) out.push({ type: 'box', tone: callout[1].toLowerCase(), title, blocks });
            } else {
                for (const b of parseBlocks(inner, opts, depth + 1)) out.push(b.type === 'paragraph' ? { ...b, quote: true } : b);
            }
        } else if (line.includes('|') && isSeparator(lines[i + 1])) {
            const head = tableCells(line);
            const rows = [head];
            for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim() !== ''; i++) rows.push(tableCells(lines[i]));
            i--;
            out.push({ type: 'table', rows: rows.map((r) => head.map((_h, c) => inlineRuns(r[c] ?? ''))) });
        } else if (item) {
            const indent = item[1].replace(/\t/g, '    ').length;
            const ordered = item[2] !== undefined;
            while (lists.length > 0 && lists[lists.length - 1].indent > indent) lists.pop();
            const top = lists[lists.length - 1];
            if (!top || top.indent < indent) lists.push({ indent, ordered, list: opts.nextList(), start: Number(item[2] ?? 1) });
            else if (top.ordered !== ordered) lists[lists.length - 1] = { indent, ordered, list: opts.nextList(), start: Number(item[2] ?? 1) };
            const now = lists[lists.length - 1];
            const box = item[3] === undefined ? '' : item[3] === ' ' ? '☐ ' : '☑ ';
            const level = Math.min(lists.length - 1, MAX_LIST_LEVEL);
            push((runs) => ({ type: 'item', ordered, level, list: now.list, start: now.start, runs: box ? [{ text: box }, ...runs] : runs }), item[4]);
        } else if (text !== '—' && !(opts.times && withoutTime(text) === '—')) {
            push((runs) => ({ type: 'paragraph', runs }), text);
        }
    }
    return out;
}

// ---- the note ---------------------------------------------------------------------------------------------------------------

type Owned = 'glance' | 'voice' | 'minutes';
const MARKERS: ReadonlyArray<{ owned: Owned; open: string; close: string }> = [
    { owned: 'glance', open: GLANCE_OPEN, close: GLANCE_CLOSE },
    { owned: 'voice', open: VOICE_OPEN, close: VOICE_CLOSE },
    { owned: 'minutes', open: MINUTES_OPEN, close: MINUTES_CLOSE },
];
type KnownSection = { id: TextSectionId; owned: Owned } | 'actions';
/** The name of a layout's actions heading, from the seam */
const actionsName = (layout: Layout): string => actionsHeadingFor(layout).replace(/^#+\s+/, '');
/** The name of a brief note's heading, from the brief layout's one vocabulary */
const briefName = (id: Exclude<SectionId, 'next'>): string => BRIEF_HEADING[id].replace(/^#+\s+/, '');
/**
 * The sections of each kind of note, by heading. A brief note is told by its `aio-layout` property, as every reader of its actions tells
 * it (`layoutOf`): its top sections lie in the glance block, Next steps holds the actions, and the rest lie in the minutes block.
 */
const headingName = (heading: string): string => heading.replace(/^#+\s+/, '');
const SECTIONS: Record<'meeting' | 'brief' | 'levels' | 'info' | 'voice', ReadonlyMap<string, KnownSection>> = {
    levels: new Map<string, KnownSection>([
        [headingName(LEVELS_HEADING.inShort), { id: 'inShort', owned: 'glance' }], [headingName(LEVELS_HEADING.decided), { id: 'decided', owned: 'glance' }], [headingName(LEVELS_HEADING.open), { id: 'open', owned: 'glance' }],
        [actionsName('levels'), 'actions'],
        [headingName(LEVELS_HEADING.topics), { id: 'topics', owned: 'minutes' }], [headingName(LEVELS_HEADING.added), { id: 'added', owned: 'minutes' }],
    ]),
    info: new Map<string, KnownSection>([
        [headingName(LEVELS_HEADING.inShort), { id: 'inShort', owned: 'glance' }], [headingName(LEVELS_HEADING.changes), { id: 'changes', owned: 'glance' }], [headingName(LEVELS_HEADING.meaning), { id: 'meaning', owned: 'glance' }],
        [headingName(LEVELS_HEADING.topics), { id: 'topics', owned: 'glance' }], [headingName(LEVELS_HEADING.questions), { id: 'questions', owned: 'glance' }], [headingName(LEVELS_HEADING.terms), { id: 'terms', owned: 'glance' }],
        [actionsName('info'), 'actions'],
        [headingName(LEVELS_HEADING.added), { id: 'added', owned: 'minutes' }],
    ]),
    meeting: new Map<string, KnownSection>([['At a glance', { id: 'glance', owned: 'glance' }], [actionsName('classic'), 'actions'], ['Detailed minutes', { id: 'minutes', owned: 'minutes' }]]),
    brief: new Map<string, KnownSection>([
        [briefName('bottom'), { id: 'bottom', owned: 'glance' }], [briefName('decided'), { id: 'decided', owned: 'glance' }], [briefName('open'), { id: 'open', owned: 'glance' }],
        [actionsName('brief'), 'actions'],
        [briefName('agenda'), { id: 'agenda', owned: 'minutes' }], [briefName('worth'), { id: 'worth', owned: 'minutes' }], [briefName('added'), { id: 'added', owned: 'minutes' }],
        [briefName('detail'), { id: 'minutes', owned: 'minutes' }],
    ]),
    voice: new Map<string, KnownSection>([['Summary', { id: 'summary', owned: 'voice' }], ['Ideas and points', { id: 'ideas', owned: 'voice' }], [actionsName('classic'), 'actions']]),
};

interface Line { text: string; fenced: boolean; owned: Owned | null }

/** The body's lines with comments blanked out, and for each whether it is code and which owned block it lies in. */
function readLines(body: string): { lines: Line[]; hidden: boolean } {
    const out: Line[] = [];
    let fence: string | null = null;
    let comment: string | null = null;
    let owned: Owned | null = null;
    for (const raw of body.split(/\r?\n/)) {
        if (fence !== null) {
            out.push({ text: raw, fenced: true, owned });
            if (fenceCloses(raw, fence)) fence = null;
            continue;
        }
        if (comment === null) {
            const opened = fenceOpener(raw);
            if (opened !== null) { fence = opened; out.push({ text: raw, fenced: true, owned }); continue; }
            for (const m of MARKERS) {
                if (raw.startsWith(m.close)) owned = owned === m.owned ? null : owned;
                else if (raw.startsWith(m.open)) owned = m.owned;
            }
        }
        let text = '';
        let i = 0;
        const find = forwardFinder(raw);
        const next = /\\.|`+|<!--|%%/g;
        while (i < raw.length) {
            if (comment !== null) {
                const end = find(comment, i);
                if (end < 0) break;
                i = end + comment.length;
                comment = null;
                continue;
            }
            next.lastIndex = i;
            const m = next.exec(raw);
            if (!m) { text += raw.slice(i); break; }
            const opens = m[0] === '<!--' || m[0] === '%%';
            // An escaped character and a code span are text, whatever they contain.
            const span = m[0].startsWith('`') ? find(m[0], next.lastIndex) : -1;
            const end = opens ? m.index : span >= 0 ? span + m[0].length : next.lastIndex;
            text += raw.slice(i, end);
            if (opens) comment = m[0] === '%%' ? '%%' : '-->';
            i = opens ? next.lastIndex : end;
        }
        out.push({ text, fenced: false, owned });
    }
    return { lines: out, hidden: comment !== null };
}

/** Is there anything here a reader would see? (The link to the transcript is the pipeline's own line.) */
const hasText = (lines: readonly Line[]): boolean => lines.some((l) => {
    const t = l.text.trim();
    if (l.fenced || t === '') return t !== '';
    return !RULE.test(t) && !/^Transcript: \[\[[^\]]*\|Full transcript\]\]$/.test(t) && plainText(inlineRuns(t)).trim() !== '';
});

const isActionsText = (l: Line): boolean => !l.fenced && (l.text.trim() === '' || l.text.trim() === NO_ACTIONS || isActionsGuidance(l.text.trim()) || /^###\s/.test(l.text) || /^\s*[-*+]\s+\[[ xX]\]\s/.test(l.text));

const realDate = (s: string | undefined): string | undefined => {
    if (!s) return undefined;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s) ? s : undefined;
};

/** The line a note in levels opens with: the day, the people or both, as `levelsRender` writes it */
const HEAD_LINE = /^(?:\d{1,2} (?:January|February|March|April|May|June|July|August|September|October|November|December) \d{4}(?= · |$)|\*\*(?:Attendees|Apologies):\*\*)/;

export function parseMeetingDocument(shown: string, p: { kind: 'meeting' | 'voice'; basename: string; myNames: readonly string[] }): Result<MeetingDocument> {
    // The line that stands where a binned recording was is the app's own note about the file, not part of the minutes
    const text = toOrderOne(shown.split('\n').filter((l) => l.trim() !== REMOVED_LINE).join('\n'), p.myNames);
    if (text.length > MAX_NOTE_CHARS) return err('meeting-word-too-long');
    const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    const date = realDate(front ? /^recorded:[ \t]*["']?(\d{4}-\d{2}-\d{2})/m.exec(front[1])?.[1] : undefined);
    const { lines, hidden } = readLines(front ? text.slice(front[0].length) : text);

    const parts: Array<{ heading: string; level: number; owned: Owned | null; lines: Line[] }> = [{ heading: '', level: 0, owned: null, lines: [] }];
    for (const l of lines) {
        const h = l.fenced ? null : /^(#{1,2})\s+(\S.*)$/.exec(l.text);
        if (h) parts.push({ heading: plainText(inlineRuns(h[2])), level: h[1].length, owned: l.owned, lines: [] });
        else parts[parts.length - 1].lines.push(l);
    }

    const written = p.kind === 'meeting' ? layoutOf(text) : 'classic';
    const layout = written === 'classic' ? undefined : written;
    const levels = isLevels(written);
    const known = SECTIONS[layout ?? p.kind];
    const sections: Section[] = [];
    const leftOut: LeftOut[] = [];
    const named = new Set<string>();
    const leave = (where: LeftOut['where'], heading: string): void => { if (!named.has(`${where} ${heading}`)) { named.add(`${where} ${heading}`); leftOut.push({ where, heading }); } };
    let title = '';
    let lists = 0;
    const seen = new Set<string>();
    const around = new Map<Owned, string>();
    // The day and the people of a note in levels stand above its first section, inside the glance block: the export opens In short with them
    const inShort = known.get('In short');
    const head = levels && inShort && inShort !== 'actions' ? parts.filter((p) => p.level !== 2).flatMap((p) => { const typed = p.lines.findIndex((l) => !l.fenced && /^#{3,}\s/.test(l.text)); return typed < 0 ? p.lines : p.lines.slice(0, typed); }).filter((l) => !l.fenced && l.owned === inShort.owned && HEAD_LINE.test(l.text.trim())) : [];
    for (const part of parts) {
        const spec = part.level === 2 && !seen.has(part.heading) ? known.get(part.heading) : undefined;
        if (!spec) {
            const isTitle = part.level === 1 && title === '';
            if (isTitle) title = part.heading;
            if (isTitle || part.level === 0) { if (hasText(part.lines.filter((l) => !head.includes(l)))) leave('above', ''); } else leave('section', part.heading);
            // A heading typed inside the pipeline's own block cuts that section short: name the section too, so nobody sends half of it unaware.
            const cut = part.owned === null ? undefined : around.get(part.owned);
            if (cut !== undefined) leave('under', cut);
            continue;
        }
        seen.add(part.heading);
        if (spec === 'actions') {
            // Only this section's own lines are read, so a task anywhere else in the note cannot appear as an action.
            // The lines stand alone under the classic heading: they carry no property, so they read as a classic note's section. A note in
            // levels keeps its property and heading, so that its bold, Why and "needed" are read as what they are
            const head = levels ? ['---', `${LAYOUT_KEY}: ${written}`, '---', actionsHeadingFor(written)] : [actionsHeadingFor('classic')];
            const source = [...head, ...part.lines.map((l) => l.text)].join('\n');
            const actions = parseMeetingActions(source, p.myNames, p.kind === 'voice').lines
                .map((a): DocumentAction => ({ owner: plainText(inlineRuns(a.heading)), runs: inlineRuns(a.text), ...(a.due ? { due: a.due } : {}), done: a.ticked, ...(a.why ? { why: plainText(inlineRuns(a.why)) } : {}), ...(a.dueNeeded ? { dueNeeded: true as const } : {}), ...(a.away ? { away: true as const } : {}) }));
            if (actions.length > 0) sections.push({ id: 'actions', actions });
            const appLine = (l: Line): boolean => levels && !l.fenced && (l.text.trim() === AWAY_LINE || WHY_LINE.test(l.text));
            if (hasText(part.lines.filter((l) => !isActionsText(l) && !appLine(l)))) leave('under', part.heading);
            continue;
        }
        // Inside its markers the section is the pipeline's; what lies outside them is the person's. No markers: it runs to the next heading.
        const marked = part.owned === spec.owned || part.lines.some((l) => l.owned === spec.owned);
        const own = marked ? part.lines.filter((l) => l.owned === spec.owned) : part.lines;
        if (marked && hasText(part.lines.filter((l) => l.owned !== spec.owned))) leave('under', part.heading);
        around.set(spec.owned, part.heading);
        // Recording times are taken out of the summary at the top; a brief note's top has none, and its detail keeps them as the minutes do
        const blocks = parseBlocks([...(spec === inShort && head.length > 0 ? [...head.map((l) => l.text), ''] : []), ...own.map((l) => l.text)], { times: spec.id === 'glance', nextList: () => lists++ });
        if (blocks.length > 0) sections.push({ id: spec.id, blocks });
    }
    if (hidden) leave('hidden', '');
    if (sections.length === 0) return err('meeting-word-empty');
    return ok({ kind: p.kind, ...(layout ? { layout } : {}), title: title || p.basename.replace(/^\d{4}-\d{2}-\d{2}\s+/, ''), ...(date ? { date } : {}), sections, leftOut });
}
