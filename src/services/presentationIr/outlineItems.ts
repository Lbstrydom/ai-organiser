/**
 * The outline content contract (slide-designer remediation, step 2): a slide's supporting
 * content is a list of ITEMS, one per line, nested by indentation, each read by one tolerant
 * grammar. The saved outline note stays plain, readable markdown and remains the source of
 * truth: no sidecar and no hidden metadata carries the items. Code reads the lines; the
 * designer chooses a layout for them by reference.
 *
 *   - A plain line is a point.
 *   - `Figure: 70% — usage threshold`         a figure: a value, then what it measures
 *   - `Step: Map the depots — two weeks`      a step, with an optional detail
 *   - `Milestone: Jan 2027 — Pilot [planned]` a milestone: when, then what; an optional status
 *   - `Owner: Ines Marlowe — Sign the lease`  an action with its owner (`Action: …` without one)
 *   - `Risk: Lease delay — start talks now`   a risk, with an optional mitigation
 *   - `Option: Lease — lowest upfront cost`   an option, with an optional description
 *   - `Pro: …` / `Con: …`                     one side of a trade-off
 *   - an indented line is a child of the line above it (trees come from nesting)
 *
 * The STORED form is the line text exactly as written (`OutlineLine`), so a hand edit survives
 * byte for byte; the typed view (`OutlineItem`) is derived on every read. A line that names a
 * kind but does not fit it (a figure with no number) is read as a plain point, its text kept.
 *
 * Status is a typed field, never part of the display text: renderers show it on purpose.
 *
 * Pure module: no Obsidian imports.
 */

/** The stored outline: line texts, nested. */
export interface OutlineLine {
    readonly text: string;
    readonly children?: readonly OutlineLine[];
}

export const OUTLINE_ITEM_KINDS = ['point', 'figure', 'step', 'milestone', 'action', 'risk', 'option', 'pro', 'con'] as const;
export type OutlineItemKind = typeof OUTLINE_ITEM_KINDS[number];

/** The statuses a line may state, in brackets at its end. The timeline's own vocabulary. */
export const OUTLINE_STATUSES = ['done', 'current', 'planned'] as const;
export type OutlineStatus = typeof OUTLINE_STATUSES[number];

/** Nesting deeper than this is kept, one level up (schemas degrade, never reject). */
export const MAX_OUTLINE_DEPTH = 3;
/** Lines per slide: one slide carries one message. Extra lines are dropped with a warning. */
export const MAX_OUTLINE_LINES = 20;
/** A line's length; a longer line is cut at a word boundary. */
/** Entries looked at, kept or not, and how deep nesting is followed (the work bound). */
const MAX_OUTLINE_VISITED = 200;
const MAX_OUTLINE_NESTING = 12;
export const MAX_OUTLINE_LINE_CHARS = 300;
/** A figure's value is short ("70%", "$1.2bn", "3 of 5"). */
const MAX_FIGURE_VALUE = 24;
const MAX_WHEN = 40;
const MAX_OWNER = 60;

/** One item of a slide, typed. `text` is the item's own words, with no prefix and no status. */
export interface OutlineItem {
    /** `<slideId>.p<n>`, n counting lines from the top in reading order. */
    readonly id: string;
    readonly kind: OutlineItemKind;
    readonly text: string;
    /** figure: the value ("70%"). */
    readonly value?: string;
    /** milestone: when ("Jan 2027", "Phase 1"). */
    readonly when?: string;
    /** action: who. */
    readonly owner?: string;
    /** step / risk / option: the part after the separator (a detail, a mitigation, a description). */
    readonly detail?: string;
    readonly status?: OutlineStatus;
    /** 0 = top level. */
    readonly depth: number;
    readonly parentId?: string;
    /** The line as written (what the note shows after `- `). */
    readonly line: string;
}

const PREFIX_RE = /^(?:\*\*|__)?\s*(figure|step|milestone|owner|action|risk|option|pro|con)\s*:\s*(?:\*\*|__)?\s*/i;
/** The first separator: an em or en dash, or a spaced hyphen or double hyphen. */
const SEPARATOR_RE = /\s+(?:\u2014|\u2013|--?)\s+|\s*\u2014\s*/;
const STATUS_RE = /\s*\[(done|current|planned)\]\s*$/i;

function splitOnce(s: string): [string, string | undefined] {
    const m = SEPARATOR_RE.exec(s);
    if (!m || m.index === 0) return [s.trim(), undefined];
    const rest = s.slice(m.index + m[0].length).trim();
    return [s.slice(0, m.index).trim(), rest || undefined];
}

type Typed = Omit<OutlineItem, 'id' | 'depth' | 'parentId' | 'line'>;

/** Read one line (the text after `- `). Never fails: a line that does not fit its kind is a point. */
export function readOutlineLine(line: string): Typed {
    const clean = line.replace(/\s+/g, ' ').trim();
    const point: Typed = { kind: 'point', text: clean };
    const m = PREFIX_RE.exec(clean);
    if (!m) return point;
    const word = m[1].toLowerCase();
    let body = clean.slice(m[0].length).trim();
    let status: OutlineStatus | undefined;
    const st = STATUS_RE.exec(body);
    if (st && (word === 'step' || word === 'milestone' || word === 'action' || word === 'owner')) {
        status = st[1].toLowerCase() as OutlineStatus;
        body = body.slice(0, st.index).trim();
    }
    if (!body) return point;
    const withStatus = (t: Typed): Typed => (status ? { ...t, status } : t);
    const [head, rest] = splitOnce(body);
    switch (word) {
        case 'figure':
            // A figure is a number and what it measures; anything else is a point, kept as written.
            if (!rest || !/\d/.test(head) || head.length > MAX_FIGURE_VALUE) return point;
            return { kind: 'figure', value: head, text: rest };
        case 'milestone':
            if (!rest || head.length > MAX_WHEN) return point;
            return withStatus({ kind: 'milestone', when: head, text: rest });
        case 'owner':
            if (!rest || head.length > MAX_OWNER) return point;
            return withStatus({ kind: 'action', owner: head, text: rest });
        case 'action':
            return withStatus({ kind: 'action', text: body });
        case 'step':
            return withStatus({ kind: 'step', text: head, ...(rest ? { detail: rest } : {}) });
        case 'risk':
            return { kind: 'risk', text: head, ...(rest ? { detail: rest } : {}) };
        case 'option':
            return { kind: 'option', text: head, ...(rest ? { detail: rest } : {}) };
        case 'pro':
        case 'con':
            // The whole line is the argument; the prefix only says which side it is on.
            return { kind: word, text: body };
        default:
            return point;
    }
}

/** Every item of a slide in reading order (pre-order), with ids and parents. */
export function outlineItems(slideId: string, lines: readonly OutlineLine[] | undefined): OutlineItem[] {
    const out: OutlineItem[] = [];
    const walk = (list: readonly OutlineLine[], depth: number, parentId?: string): void => {
        for (const l of list) {
            const id = `${slideId}.p${out.length + 1}`;
            out.push({ ...readOutlineLine(l.text), id, depth, line: l.text, ...(parentId ? { parentId } : {}) });
            if (l.children?.length) walk(l.children, depth + 1, id);
        }
    };
    walk(lines ?? [], 0);
    return out;
}

/**
 * The line prefixes a requested exhibit takes its content from, when the slide has none of them:
 * stat cards need figures, a process or plan needs steps or milestones. Null when nothing is
 * missing. One rule for the outline check's finding and for the repair round that fixes it.
 */
export function missingLinesFor(visualType: string, items: readonly Pick<OutlineItem, 'kind'>[]): string | null {
    const has = (...kinds: OutlineItemKind[]): boolean => items.some((i) => kinds.includes(i.kind));
    if (visualType === 'stat-grid') return has('figure') ? null : '"Figure:"';
    if (visualType === 'process-flow') return has('step', 'milestone') ? null : '"Step:" or "Milestone:"';
    return null;
}

/** What a reader sees for an item when it is shown as text: its words, no prefix, no status. */
export function itemDisplayText(item: Pick<OutlineItem, 'kind' | 'text' | 'value' | 'when' | 'owner' | 'detail'>): string {
    switch (item.kind) {
        case 'figure': return `${item.value} \u2014 ${item.text}`;
        case 'milestone': return `${item.when}: ${item.text}`;
        case 'action': return item.owner ? `${item.text} \u2014 ${item.owner}` : item.text;
        case 'step':
        case 'risk':
        case 'option': return item.detail ? `${item.text} \u2014 ${item.detail}` : item.text;
        default: return item.text;
    }
}

/** The supporting text a slide's checks read: one display line per item. */
export function outlineMessage(lines: readonly OutlineLine[], slideId = 's'): string {
    return outlineItems(slideId, lines).map(itemDisplayText).join('\n');
}

/** A clean single line: no newline, no HTML comment token (it could forge a hidden anchor), no leading bullet. */
/**
 * One line of human text in the outline note: newlines collapsed and HTML-comment tokens defanged,
 * so no field can start a new heading or bullet or forge a hidden `<!-- aio-slide … -->` anchor.
 * The one home of that rule (the serializer's titles and messages use it too).
 */
export function singleLine(s: string): string {
    return s.replace(/\s*\n+\s*/g, ' ').replace(/<!--/g, '< !--').replace(/-->/g, '-- >').trim();
}

function cleanLine(s: string): string {
    let t = singleLine(s);
    t = t.replace(/^(?:[-*+\u2022]\s+)+/, '').trim();
    if (t.length > MAX_OUTLINE_LINE_CHARS) {
        let cut = t.slice(0, MAX_OUTLINE_LINE_CHARS).replace(/\s+\S*$/, '').trimEnd();
        if (!cut) cut = t.slice(0, MAX_OUTLINE_LINE_CHARS).trimEnd();
        t = `${cut}\u2026`;
    }
    return t;
}

export interface NormalisedOutline {
    readonly lines: OutlineLine[];
    readonly warnings: string[];
}

/**
 * Normalise an untrusted outline (an LLM answer, a stored snapshot): each line made single-line
 * and bounded, empty lines dropped, nesting past MAX_OUTLINE_DEPTH kept one level up, and lines
 * past MAX_OUTLINE_LINES dropped. Never throws; anything that is not a line is skipped.
 */
export function normaliseOutline(value: unknown): NormalisedOutline {
    const warnings: string[] = [];
    let count = 0;
    // Every entry looked at counts, kept or not, and nesting is followed only so deep: the work is
    // bounded by these, not by what survives (an input of empty parents cannot run away).
    let visited = 0;
    let truncated = false;
    const read = (list: unknown, depth: number, nesting = 0): OutlineLine[] => {
        if (!Array.isArray(list) || nesting > MAX_OUTLINE_NESTING) { if (Array.isArray(list)) truncated = true; return []; }
        const out: OutlineLine[] = [];
        for (const raw of list) {
            if (count >= MAX_OUTLINE_LINES || ++visited > MAX_OUTLINE_VISITED) { truncated = true; break; }
            const text = typeof raw === 'string' ? raw : raw && typeof raw === 'object' && typeof (raw as { text?: unknown }).text === 'string' ? (raw as { text: string }).text : null;
            const kids = raw && typeof raw === 'object' ? (raw as { children?: unknown }).children : undefined;
            const t = text === null ? '' : cleanLine(text);
            // A line with no words of its own never takes its children with it: they move up into its place.
            if (!t) { out.push(...read(kids, depth, nesting + 1)); continue; }
            count++;
            if (depth + 1 >= MAX_OUTLINE_DEPTH) {
                // Too deep: the line stays, and its children follow it as siblings.
                out.push({ text: t });
                const flat = read(kids, depth, nesting + 1);
                if (flat.length) warnings.push('outline nesting deeper than three levels kept one level up');
                out.push(...flat);
            } else {
                const children = read(kids, depth + 1, nesting + 1);
                out.push(children.length ? { text: t, children } : { text: t });
            }
        }
        return out;
    };
    const lines = read(value, 0);
    if (truncated) warnings.push(`outline: lines past ${MAX_OUTLINE_LINES} dropped`);
    return { lines, warnings };
}

/** The outline as note lines: `- text`, one tab per level (Obsidian's own list indent). */
export function outlineToMarkdownLines(lines: readonly OutlineLine[]): string[] {
    const out: string[] = [];
    const walk = (list: readonly OutlineLine[], depth: number): void => {
        for (const l of list) {
            out.push(`${'\t'.repeat(depth)}- ${l.text}`);
            if (l.children?.length) walk(l.children, depth + 1);
        }
    };
    walk(lines, 0);
    return out;
}

const BULLET_RE = /^([ \t]*)[-*+]\s+(.*)$/;

function indentWidth(ws: string): number {
    let w = 0;
    for (const ch of ws) w += ch === '\t' ? 4 : 1;
    return w;
}

/**
 * Read a slide's lines from the note body: every `- ` line is an item, an indented one a child of
 * the nearest less-indented line above it, a wrapped line continues the item above. A blank line,
 * a `>` line or an HTML comment ends the current item. Tabs and spaces are both read.
 */
export function outlineFromMarkdown(body: string): OutlineLine[] {
    interface Node { text: string; children: Node[] }
    const root: Node[] = [];
    const stack: { indent: number; node: Node }[] = [];
    let current: Node | null = null;
    // Comments (the hidden chart anchor, a reviewer's note) are never content, even across lines.
    const visible = body.replace(/<!--[\s\S]*?-->/g, '\n');
    for (const raw of visible.split(/\r?\n/)) {
        const m = BULLET_RE.exec(raw);
        if (m) {
            const indent = indentWidth(m[1]);
            const node: Node = { text: m[2].trim(), children: [] };
            while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
            (stack.length ? stack[stack.length - 1].node.children : root).push(node);
            stack.push({ indent, node });
            current = node;
            continue;
        }
        const t = raw.trim();
        if (!t || t.startsWith('>') || t.startsWith('<!--')) { current = null; continue; }
        if (current) current.text = `${current.text} ${t}`.trim();
    }
    // A bullet emptied by hand keeps its children: they move up into its place.
    const freeze = (list: Node[]): OutlineLine[] => list.flatMap((n): OutlineLine[] => {
        if (!n.text) return freeze(n.children);
        return [n.children.length ? { text: n.text, children: freeze(n.children) } : { text: n.text }];
    });
    return freeze(root);
}
