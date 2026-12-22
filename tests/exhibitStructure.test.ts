// @vitest-environment happy-dom
/**
 * Exhibit structure (tree, timeline, pattern): one layout model per exhibit, thin painters, and
 * display text kept apart from reviewer annotations.
 *
 *  A. The PowerPoint export draws a tree and a timeline as NATIVE shapes from the same geometry the
 *     preview paints, and both renderers make the SAME fit decision (a paragraph above the exhibit
 *     no longer turns it into a table or a list in PowerPoint only).
 *  B. Status, provenance and reviewer notes never reach slide text: status is drawn as its own
 *     item (marker shape plus a legend word), and "proposed", "unverified: <reason>" and the
 *     degrade or spacing notes become notices.
 */
import { describe, it, expect } from 'vitest';
import { renderDeckToHtml } from '../src/services/presentationIr/irToHtml';
import { renderDeckToPptx } from '../src/services/presentationIr/irToPptx';
import { resolveTheme } from '../src/services/export/exportTheme';
import { validateDeckIr, type SlideDeckIr } from '../src/services/presentationIr/slideIr';
import { CapPptx, type Call } from './helpers/pptxCapture';

const theme = resolveTheme('navy-gold', '', '', 'Inter', 14);
const ON = { timeline: true, tree: true };

const deckOf = (...blocks: unknown[]): SlideDeckIr => {
    const r = validateDeckIr({ schemaVersion: 2, title: 'Harbor', slides: [{ id: 's1', type: 'content', title: 'Harbor plan', blocks }] }, { policy: ON });
    if (!r.ok) throw new Error(r.error);
    return r.value;
};
function html(deck: SlideDeckIr): { html: string; notices: Array<{ blockKind: string; description: string }> } {
    const r = renderDeckToHtml(deck, theme);
    if (!r.ok) throw new Error(r.error);
    return { html: r.value.html, notices: r.value.notices };
}
async function pptx(deck: SlideDeckIr): Promise<{ calls: Call[]; notices: Array<{ blockKind: string; description: string; severity: string }> }> {
    const inst: CapPptx[] = [];
    class P extends CapPptx { constructor() { super(); inst.push(this); } }
    const r = await renderDeckToPptx(deck, theme, { pptxModule: P as unknown as never });
    if (!r.ok) throw new Error(r.error);
    return { calls: inst[0].slides.flatMap((s) => s.calls), notices: r.value.notices };
}
const textsOf = (calls: Call[]): string[] => calls.filter((c) => c.method === 'addText').map((c) => JSON.stringify(c.args[0]));
const tableCells = (calls: Call[]): string => calls.filter((c) => c.method === 'addTable').map((c) => JSON.stringify(c.args[0])).join('|');
/** Visible text of the HTML (tags stripped), so attribute values never count as slide text. */
const visible = (h: string): string => h.replace(/<aside[\s\S]*?<\/aside>/g, '').replace(/<[^>]+>/g, ' ');

const P = { kind: 'planned' } as const;
const PARA = { kind: 'paragraph', text: 'The harbor programme runs in five steps over two years, with the pilot berth as the proof point for the wider rollout across every terminal.' };
const FIVE = {
    kind: 'timeline', scale: 'dates',
    milestones: ['Harbor survey and baseline of berth delays', 'Pilot berth opens to the first vessels', 'Crane maintenance contract renewed for all berths', 'Full rollout to every terminal in the port', 'Programme review with the harbor board'].map((label, i) => ({
        label, date: `${2025 + Math.floor(i / 2)}-${String((i % 2) * 6 + 1).padStart(2, '0')}`, status: (['done', 'done', 'current', 'planned', 'planned'] as const)[i], provenance: P,
    })),
};
const TREE = {
    kind: 'tree', type: 'issue',
    nodes: [
        { id: 'r', label: 'Berth delays', role: 'root' }, { id: 'a', label: 'Crane downtime', role: 'branch' }, { id: 'b', label: 'Tide windows', role: 'branch' },
        { id: 'a1', label: 'Spare parts', role: 'leaf' }, { id: 'a2', label: 'Staffing', role: 'leaf' }, { id: 'b1', label: 'Pilot availability', role: 'leaf' },
    ],
    edges: [{ from: 'r', to: 'a' }, { from: 'r', to: 'b' }, { from: 'a', to: 'a1' }, { from: 'a', to: 'a2' }, { from: 'b', to: 'b1' }],
};

describe('A. PowerPoint draws trees and timelines natively, with the preview\'s fit decision', () => {
    const longTimeline = (n: number, len: number) => ({
        kind: 'timeline', scale: 'dates',
        milestones: Array.from({ length: n }, (_, i) => ({ label: `${'Harbor berth works stage '.repeat(5).slice(0, len)}${i + 1}`, date: `2025-${String(i + 1).padStart(2, '0')}`, status: 'done', provenance: P })),
    });
    it('paragraphs above an 8-milestone timeline: still native shapes in PowerPoint (no table), and drawn in the preview', async () => {
        const deck = deckOf(PARA, PARA, PARA, longTimeline(8, 60));
        expect(html(deck).html).toContain('data-type="timeline"');
        const { calls } = await pptx(deck);
        expect(calls.filter((c) => c.method === 'addTable')).toHaveLength(0);
        const shapes = calls.filter((c) => c.method === 'addShape').map((c) => c.args[0]);
        expect(shapes.filter((s) => s === 'ellipse').length).toBeGreaterThanOrEqual(8);
    });

    it('the preview and PowerPoint make the same fit decision for every timeline size (10 long milestones used to differ)', async () => {
        for (const [n, len] of [[5, 20], [8, 60], [10, 60], [10, 90], [12, 40], [12, 90]] as const) {
            const deck = deckOf(longTimeline(n, len));
            const drawnInPreview = html(deck).html.includes('data-type="timeline"');
            const { calls } = await pptx(deck);
            const drawnInPptx = calls.filter((c) => c.method === 'addTable').length === 0;
            expect(drawnInPptx, `n=${n} len=${len}`).toBe(drawnInPreview);
        }
    });

    it('a 5-milestone timeline with its paragraphs still draws natively in both', async () => {
        const deck = deckOf(PARA, FIVE);
        expect(html(deck).html).toContain('data-type="timeline"');
        const { calls } = await pptx(deck);
        expect(calls.filter((c) => c.method === 'addTable')).toHaveLength(0);
        expect(textsOf(calls).join('|')).toContain('Pilot berth opens to the first vessels');
    });

    it('a tree: native rounded boxes, text boxes and line connectors in PowerPoint; no picture', async () => {
        const { calls, notices } = await pptx(deckOf(TREE));
        expect(calls.filter((c) => c.method === 'addImage')).toHaveLength(0);
        const shapes = calls.filter((c) => c.method === 'addShape');
        expect(shapes.filter((c) => c.args[0] === 'roundRect').length).toBe(6);
        // 5 edges as orthogonal elbows: four of three segments; Tide windows -> Pilot availability is level, so one straight segment.
        const lines = shapes.filter((c) => c.args[0] === 'line');
        expect(lines.length).toBe(13);
        for (const l of lines) {
            const o = l.args[1] as { w: number; h: number };
            expect(o.w === 0 || o.h === 0, JSON.stringify(o)).toBe(true);   // orthogonal
            expect(o.w).toBeGreaterThanOrEqual(0); expect(o.h).toBeGreaterThanOrEqual(0);
        }
        const t = textsOf(calls).join('|');
        for (const label of ['Berth delays', 'Crane downtime', 'Tide windows', 'Spare parts', 'Staffing', 'Pilot availability']) expect(t, label).toContain(label);
        expect(notices.some((n) => /not editable|picture/.test(n.description))).toBe(false);
    });

    it('a tree under a paragraph: the preview and PowerPoint both draw it (same decision)', async () => {
        const deck = deckOf(PARA, PARA, TREE);
        expect(html(deck).html).toContain('data-type="tree"');
        const { calls } = await pptx(deck);
        expect(calls.filter((c) => c.method === 'addShape' && c.args[0] === 'roundRect').length).toBe(6);
    });

    it('the preview tree is painted from the same items: absolutely positioned boxes and polyline connectors', () => {
        const h = html(deckOf(TREE)).html;
        const box = h.slice(h.indexOf('data-type="tree"'));
        expect((box.match(/<polyline /g) ?? []).length).toBe(5);
        expect(box).not.toContain('<title>');
    });
});

describe('B. Display text never carries status, provenance or reviewer notes', () => {
    const MIXED = {
        kind: 'timeline', scale: 'phases',
        milestones: [
            { label: 'Survey', phase: 'Discover', status: 'done', provenance: { kind: 'sourced' } },
            { label: 'Pilot berth', phase: 'Prove', status: 'current', provenance: P },
            { label: 'Rollout', phase: 'Scale', status: 'planned', provenance: P },
        ],
    };
    const FORBIDDEN = [/\(planned\)/i, /\(done\)/i, /\(current\)/i, /\(proposed\)/i, /unverified/i, /evenly spaced/i, /no time scale/i];

    it('HTML: no status tag, provenance word, unverified reason or spacing note in the slide text', () => {
        const { html: h, notices } = html(deckOf(MIXED));
        expect(h).toContain('data-type="timeline"');
        const v = visible(h);
        for (const re of FORBIDDEN) expect(v, String(re)).not.toMatch(re);
        for (const w of ['Survey', 'Pilot berth', 'Rollout', 'Discover', 'Prove', 'Scale']) expect(v).toContain(w);
        // Status is still drawn deliberately (legend words), and the notes became notices.
        expect(v).toMatch(/Done/); expect(v).toMatch(/Current/); expect(v).toMatch(/Planned/);
        expect(notices.some((n) => n.blockKind === 'timeline' && /evenly spaced/i.test(n.description))).toBe(true);
        expect(notices.some((n) => n.blockKind === 'timeline' && /unverified/i.test(n.description))).toBe(true);
    });

    it('PPTX: the same, in every text box', async () => {
        const { calls, notices } = await pptx(deckOf(MIXED));
        const t = textsOf(calls).join('|');
        for (const re of FORBIDDEN) expect(t, String(re)).not.toMatch(re);
        expect(t).toContain('Pilot berth');
        expect(notices.some((n) => n.blockKind === 'timeline' && /unverified/i.test(n.description))).toBe(true);
    });

    it('a table fallback keeps status and provenance as typed columns, with no reviewer prose in a cell', async () => {
        const many = { kind: 'timeline', scale: 'dates', milestones: Array.from({ length: 12 }, (_, i) => ({ label: `A quite long descriptive milestone label ${i + 1}`, date: `2025-${String(i + 1).padStart(2, '0')}-01`, status: 'planned', provenance: { kind: 'sourced' } })) };
        const deck = { ...deckOf(many), slides: [{ id: 's', type: 'content', blocks: [{ kind: 'two-column', left: [many as never], right: [] }] }] } as SlideDeckIr;
        const { html: h, notices } = html(deck);
        expect(h).toContain('<table');
        expect(visible(h)).toContain('Status');
        expect(visible(h)).not.toMatch(/unverified:|Shown as a table/);
        expect(notices.some((n) => n.blockKind === 'timeline' && /table/i.test(n.description))).toBe(true);
        const p = await pptx(deck);
        expect(tableCells(p.calls)).not.toMatch(/unverified:|Shown as a table/);
        expect(p.notices.some((n) => n.blockKind === 'timeline' && /table/i.test(n.description))).toBe(true);
    });
});
