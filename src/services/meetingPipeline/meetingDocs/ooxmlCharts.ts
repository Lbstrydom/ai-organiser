/**
 * A chart made in PowerPoint or Word keeps its title, labels and values as text in the file, so it is read exactly and nothing
 * is recognised or calculated. A percent format is shown as percent and binary rounding noise is removed.
 */
import { child, cleanText, find, findOne, paragraphs } from './ooxml';

export const MAX_SERIES = 12;
export const MAX_POINTS = 60;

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

const tidy = (n: number): string => String(Number(n.toPrecision(12)));

function shown(raw: string, format: string): string {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) return raw;
    return activeFormat(format).includes('%') ? `${tidy(n * 100)}%` : tidy(n);
}

/** The first section of a number format without what it only prints: quoted text, escaped characters, padding, conditions. */
const activeFormat = (format: string): string => format.replace(/"[^"]*"|\\.|[_*].|\[[^\]]*\]/g, '').split(';')[0];

const isDateFormat = (format: string): boolean => /[dy]|mmm/i.test(activeFormat(format));

/** A date label only when the chart says which calendar start it uses; otherwise there is no label. */
function dateLabel(raw: string, date1904: string | null): string | null {
    const n = Number(raw);
    if (date1904 === null || !Number.isFinite(n)) return null;
    const start = date1904 === '1' || date1904 === 'true' ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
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
    const series = find(root, 'c:ser');
    const lines: string[] = [];
    for (const [i, ser] of series.slice(0, MAX_SERIES).entries()) {
        const tx = child(ser, 'c:tx');
        const name = [...points(tx).values.values()][0] ?? cleanText((tx && findOne(tx, 'c:v')?.textContent) ?? '');
        const cat = points(child(ser, 'c:cat') ?? child(ser, 'c:xVal'));
        const val = points(child(ser, 'c:val') ?? child(ser, 'c:yVal'));
        if (val.values.size === 0) continue;
        const order = [...val.values.keys()].sort((a, b) => a - b);
        const items = order.slice(0, MAX_POINTS).map((idx) => {
            const raw = cat.values.get(idx);
            const label = raw === undefined ? null : !cat.numeric ? raw : isDateFormat(cat.format) ? dateLabel(raw, date1904) : shown(raw, cat.format);
            const value = shown(val.values.get(idx) ?? '', val.format);
            return label === null ? value : `${label} ${value}`;
        });
        const more = order.length > MAX_POINTS ? ` (first ${MAX_POINTS} of ${order.length} points)` : '';
        lines.push(`${name !== '' ? name : `Series ${i + 1}`}: ${items.join('; ')}${more}.`);
    }
    if (lines.length === 0) return null;
    if (series.length > MAX_SERIES) lines.push(`(first ${MAX_SERIES} of ${series.length} series)`);
    return cleanText(`${heading !== '' ? `${heading.replace(/\.$/, '')}. ` : ''}${lines.join(' ')}`);
}
