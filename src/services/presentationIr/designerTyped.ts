/**
 * The designer menu for a slide written under the content contract (`outlineItems.ts`): its items
 * say what they are (figure, step, milestone, action, risk, option, point; nesting for trees), so a
 * pattern is offered by the KIND of its items, not guessed from sentence boundaries. A pattern takes
 * one kind of line; a leading point that introduces them stays the slide's supporting line, and any
 * other line it does not take stays on the slide in its plain layout (`outlineBlocks.ts`). Every
 * text is the item's own; nothing is invented.
 *
 * Each typed entry carries `itemIds`, the items it is built from, so the slide is recomposed from
 * what is left (`designerPass.designedStoryboardToIr`).
 *
 * The table-based patterns (from-to, comparison-columns, options from a table, and the roadmap,
 * issue-tree and team-org built from a table) still read the outline's table, and only its rows.
 *
 * Pure module.
 */
import type { Result } from '../../core/result';
import { ok, err } from '../../core/result';
import type { StoryboardSlide } from './consultantStoryboard';
import type { Block } from './slideIr';
import type { SlideItem } from './designerItems';
import type { MenuEntry, MenuSlot } from './designerMenu';
import type { VisualCapability } from './visualCapabilities';
import { budgetFor, processTitleMax, statLabelMax } from './slotBudgets';
import { tileChanges } from './kpiChange';
import { itemDisplayText } from './outlineItems';
import { plannedTimeline } from './designerExhibits';
import { normaliseTreeBlock } from './treeBlocks';
import { treeFits } from './treeSvg';

/** A typed tree: at most three levels (the outline's own nesting cap) and twelve nodes. */
export const TYPED_TREE_MAX_NODES = 12;

const FALLBACK_CAP = 40;
const cap = (id: string, slot: string): number => budgetFor(id, slot) ?? FALLBACK_CAP;

const lineItems = (items: readonly SlideItem[]): SlideItem[] => items.filter((i) => i.role !== undefined);
/** The outline's own table rows (no line is ever a table row). */
export const visualRows = (items: readonly SlideItem[]): SlideItem[] => items.filter((i) => i.role === undefined && i.kind === 'row');
const flat = (xs: readonly SlideItem[]): boolean => xs.every((i) => (i.depth ?? 0) === 0);

/** The leading point that introduces lines of another kind (it stays the supporting line), and the rest. */
export function bodyOf(items: readonly SlideItem[]): { lead?: SlideItem; rest: SlideItem[] } {
    const lines = lineItems(items);
    const first = lines[0];
    const isLead = !!first && first.role === 'point' && (first.depth ?? 0) === 0 && lines.length > 1
        && lines[1].parentId !== first.itemId && lines.slice(1).some((i) => i.role !== 'point');
    return isLead ? { lead: first, rest: lines.slice(1) } : { rest: lines };
}

/** The rest of the body when it is all one kind of flat line, within [min, max]; else null. */
/**
 * The slide's run of consecutive top-level lines of one kind (none with children), when it holds
 * `min`..`max` lines. The pattern takes only that run; every other line keeps its place around it
 * (designerPass recomposes the slide), so a supporting point or a risk never blocks a process.
 */
function run(items: readonly SlideItem[], role: SlideItem['role'] | readonly SlideItem['role'][], min: number, max: number, keepsStatus = false): SlideItem[] | null {
    const roles: readonly SlideItem['role'][] = Array.isArray(role) ? role : [role as SlideItem['role']];
    const lines = lineItems(items);
    const runs: SlideItem[][] = [];
    let cur: SlideItem[] = [];
    lines.forEach((l, k) => {
        const hasChildren = lines[k + 1]?.parentId === l.itemId;
        const fits = roles.includes(l.role) && (l.depth ?? 0) === 0 && !hasChildren;
        if (fits) { cur.push(l); return; }
        if (cur.length) runs.push(cur);
        cur = [];
    });
    if (cur.length) runs.push(cur);
    // One run of the kind: two separate runs would need reordering the slide's lines, which code never does.
    const real = runs.filter((r) => r.length > 0);
    if (real.length !== 1) return null;
    const only = real[0];
    // A pattern with no place for a status is never given lines that carry one: the status would vanish.
    if (!keepsStatus && only.some((i) => i.status)) return null;
    return only.length >= min && only.length <= max ? only : null;
}

const slot = (name: string, n: number, maxChars: number, from: 'sentence' | 'row'): MenuSlot => ({ name, min: n, max: n, maxChars, from });

interface TypedShape {
    readonly itemKind: 'sentence' | 'row';
    readonly pool: readonly SlideItem[];
    readonly slots: readonly MenuSlot[];
}

/** One tree made of the slide's lines: one top line, every other line under it. */
function treeLines(items: readonly SlideItem[]): SlideItem[] | null {
    const lines = lineItems(items);
    if (lines.length < 3 || lines.length > TYPED_TREE_MAX_NODES) return null;
    // A tree node has no place for a status: such lines stay a list, which shows it.
    if (lines.some((i) => i.status)) return null;
    if (lines.filter((i) => (i.depth ?? 0) === 0).length !== 1 || (lines[0].depth ?? 0) !== 0) return null;
    return lines;
}

function treeBlock(lines: readonly SlideItem[], type: 'issue' | 'org', labelCap: number): Block | null {
    const nodes = lines.map((i, k) => ({ id: `n${k + 1}`, label: itemDisplayText({ kind: i.role ?? 'point', text: i.text, value: i.value, when: i.when, owner: i.owner, detail: i.detail }), itemId: i.itemId }));
    if (nodes.some((n) => n.label.length > labelCap)) return null;
    const idOf = new Map(lines.map((i, k) => [i.itemId, nodes[k].id] as const));
    const edges: { from: string; to: string; kind: 'reports-to' | 'decomposes' }[] = [];
    lines.forEach((i, k) => {
        const parent = i.parentId ? idOf.get(i.parentId) : undefined;
        if (!parent) return;
        edges.push(type === 'org' ? { from: nodes[k].id, to: parent, kind: 'reports-to' } : { from: parent, to: nodes[k].id, kind: 'decomposes' });
    });
    const n = normaliseTreeBlock({ kind: 'tree', type, nodes, edges });
    // Only a tree that draws whole at a readable size is offered (never shrunk, never a list).
    if (!n.tree || n.tree.nodes.length !== lines.length || !treeFits(n.tree)) return null;
    return n.tree as unknown as Block;
}

function roadmapFromLines(items: readonly SlideItem[]): { block: Block; pool: SlideItem[] } | null {
    const ms = run(items, 'milestone', 2, 12, true);
    if (!ms || ms.some((m) => !m.when || m.when.length > cap('roadmap', 'when') || m.text.length > cap('roadmap', 'label'))) return null;
    const block = plannedTimeline(ms.map((m) => ({ label: m.text, when: m.when!, ...(m.status ? { status: m.status } : {}) })));
    return block ? { block, pool: ms } : null;
}

/** The typed shape of a pattern on this slide, or null (the table-based patterns are not typed). */
function shapeFor(id: string, slide: StoryboardSlide, items: readonly SlideItem[]): TypedShape | null {
    const lines = lineItems(items);
    switch (id) {
        case 'key-figure': {
            const figs = lines.filter((i) => i.role === 'figure');
            const others = lines.filter((i) => i.role !== 'figure');
            if (figs.length !== 1 || !flat(lines) || others.length > 3 || others.some((i) => i.role !== 'point')) return null;
            if (!figs[0].value || figs[0].value.length > cap('key-figure', 'value')) return null;
            return { itemKind: 'row', pool: lines, slots: [slot('figure', 1, cap('key-figure', 'label'), 'row')] };
        }
        case 'kpi-row': {
            // One run of figures, like every typed pattern: the points around it keep their places.
            const figs = run(items, 'figure', 3, 5);
            if (!figs || lines.some((i) => i.role !== 'figure' && i.role !== 'point')) return null;
            // Without a stated change for every figure the row cannot be built: a stat grid is then the exhibit.
            if (!tileChanges(figs, [slide.action_title, ...lines.filter((i) => i.role === 'point').map((i) => i.text)])) return null;
            return { itemKind: 'row', pool: figs, slots: [slot('tiles', figs.length, cap('kpi-row', 'label'), 'row')] };
        }
        case 'chevron-process': {
            const steps = run(items, 'step', 3, 6);
            if (!steps || steps.some((s) => s.text.length > cap('chevron-process', 'label') || (s.detail?.length ?? 0) > cap('chevron-process', 'detail'))) return null;
            return { itemKind: 'sentence', pool: steps, slots: [slot('steps', steps.length, cap('chevron-process', 'label'), 'sentence')] };
        }
        case 'next-steps': {
            const acts = run(items, 'action', 2, 7);
            if (!acts || acts.some((a) => a.text.length > cap('next-steps', 'action') || (a.owner?.length ?? 0) > cap('next-steps', 'owner'))) return null;
            return { itemKind: 'sentence', pool: acts, slots: [slot('steps', acts.length, cap('next-steps', 'action'), 'sentence')] };
        }
        case 'risk-matrix': {
            const risks = run(items, 'risk', 2, 8);
            // A mitigation has no place in a matrix: risks with one stay a list rather than lose it.
            if (!risks || risks.some((r) => r.detail || r.text.length > cap('risk-matrix', 'label'))) return null;
            return { itemKind: 'sentence', pool: risks, slots: [slot('risks', risks.length, cap('risk-matrix', 'label'), 'sentence')] };
        }
        case 'options-recommendation': {
            const opts = run(items, 'option', 2, 4);
            if (!opts || opts.some((o) => !o.detail || o.text.length > cap('options-recommendation', 'name') || o.detail.length > cap('options-recommendation', 'point'))) return null;
            return { itemKind: 'sentence', pool: opts, slots: [slot('recommended', 1, cap('options-recommendation', 'name'), 'sentence')] };
        }
        case 'pros-cons': {
            // Lines marked Pro: / Con: are sorted by code: the designer only chooses the pattern.
            const sides = run(items, ['pro', 'con'], 2, 10);
            if (sides && sides.some((i) => i.role === 'pro') && sides.some((i) => i.role === 'con')) {
                const point = cap(id, 'point');
                if (sides.filter((i) => i.role === 'pro').length > 5 || sides.filter((i) => i.role === 'con').length > 5 || sides.some((i) => i.text.length > point)) return null;
                return { itemKind: 'sentence', pool: sides, slots: [] };
            }
        }
        // falls through: unmarked points are sorted by the designer
        case 'before-after': {
            if (lines.length < 2 || lines.length > 10 || !flat(lines) || lines.some((i) => i.role !== 'point')) return null;
            const point = cap(id, 'point');
            return { itemKind: 'sentence', pool: lines, slots: id === 'pros-cons'
                ? [{ name: 'pros', min: 1, max: 5, maxChars: point, from: 'sentence' }, { name: 'cons', min: 1, max: 5, maxChars: point, from: 'sentence' }]
                : [{ name: 'before', min: 1, max: 5, maxChars: point, from: 'sentence' }, { name: 'after', min: 1, max: 5, maxChars: point, from: 'sentence' }] };
        }
        default:
            return null;
    }
}

/** Patterns a typed slide is offered from its lines (the rest read only the outline's table). */
const TYPED_PATTERNS: ReadonlySet<string> = new Set(['key-figure', 'kpi-row', 'chevron-process', 'next-steps', 'risk-matrix', 'options-recommendation', 'pros-cons', 'before-after']);
/** Patterns that read only lines that are plain points, as the untyped path reads sentences. */
const POINT_PATTERNS: ReadonlySet<string> = new Set(['status-cards', 'quote']);

/**
 * The items a pattern sees on a typed slide: its typed pool for a typed pattern, the plain points
 * for a point pattern, the table rows for a table pattern. `null` = the pattern does not apply.
 */
export function itemsForPattern(id: string, slide: StoryboardSlide, items: readonly SlideItem[]): { items: SlideItem[]; typed: TypedShape | null } | null {
    if (TYPED_PATTERNS.has(id)) {
        const shape = shapeFor(id, slide, items);
        return shape ? { items: [...shape.pool], typed: shape } : null;
    }
    if (POINT_PATTERNS.has(id)) {
        const lines = lineItems(items);
        if (!flat(lines) || lines.some((i) => i.role !== 'point')) return null;
        return { items: lines, typed: null };
    }
    return { items: visualRows(items), typed: null };
}

/** The typed menu entry of a pattern with typed lines, or null. */
export function typedPatternEntry(cap_: VisualCapability, slide: StoryboardSlide, items: readonly SlideItem[]): MenuEntry | null {
    if (!cap_.patternId) return null;
    const shape = shapeFor(cap_.patternId, slide, items);
    if (!shape) return null;
    return {
        id: cap_.id, kind: 'pattern', irKind: 'pattern', patternId: cap_.patternId, itemKind: shape.itemKind,
        minItems: shape.pool.length, maxItems: shape.pool.length, maxLabelChars: cap_.capacity.maxLabelChars,
        use: cap_.pickWhen ?? cap_.intendedUse, ...(cap_.neverReadAs ? { never: cap_.neverReadAs } : {}),
        slots: shape.slots, itemIds: shape.pool.map((i) => i.itemId),
    };
}

/** The exhibit (timeline or tree) a typed slide's lines make for this pattern, or null. */
export function typedExhibit(id: 'roadmap' | 'issue-tree' | 'team-org', items: readonly SlideItem[]): { block: Block; pool: SlideItem[] } | null {
    if (id === 'roadmap') return roadmapFromLines(items);
    const lines = treeLines(items);
    if (!lines) return null;
    const block = id === 'issue-tree' ? treeBlock(lines, 'issue', cap('issue-tree', 'node')) : treeBlock(lines, 'org', cap('team-org', 'name') + cap('team-org', 'role') + 3);
    return block ? { block, pool: lines } : null;
}

/** The typed build of a typed pattern whose content is more than the existing builder reads. */
export function buildTypedPattern(id: string, slots: Record<string, unknown>, slide: StoryboardSlide, pool: readonly SlideItem[]): Result<Block> | null {
    const txt = (i: SlideItem, text: string = i.text) => ({ text, itemId: i.itemId, ...(i.evidenceIds.length ? { evidenceIds: [...i.evidenceIds] } : {}) });
    const refsInOrder = (name: string): Result<true> => {
        const raw = slots[name];
        if (raw === undefined) return ok(true);
        if (!Array.isArray(raw)) return err('bad-slot');
        const refs = raw.map((e) => (e && typeof e === 'object' ? (e as { itemRef?: unknown; label?: unknown }) : {}));
        if (refs.some((r) => typeof r.itemRef !== 'string')) return err('bad-slot');
        // A typed item is shown as written: its own words are the label (no shortening, no new wording).
        if (refs.some((r) => r.label !== undefined && typeof r.label === 'string' && !pool.some((p) => p.itemId === r.itemRef && p.text === r.label))) return err('new-wording');
        const order = refs.map((r) => pool.findIndex((p) => p.itemId === r.itemRef));
        if (order.some((k) => k < 0)) return err('foreign-item');
        if (new Set(order).size !== order.length) return err('duplicate-item');
        if (order.some((v, k) => k > 0 && v < order[k - 1])) return err('reordered');
        return ok(true);
    };
    switch (id) {
        case 'chevron-process': {
            const r = refsInOrder('steps');
            if (!r.ok) return r;
            return ok({ kind: 'pattern', pattern: 'chevron-process', steps: pool.map((s) => ({ label: txt(s), ...(s.detail ? { detail: txt(s, s.detail) } : {}) })) } as unknown as Block);
        }
        case 'next-steps': {
            const r = refsInOrder('steps');
            if (!r.ok) return r;
            return ok({ kind: 'pattern', pattern: 'next-steps', steps: pool.map((a) => ({ action: txt(a), ...(a.owner ? { owner: txt(a, a.owner) } : {}) })) } as unknown as Block);
        }
        case 'pros-cons': {
            if (!pool.every((i) => i.role === 'pro' || i.role === 'con')) return null;
            return ok({ kind: 'pattern', pattern: 'pros-cons', pros: pool.filter((i) => i.role === 'pro').map((i) => txt(i)), cons: pool.filter((i) => i.role === 'con').map((i) => txt(i)) } as unknown as Block);
        }
        case 'options-recommendation': {
            const rec = slots.recommended;
            if (!Array.isArray(rec) || rec.length !== 1) return err('missing-recommendation');
            const ref = (rec[0] as { itemRef?: unknown })?.itemRef;
            const k = pool.findIndex((o) => o.itemId === ref);
            if (k < 0) return err('foreign-item');
            return ok({ kind: 'pattern', pattern: 'options-recommendation', options: pool.map((o, j) => ({ name: txt(o), points: [txt(o, o.detail)], ...(j === k ? { recommended: true } : {}) })) } as unknown as Block);
        }
        default:
            return null;
    }
}

/** A typed visual entry (process-flow from steps, stat-grid from figures), or null. */
export function typedVisualEntry(cap_: VisualCapability, items: readonly SlideItem[]): MenuEntry | null {
    let pool: SlideItem[] | null = null;
    let maxChars = cap_.capacity.maxLabelChars;
    if (cap_.irKind === 'process-flow') {
        pool = run(items, 'step', Math.max(2, cap_.capacity.minItems), Math.min(8, cap_.capacity.maxItems));
        maxChars = pool ? processTitleMax(pool.length) : maxChars;
    } else if (cap_.irKind === 'stat-grid') {
        pool = run(items, 'figure', Math.max(2, cap_.capacity.minItems), Math.min(6, cap_.capacity.maxItems));
        maxChars = pool ? statLabelMax(pool.length) : maxChars;
    }
    if (!pool || pool.some((i) => (i.label ?? i.text).length > maxChars)) return null;
    return {
        id: cap_.id, kind: 'visual', irKind: cap_.irKind, itemKind: cap_.irKind === 'stat-grid' ? 'row' : 'sentence',
        minItems: pool.length, maxItems: pool.length, maxLabelChars: maxChars,
        use: cap_.pickWhen ?? cap_.intendedUse, ...(cap_.neverReadAs ? { never: cap_.neverReadAs } : {}),
        itemIds: pool.map((i) => i.itemId),
    };
}

/** The block of an accepted typed visual entry. */
export function buildTypedVisual(entry: MenuEntry, items: readonly SlideItem[]): Block | null {
    const pool = (entry.itemIds ?? []).map((id) => items.find((i) => i.itemId === id)).filter((i): i is SlideItem => !!i);
    if (pool.length !== (entry.itemIds ?? []).length || pool.length === 0) return null;
    if (entry.irKind === 'process-flow') return { kind: 'process-flow', steps: pool.map((s) => ({ title: s.text, ...(s.detail ? { sub: s.detail } : {}) })) };
    if (entry.irKind === 'stat-grid') return { kind: 'stat-grid', cards: pool.map((f) => ({ value: f.value ?? '', label: f.label ?? f.text })) };
    return null;
}
