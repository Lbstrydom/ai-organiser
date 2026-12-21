/**
 * The one number formatter for a deck (plan R11) and the precision-consistency check.
 * Pure module: no Obsidian imports, no Intl (output must not depend on the ICU build).
 */
import type { NumericBinding } from './evidenceGrounding';
import type { Occurrence } from './occurrences';

export interface FormatOptions {
    /** A unit as bindings carry it: '%', '$', '€', '£', optionally with a magnitude letter (k m b t). */
    readonly unit?: string;
    readonly decimals?: number;
    /** 'en' (default), 'de' or 'fr'; anything else falls back to 'en'. */
    readonly locale?: string;
}

const SEPARATORS: Record<string, { group: string; decimal: string }> = {
    en: { group: ',', decimal: '.' },
    de: { group: '.', decimal: ',' },
    fr: { group: '\u202f', decimal: ',' },
};

/** Round half away from zero (the plan's 'half-up'), with a guard for binary float error. */
export function roundHalfUp(x: number, decimals: number): number {
    const f = 10 ** decimals;
    const r = Math.floor(Math.abs(x) * f + 0.5 + 1e-9) / f;
    return x < 0 ? -r : r;
}

/** Decimal places in a displayed number string ("1,234.50" -> 2, "12,5" is read as en: 0). */
/**
 * Decimals shown in a number as written, in either convention: with both separators the
 * last one is the decimal mark ("1,234.5", "1.234,5"); a lone separator followed by exactly
 * three digits is a thousands mark ("1,234", "1.234"), otherwise a decimal mark ("4,25").
 */
export function decimalsOf(displayed: string, parsedValue?: number): number {
    const m = displayed.match(/\d[\d.,\u00a0\u202f ]*\d|\d/);
    if (!m) return 0;
    const num = m[0].replace(/[\u00a0\u202f ]/g, '');
    const lastDot = num.lastIndexOf('.');
    const lastComma = num.lastIndexOf(',');
    const mark = Math.max(lastDot, lastComma);
    if (mark < 0) return 0;
    const tail = num.slice(mark + 1);
    const both = lastDot >= 0 && lastComma >= 0;
    const repeated = num.split(num[mark]).length > 2;
    // "4.125" or "4.000" is three decimals when the parser did not read the mark as grouping
    // (audit C r2 H3, r3 H4): its value then differs from the digits run together.
    // A zero integer part is never grouping ("0.000"), and the sign is ignored (audit C r4 H2).
    if (!both && !repeated && tail.length === 3 && /^0+$/.test(num.slice(0, mark))) return 3;
    if (!both && !repeated && tail.length === 3 && parsedValue !== undefined
        && Math.abs(Math.abs(parsedValue) - Number(num.replace(/[.,]/g, ''))) > 1e-9) return 3;
    if (!both && (repeated || tail.length === 3)) return 0;
    return tail.length;
}

/** Does a displayed value equal the bound value at the displayed precision? */
/** A shown value matches its bound value when it IS the half-up rounding of it at the shown decimals. */
export function valueMatches(displayedValue: number, displayedDecimals: number, boundValue: number): boolean {
    return Math.abs(roundHalfUp(boundValue, displayedDecimals) - displayedValue) <= 1e-9 * Math.max(1, Math.abs(displayedValue));
}

function defaultDecimals(value: number, percent: boolean): number {
    const own = String(Math.abs(value)).includes('e') ? 0 : (String(value).split('.')[1]?.length ?? 0);
    return Math.min(own, percent ? 1 : 2);
}

/** Format one number: thousands separator, decimals by unit, %, currency symbol, magnitude letter. */
export function formatNumber(value: number, options: FormatOptions = {}): string {
    if (!Number.isFinite(value)) return '';
    const unit = (options.unit ?? '').trim();
    const percent = unit.includes('%');
    const currency = unit.match(/[$€£]/)?.[0] ?? '';
    const magnitude = unit.replace(/[$€£%\s]/g, '').toLowerCase().match(/^[kmbt]/)?.[0] ?? '';
    const decimals = Math.max(0, Math.min(6, Math.floor(options.decimals ?? defaultDecimals(value, percent))));
    const sep = SEPARATORS[(options.locale ?? 'en').toLowerCase().slice(0, 2)] ?? SEPARATORS.en;
    const rounded = roundHalfUp(value, decimals);
    const [intPart, frac = ''] = Math.abs(rounded).toFixed(decimals).split('.');
    const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, sep.group);
    const body = `${grouped}${decimals > 0 ? sep.decimal + frac : ''}`;
    const sign = rounded < 0 ? '-' : '';
    return `${sign}${currency}${body}${magnitude}${percent ? '%' : ''}`;
}

export interface PrecisionConflict {
    readonly metric: string;
    readonly decimals: readonly number[];
    readonly occurrences: ReadonlyArray<{ slideId: string; path: string; displayed: string; decimals: number }>;
}

/**
 * Values bound to the same metric but shown with different precision. Only occurrences whose
 * value agrees with their binding (at its own precision) count, so a wrong number is reported
 * by the occurrence check, not here.
 */
export function precisionConflicts(
    occurrences: readonly Occurrence[],
    bindings: Readonly<Record<string, Pick<NumericBinding, 'metric' | 'value'>>>,
): PrecisionConflict[] {
    const byMetric = new Map<string, Array<{ slideId: string; path: string; displayed: string; decimals: number }>>();
    for (const o of occurrences) {
        if (o.value === null) continue;
        const ids = o.bindingId ? [o.bindingId] : (o.bindingIds ?? []);
        const decimals = decimalsOf(o.displayed, o.value);
        for (const id of ids) {
            const b = Object.prototype.hasOwnProperty.call(bindings, id) ? bindings[id] : undefined;
            if (!b || !valueMatches(o.value, decimals, b.value)) continue;
            const key = b.metric.trim().toLowerCase().replace(/\s+/g, ' ');
            const list = byMetric.get(key) ?? [];
            list.push({ slideId: o.slideId, path: o.path, displayed: o.displayed, decimals });
            byMetric.set(key, list);
            break;
        }
    }
    const out: PrecisionConflict[] = [];
    for (const [metric, list] of byMetric) {
        const ds = [...new Set(list.map((l) => l.decimals))].sort((a, b) => a - b);
        if (ds.length > 1) out.push({ metric, decimals: ds, occurrences: list });
    }
    return out;
}
