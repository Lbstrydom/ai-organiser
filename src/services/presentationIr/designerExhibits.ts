/**
 * The three wave-2 patterns that are designer-side shapes of an existing block (slide-designer-
 * framework plan §6.1 rows 11, 15 and 16): `roadmap` builds a `timeline` block, `issue-tree` and
 * `team-org` build a `tree` block. Code builds the block from the outline's table rows, in order,
 * and nothing is invented: every label is a cell of the table, every edge is a path or a
 * "reports to" cell the table states, every milestone is marked planned (the designer has no
 * temporal reference to cite). The block must pass its own normaliser (one root, depth <= 3, at
 * most 15 nodes, no cycle; at most 12 milestones); a table that does not fit gets no menu entry,
 * and an answer for it is refused, so the slide keeps its outline visual.
 *
 * The layout, drawing and fallbacks are the timeline and tree modules' own; nothing here lays out.
 * Pure module.
 */
import type { StoryboardSlide } from './consultantStoryboard';
import type { Block } from './slideIr';
import type { Result } from '../../core/result';
import { ok, err } from '../../core/result';
import type { SlideItem } from './designerItems';
import { tableOf } from './designerItems';
import type { MenuSlot } from './designerMenu';
import { budgetFor } from './slotBudgets';
import { normaliseTimelineBlock } from './timelineBlocks';
import { normaliseTreeBlock } from './treeBlocks';
import { parseTemporalToken } from './evidenceGrounding';

export const EXHIBIT_PATTERNS = ['roadmap', 'issue-tree', 'team-org'] as const;
export type ExhibitPatternId = typeof EXHIBIT_PATTERNS[number];

export function isExhibitPattern(id: string): id is ExhibitPatternId {
    return (EXHIBIT_PATTERNS as readonly string[]).includes(id);
}

const FALLBACK_CAP = 40;
const cap = (p: ExhibitPatternId, slot: string): number => budgetFor(p, slot) ?? FALLBACK_CAP;

/** A cell that says "nothing here" (an empty cell, a dash). */
const blank = (c: string | undefined): boolean => c === undefined || /^[\s\u2014\u2013-]*$/.test(c);
const clean = (c: string): string => c.replace(/\s+/g, ' ').trim();
const norm = (c: string): string => clean(c).toLowerCase();

const REPORTS_HEADER = /\b(?:reports?(?:\s+to)?|manager|line\s+manager|supervisor|lead)\b/i;

export interface ExhibitShape {
    readonly itemKind: 'row';
    readonly count: number;
    readonly slots: readonly MenuSlot[];
    readonly block: Block;
}

/** The items of the slide's rows, aligned with the table's rows (one item per row). */
function rowItems(slide: StoryboardSlide, items: readonly SlideItem[], rows: number): SlideItem[] | null {
    const r = items.filter((i) => i.kind === 'row');
    return slide.visual_data.type === 'table' && r.length === rows ? r : null;
}

function roadmapBlock(slide: StoryboardSlide, items: readonly SlideItem[]): Block | null {
    const t = tableOf(slide);
    if (!t || t.columns.length < 2 || t.rows.length < 2 || t.rows.length > 12 || !rowItems(slide, items, t.rows.length)) return null;
    const milestones: { label: string; when: string }[] = [];
    for (const row of t.rows) {
        const when = clean(row[0] ?? '');
        const label = row.slice(1).filter((c) => !blank(c)).map(clean).join(' \u2014 ');
        if (blank(when) || !label || when.length > cap('roadmap', 'when') || label.length > cap('roadmap', 'label')) return null;
        milestones.push({ label, when });
    }
    return plannedTimeline(milestones);
}

/**
 * The one construction of a designed roadmap, from table rows or outline lines: dates when every
 * `when` parses, else phases; every milestone planned (a designer cites no verified date), with its
 * stated status. The strict block only: one that would degrade (or lose a milestone) is not offered.
 */
export function plannedTimeline(milestones: readonly { label: string; when: string; status?: 'done' | 'current' | 'planned' }[]): Block | null {
    const dated = milestones.every((m) => parseTemporalToken(m.when) !== null);
    const raw = {
        kind: 'timeline', scale: dated ? 'dates' : 'phases',
        milestones: milestones.map((m) => ({ label: m.label, ...(dated ? { date: m.when } : { phase: m.when }), ...(m.status ? { status: m.status } : {}), provenance: { kind: 'planned' } })),
    };
    const n = normaliseTimelineBlock(raw);
    if (!n.block || n.block.milestones.length !== milestones.length) return null;
    return n.block as unknown as Block;
}

function issueTreeBlock(slide: StoryboardSlide, items: readonly SlideItem[]): Block | null {
    const t = tableOf(slide);
    if (!t || t.columns.length < 2 || t.columns.length > 4 || t.rows.length < 1 || t.rows.length > 14) return null;
    const rowIt = rowItems(slide, items, t.rows.length);
    if (!rowIt) return null;
    const nodes: { id: string; label: string; itemId: string }[] = [];
    const edges: { from: string; to: string; kind: 'decomposes' }[] = [];
    const byPath = new Map<string, string>();
    let root: string | undefined;
    for (let k = 0; k < t.rows.length; k++) {
        const path = t.rows[k].map(clean);
        // A path is its leading cells; once a cell is blank, every later cell must be blank too.
        const firstBlank = path.findIndex((c) => blank(c));
        if (firstBlank === 0 || (firstBlank > 0 && path.slice(firstBlank).some((c) => !blank(c)))) return null;
        const cells = firstBlank < 0 ? path : path.slice(0, firstBlank);
        let key = '';
        let parent: string | undefined;
        for (const cell of cells) {
            if (cell.length > cap('issue-tree', 'node')) return null;
            key = `${key}\u0001${norm(cell)}`;
            let id = byPath.get(key);
            if (!id) {
                id = `n${nodes.length + 1}`;
                byPath.set(key, id);
                nodes.push({ id, label: cell, itemId: rowIt[k].itemId });
                if (parent) edges.push({ from: parent, to: id, kind: 'decomposes' });
            }
            if (!parent) {
                if (root !== undefined && root !== id) return null;   // two roots: not one question
                root = id;
            }
            parent = id;
        }
    }
    const n = normaliseTreeBlock({ kind: 'tree', type: 'issue', nodes, edges });
    return n.tree ? n.tree as unknown as Block : null;
}

function teamOrgBlock(slide: StoryboardSlide, items: readonly SlideItem[]): Block | null {
    const t = tableOf(slide);
    if (!t || (t.columns.length !== 2 && t.columns.length !== 3) || t.rows.length < 2 || t.rows.length > 12) return null;
    const rowIt = rowItems(slide, items, t.rows.length);
    if (!rowIt) return null;
    // Only a table that says it holds reporting lines is read as one.
    if (!REPORTS_HEADER.test(t.columns[t.columns.length - 1])) return null;
    const hasRole = t.columns.length === 3;
    const people = t.rows.map((row) => ({ name: clean(row[0]), role: hasRole ? clean(row[1]) : '', boss: clean(row[row.length - 1]) }));
    const byName = new Map<string, number>();
    for (let k = 0; k < people.length; k++) {
        const p = people[k];
        if (blank(p.name) || p.name.length > cap('team-org', 'name') || (hasRole && p.role.length > cap('team-org', 'role'))) return null;
        if (byName.has(norm(p.name))) return null;   // two people of one name are not one reporting line
        byName.set(norm(p.name), k);
    }
    const nodes = people.map((p, k) => ({ id: `n${k + 1}`, label: hasRole && !blank(p.role) ? `${p.name} \u2014 ${p.role}` : p.name, itemId: rowIt[k].itemId }));
    const edges: { from: string; to: string; kind: 'reports-to' }[] = [];
    for (let k = 0; k < people.length; k++) {
        if (blank(people[k].boss)) continue;
        const boss = byName.get(norm(people[k].boss));
        if (boss === undefined) return null;   // a manager the table does not list is not invented
        edges.push({ from: nodes[k].id, to: nodes[boss].id, kind: 'reports-to' });
    }
    const n = normaliseTreeBlock({ kind: 'tree', type: 'org', nodes, edges });
    return n.tree ? n.tree as unknown as Block : null;
}

/** The block this pattern builds from the slide, or null when the slide's table does not fit it. */
function blockFor(id: ExhibitPatternId, slide: StoryboardSlide, items: readonly SlideItem[]): Block | null {
    switch (id) {
        case 'roadmap': return roadmapBlock(slide, items);
        case 'issue-tree': return issueTreeBlock(slide, items);
        case 'team-org': return teamOrgBlock(slide, items);
    }
}

/** The menu shape of the pattern on this slide (no slots: the table is used whole, in order), or null. */
export function exhibitShape(id: ExhibitPatternId, slide: StoryboardSlide, items: readonly SlideItem[]): ExhibitShape | null {
    const block = blockFor(id, slide, items);
    return block ? { itemKind: 'row', count: items.filter((i) => i.kind === 'row').length, slots: [], block } : null;
}

/** An accepted answer for an exhibit pattern: the built block; a designer slot is refused (there are none). */
export function buildExhibit(id: ExhibitPatternId, slots: Record<string, unknown>, slide: StoryboardSlide, items: readonly SlideItem[]): Result<{ block: Block; consumesSentences: boolean }> {
    if (Object.keys(slots).length > 0) return err('unknown-slot');
    const block = blockFor(id, slide, items);
    return block ? ok({ block, consumesSentences: false }) : err('pattern-shape');
}
