/**
 * A chart made in PowerPoint or Word keeps its title, labels and values as text in the file, so it is read exactly and nothing
 * is recognised or calculated. A percent format is shown as percent and binary rounding noise is removed.
 */
import { child, children, cleanText, find, findOne, nameOf, paragraphs } from './ooxml';

export const MAX_SERIES = 12;
export const MAX_POINTS = 60;
/** Chart types whose series are given in full. Any other (a bubble chart's sizes would be lost) is counted as not read. */
const FULL_CHARTS = new Set(['areaChart', 'area3DChart', 'barChart', 'bar3DChart', 'doughnutChart', 'lineChart', 'line3DChart', 'ofPieChart', 'pieChart', 'pie3DChart', 'radarChart', 'scatterChart', 'stockChart', 'surfaceChart', 'surface3DChart']);

interface Points { values: Map<number, string>; format: string; numeric: boolean }

function points(node: Element | undefined): Points {
    const values = new Map<number, string>();
    if (!node) return { values, format: '', numeric: false };
    // With several label levels the parts of one point are joined, outermost last.
    for (const pt of find(node, 'c:pt')) {
        const idx = Number(pt.getAttribute('idx') ?? '0');
        const v = cleanText(findOne(pt, 'c:v')?.textContent ?? '');
        if (v === '' || !Number.isInteger(idx) || idx < 0) continue;
        const had = values.get(idx);
        values.set(idx, had === undefined ? v : `${had} ${v}`);
    }
    // Text labels (`00123`, `1e3`) are names and stay as they are; only a number source is formatted.
    return { values, format: findOne(node, 'c:formatCode')?.textContent ?? '', numeric: findOne(node, 'c:numRef') !== undefined || findOne(node, 'c:numLit') !== undefined };
}

// 15 significant digits drop binary rounding noise and leave every number a chart can hold exactly as it is.
const tidy = (n: number): string => String(Number(n.toPrecision(15)));

function shown(raw: string, format: string): string {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) return raw;
    // One percent sign makes it a percentage. A format that cannot be read reliably changes nothing: the stored value is shown.
    return sectionFor(format, n)?.split('%').length === 2 ? `${tidy(n * 100)}%` : tidy(n);
}

/** A number format without what it only prints: quoted text, escaped characters, padding. Conditions and colours stay. */
const unprinted = (format: string): string => format.replace(/"[^"]*"|\\.|[_*]./g, '');

/** The first section of a number format, without conditions and colours. */
const activeFormat = (format: string): string => unprinted(format).replace(/\[[^\]]*\]/g, '').split(';')[0];

const CONDITION = /\[(<=|>=|<>|<|>|=)\s*(-?\d+(?:\.\d+)?)\]/;
const TESTS: Record<string, (n: number, x: number) => boolean> = {
    '<': (n, x) => n < x, '<=': (n, x) => n <= x, '>': (n, x) => n > x, '>=': (n, x) => n >= x, '=': (n, x) => n === x, '<>': (n, x) => n !== x,
};

/** The section of a number format that applies to this value (positive; negative; zero, or conditions), or null when unclear. */
function sectionFor(format: string, n: number): string | null {
    // A fourth section is for text.
    const sections = unprinted(format).split(';').slice(0, 3);
    const conditions = sections.map((s) => CONDITION.exec(s));
    // A condition written in a way not understood here must not count as no condition.
    if (sections.some((s, i) => conditions[i] === null && /\[\s*[<>=]/.test(s))) return null;
    const bare = (s: string | undefined): string | null => (s === undefined ? null : s.replace(/\[[^\]]*\]/g, ''));
    if (conditions.every((c) => c === null)) {
        if (sections.length === 1) return bare(sections[0]);
        if (sections.length === 2) return bare(sections[n < 0 ? 1 : 0]);
        return bare(sections[n > 0 ? 0 : n < 0 ? 1 : 2]);
    }
    // Conditions come first and what follows them is "otherwise"; any other arrangement is not guessed at.
    const rest = conditions.indexOf(null);
    if (rest === 0 || (rest > 0 && conditions.slice(rest).some((c) => c !== null))) return null;
    const met = conditions.findIndex((c) => c !== null && TESTS[c[1]](n, Number(c[2])));
    if (met >= 0) return bare(sections[met]);
    return rest > 0 ? bare(sections[rest]) : null;
}

/** An OOXML boolean, written as a digit or a word. */
const isTrue = (value: string | null): boolean => value === '1' || value === 'true' || value === 'on';

/** A number format set here, apart from the source's. */
function ownFormat(node: Element | undefined): string | null {
    const format = node && child(node, 'c:numFmt');
    return format && !isTrue(format.getAttribute('sourceLinked')) ? format.getAttribute('formatCode') : null;
}

/** A label set back to the source's own format. */
const SOURCE = Symbol('source format');

/**
 * The format of the label of one point (or of any point, without `idx`), when that label shows the value and carries its own.
 * Each setting is inherited on its own: chart type, then series, then the single points of either.
 */
function labelFormat(group: Element | undefined, ser: Element, idx?: number): string | typeof SOURCE | null {
    const all = [group && child(group, 'c:dLbls'), child(ser, 'c:dLbls')].filter((x): x is Element => x !== undefined);
    const single = idx === undefined ? [] : all.flatMap((labels) => children(labels)
        .filter((c) => nameOf(c) === 'c:dLbl' && Number(child(c, 'c:idx')?.getAttribute('val') ?? '-1') === idx));
    const layers = [...all, ...single];
    const last = (name: string): Element | undefined => layers.map((l) => child(l, name)).filter((x) => x !== undefined).pop();
    const on = (name: string): boolean => {
        const flag = last(name);
        return flag !== undefined && isTrue(flag.getAttribute('val') ?? '1');
    };
    const format = last('c:numFmt');
    // A label that shows a share of the whole formats that share, not the value.
    if (!on('c:showVal') || on('c:showPercent') || !format) return null;
    return isTrue(format.getAttribute('sourceLinked')) ? SOURCE : format.getAttribute('formatCode');
}

/**
 * The format a chart's values are shown in. Labels that show values and carry their own format win; then the stored one; then, when
 * that says nothing, the value axis. A chart stacked to 100 percent has a percent axis over plain amounts, so its axis is not used.
 */
function valueFormat(root: Element, group: Element | undefined, ser: Element, stored: string): string {
    const labels = labelFormat(group, ser);
    if (labels !== null) return labels === SOURCE ? stored : labels;
    if (stored !== '' && stored !== 'General') return stored;
    if (!group || child(group, 'c:grouping')?.getAttribute('val') === 'percentStacked') return stored;
    const ids = new Set(children(group).filter((c) => nameOf(c) === 'c:axId').map((c) => c.getAttribute('val')));
    const axes = find(root, 'c:valAx').filter((ax) => ids.has(child(ax, 'c:axId')?.getAttribute('val') ?? null));
    // A scatter chart has two value axes; its values are on the upright one.
    const axis = axes.length === 1 ? axes[0] : axes.find((ax) => ['l', 'r'].includes(child(ax, 'c:axPos')?.getAttribute('val') ?? ''));
    return ownFormat(axis) ?? stored;
}

const isDateFormat = (format: string): boolean => /[dy]|mmm/i.test(activeFormat(format));

/** A date label only when the chart says which calendar start it uses; otherwise there is no label. */
function dateLabel(raw: string, date1904: string | null): string | null {
    const n = Number(raw);
    if (date1904 === null || !Number.isFinite(n)) return null;
    const from1904 = date1904 === '1' || date1904 === 'true';
    // The 1900 calendar counts a 29 February 1900 that never was: day 60 is that day, and the days before it are one off.
    if (!from1904 && Math.floor(n) === 60) return null;
    const start = from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, n < 60 ? 31 : 30);
    const d = new Date(start + Math.floor(n) * 86_400_000);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** Null when nothing can be read from it (a newer chart type, or no stored values): counted as not read. */
export function chartText(root: Element): string | null {
    // The chart's own title only: an axis has one too. A title taken from a cell has stored values instead of paragraphs.
    const chart = findOne(root, 'c:chart');
    const title = chart && child(chart, 'c:title');
    const heading = title ? paragraphs(title, 'a:p').join(' ') || find(title, 'c:v').map((v) => cleanText(v.textContent ?? '')).join(' ') : '';
    const flag = findOne(root, 'c:date1904');
    const date1904 = flag ? flag.getAttribute('val') ?? '1' : null;
    const plot = chart && child(chart, 'c:plotArea');
    const groups = plot ? children(plot).filter((c) => nameOf(c).endsWith('Chart')) : [];
    if (groups.some((g) => !FULL_CHARTS.has(nameOf(g).slice(2)))) return null;
    const series = find(root, 'c:ser');
    const lines: string[] = [];
    for (const [i, ser] of series.slice(0, MAX_SERIES).entries()) {
        const tx = child(ser, 'c:tx');
        const name = [...points(tx).values.values()][0] ?? cleanText((tx && findOne(tx, 'c:v')?.textContent) ?? '');
        const cat = points(child(ser, 'c:cat') ?? child(ser, 'c:xVal'));
        const val = points(child(ser, 'c:val') ?? child(ser, 'c:yVal'));
        if (val.values.size === 0) continue;
        const group = groups.find((g) => children(g).includes(ser));
        const format = valueFormat(root, group, ser, val.format);
        const order = [...val.values.keys()].sort((a, b) => a - b);
        const items = order.slice(0, MAX_POINTS).map((idx) => {
            const raw = cat.values.get(idx);
            const label = raw === undefined ? null : !cat.numeric ? raw : isDateFormat(cat.format) ? dateLabel(raw, date1904) : shown(raw, cat.format);
            const own = labelFormat(group, ser, idx);
            const value = shown(val.values.get(idx) ?? '', own === SOURCE ? val.format : own ?? format);
            return label === null ? value : `${label} ${value}`;
        });
        const more = order.length > MAX_POINTS ? ` (first ${MAX_POINTS} of ${order.length} points)` : '';
        lines.push(`${name !== '' ? name : `Series ${i + 1}`}: ${items.join('; ')}${more}.`);
    }
    if (lines.length === 0) return null;
    if (series.length > MAX_SERIES) lines.push(`(first ${MAX_SERIES} of ${series.length} series)`);
    return cleanText(`${heading !== '' ? `${heading.replace(/\.$/, '')}. ` : ''}${lines.join(' ')}`);
}
