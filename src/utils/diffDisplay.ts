/**
 * What the Review changes window shows of a diff: the plugin's own marker lines (`<!-- aio:... -->` comments and `aio-*` properties) are left out of
 * the display and the counts, and long runs of unchanged lines fold into one row. Display only: what is written is the full new text, untouched.
 */
import type { DiffLine, DiffStats } from './mermaidDiff';

/** A line that is only a marker of the plugin: an `aio:` comment, or an `aio-` property line. */
export const isMarkerLine = (content: string): boolean => /^\s*<!--\s*\/?aio(?::|-own-name )(?:(?!-->)[^])*-->\s*$/.test(content) || /^\s*["']?aio-[\w-]+["']?\s*:/.test(content);

export type DiffRow = { kind: 'line'; line: DiffLine } | { kind: 'fold'; n: number };

export interface DiffDisplay { rows: DiffRow[]; stats: DiffStats; /** Something changed, but only marker lines */ onlyMarkers: boolean }

/** `context`: unchanged lines kept on each side of a change; a run longer than twice that folds. */
export function buildDiffDisplay(diff: readonly DiffLine[], context = 3): DiffDisplay {
    const shown = diff.filter((l) => !isMarkerLine(l.content));
    const stats: DiffStats = { added: 0, removed: 0, unchanged: 0 };
    for (const l of shown) stats[l.type]++;
    const onlyMarkers = stats.added + stats.removed === 0 && diff.some((l) => l.type !== 'unchanged');
    const rows: DiffRow[] = [];
    let i = 0;
    while (i < shown.length) {
        if (shown[i].type !== 'unchanged') { rows.push({ kind: 'line', line: shown[i] }); i++; continue; }
        let end = i;
        while (end < shown.length && shown[end].type === 'unchanged') end++;
        const head = i === 0 ? 0 : context;
        const tail = end === shown.length ? 0 : context;
        if (end - i > head + tail + 1) {
            for (let k = i; k < i + head; k++) rows.push({ kind: 'line', line: shown[k] });
            rows.push({ kind: 'fold', n: end - i - head - tail });
            for (let k = end - tail; k < end; k++) rows.push({ kind: 'line', line: shown[k] });
        } else for (let k = i; k < end; k++) rows.push({ kind: 'line', line: shown[k] });
        i = end;
    }
    return { rows, stats, onlyMarkers };
}
