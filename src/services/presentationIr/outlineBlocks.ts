/**
 * The plain layout of a slide's outline items (content contract, `outlineItems.ts`): what the
 * slide shows when the designer keeps it, and what is left of it beside a designed exhibit. Steps
 * become a process, figures a stat grid, everything else a list; a leading point stays the
 * supporting line above them. Never a silent paragraph of joined lines.
 *
 * Every text here is DISPLAY text (`itemDisplayText`): no line prefix, and a status is shown in a
 * fixed word on purpose, never copied from the line.
 *
 * Pure module.
 */
import type { Block } from './slideIr';
import type { OutlineItem, OutlineStatus } from './outlineItems';
import { itemDisplayText } from './outlineItems';
import type { VisualData } from './consultantStoryboard';
import { contentWords } from './slideDefects';
import { numberTokens } from './designerItems';
import { processTitleMax } from './slotBudgets';

/** The IR caps a list and a slide at twelve; a longer list is split, never cut. */
const MAX_LIST = 12;
const MAX_PROCESS = 8;
const MAX_CARDS = 6;
/** A milestone under its date: about three lines of a step's text. */
const MAX_MILESTONE_TEXT = 90;

/** The words a status is shown in (fixed vocabulary, never the line's own text). */
export const STATUS_LABEL: Readonly<Record<OutlineStatus, string>> = { done: 'Done', current: 'Under way', planned: 'Planned' };

/** An item as one list line: its display text, a status word, and a dash per nesting level. */
export function listLine(item: OutlineItem): string {
    const status = item.status ? ` \u00b7 ${STATUS_LABEL[item.status]}` : '';
    return `${'\u2013 '.repeat(item.depth)}${itemDisplayText(item)}${status}`;
}

function listBlocks(items: readonly OutlineItem[]): Block[] {
    const out: Block[] = [];
    for (let i = 0; i < items.length; i += MAX_LIST) {
        out.push({ kind: 'bullets', items: items.slice(i, i + MAX_LIST).map(listLine) });
    }
    return out;
}

const flat = (items: readonly OutlineItem[]): boolean => items.every((i) => i.depth === 0);
const allOf = (items: readonly OutlineItem[], kind: OutlineItem['kind']): boolean => items.length > 0 && items.every((i) => i.kind === kind);

/** The leading point that introduces items of another kind, if the slide has one. */
export function leadOf(items: readonly OutlineItem[]): OutlineItem | undefined {
    const first = items[0];
    if (!first || first.kind !== 'point' || first.depth !== 0 || items.length < 2) return undefined;
    if (items[1].parentId === first.id) return undefined;
    return items.slice(1).some((i) => i.kind !== 'point') ? first : undefined;
}

/** The blocks of a run of outline items, in reading order. */
export function outlineBlocks(items: readonly OutlineItem[]): Block[] {
    if (items.length === 0) return [];
    const lead = leadOf(items);
    const rest = lead ? items.slice(1) : items;
    const head: Block[] = lead ? [{ kind: 'paragraph', text: itemDisplayText(lead) }] : [];
    // Process, cards and the trade-off table have no place for a status: lines that carry one stay a list, which shows it.
    const plain = flat(rest) && rest.every((i) => !i.status);
    if (plain && allOf(rest, 'step') && rest.length >= 2 && rest.length <= MAX_PROCESS) {
        return [...head, { kind: 'process-flow', steps: rest.map((s) => ({ title: s.text, ...(s.detail ? { sub: s.detail } : {}) })) }];
    }
    if (plain && allOf(rest, 'figure') && rest.length >= 2 && rest.length <= MAX_CARDS) {
        return [...head, { kind: 'stat-grid', cards: rest.map((f) => ({ value: f.value ?? '', label: f.text })) }];
    }
    if (plain && rest.length >= 2 && rest.every((i) => i.kind === 'pro' || i.kind === 'con') && rest.some((i) => i.kind === 'pro') && rest.some((i) => i.kind === 'con')) {
        // A trade-off: the two sides side by side, each line in its own words (the prefix is the column).
        const pros = rest.filter((i) => i.kind === 'pro').map((i) => i.text);
        const cons = rest.filter((i) => i.kind === 'con').map((i) => i.text);
        const n = Math.max(pros.length, cons.length);
        return [...head, { kind: 'table', headers: ['Pros', 'Cons'], rows: Array.from({ length: n }, (_, k) => [pros[k] ?? '—', cons[k] ?? '—']) }];
    }
    if (flat(rest) && allOf(rest, 'milestone') && rest.length >= 2 && rest.length <= MAX_PROCESS
        && rest.every((i) => (i.when ?? '').length <= processTitleMax(rest.length) && i.text.length <= MAX_MILESTONE_TEXT)) {
        // A plan is a sequence even where no timeline exhibit is available: its dates in order, each with
        // what happens and its status in words.
        return [...head, { kind: 'process-flow', steps: rest.map((m) => ({ title: m.when ?? '', sub: `${m.text}${m.status ? ` \u00b7 ${STATUS_LABEL[m.status]}` : ''}` })) }];
    }
    if (plain && allOf(rest, 'risk') && rest.length >= 2 && rest.some((i) => i.detail)) {
        // Risks with their answers: two columns, since a risk matrix has no place for a mitigation.
        return [...head, { kind: 'table', headers: ['Risk', 'Mitigation'], rows: rest.map((i) => [i.text, i.detail ?? '\u2014']) }];
    }
    if (rest.length === 1 && rest[0].kind === 'point' && rest[0].depth === 0) {
        return [...head, { kind: 'paragraph', text: itemDisplayText(rest[0]) }];
    }
    return [...head, ...listBlocks(rest)];
}

/** Words of a text visual's rows (tables, pyramids, 2x2 labels); null for a data chart, which always adds data. */
function visualTexts(v: VisualData): string[] | null {
    switch (v.type) {
        case 'table': return v.rows.map((r) => r.cells.map((c) => `${c.text} ${c.value ?? ''}`).join(' '));
        case 'pyramid': return v.levels.map((l) => `${l.label} ${l.detail ?? ''}`);
        case '2x2': return v.items.map((i) => i.label);
        default: return null;
    }
}

/**
 * True when a text visual looks like a restatement of the slide's own lines: every row is at least
 * half the lines' words, and it holds no number the lines do not. Word overlap cannot tell "launch"
 * from "cancel", so this NEVER removes anything: it raises an outline-check finding and the person
 * decides which to keep (consultantAuditService).
 */
export function visualRestatesLines(v: VisualData, items: readonly OutlineItem[]): boolean {
    const rows = visualTexts(v);
    if (!rows || rows.length === 0 || items.length === 0) return false;
    const lineText = items.map((i) => `${itemDisplayText(i)}`).join(' ');
    const lineWords = contentWords(lineText);
    const lineNumbers = new Set(numberTokens(lineText));
    if (numberTokens(rows.join(' ')).some((n) => !lineNumbers.has(n))) return false;
    // EVERY row must be at least half the lines' own words: one row of its own keeps the visual.
    return rows.every((row) => {
        const words = [...contentWords(row)];
        return words.length > 0 && words.filter((w) => lineWords.has(w)).length / words.length >= 0.5;
    });
}

