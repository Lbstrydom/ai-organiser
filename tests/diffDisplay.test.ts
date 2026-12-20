import { describe, expect, it } from 'vitest';
import { buildDiffDisplay, isMarkerLine } from '../src/utils/diffDisplay';
import type { DiffLine } from '../src/utils/mermaidDiff';

const u = (content: string): DiffLine => ({ type: 'unchanged', content });
const a = (content: string): DiffLine => ({ type: 'added', content });
const r = (content: string): DiffLine => ({ type: 'removed', content });

describe('the diff the review window shows', () => {
    it('knows the plugin\'s own marker lines', () => {
        for (const m of ['<!-- aio:task id=aio-1 -->', '<!-- /aio:sweep -->', 'aio-later: 2026-12-01', '"aio-meeting-id": x']) expect(isMarkerLine(m)).toBe(true);
        for (const t of ['A line of text', '- [ ] a task', 'title: Call', '<!-- a comment -->']) expect(isMarkerLine(t)).toBe(false);
    });
    it('leaves markers out of the rows and the counts', () => {
        const d = buildDiffDisplay([u('---'), r('aio-later: 2026-12-01'), a('aio-later: 2026-12-02'), u('---'), r('old'), a('new')]);
        expect(d.stats).toEqual({ added: 1, removed: 1, unchanged: 2 });
        expect(d.onlyMarkers).toBe(false);
    });
    it('says so when only markers change', () => {
        const d = buildDiffDisplay([u('text'), a('<!-- aio:x -->')]);
        expect(d.onlyMarkers).toBe(true);
        expect(d.stats.added + d.stats.removed).toBe(0);
        expect(buildDiffDisplay([u('same')]).onlyMarkers).toBe(false);
    });
    it('folds a long unchanged stretch and keeps three lines of context', () => {
        const many = Array.from({ length: 20 }, (_, i) => u(`l${i}`));
        const d = buildDiffDisplay([...many, a('new'), ...many]);
        expect(d.rows.filter((x) => x.kind === 'fold').map((x) => (x as { n: number }).n)).toEqual([17, 17]);
        expect(d.rows[0]).toEqual({ kind: 'fold', n: 17 });
        expect(d.rows).toHaveLength(1 + 3 + 1 + 3 + 1);
    });
});
