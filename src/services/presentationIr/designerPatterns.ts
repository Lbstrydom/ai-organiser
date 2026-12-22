/**
 * Pattern answers of the designer pass (slide-designer-framework plan §2.3, §6.1).
 *
 * Code lays out a pattern from the slide's own items, in the outline's order and using
 * every item exactly once; the designer only CHOOSES the pattern and may add, by item
 * reference, what the pattern needs and code can check: a shorter label (its words and
 * numbers come from the item), a status from the closed vocabulary (stated in the item),
 * a KPI change (a number the slide states) and which option is recommended (named in the
 * title). Coverage, multiplicity and order therefore hold by construction; anything the
 * designer writes beyond that is refused, and the slide keeps its outline visual.
 *
 * Pure module.
 */
import type { Result } from '../../core/result';
import { ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import type { StoryboardSlide } from './consultantStoryboard';
import type { Block } from './slideIr';
import type { SlideItem } from './designerItems';
import { numberTokens, tableOf } from './designerItems';
import { buildExhibit, exhibitShape, isExhibitPattern } from './designerExhibits';
import { isTyped } from './designerItems';
import { buildTypedPattern, itemsForPattern, typedExhibit, typedPatternEntry, visualRows } from './designerTyped';
import type { MenuEntry, MenuSlot } from './designerMenu';
import { registerPatternEntryBuilder } from './designerMenu';
import type { VisualCapability } from './visualCapabilities';
import { budgetFor } from './slotBudgets';
import { contentWords } from './slideDefects';
import type { Direction, PatternBlock, PatternId, PatternText, StatusWord } from './patternBlocks';
import { DIRECTIONS, RISK_LEVELS, STATUS_WORDS, groundJudgementBlock, groundQuoteBlock, isPatternId, parsePatternBlock, verbatimQuote } from './patternBlocks';
import type { RiskLevel } from './patternBlocks';
import type { EvidenceSpan } from './consultantStoryboard';
import synonymsJson from './data/status-synonyms.json';

export interface DesignerPatternAnswer {
    readonly slideId: string;
    readonly outcome: 'pattern';
    readonly entryId: string;
    readonly slots: Record<string, unknown>;
}

export interface PatternAcceptance {
    readonly block: Block;
    /** True when the block is built from the slide's sentences, so the paragraph is replaced. */
    readonly consumesSentences: boolean;
    /** On a slide under the content contract: the items the block is built from (the rest stay on the slide). */
    readonly itemIds?: readonly string[];
}

// ── Item views ──────────────────────────────────────────────────────────────

/** Slot budgets of the patterns (§2.3 c); the fallback only guards a registry gap. */
const FALLBACK_CAP = 40;
const cap = (pattern: PatternId, slotName: string): number => budgetFor(pattern, slotName) ?? FALLBACK_CAP;

const sentencesOf = (items: readonly SlideItem[]): SlideItem[] => items.filter((i) => i.kind === 'sentence');
const rowsOf = (items: readonly SlideItem[]): SlideItem[] => items.filter((i) => i.kind === 'row');

/** Outline visuals with no payload: a sentence pattern replaces nothing but the paragraph. */
const PROSE_VISUALS: ReadonlySet<string> = new Set(['bullets', 'stat-grid', 'process-flow', 'none']);

const isNumeric = (s: string): boolean => /^[\s$€£~≈<>+-]*\d[\d,.]*\s*(?:%|[kmbt]n?|bn|x)?\s*$/i.test(s);

const SYNONYMS: Record<StatusWord, readonly string[]> = (() => {
    const raw = (synonymsJson as { synonyms?: Record<string, unknown> }).synonyms ?? {};
    const out = {} as Record<StatusWord, readonly string[]>;
    for (const w of STATUS_WORDS) {
        const list = raw[w];
        out[w] = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase()) : [w.replace('-', ' ')];
    }
    return out;
})();

/** The status is stated in the item: the word itself or a declared synonym, as whole words. */
export function statusStated(status: StatusWord, text: string): boolean {
    const hay = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
    return [status.replace('-', ' '), ...SYNONYMS[status]].some((w) => {
        // A negated or qualified mention ("not on track", "no longer on track") does not state the status (audit B-r1 H6).
        for (let at = hay.indexOf(` ${w} `); at >= 0; at = hay.indexOf(` ${w} `, at + 1)) {
            if (!negatedBefore(hay.slice(0, at + 1))) return true;
        }
        return false;
    });
}

/** Words that negate, reject or set aside what follows them. */
const NEGATORS = new Set(['not', 'no', 'never', 'nor', 'isn', 'aren', 'wasn', 'weren', 'isnt', 'arent', 'without', 'longer', 'reject', 'rejecting', 'rejected', 'avoid', 'avoiding', 'drop', 'dropping', 'against', 'instead', 'rather', 'than', 'over', 'versus', 'vs', 'unlike', 'except']);

const AFTER_NEGATORS = new Set(['not', 'no', 'never', 'isn', 'isnt', 'rejected', 'dropped', 'excluded', 'ruled']);

/** True when one of the next three words after a name negates it. */
function negatedAfter(words: readonly string[]): boolean {
    return words.some((w) => AFTER_NEGATORS.has(w));
}

/** True when one of the last three words before a phrase negates or sets it aside. */
function negatedBefore(prefix: string): boolean {
    const words = prefix.trim().split(/\s+/).filter(Boolean).slice(-3);
    return words.some((w) => NEGATORS.has(w));
}

// ── Menu entries (eligibility by item shape) ────────────────────────────────

const slot = (name: string, min: number, max: number, maxChars: number, from?: 'sentence' | 'row'): MenuSlot => ({ name, min, max, maxChars, ...(from ? { from } : {}) });

interface Shape {
    readonly itemKind: 'sentence' | 'row';
    readonly slots: readonly MenuSlot[];
    /** How many items the pattern takes (for the menu line). */
    readonly count: number;
}

const QUOTED = /["\u201C][^"\u201C\u201D]{3,}["\u201D]/;
const RISKY = /\brisks?\b/i;

/** The shape a pattern takes on this slide, or null when the slide's items do not fit it. */
function shapeFor(id: PatternId, slide: StoryboardSlide, items: readonly SlideItem[]): Shape | null {
    const s = sentencesOf(items);
    const r = rowsOf(items);
    const prose = PROSE_VISUALS.has(slide.visual_data.type);
    const table = tableOf(slide);
    switch (id) {
        case 'key-figure': {
            if (r.length !== 1 || !r[0].value || r[0].value.length > cap('key-figure', 'value') || s.length > 3) return null;
            return { itemKind: 'row', count: 1, slots: [slot('figure', 1, 1, cap('key-figure', 'label'), 'row')] };
        }
        case 'kpi-row': {
            if (r.length < 3 || r.length > 5 || r.some((x) => !x.value || x.value.length > cap('kpi-row', 'value'))) return null;
            // A change must be a number the slide states beyond the tiles' own values.
            const own = new Set(r.flatMap((x) => numberTokens(x.value ?? '')));
            const others = [...numberTokens(slide.action_title), ...s.flatMap((x) => numberTokens(x.text))].filter((n) => !own.has(n));
            if (others.length === 0) return null;
            return { itemKind: 'row', count: r.length, slots: [slot('tiles', r.length, r.length, cap('kpi-row', 'label'), 'row')] };
        }
        case 'chevron-process':
            if (!prose || s.length < 3 || s.length > 6) return null;
            return { itemKind: 'sentence', count: s.length, slots: [slot('steps', s.length, s.length, cap('chevron-process', 'label'), 'sentence')] };
        case 'from-to':
            if (!table || table.columns.length !== 2 || table.rows.length < 2 || table.rows.length > 5) return null;
            if (table.rows.some((row) => row.some((c) => c.length > cap('from-to', 'side')))) return null;
            return { itemKind: 'row', count: table.rows.length, slots: [] };
        case 'status-cards': {
            if (!prose || s.length < 2 || s.length > 6) return null;
            if (s.filter((x) => STATUS_WORDS.some((w) => statusStated(w, x.text))).length < 2) return null;
            return { itemKind: 'sentence', count: s.length, slots: [slot('cards', s.length, s.length, cap('status-cards', 'title'), 'sentence')] };
        }
        case 'comparison-columns': {
            if (!table || table.columns.length < 3 || table.columns.length > 5 || table.rows.length < 2 || table.rows.length > 6) return null;
            const cells = table.rows.flatMap((row) => row.slice(1));
            if (cells.some((c) => c.length > cap('comparison-columns', 'cell'))) return null;
            // Qualitative: numeric comparisons belong in a table or a bar chart.
            if (cells.filter(isNumeric).length * 2 > cells.length) return null;
            return { itemKind: 'row', count: table.rows.length, slots: [] };
        }
        case 'options-recommendation': {
            if (!table || table.rows.length < 2 || table.rows.length > 4 || table.columns.length < 2 || table.columns.length > 4) return null;
            if (table.rows.some((row) => row[0].length > cap('options-recommendation', 'name') || row.slice(1).some((c) => c.length > cap('options-recommendation', 'point')))) return null;
            if (recommendedOption(table.rows.map((row) => row[0]), slide.action_title) === null) return null;
            return { itemKind: 'row', count: table.rows.length, slots: [slot('recommended', 1, 1, cap('options-recommendation', 'name'), 'row')] };
        }
        case 'pros-cons':
            if (!prose || s.length < 2 || s.length > 10) return null;
            return { itemKind: 'sentence', count: s.length, slots: [slot('pros', 1, 5, cap('pros-cons', 'point'), 'sentence'), slot('cons', 1, 5, cap('pros-cons', 'point'), 'sentence')] };
        case 'next-steps':
            if (!prose || slide.role !== 'recommendation' || s.length < 2 || s.length > 7) return null;
            return { itemKind: 'sentence', count: s.length, slots: [slot('steps', s.length, s.length, cap('next-steps', 'action'), 'sentence')] };
        case 'before-after':
            if (!prose || s.length < 2 || s.length > 10) return null;
            return { itemKind: 'sentence', count: s.length, slots: [slot('before', 1, 5, cap('before-after', 'point'), 'sentence'), slot('after', 1, 5, cap('before-after', 'point'), 'sentence')] };
        case 'agenda':
            // Built by code from the deck's sections (§6.1 row 12): the slide's own items never form one.
            return null;
        case 'quote': {
            // A person's words: one or two sentences, at least one carrying a quotation. The pattern keeps only quoted words.
            if (!prose || s.length < 1 || s.length > 2 || !s.some((x) => QUOTED.test(x.text))) return null;
            if (s.some((x) => x.text.length > cap('quote', 'text'))) return null;
            return { itemKind: 'sentence', count: s.length, slots: [slot('quotes', s.length, s.length, cap('quote', 'text'), 'sentence')] };
        }
        case 'risk-matrix': {
            if (!prose || s.length < 2 || s.length > 8) return null;
            // A risk assessment: the title or a sentence says so.
            if (![slide.action_title, ...s.map((x) => x.text)].some((x) => RISKY.test(x))) return null;
            return { itemKind: 'sentence', count: s.length, slots: [slot('risks', s.length, s.length, cap('risk-matrix', 'label'), 'sentence')] };
        }
    }
}

/** An option is "named in" the title when its content words all appear there. */
function namedIn(name: string, title: string): boolean {
    const want = contentWords(name);
    if (want.size === 0) return false;
    const have = contentWords(title);
    return [...want].every((w) => have.has(w));
}

/**
 * The option the title recommends: the one option named in it whose first mention is not
 * negated or set aside ("reject X", "rather than X", "over X"); null unless exactly one
 * qualifies (audit B-r1 H10).
 */
export function recommendedOption(names: readonly string[], title: string): number | null {
    const hay = ` ${title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
    const hits: number[] = [];
    names.forEach((name, i) => {
        if (!namedIn(name, title)) return;
        const first = [...contentWords(name)][0];
        const words = hay.trim().split(' ');
        const at = words.findIndex((w) => contentWords(w).has(first));
        // Negated before ("not Alpha") or after ("Alpha is not recommended") (audit B-r4 H3).
        if (at >= 0 && !negatedBefore(words.slice(Math.max(0, at - 3), at).join(' ')) && !negatedAfter(words.slice(at + 1, at + 4))) hits.push(i);
    });
    return hits.length === 1 ? hits[0] : null;
}

/** The menu entry for a pattern registry entry, or null when this slide's items do not fit it. */
export function buildPatternEntry(cap: VisualCapability, slide: StoryboardSlide, items: readonly SlideItem[]): MenuEntry | null {
    if (isTyped(items)) return typedEntry(cap, slide, items);
    return untypedEntry(cap, slide, items);
}

/**
 * Content contract: a pattern is offered from the KIND of the slide's lines (designerTyped), a
 * table pattern only from the outline's table rows. The entry names the items it uses.
 */
function typedEntry(cap: VisualCapability, slide: StoryboardSlide, items: readonly SlideItem[]): MenuEntry | null {
    const id = cap.patternId;
    if (!id) return null;
    if (isExhibitPattern(id)) {
        const fromLines = typedExhibit(id, items);
        if (fromLines) {
            return {
                id: cap.id, kind: 'pattern', irKind: cap.irKind, patternId: id, itemKind: fromLines.pool[0]?.kind ?? 'sentence',
                minItems: fromLines.pool.length, maxItems: fromLines.pool.length, maxLabelChars: cap.capacity.maxLabelChars,
                use: cap.pickWhen ?? cap.intendedUse, ...(cap.neverReadAs ? { never: cap.neverReadAs } : {}), slots: [],
                itemIds: fromLines.pool.map((i) => i.itemId),
            };
        }
        const rows = visualRows(items);
        const entry = untypedEntry(cap, slide, rows);
        return entry ? { ...entry, itemIds: rows.map((r) => r.itemId) } : null;
    }
    const typed = typedPatternEntry(cap, slide, items);
    if (typed) return typed;
    const view = itemsForPattern(id, slide, items);
    if (!view || view.typed) return null;
    const entry = untypedEntry(cap, slide, view.items);
    return entry && view.items.length ? { ...entry, itemIds: view.items.map((i) => i.itemId) } : null;
}

function untypedEntry(cap: VisualCapability, slide: StoryboardSlide, items: readonly SlideItem[]): MenuEntry | null {
    if (cap.patternId && isExhibitPattern(cap.patternId)) {
        // Wave-2 shapes of the timeline and tree blocks (PR 7): built whole from the outline's table.
        const ex = exhibitShape(cap.patternId, slide, items);
        if (!ex) return null;
        return {
            id: cap.id, kind: 'pattern', irKind: cap.irKind, patternId: cap.patternId, itemKind: ex.itemKind,
            minItems: ex.count, maxItems: ex.count, maxLabelChars: cap.capacity.maxLabelChars,
            use: cap.pickWhen ?? cap.intendedUse, ...(cap.neverReadAs ? { never: cap.neverReadAs } : {}), slots: ex.slots,
        };
    }
    if (!cap.patternId || !isPatternId(cap.patternId)) return null;
    const shape = shapeFor(cap.patternId, slide, items);
    if (!shape) return null;
    return {
        id: cap.id,
        kind: 'pattern',
        irKind: 'pattern',
        patternId: cap.patternId,
        itemKind: shape.itemKind,
        minItems: shape.count,
        maxItems: shape.count,
        maxLabelChars: cap.capacity.maxLabelChars,
        use: cap.pickWhen ?? cap.intendedUse,
        ...(cap.neverReadAs ? { never: cap.neverReadAs } : {}),
        slots: shape.slots,
    };
}

const UP_WORDS = /\b(?:up|rose|rise|rising|grew|grow|growing|growth|increase[sd]?|increasing|gain(?:ed|s)?|higher|improved?)\b/i;
const DOWN_WORDS = /\b(?:down|fell|fall|falling|drop(?:ped|s)?|declined?|declining|decrease[sd]?|decreasing|lower|shrank|cut|loss)\b/i;

/**
 * Where the slide states a change of `num` for the item `label`: in a text naming the label (its
 * content words) and holding the number. Returns the direction the wording gives ('up' / 'down'),
 * 'any' when it gives none (or the sign decides it), or null when no such statement exists.
 */
/** "A grew 5% and B grew 2%" is two claims; "revenue and margin grew 5%" is one: a part with no number joins the next. */
function splitOnAnd(clause: string): string[] {
    const out: string[] = [];
    let carry = '';
    for (const part of clause.split(/\band\b/i)) {
        const joined = carry ? `${carry} and ${part}` : part;
        if (numberTokens(part).length > 0) { out.push(joined); carry = ''; } else carry = joined;
    }
    if (carry) { if (out.length > 0) out[out.length - 1] = `${out[out.length - 1]} and ${carry}`; else out.push(carry); }
    return out;
}

const CLAUSE_NEGATORS = new Set(['not', 'no', 'never', "didn't", 'didnt', "wasn't", 'wasnt', "hasn't", 'hasnt', "haven't", 'failed', 'without']);

function changeStatement(label: string, num: string, texts: readonly string[]): Direction | 'any' | null {
    const want = contentWords(label);
    // One claim at a time: "North grew 5%, while South grew 2%" lends South nothing (audit B-r3 H1).
    const clauses = texts.flatMap((t) => t.split(/[,;:]|\b(?:while|whereas|but|although|though)\b/i).flatMap(splitOnAnd)).map((c) => c.trim()).filter(Boolean);
    for (const text of clauses) {
        if (!numberTokens(text).map((n) => n.replace(/^-/, '')).includes(num)) continue;
        const have = contentWords(text);
        // Every word of the tile's label, so "South revenue" never borrows "North revenue grew 5%" (audit B-r2 H1).
        if (want.size > 0 && ![...want].every((w) => have.has(w))) continue;
        // "did not grow 5%" states no change (audit B-r5 H1).
        if (text.toLowerCase().split(/[^\p{L}']+/u).some((w) => CLAUSE_NEGATORS.has(w))) continue;
        const up = UP_WORDS.test(text);
        const down = DOWN_WORDS.test(text);
        if (up && !down) return 'up';
        if (down && !up) return 'down';
        if (up && down) return 'any';
        // No change wording: only a signed figure states a change; "a 5% share" does not (final review B).
        const lower = text.toLowerCase();
        if (lower.includes(`+${num}`)) return 'up';
        if (lower.includes(`-${num}`) || lower.includes(`\u2212${num}`)) return 'down';
        continue;
    }
    return null;
}

// ── Answer acceptance ───────────────────────────────────────────────────────

interface SlotEntry {
    readonly itemRef: string;
    readonly label?: string;
    readonly status?: string;
    readonly delta?: string;
    readonly direction?: string;
    readonly attribution?: string;
    readonly likelihood?: string;
    readonly impact?: string;
}

function readSlot(slots: Record<string, unknown>, name: string): SlotEntry[] | null {
    const raw = slots[name];
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) return null;
    const out: SlotEntry[] = [];
    for (const e of raw) {
        if (!e || typeof e !== 'object') return null;
        const o = e as Record<string, unknown>;
        if (typeof o.itemRef !== 'string') return null;
        const str = (k: string): string | undefined => (typeof o[k] === 'string' && (o[k]).trim() ? (o[k]).trim() : undefined);
        out.push({ itemRef: o.itemRef, label: str('label'), status: str('status'), delta: str('delta'), direction: str('direction'), attribution: str('attribution'), likelihood: str('likelihood'), impact: str('impact') });
    }
    return out;
}

/**
 * A label may only shorten its item (§2.3 b): its content words are among the item's and
 * every number in it is one of the item's. Returns the refusal reason or null.
 */
function labelRefusal(label: string, item: SlideItem, maxChars: number): string | null {
    if (label.length > maxChars) return 'over-budget';
    const itemNums = new Set(numberTokens(item.text));
    if (numberTokens(label).some((n) => !itemNums.has(n))) return 'invented-number';
    const have = contentWords(item.text);
    if ([...contentWords(label)].some((w) => !have.has(w))) return 'new-wording';
    return null;
}

const txt = (item: SlideItem, text: string = item.text): PatternText => ({
    text,
    itemId: item.itemId,
    ...(item.evidenceIds.length > 0 ? { evidenceIds: [...item.evidenceIds] } : {}),
});

/**
 * One entry per item of `pool`, in order, each referenced exactly once. Returns the entries
 * aligned with the pool, or the refusal reason.
 */
function alignToPool(entries: readonly SlotEntry[], pool: readonly SlideItem[]): (SlotEntry | undefined)[] | string {
    const byRef = new Map<string, SlotEntry>();
    for (const e of entries) {
        if (!pool.some((i) => i.itemId === e.itemRef)) return 'foreign-item';
        if (byRef.has(e.itemRef)) return 'duplicate-item';
        byRef.set(e.itemRef, e);
    }
    const order = entries.map((e) => pool.findIndex((i) => i.itemId === e.itemRef));
    if (order.some((v, k) => k > 0 && v < order[k - 1])) return 'reordered';
    return pool.map((i) => byRef.get(i.itemId));
}

/**
 * A display text for an item: its own text when it fits `max`, else the designer's label
 * (checked). `detailMax` > 0 keeps the full text as a detail line when a label shortened it.
 */
function labelled(item: SlideItem, e: SlotEntry | undefined, max: number): Result<{ label: PatternText; shortened: boolean }> {
    if (e?.label !== undefined && e.label !== item.text) {
        const why = labelRefusal(e.label, item, max);
        if (why) return err(why);
        return ok({ label: txt(item, e.label), shortened: true });
    }
    if (item.text.length > max) return err('over-budget');
    return ok({ label: txt(item), shortened: false });
}

function finish(block: PatternBlock, consumesSentences: boolean): Result<PatternAcceptance> {
    // The strict pattern shape is the last word: anything outside it is refused, never trimmed.
    const parsed = parsePatternBlock(block);
    return parsed ? ok({ block: parsed as unknown as Block, consumesSentences }) : err('pattern-shape');
}

const isRiskLevel = (v: string | undefined): v is RiskLevel => v !== undefined && (RISK_LEVELS as readonly string[]).includes(v);

/**
 * Two ordered lists of the slide's sentences (pros and cons, before and after): every sentence
 * is used once, each list keeps the outline's order, and a text over the point budget is refused.
 */
function twoSides(first: SlotEntry[] | string, second: SlotEntry[] | string, s: readonly SlideItem[], max: number): Result<[PatternText[], PatternText[]]> {
    if (typeof first === 'string') return err(first);
    if (typeof second === 'string') return err(second);
    const refs = [...first, ...second].map((e) => e.itemRef);
    if (refs.some((ref) => !s.some((i) => i.itemId === ref))) return err('foreign-item');
    if (new Set(refs).size !== refs.length) return err('duplicate-item');
    if (refs.length !== s.length) return err('missing-item');
    const side = (entries: readonly SlotEntry[]): Result<PatternText[]> => {
        const order = entries.map((e) => s.findIndex((i) => i.itemId === e.itemRef));
        if (order.some((v, j) => j > 0 && v < order[j - 1])) return err('reordered');
        const out: PatternText[] = [];
        for (const e of entries) {
            const item = s.find((i) => i.itemId === e.itemRef)!;
            const lab = labelled(item, e, max);
            if (!lab.ok) return lab;
            out.push(lab.value.shortened ? txt(item) : lab.value.label);
        }
        return ok(out);
    };
    const a = side(first);
    if (!a.ok) return a;
    const b = side(second);
    if (!b.ok) return b;
    return ok([a.value, b.value]);
}

/**
 * The agenda of a deck, built by code from its sections (§6.1 row 12; the model never writes it).
 * Null when there are fewer than three sections, more than eight, or one is empty or over the title budget.
 */
export function buildAgendaBlock(sectionLabels: readonly string[], currentIndex?: number): PatternBlock | null {
    const titles = sectionLabels.map((x) => x.trim());
    if (titles.length < 3 || titles.length > 8 || titles.some((x) => x.length === 0 || x.length > cap('agenda', 'title'))) return null;
    return parsePatternBlock({
        kind: 'pattern', pattern: 'agenda',
        sections: titles.map((title, i) => ({ title: { text: title }, ...(i === currentIndex ? { current: true } : {}) })),
    });
}

/**
 * Checks an accepted pattern against the deck's evidence catalog, as the translator does for the 2x2
 * and Harvey: a `quote` stays a quote only where its words are an exact substring of a span it cites
 * (else a plain paragraph); a `risk-matrix` follows `judgementVisuals` (every placement cites a span
 * that resolves, else the table of the risks). Any other block passes through unchanged.
 */
export function groundDesignedPattern(block: Block, catalog: readonly EvidenceSpan[], mode: 'always' | 'grounded-only' | 'off' = 'always'): Block[] {
    const parsed = parsePatternBlock(block);
    if (!parsed) return [block];
    const spans = new Map(catalog.map((c) => [c.id, c.text] as const));
    if (parsed.pattern === 'quote') {
        return groundQuoteBlock(parsed, (q) => (q.text.evidenceIds ?? []).flatMap((id) => (spans.has(id) ? [spans.get(id)!] : []))) as unknown as Block[];
    }
    return [groundJudgementBlock(parsed, new Set(spans.keys()), mode) as unknown as Block];
}

export function acceptPatternAnswer(
    answer: DesignerPatternAnswer,
    entry: MenuEntry,
    items: readonly SlideItem[],
    numbers: ReadonlySet<string>,
    slide?: StoryboardSlide,
): Result<PatternAcceptance> {
    try {
        if (slide && entry.itemIds) return acceptTyped(answer, entry, items, numbers, slide);
        if (slide && entry.patternId && isExhibitPattern(entry.patternId)) return buildExhibit(entry.patternId, answer.slots ?? {}, slide, items);
        if (!slide || !entry.patternId || !isPatternId(entry.patternId)) return err('pattern-unknown');
        const slots = answer.slots ?? {};
        const known = new Set((entry.slots ?? []).map((s) => s.name));
        if (Object.keys(slots).some((k) => !known.has(k))) return err('unknown-slot');
        return build(entry.patternId, slots, slide, items, numbers);
    } catch (e) {
        // An unexpected throw is a defect, not a refusal: it is logged with its context, then refused.
        logger.error('Presentation', `designer pattern ${entry.patternId ?? entry.id} on slide ${slide?.id ?? '?'} threw: ${e instanceof Error ? e.message : String(e)}`);
        return err('pattern-error');
    }
}

/**
 * A pattern answer on a slide under the content contract: built only from the entry's own items
 * (`entry.itemIds`), which the acceptance names so the slide keeps every other line.
 */
function acceptTyped(answer: DesignerPatternAnswer, entry: MenuEntry, items: readonly SlideItem[], numbers: ReadonlySet<string>, slide: StoryboardSlide): Result<PatternAcceptance> {
    const ids = entry.itemIds ?? [];
    const pool = ids.map((id) => items.find((i) => i.itemId === id)).filter((i): i is SlideItem => !!i);
    if (pool.length !== ids.length || !entry.patternId) return err('pattern-shape');
    const slots = answer.slots ?? {};
    const tag = (r: Result<PatternAcceptance>): Result<PatternAcceptance> => (r.ok ? ok({ ...r.value, itemIds: ids }) : r);
    if (isExhibitPattern(entry.patternId)) {
        if (Object.keys(slots).length > 0) return err('unknown-slot');
        const fromLines = typedExhibit(entry.patternId, items);
        if (fromLines && fromLines.pool.map((i) => i.itemId).join() === ids.join()) return tag(ok({ block: fromLines.block, consumesSentences: false }));
        return tag(buildExhibit(entry.patternId, {}, slide, pool));
    }
    if (!isPatternId(entry.patternId)) return err('pattern-unknown');
    const known = new Set((entry.slots ?? []).map((s) => s.name));
    if (Object.keys(slots).some((k) => !known.has(k))) return err('unknown-slot');
    const typed = buildTypedPattern(entry.patternId, slots, slide, pool);
    if (typed) {
        if (!typed.ok) return typed;
        return tag(finish(typed.value as unknown as PatternBlock, true));
    }
    // A KPI change may be read from the slide's plain points; the tiles are only the entry's own run of figures.
    const buildItems = entry.patternId === 'kpi-row' ? items.filter((i) => pool.includes(i) || i.role === 'point') : pool;
    return tag(build(entry.patternId, slots, slide, buildItems, numbers));
}

function build(id: PatternId, slots: Record<string, unknown>, slide: StoryboardSlide, items: readonly SlideItem[], numbers: ReadonlySet<string>): Result<PatternAcceptance> {
    const s = sentencesOf(items);
    const r = rowsOf(items);
    const read = (name: string): SlotEntry[] | string => readSlot(slots, name) ?? 'bad-slot';
    switch (id) {
        case 'key-figure': {
            const fig = read('figure');
            if (typeof fig === 'string') return err(fig);
            const aligned = alignToPool(fig, r);
            if (typeof aligned === 'string') return err(aligned);
            const row = r[0];
            const lab = labelled({ ...row, text: row.label ?? row.text }, aligned[0], cap('key-figure', 'label'));
            if (!lab.ok) return lab;
            return finish({ kind: 'pattern', pattern: 'key-figure', figure: { value: txt(row, row.value ?? row.text), label: lab.value.label }, lines: s.map((x) => txt(x)) }, s.length > 0);
        }
        case 'kpi-row': {
            const tiles = read('tiles');
            if (typeof tiles === 'string') return err(tiles);
            const aligned = alignToPool(tiles, r);
            if (typeof aligned === 'string') return err(aligned);
            const out: PatternOf<'kpi-row'>['tiles'] = [];
            for (let k = 0; k < r.length; k++) {
                const row = r[k];
                const e = aligned[k];
                // No change for every tile -> a stat grid is the honest exhibit (§6.1).
                if (!e?.delta) return err('missing-delta');
                // The sign is the delta's own notation ("-5%" for "fell 5%"): compare magnitudes.
                const nums = numberTokens(e.delta).map((n) => n.replace(/^-/, ''));
                if (nums.length !== 1 || !numbers.has(nums[0]) || e.delta.length > cap('kpi-row', 'delta')) return err('invented-number');
                if (!e.direction || !(DIRECTIONS as readonly string[]).includes(e.direction)) return err('bad-direction');
                // The change must be stated FOR this tile: a sentence (or the title) naming the tile's label
                // holds the number, and its wording does not point the other way (audit B-r1 H2).
                const stated = changeStatement(row.label ?? row.text, nums[0], [slide.action_title, ...s.map((x) => x.text)]);
                if (!stated) return err('unstated-change');
                if (stated !== 'any' && stated !== e.direction) return err('bad-direction');
                const sign = e.delta.trim()[0];
                if ((sign === '-' && e.direction === 'up') || (sign === '+' && e.direction === 'down')) return err('bad-direction');
                const lab = labelled({ ...row, text: row.label ?? row.text }, e, cap('kpi-row', 'label'));
                if (!lab.ok) return lab;
                out.push({ value: txt(row, row.value ?? row.text), label: lab.value.label, delta: { text: e.delta }, direction: e.direction as Direction });
            }
            return finish({ kind: 'pattern', pattern: 'kpi-row', tiles: out }, false);
        }
        case 'chevron-process': {
            const steps = read('steps');
            if (typeof steps === 'string') return err(steps);
            const aligned = alignToPool(steps, s);
            if (typeof aligned === 'string') return err(aligned);
            const out: PatternOf<'chevron-process'>['steps'] = [];
            for (let k = 0; k < s.length; k++) {
                const lab = labelled(s[k], aligned[k], cap('chevron-process', 'label'));
                if (!lab.ok) return lab;
                if (lab.value.shortened && s[k].text.length > cap('chevron-process', 'detail')) return err('over-budget');
                out.push({ label: lab.value.label, ...(lab.value.shortened ? { detail: txt(s[k]) } : {}) });
            }
            return finish({ kind: 'pattern', pattern: 'chevron-process', steps: out }, true);
        }
        case 'from-to': {
            const table = tableOf(slide);
            if (!table) return err('pattern-shape');
            return finish({
                kind: 'pattern', pattern: 'from-to',
                header: { from: { text: table.columns[0] }, to: { text: table.columns[1] } },
                rows: table.rows.map((row, k) => ({ from: txt(r[k], row[0]), to: txt(r[k], row[1]) })),
            }, false);
        }
        case 'status-cards': {
            const cards = read('cards');
            if (typeof cards === 'string') return err(cards);
            const aligned = alignToPool(cards, s);
            if (typeof aligned === 'string') return err(aligned);
            const out: PatternOf<'status-cards'>['cards'] = [];
            for (let k = 0; k < s.length; k++) {
                const e = aligned[k];
                const lab = labelled(s[k], e, cap('status-cards', 'title'));
                if (!lab.ok) return lab;
                let status: StatusWord | undefined;
                if (e?.status !== undefined) {
                    if (!(STATUS_WORDS as readonly string[]).includes(e.status) || !statusStated(e.status as StatusWord, s[k].text)) return err('invented-status');
                    status = e.status as StatusWord;
                }
                if (lab.value.shortened && s[k].text.length > cap('status-cards', 'note')) return err('over-budget');
                out.push({ title: lab.value.label, ...(status ? { status } : {}), ...(lab.value.shortened ? { note: txt(s[k]) } : {}) });
            }
            return finish({ kind: 'pattern', pattern: 'status-cards', cards: out }, true);
        }
        case 'comparison-columns': {
            const table = tableOf(slide);
            if (!table) return err('pattern-shape');
            return finish({
                kind: 'pattern', pattern: 'comparison-columns',
                options: table.columns.slice(1).map((c) => ({ text: c })),
                attributes: table.rows.map((row, k) => ({ label: txt(r[k], row[0]), cells: row.slice(1).map((c) => txt(r[k], c)) })),
            }, false);
        }
        case 'options-recommendation': {
            const table = tableOf(slide);
            if (!table) return err('pattern-shape');
            const rec = read('recommended');
            if (typeof rec === 'string') return err(rec);
            if (rec.length !== 1) return err('missing-recommendation');
            const k = r.findIndex((x) => x.itemId === rec[0].itemRef);
            if (k < 0) return err('foreign-item');
            // The recommended option must be the slide's own recommendation (§6.1 row 7).
            if (recommendedOption(table.rows.map((row) => row[0]), slide.action_title) !== k) return err('not-the-recommendation');
            return finish({
                kind: 'pattern', pattern: 'options-recommendation',
                options: table.rows.map((row, j) => ({ name: txt(r[j], row[0]), points: row.slice(1).filter((c) => c.trim() && c.trim() !== '—').map((c) => txt(r[j], c)), ...(j === k ? { recommended: true } : {}) })),
            }, false);
        }
        case 'pros-cons': {
            const sides = twoSides(read('pros'), read('cons'), s, cap('pros-cons', 'point'));
            if (!sides.ok) return sides;
            return finish({ kind: 'pattern', pattern: 'pros-cons', pros: sides.value[0], cons: sides.value[1] }, true);
        }
        case 'before-after': {
            const sides = twoSides(read('before'), read('after'), s, cap('before-after', 'point'));
            if (!sides.ok) return sides;
            return finish({ kind: 'pattern', pattern: 'before-after', before: sides.value[0], after: sides.value[1] }, true);
        }
        case 'next-steps': {
            const steps = read('steps');
            if (typeof steps === 'string') return err(steps);
            const aligned = alignToPool(steps, s);
            if (typeof aligned === 'string') return err(aligned);
            const out: PatternOf<'next-steps'>['steps'] = [];
            for (let k = 0; k < s.length; k++) {
                // An action is shown as written: a shorter label could drop a condition ("after legal approval")
                // and the paragraph it replaces is gone (audit B-r1 H13).
                if (aligned[k]?.label !== undefined && aligned[k]!.label !== s[k].text) return err('new-wording');
                if (s[k].text.length > cap('next-steps', 'action')) return err('over-budget');
                out.push({ action: txt(s[k]) });
            }
            return finish({ kind: 'pattern', pattern: 'next-steps', steps: out }, true);
        }
        case 'agenda': return err('built-by-code');
        case 'quote': {
            const entries = read('quotes');
            if (typeof entries === 'string') return err(entries);
            const aligned = alignToPool(entries, s);
            if (typeof aligned === 'string') return err(aligned);
            const out: PatternOf<'quote'>['quotes'] = [];
            for (let k = 0; k < s.length; k++) {
                const e = aligned[k];
                if (!e) return err('missing-item');
                // The quoted words are an exact substring of the item (trimmed whitespace only); an altered quote is never shown as one.
                const exact = verbatimQuote(e.label ?? s[k].text, [s[k].text]);
                if (exact === null) return err('not-verbatim');
                if (exact.length > cap('quote', 'text')) return err('over-budget');
                // An attribution is the item's own words too.
                if (e.attribution !== undefined && (e.attribution.length > cap('quote', 'attribution') || !s[k].text.includes(e.attribution))) return err('new-wording');
                out.push({ text: txt(s[k], exact), ...(e.attribution ? { attribution: txt(s[k], e.attribution) } : {}) });
            }
            return finish({ kind: 'pattern', pattern: 'quote', quotes: out }, true);
        }
        case 'risk-matrix': {
            const entries = read('risks');
            if (typeof entries === 'string') return err(entries);
            const aligned = alignToPool(entries, s);
            if (typeof aligned === 'string') return err(aligned);
            const out: PatternOf<'risk-matrix'>['risks'] = [];
            for (let k = 0; k < s.length; k++) {
                const e = aligned[k];
                if (!e) return err('missing-item');
                if (!isRiskLevel(e.likelihood) || !isRiskLevel(e.impact)) return err('bad-level');
                const lab = labelled(s[k], e, cap('risk-matrix', 'label'));
                if (!lab.ok) return lab;
                out.push({ label: lab.value.label, likelihood: e.likelihood, impact: e.impact });
            }
            return finish({ kind: 'pattern', pattern: 'risk-matrix', risks: out }, true);
        }
    }
}

type PatternOf<P extends PatternId> = Extract<PatternBlock, { pattern: P }>;

// The menu builder learns pattern entries from this module (designerMenu cannot import it: cycle).
registerPatternEntryBuilder(buildPatternEntry);
