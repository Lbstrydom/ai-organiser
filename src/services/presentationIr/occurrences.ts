/**
 * Number occurrences in a deck IR and their validation against the binding table
 * (plan §4.1, delta r1 H1). An occurrence is one displayed number (a structured field's value
 * or a token the number parser finds in text). A mismatch is reported ON the occurrence and
 * never marks a binding invalid elsewhere. Findings start `shadow` (§4.5).
 *
 * Pure module: no Obsidian imports.
 */
import type { SlideDeckIr } from './slideIr';
import type { NumericBinding } from './evidenceGrounding';
import { NUMERIC_RE, normaliseUnit, parseNumberToken, periodShown } from './evidenceGrounding';
import { boundDetail, type Finding } from './findings';
import { decimalsOf, valueMatches } from './numberFormat';
import { barFigures } from './barFigures';

export interface Occurrence {
    readonly slideId: string;
    /** JSON-ish path of the field or token, e.g. `slides.1.blocks.0.cards.2.value#0`. */
    readonly path: string;
    /** The number as rendered (token text, or `String(value)` for a chart value). */
    readonly displayed: string;
    readonly value: number | null;
    /** Normalised unit carried by the displayed token itself. */
    readonly unit?: string;
    /** A single structured field's binding. */
    readonly bindingId?: string;
    /** Block-level ids for numbers inside prose/bullets. */
    readonly bindingIds?: readonly string[];
    /** The field every token of one source shares; ids are checked per group. */
    readonly group: string;
    /** Label, axis, caption, header and unit text the renderer prints next to the number. */
    readonly context?: string;
    /** All text of the slide, where a period may be shown. */
    readonly slideText?: string;
    readonly span?: { readonly start: number; readonly end: number };
}

interface LooseBlock {
    kind?: string; text?: string; items?: string[]; bindingIds?: string[];
    cards?: Array<{ value: string; label: string; bindingId?: string }>;
    bars?: Array<{ label: string; pct: number; value?: number; bindingId?: string }>;
    base: { label: string; value: number; bindingId?: string };
    deltas?: Array<{ label: string; value: number; bindingId?: string }>;
    series?: Array<{ label: string; points: Array<{ x: string; y: number; bindingId?: string }> }>;
    unit?: string; caption?: string; axisLabel?: string; headers?: string[]; rows?: string[][];
    cellBindings?: Record<string, string>; left?: unknown[]; right?: unknown[];
}

const SKIP_KEYS = new Set(['kind', 'id', 'dataUri', 'svg', 'html', 'image', 'color', 'icon', 'style', 'variant', 'bindingId', 'bindingIds', 'cellBindings', 'level', 'ordered', 'emphasis']);
const MAX_SLIDE_TEXT = 6_000;

function strings(value: unknown, out: string[]): void {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
    else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) if (!SKIP_KEYS.has(k)) strings(v, out);
    }
}

function tokens(text: string): Array<{ displayed: string; value: number; unit: string; start: number; end: number }> {
    const out: Array<{ displayed: string; value: number; unit: string; start: number; end: number }> = [];
    for (const m of text.matchAll(new RegExp(NUMERIC_RE.source, 'gi'))) {
        if (!/\d/.test(m[0])) continue;
        const p = parseNumberToken(m[0]);
        if (!p) continue;
        const lead = m[0].length - m[0].trimStart().length;
        const start = (m.index ?? 0) + lead;
        out.push({ displayed: m[0].trim(), value: p.value, unit: p.unit, start, end: (m.index ?? 0) + m[0].trimEnd().length });
    }
    return out;
}

/** All occurrences of a deck, in slide and block order. Absent bindings leave `bindingId(s)` unset. */
export function irOccurrences(deck: SlideDeckIr): Occurrence[] {
    const out: Occurrence[] = [];
    for (const [si, slide] of deck.slides.entries()) {
        // Footnotes and sources are on the slide too ("All figures are FY24"); they go first so
        // the length cap never cuts them off.
        const texts: string[] = [...(slide.footnotes ?? []), ...(slide.sources ?? []), slide.title ?? '', slide.subtitle ?? ''];
        strings(slide.blocks, texts);
        const slideText = texts.join(' ').slice(0, MAX_SLIDE_TEXT);
        const base = `slides.${si}`;

        const push = (o: Omit<Occurrence, 'slideId' | 'slideText'>): void => { out.push({ ...o, slideId: slide.id, slideText }); };
        /** Text → one occurrence per number token; a bound text with no token gets one empty occurrence. */
        const fromText = (text: string, path: string, group: string, ids: readonly string[] | undefined, context?: string, single?: string): void => {
            const found = tokens(text);
            const idProps = single ? { bindingId: single } : ids && ids.length > 0 ? { bindingIds: ids } : {};
            found.forEach((t, n) => push({
                path: `${path}#${n}`, displayed: t.displayed, value: t.value, unit: t.unit, group, context,
                span: { start: t.start, end: t.end }, ...idProps,
            }));
            if (found.length === 0 && Object.keys(idProps).length > 0) push({ path: `${path}#0`, displayed: '', value: null, group, context, ...idProps });
        };
        const fromValue = (value: number, path: string, id: string | undefined, context: string, unit?: string, displayed = String(value)): void => {
            push({ path, displayed, value, group: path, context, ...(unit ? { unit } : {}), ...(id ? { bindingId: id } : {}) });
        };

        const walk = (block: unknown, bp: string): void => {
            if (!block || typeof block !== 'object') return;
            const b = block as LooseBlock;
            switch (b.kind) {
                case 'two-column':
                    (b.left ?? []).forEach((c: unknown, i: number) => walk(c, `${bp}.left.${i}`));
                    (b.right ?? []).forEach((c: unknown, i: number) => walk(c, `${bp}.right.${i}`));
                    return;
                case 'heading': case 'subhead': case 'paragraph': case 'caption': case 'callout':
                    if (typeof b.text === 'string') fromText(b.text, `${bp}.text`, `${bp}.text`, b.bindingIds);
                    return;
                case 'bullets':
                    (b.items ?? []).forEach((t: string, i: number) => fromText(t, `${bp}.items.${i}`, `${bp}.items`, b.bindingIds));
                    return;
                case 'stat-grid':
                    (b.cards ?? []).forEach((c, i) =>
                        fromText(c.value, `${bp}.cards.${i}.value`, `${bp}.cards.${i}.value`, undefined, c.label, c.bindingId));
                    return;
                case 'bar-chart': {
                    // The number on the bar is its real figure; a deck without figures shows the relative length.
                    const real = barFigures({ bars: b.bars ?? [], unit: b.unit });
                    const unit = normaliseUnit(b.unit);
                    const printed = real && /^[$€£]?[kmbt]?%?$/.test(unit) ? unit : undefined;
                    (b.bars ?? []).forEach((c, i) =>
                        fromValue(real ? real.values[i] : c.pct, `${bp}.bars.${i}.${real ? 'value' : 'pct'}`, c.bindingId, [c.label, b.unit, b.axisLabel, b.caption].filter(Boolean).join(' '), printed, real?.texts[i]));
                    return;
                }
                case 'waterfall': {
                    const tail = [b.unit, b.caption].filter(Boolean).join(' ');
                    fromValue(b.base.value, `${bp}.base.value`, b.base.bindingId, `${b.base.label} ${tail}`);
                    (b.deltas ?? []).forEach((d, i) =>
                        fromValue(d.value, `${bp}.deltas.${i}.value`, d.bindingId, `${d.label} ${tail}`));
                    return;
                }
                case 'line-chart':
                    (b.series ?? []).forEach((s, i) =>
                        s.points.forEach((p, j) => fromValue(p.y, `${bp}.series.${i}.points.${j}.y`, p.bindingId, [s.label, p.x, b.unit, b.caption].filter(Boolean).join(' '))));
                    return;
                case 'table':
                    (b.rows ?? []).forEach((row, i) => row.forEach((cell, j) => {
                        const ctx = [b.headers?.[j], row[0], b.caption].filter(Boolean).join(' ');
                        fromText(cell, `${bp}.rows.${i}.${j}`, `${bp}.rows.${i}.${j}`, undefined, ctx, b.cellBindings?.[`${i},${j}`]);
                    }));
                    return;
                default: {
                    const s: string[] = [];
                    strings(b, s);
                    s.forEach((t, i) => fromText(t, `${bp}.text${i}`, `${bp}.text${i}`, undefined));
                }
            }
        };
        slide.blocks.forEach((b, bi) => walk(b, `${base}.blocks.${bi}`));
    }
    return out;
}

const UNIT_SHOWN: Array<[RegExp, RegExp]> = [
    [/%/, /%|percent|\bpct\b/i],
    [/\$/, /\$|\busd\b|dollar/i],
    [/€/, /€|\beur\b|euro/i],
    [/£/, /£|\bgbp\b|pound/i],
    [/t/, /(?:^|[^a-z])t(?![a-z])|trillion|\btn\b/i],
    [/b/, /(?:^|[^a-z])b(?![a-z])|billion|\bbn\b/i],
    [/m/, /(?:^|[^a-z])m(?![a-z])|million|\bmn\b/i],
    [/k/, /(?:^|[^a-z])k(?![a-z])|thousand/i],
];

/** Is every component of the bound unit shown by the token itself or by the text around it? */
function unitState(boundUnit: string, tokenUnit: string, context: string): 'shown' | 'dropped' | 'changed' {
    const u = normaliseUnit(boundUnit);
    // A plain bound number shown with a currency or percent sign is a different quantity (audit C r2 H2).
    // ...and so is one with a magnitude ("60k" for 60) (audit C r3 H3).
    if (!u) return normaliseUnit(tokenUnit) ? 'changed' : 'shown';
    const tu = tokenUnit;
    // A unit component written on the token that contradicts the bound one is a changed value,
    // whatever the context says ("$120b" for a "$m" binding).
    const sym = (x: string): string => x.replace(/[^$€£%]/g, '');
    const mag = (x: string): string => x.replace(/[$€£%\s]/g, '').toLowerCase();
    // A component the bound unit lacks counts too ("$60m" for "$", audit C r4 H1).
    if ((sym(tu) && sym(tu) !== sym(u)) || (mag(tu) && mag(tu) !== mag(u))) return 'changed';
    let missing = false;
    for (const [component, shown] of UNIT_SHOWN) {
        if (!component.test(u)) continue;
        if (component.test(tu) || shown.test(context)) continue;
        missing = true;
    }
    if (!missing) return 'shown';
    // A token that carries a different unit symbol is a changed value, not a dropped unit.
    return sym(tu) && sym(tu) !== sym(u) ? 'changed' : 'dropped';
}

function finding(rule: 'OCC-VALUE-CHANGED' | 'OCC-UNIT-DROPPED' | 'OCC-PERIOD-DROPPED', o: Occurrence, id: string, detail: string): Finding {
    return {
        id: `${rule}:${o.slideId}:${o.path}:${id}`,
        source: 'code',
        family: 'slide-defect',
        ruleId: rule,
        status: 'shadow',
        subject: { slideId: o.slideId, path: o.path, occurrence: o.path },
        predicate: rule,
        severity: 'major',
        evidence: { kind: 'ir-text', detail: boundDetail(detail) },
        fixHint: rule === 'OCC-VALUE-CHANGED' ? 'restore-bound-value' : rule === 'OCC-UNIT-DROPPED' ? 'restore-unit' : 'restore-period',
    };
}

/**
 * Check each bound occurrence against its binding: the displayed value equals the binding's at
 * the displayed precision, the unit is shown, and a period appears on the slide. Unknown ids are
 * skipped (they degrade). Reported per occurrence; a binding is never altered here.
 */
export function validateOccurrences(
    occurrences: readonly Occurrence[],
    bindings: Readonly<Record<string, Pick<NumericBinding, 'value' | 'unit' | 'period' | 'metric'>>> | undefined,
): Finding[] {
    if (!bindings) return [];
    const groups = new Map<string, Occurrence[]>();
    for (const o of occurrences) {
        if (!o.bindingId && !(o.bindingIds && o.bindingIds.length > 0)) continue;
        const list = groups.get(o.group) ?? [];
        list.push(o);
        groups.set(o.group, list);
    }
    const out: Finding[] = [];
    for (const list of groups.values()) {
        const ids = new Set<string>();
        for (const o of list) { if (o.bindingId) ids.add(o.bindingId); o.bindingIds?.forEach((i) => ids.add(i)); }
        for (const id of ids) {
            const b = Object.prototype.hasOwnProperty.call(bindings, id) ? bindings[id] : undefined;
            if (!b) continue;
            const hits = list.filter((o) => o.value !== null && valueMatches(o.value, decimalsOf(o.displayed), b.value));
            if (hits.length === 0) {
                const shown = list.map((o) => o.displayed).filter(Boolean).join(', ') || 'no number';
                out.push(finding('OCC-VALUE-CHANGED', list[0], id, `${id} is ${b.value}${b.unit ? ' ' + b.unit : ''} (${b.metric}); the slide shows ${shown}`));
                continue;
            }
            const states = hits.map((o) => unitState(b.unit, o.unit ?? '', o.context ?? ''));
            if (!states.includes('shown')) {
                const kind = states.includes('dropped') ? 'OCC-UNIT-DROPPED' : 'OCC-VALUE-CHANGED';
                out.push(finding(kind, hits[0], id, `${id} (${b.metric}) is in ${b.unit}; "${hits[0].displayed}" does not show it`));
            }
            if (b.period) {
                const o = hits[0];
                if (!periodShown(b.period, `${o.context ?? ''} ${o.slideText ?? ''} ${o.displayed}`)) {
                    out.push(finding('OCC-PERIOD-DROPPED', o, id, `${id} (${b.metric}) is for ${b.period}; the slide does not show the period`));
                }
            }
        }
    }
    return out;
}
