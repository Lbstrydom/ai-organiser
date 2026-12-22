/**
 * What a bar chart's bars SAY and how long they are: the one place both renderers and the figure checks read it.
 *
 * A bar carries its real figure in `value` and the chart its `unit`; `pct` (length relative to the largest bar) is
 * derived by code. A deck saved before `value` existed carries only `pct` and still renders as it did.
 *
 * Pure module: no Obsidian imports.
 */
import { formatNumber } from './numberFormat';

interface BarLike { label: string; pct: number; value?: number }
export interface BarChartLike { bars: readonly BarLike[]; unit?: string; axisLabel?: string }

/** A unit longer than this is not repeated on every bar: it stands in the axis label. */
const MAX_UNIT_ON_BAR = 16;
const PERCENT_RE = /^(?:%|percent|per cent|pct)$/i;
/** Least width (inches) kept for the bars when the figures stand beside them. */
export const MIN_TRACK_IN = 0.4;
/** Bold digits and letters, deliberately generous. */
const FIGURE_CHAR_EM = 0.6;

/** The words around the number: "€" + "m", "%" or " thousand". `shown` is false when the unit is too long for a bar. */
function unitParts(unit: string | undefined): { prefix: string; suffix: string; shown: boolean } {
    const u = (unit ?? '').trim();
    if (!u) return { prefix: '', suffix: '', shown: true };
    if (PERCENT_RE.test(u)) return { prefix: '', suffix: '%', shown: true };
    const money = /^([$€£])\s?(k|mn|m|bn|b|tn|t)?$/i.exec(u);
    if (money) return { prefix: money[1], suffix: money[2] ?? '', shown: true };
    const short = u.length <= MAX_UNIT_ON_BAR;
    if (u.startsWith('%')) return { prefix: '', suffix: short ? u : '%', shown: short };
    return { prefix: '', suffix: short ? ` ${u}` : '', shown: short };
}

/** Decimals a value needs (at most 6), or null when 6 decimals would change it. */
function decimalsNeeded(v: number): number | null {
    const fixed = v.toFixed(6);
    if (Math.abs(Number(fixed) - v) > 1e-9 * Math.abs(v) || fixed.includes('e')) return null;
    return (fixed.split('.')[1] ?? '').replace(/0+$/, '').length;
}

/** Length of each bar relative to the largest, 0 to 1, by magnitude. */
function relativeLengths(values: readonly number[]): number[] {
    const max = Math.max(0, ...values.map((v) => Math.abs(v)));
    return values.map((v) => (max > 0 ? Math.abs(v) / max : 0));
}

/** The derived `pct` of each value: 0 to 100, relative to the largest. */
export function relativePcts(values: readonly number[]): number[] {
    return relativeLengths(values).map((r) => Math.round(r * 100));
}

export interface BarFigures {
    readonly values: number[];
    /** What each bar reads, with its unit and one precision for the whole chart. */
    readonly texts: string[];
    /** Length of each bar relative to the largest, 0 to 1. */
    readonly lengths: number[];
    /** The same text as an Office number format, for a native chart's data labels. */
    readonly formatCode: string;
    readonly percent: boolean;
}

/** The real figures of a chart, or null for a chart that only carries relative lengths. */
export function barFigures(block: BarChartLike): BarFigures | null {
    const values: number[] = [];
    for (const b of block.bars) {
        if (typeof b.value !== 'number' || !Number.isFinite(b.value)) return null;
        values.push(b.value);
    }
    if (values.length === 0) return null;
    const { prefix, suffix } = unitParts(block.unit);
    const needed = values.map(decimalsNeeded);
    const exact = needed.every((d): d is number => d !== null);
    const decimals = exact ? Math.max(...(needed)) : 0;
    // A non-breaking space keeps the figure and its unit on one line of the label.
    const quote = (s: string): string => (s ? `"${s.replace(/["\\]/g, '').replace(/\s/g, '\u00a0')}"` : '');
    return {
        values,
        texts: values.map((v) => `${v < 0 ? '-' : ''}${prefix}${exact ? formatNumber(Math.abs(v), { decimals }) : String(Math.abs(v))}${suffix}`),
        lengths: relativeLengths(values),
        formatCode: `${quote(prefix)}${exact ? `#,##0${decimals > 0 ? `.${'0'.repeat(decimals)}` : ''}` : 'General'}${quote(suffix)}`,
        percent: suffix.startsWith('%'),
    };
}

/** The line under the chart: its axis label, with the unit added when the bars could not show it. */
export function barAxisLabel(block: BarChartLike): string | undefined {
    const unit = block.unit?.trim();
    if (!unit || !barFigures(block)) return block.axisLabel;
    if (!block.axisLabel) return unit;
    if (unitParts(unit).shown || block.axisLabel.toLowerCase().includes(unit.toLowerCase())) return block.axisLabel;
    return `${block.axisLabel} (${unit})`;
}

/** Width (inches) the longest figure needs at `pt`. */
export function figureWidthIn(texts: readonly string[], pt: number): number {
    return (Math.max(0, ...texts.map((t) => t.length)) * pt * FIGURE_CHAR_EM) / 72 + 0.2;
}

/** Whether every figure fits INSIDE its own bar; if one does not, the whole chart shows them beside the bars. */
export function figuresFitInside(f: BarFigures, trackIn: number, pt: number): boolean {
    return f.texts.every((t, i) => f.lengths[i] * trackIn >= figureWidthIn([t], pt));
}

// ── Degrading a malformed chart before strict validation ─────────────────────

const PLAIN_NUMBER = /^([$€£]?)\s*([+-]?)\s*([$€£]?)\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*([^\d\s.,/(+–—-].*)?$/;
/** The digits a unit may hold ("tCO2", "kWh/m2"). Any other digit after the number means it is not one plain number ("10 to 12", "1e3"). */
const UNIT_DIGITS = /CO2|m[23](?![\da-z])/gi;
/** Digits a number keeps exactly; a longer one would be printed changed. */
const EXACT_DIGITS = 15;

/** A value as the model wrote it: a number, or a string such as "1,200" or "310 thousand". Null when it is not one number. */
function readValue(raw: unknown): { value: number; unit: string } | null {
    if (typeof raw === 'number') return Number.isFinite(raw) ? { value: raw, unit: '' } : null;
    if (typeof raw !== 'string') return null;
    const m = PLAIN_NUMBER.exec(raw.trim());
    if (!m || /\d/.test((m[5] ?? '').replace(UNIT_DIGITS, ''))) return null;
    const digits = m[4].replace(/,/g, '');
    if (digits.replace('.', '').replace(/^0+/, '').length > EXACT_DIGITS) return null;
    const n = Number(digits);
    return { value: m[2] === '-' ? -n : n, unit: `${m[1] || m[3]}${(m[5] ?? '').trim()}` };
}

const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const wordOf = (x: unknown): string => (typeof x === 'string' ? x.trim() : '');

/**
 * A bar chart as the schema wants it. Bars with real figures get their `pct` computed here, whatever the model wrote.
 * When the figures cannot share one scale (one is missing, is not one number, has another unit, or some are below zero) the chart becomes
 * a table of the figures as written: a wrong bar is worse than no bar. A saved chart with only `pct` is returned as is.
 * The source stands under that table as its own block, or in the table's caption when the slide is at its block limit.
 */
export function normaliseBarChart(block: Record<string, unknown>, roomForSource = true): unknown[] {
    const bars = block.bars;
    if (!Array.isArray(bars) || !bars.every(isRecord)) return [block];
    const { unit: rawUnit, ...rest } = block;
    const unit = wordOf(rawUnit);
    const stated = (b: Record<string, unknown>): boolean => b.value !== undefined && b.value !== null && b.value !== '';
    if (bars.every((b) => b.value === undefined && b.pct !== undefined && b.pct !== null)) {
        return ['unit' in block ? { ...rest, ...(unit ? { unit } : {}) } : block];
    }
    const read = bars.map((b) => readValue(b.value));
    const key = (u: string): string => u.toLowerCase().replace(/\s+/g, '');
    const units = read.map((r) => r?.unit ?? '').filter(Boolean);
    const own = units[0] ?? '';
    const oneUnit = units.every((u) => key(u) === key(unit || own)) && (unit !== '' || units.length === 0 || units.length === read.length);
    // Bars are drawn by magnitude, so a loss beside a gain would look like a gain.
    const mixed = read.some((r) => r !== null && r.value < 0) && read.some((r) => r !== null && r.value > 0);
    if (oneUnit && !mixed && read.every((r) => r !== null)) {
        const values = read.map((r) => r?.value ?? 0);
        const pcts = relativePcts(values);
        const shown = unit || own;
        return [{ ...rest, bars: bars.map((b, i) => ({ ...b, value: values[i], pct: pcts[i] })), ...(shown ? { unit: shown } : {}) }];
    }
    const cells = bars.map((b) => (stated(b) && (typeof b.value === 'number' || typeof b.value === 'string') ? String(b.value) : '—'));
    const bindings = Object.fromEntries(bars.flatMap((b, i) => (typeof b.bindingId === 'string' ? [[`${i},1`, b.bindingId]] : [])));
    const axis = wordOf(block.axisLabel);
    const source = wordOf(block.source);
    const caption = roomForSource ? wordOf(block.caption) : [wordOf(block.caption), source].filter(Boolean).join(' · ');
    const header = axis ? (unit && !axis.toLowerCase().includes(unit.toLowerCase()) ? `${axis} (${unit})` : axis) : unit ? `Value (${unit})` : 'Value';
    return [
        {
            kind: 'table', headers: ['Item', header], rows: bars.map((b, i) => [b.label, cells[i]]),
            ...(caption ? { caption } : {}),
            ...(Object.keys(bindings).length > 0 ? { cellBindings: bindings } : {}),
        },
        ...(source && roomForSource ? [{ kind: 'caption', text: source }] : []),
    ];
}
