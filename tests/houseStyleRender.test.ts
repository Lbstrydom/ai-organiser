// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { renderDeckToHtml, type RenderHtmlOptions } from '../src/services/presentationIr/irToHtml';
import { renderDeckToPptx, type RenderPptxOptions } from '../src/services/presentationIr/irToPptx';
import { resolveTheme, type ExportTheme } from '../src/services/export/exportTheme';
import { IR_SCHEMA_VERSION, type SlideDeckIr } from '../src/services/presentationIr/slideIr';
import { houseStyleOptions, withStatusColors } from '../src/services/presentationIr/houseStyleRender';
import { TRACKER_BOTTOM, TRACKER_Y, TRACKER_H, CONTENT_TOP } from '../src/services/presentationIr/irLayout';

const base = resolveTheme('navy-gold', '', '', 'Inter', 14);
const withHouse = (h: NonNullable<ExportTheme['houseStyle']>): ExportTheme => ({ ...base, houseStyle: h });
const STATUS = { green: '11AA11', amber: 'DD8800', red: 'CC1111', grey: '555566' };

const statusBlock = {
    kind: 'pattern', pattern: 'status-cards',
    cards: [
        { title: { text: 'Quay crane overhaul' }, status: 'on-track' },
        { title: { text: 'Rail slot expansion' }, status: 'at-risk' },
        { title: { text: 'Berth dredging' }, status: 'off-track' },
        { title: { text: 'Gate system' }, status: 'not-started' },
    ],
};
const kpiBlock = { kind: 'pattern', pattern: 'kpi-row', items: [
    { value: { text: '42' }, label: { text: 'Boxes moved' }, delta: { text: '+4', direction: 'up' } },
    { value: { text: '7' }, label: { text: 'Delays' }, delta: { text: '-2', direction: 'down' } },
] };

const sl = (type: string, title: string, blocks: unknown[] = []) => ({ id: `s-${title}`, type, title, blocks });
const deck = (extra: unknown[] = []): SlideDeckIr => ({
    schemaVersion: IR_SCHEMA_VERSION, title: 'Harbour review',
    slides: [
        sl('title', 'Harbour review'), sl('section', 'Capacity'),
        sl('content', 'Cranes', [{ kind: 'paragraph', text: 'Brightwater Quay cranes ran at full load.' }, ...extra]),
        sl('content', 'Rail', [{ kind: 'paragraph', text: 'Two new slots.' }]),
        sl('section', 'Outlook'), sl('content', 'Berths', [{ kind: 'paragraph', text: 'Dredging resumes.' }]),
        sl('content', 'Gates', [{ kind: 'paragraph', text: 'New gate system.' }]), sl('closing', 'Thanks'),
    ],
} as unknown as SlideDeckIr);

function html(d: SlideDeckIr, th: ExportTheme = base, o: RenderHtmlOptions = {}): string {
    const r = renderDeckToHtml(d, th, o);
    if (!r.ok) throw new Error(r.error);
    return r.value.html;
}
interface Call { method: string; args: unknown[] }
async function pptx(d: SlideDeckIr, th: ExportTheme = base, o: RenderPptxOptions = {}): Promise<Call[]> {
    const calls: Call[] = [];
    class Slide {
        background: unknown;
        addText(...a: unknown[]) { calls.push({ method: 'addText', args: a }); }
        addShape(...a: unknown[]) { calls.push({ method: 'addShape', args: a }); }
        addTable(...a: unknown[]) { calls.push({ method: 'addTable', args: a }); }
        addChart() { /* unused */ }
        addImage(...a: unknown[]) { calls.push({ method: 'addImage', args: a }); }
        addNotes() { /* unused */ }
    }
    class Pptx { layout = ''; addSlide() { return new Slide(); } async write() { return new ArrayBuffer(8); } }
    const r = await renderDeckToPptx(d, th, { ...o, pptxModule: Pptx as unknown as never });
    if (!r.ok) throw new Error(r.error);
    return calls;
}
const trackerCells = (h: string): number => (h.match(/data-type="tracker"/g) ?? []).length;

describe('house style at render time (plan §7.2)', () => {
    it('absent options render exactly as before, with or without a brand house style on the theme', async () => {
        const plain = html(deck());
        expect(plain).not.toContain('data-type="tracker"');
        // The brand's tracker key alone (no caller option) draws nothing: the caller resolves the mode.
        expect(html(deck(), withHouse({ tracker: 'on' }))).toBe(plain);
        // The brand's status colours alone (policy off → option absent) change nothing either.
        expect(html(deck([statusBlock]), withHouse({ tracker: 'off', statusColors: STATUS }))).toBe(html(deck([statusBlock])));
        const a = (await pptx(deck())).length;
        const b = (await pptx(deck(), withHouse({ tracker: 'on', statusColors: STATUS }))).length;
        expect(b).toBe(a);
    });

    describe('tracker', () => {
        it('draws a strip on content slides after the first section only, current section marked', () => {
            const h = html(deck(), base, { tracker: 'on' });
            expect(trackerCells(h)).toBe(4);   // Cranes, Rail, Berths, Gates
            expect(h).toContain('>Capacity</div>');
            expect(h).toContain('>Outlook</div>');
            const second = h.split('<section ')[6];   // "Berths": the Outlook section
            const current = /font-weight:700;border-bottom:3px solid #F5C842;[^>]*>([^<]*)</.exec(second)?.[1];
            expect(current).toBe('Outlook');
        });

        it('auto needs two sections and eight slides; off draws nothing', () => {
            expect(trackerCells(html(deck(), base, { tracker: 'auto' }))).toBe(4);
            const short = { ...deck(), slides: deck().slides.slice(1, 4) } as SlideDeckIr;
            expect(trackerCells(html(short, base, { tracker: 'auto' }))).toBe(0);
            expect(html(deck(), base, { tracker: 'off' })).toBe(html(deck()));
        });

        it('the role marker rides only with markers on', () => {
            expect(html(deck(), base, { tracker: 'on' })).not.toContain('data-aio-role="tracker"');
            expect(html(deck(), base, { tracker: 'on', markers: true })).toContain('data-aio-role="tracker"');
        });

        it('the PPTX strip sits above the title and the content zone starts below the band', async () => {
            const off = await pptx(deck([statusBlock]));
            const on = await pptx(deck([statusBlock]), base, { tracker: 'on' });
            // 3 section names + their underline shapes per content slide: more calls with the tracker.
            expect(on.length).toBeGreaterThan(off.length);
            const strips = on.filter((c) => c.method === 'addText' && ['Capacity', 'Outlook'].includes(String(c.args[0])) && (c.args[1] as { y: number }).y === TRACKER_Y);
            expect(strips.length).toBe(8);   // 4 slides x 2 sections
            for (const c of strips) {
                const o = c.args[1] as { y: number; h: number };
                expect(o.y).toBe(TRACKER_Y);
                expect(o.y + o.h).toBeLessThanOrEqual(TRACKER_BOTTOM);
                expect(o.y + o.h).toBeLessThan(0.35);   // above the title
            }
        });

        it('the band is above the default content top; a brand safe area cannot push content under it', async () => {
            expect(TRACKER_BOTTOM).toBeLessThan(CONTENT_TOP);
            expect(TRACKER_Y + TRACKER_H).toBeLessThan(TRACKER_BOTTOM);
            const th: ExportTheme = { ...base, safeArea: { sideMarginIn: 0.5, logoReserveIn: 0, contentTopIn: 0.1, footerBandIn: 7.1 } } as ExportTheme;
            const on = await pptx(deck([{ kind: 'paragraph', text: 'Probe paragraph under the strip.' }]), th, { tracker: 'on' });
            const probe = on.find((c) => c.method === 'addText' && String(c.args[0]).includes('Probe paragraph'));
            expect((probe!.args[1] as { y: number }).y).toBeGreaterThanOrEqual(TRACKER_BOTTOM);
        });
    });

    describe('source label', () => {
        const d = (): SlideDeckIr => ({ schemaVersion: IR_SCHEMA_VERSION, slides: [{ ...sl('content', 'A', [{ kind: 'paragraph', text: 'x' }]), sources: ['Port authority'] }] } as unknown as SlideDeckIr);
        it('option, then brand house style, then default', async () => {
            expect(html(d())).toContain('Source: Port authority');
            const th = withHouse({ tracker: 'off', sourceLabel: 'Quelle' });
            expect(html(d(), th)).toContain('Quelle: Port authority');
            expect(html(d(), th, { sourceLabel: 'Fonte' })).toContain('Fonte: Port authority');
            const texts = (await pptx(d(), th)).map((c) => String(c.args[0]));
            expect(texts.some((t) => t.includes('Quelle: Port authority'))).toBe(true);
        });
    });

    describe('status colours', () => {
        const th = withHouse({ tracker: 'off', statusColors: STATUS });
        it('recolour the status marks only, in both renderers', async () => {
            const d = deck([statusBlock]);
            const off = html(d, th);
            expect(off).not.toMatch(/11AA11|DD8800|CC1111|555566/i);
            const on = html(d, th, { statusColors: STATUS });
            for (const c of ['#11AA11', '#DD8800', '#CC1111', '#555566']) expect(on.toLowerCase()).toContain(c.toLowerCase());
            const calls = await pptx(d, th, { statusColors: STATUS });
            const fills = JSON.stringify(calls.filter((c) => c.method === 'addShape').map((c) => c.args[1]));
            for (const c of ['11AA11', 'DD8800', 'CC1111', '555566']) expect(fills).toContain(c);
        });

        it('leave KPI deltas and pros/cons untouched', () => {
            const d = deck([kpiBlock]);
            expect(html(d, th, { statusColors: STATUS })).toBe(html(d));
            const pc = deck([{ kind: 'pattern', pattern: 'comparison-columns', left: { heading: { text: 'Pros' }, items: [{ text: 'Cheap' }] }, right: { heading: { text: 'Cons' }, items: [{ text: 'Slow' }] } }]);
            expect(html(pc, th, { statusColors: STATUS })).toBe(html(pc));
        });

        it('an invalid colour falls back to the default tone', () => {
            const d = deck([statusBlock]);
            const bad = { ...STATUS, green: 'not-a-hex' };
            expect(html(d, base, { statusColors: bad })).toContain('#2E7D32');
        });

        it('withStatusColors never mutates the theme and drops brand colours when the option is absent', () => {
            expect(withStatusColors(base, undefined)).toBe(base);
            const stripped = withStatusColors(th, undefined);
            expect(stripped.houseStyle?.statusColors).toBeUndefined();
            expect(th.houseStyle?.statusColors).toEqual(STATUS);
        });
    });

    describe('houseStyleOptions', () => {
        it('every off value stays absent', () => {
            expect(houseStyleOptions({ tracker: 'off', statusColours: false }, base)).toEqual({});
            expect(houseStyleOptions({ tracker: 'off', statusColours: true }, base)).toEqual({});
            expect(houseStyleOptions({ tracker: 'off', statusColours: false }, withHouse({ tracker: 'off', statusColors: STATUS }))).toEqual({});
        });
        it('policy wins over the brand key; status colours need the policy member and the brand colours', () => {
            const th = withHouse({ tracker: 'auto', statusColors: STATUS });
            expect(houseStyleOptions({ tracker: 'off', statusColours: false }, th)).toEqual({ tracker: 'auto' });
            expect(houseStyleOptions({ tracker: 'on', statusColours: true }, th)).toEqual({ tracker: 'on', statusColors: STATUS });
        });
    });
});
