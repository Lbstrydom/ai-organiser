import { describe, expect, it } from 'vitest';
import { bindLayoutAs } from '../src/services/slideTemplate/templateDeriver';
import { fitsPlaceholder, planTemplateSlides, textParas, type OutputSlide } from '../src/services/slideTemplate/templateLayoutResolver';
import { EMU_PER_IN, SOURCE_BAND_EMU, usableBodyRect } from '../src/services/slideTemplate/templateTypes';
import type { Block, SlideDeckIr, SlideIr } from '../src/services/presentationIr/slideIr';
import { layoutPath, scannedProfile } from './helpers/slideTemplateFixture';

let n = 0;
const slide = (s: Partial<SlideIr> & Pick<SlideIr, 'type'>): SlideIr => ({ id: `s${++n}`, blocks: [], ...s }) as SlideIr;
const deckOf = (...slides: SlideIr[]): SlideDeckIr => ({ schemaVersion: 1, title: 'Deck', slides }) as unknown as SlideDeckIr;
const bullets = (...items: string[]): Block => ({ kind: 'bullets', items }) as Block;
const para = (text: string): Block => ({ kind: 'paragraph', text }) as Block;
const table: Block = { kind: 'table', headers: ['A', 'B'], rows: [['1', '2']] } as unknown as Block;

async function plan(deck: SlideDeckIr, only?: Array<'title-slide' | 'content-slide'>): Promise<OutputSlide[]> {
    const { profile, inspection } = await scannedProfile();
    const p = only ? { ...profile, bindings: Object.fromEntries(only.map((a) => [a, profile.bindings[a]])) } : profile;
    const r = planTemplateSlides(deck, p, inspection, 12);
    if (!r.ok) throw new Error(r.error);
    return r.value.plan;
}

describe('planTemplateSlides', () => {
    it('puts the cover title and subtitle into the cover placeholders', async () => {
        const [cover] = await plan(deckOf(slide({ type: 'title', title: 'Strategy review', subtitle: 'Board, March' })));
        expect(cover).toMatchObject({ archetype: 'title-slide', layoutPath: layoutPath(1), part: 'main', slots: { title: 'Strategy review', subtitle: 'Board, March' }, blocks: [] });
    });

    it('writes short text into the content body placeholder', async () => {
        const [s] = await plan(deckOf(slide({ type: 'content', title: 'Why now', blocks: [bullets('Costs fell', 'Demand rose')] })));
        expect(s.archetype).toBe('content-slide');
        expect(s.layoutPath).toBe(layoutPath(2));
        expect(s.slots.body).toEqual([{ text: 'Costs fell', bullet: true }, { text: 'Demand rose', bullet: true }]);
        expect(s.blocks).toEqual([]);
        expect(s.notices).toEqual([]);
    });

    it('draws text that does not fit, inside the body placeholder area, and says so', async () => {
        const long = Array.from({ length: 40 }, (_, i) => `Point number ${i} with a fairly long explanation that wraps`);
        const [s] = await plan(deckOf(slide({ type: 'content', title: 'Detail', blocks: [bullets(...long)] })));
        expect(s.slots.body).toBeUndefined();
        expect(s.blocks).toHaveLength(1);
        expect(s.notices.join(' ')).toMatch(/did not fit/);
        expect(s.bodyRect).not.toBeNull();
        const r = s.bodyRect!;
        expect(r.x).toBeGreaterThanOrEqual(0.6);
        expect(r.x + r.w).toBeLessThanOrEqual(0.6 + 12.1 + 1e-9);
        expect(r.y).toBeGreaterThanOrEqual(1.5);
        expect(r.y + r.h).toBeLessThanOrEqual(1.5 + 5.2 + 1e-9);
    });

    it('draws a non-text block (a table, a pattern) inside the body area', async () => {
        const blocks = [para('Lead'), table];
        const [s] = await plan(deckOf(slide({ type: 'content', title: 'Numbers', blocks })));
        expect(s.blocks).toEqual(blocks);
        expect(s.slots.body).toBeUndefined();
        const { inspection } = await scannedProfile();
        const body = inspection.layouts.find((l) => l.path === s.layoutPath)!.placeholders.find((p) => p.key === 'obj:10')!;
        const u = usableBodyRect(body, false);
        expect(s.layoutPath).toBe(layoutPath(2));
        expect(s.bodyRect).toEqual({ x: u.x / EMU_PER_IN, y: u.y / EMU_PER_IN, w: u.cx / EMU_PER_IN, h: u.cy / EMU_PER_IN });
    });

    it('uses the subtitle layout when the slide has a subtitle, else leads the body with it', async () => {
        const [a] = await plan(deckOf(slide({ type: 'content', title: 'T', subtitle: 'Kicker', blocks: [para('Body')] })));
        expect(a).toMatchObject({ archetype: 'content-subtitle', layoutPath: layoutPath(3), slots: { subtitle: 'Kicker', body: [{ text: 'Body', bullet: false }] } });
        const [b] = await plan(deckOf(slide({ type: 'content', title: 'T', subtitle: 'Kicker', blocks: [para('Body')] })), ['title-slide', 'content-slide']);
        expect(b.archetype).toBe('content-slide');
        expect(b.slots.body?.[0]).toEqual({ text: 'Kicker', bullet: false, bold: true });
    });

    it('puts two text columns into the two-column layout', async () => {
        const two = { kind: 'two-column', left: [bullets('a1', 'a2')], right: [para('b')] } as unknown as Block;
        const [s] = await plan(deckOf(slide({ type: 'content', title: 'Compare', blocks: [two] })));
        expect(s).toMatchObject({ archetype: 'content-two-column', layoutPath: layoutPath(4), slots: { left: [{ text: 'a1', bullet: true }, { text: 'a2', bullet: true }], right: [{ text: 'b', bullet: false }] } });
    });

    it('reserves a source band under the body and shrinks the placeholder frame', async () => {
        const [s] = await plan(deckOf(slide({ type: 'content', title: 'T', blocks: [para('Short')], sources: ['Survey, 2026'] })));
        expect(s.slots.bodyFrame?.cy).toBe(Math.round(5.2 * EMU_PER_IN) - SOURCE_BAND_EMU);
        expect(s.sourceBand).not.toBeNull();
        expect(s.sourceBand!.y).toBeLessThanOrEqual(1.5 + 5.2);
    });

    it('maps a section to the divider and a closing slide to the end slide', async () => {
        const out = await plan(deckOf(
            slide({ type: 'section', title: 'Part two' }),
            slide({ type: 'closing', title: 'Thank you' }),
        ));
        expect(out.map((o) => [o.archetype, o.part])).toEqual([['section-divider', 'main'], ['end-slide', 'end']]);
        expect(out[1].extraNotes).toBe('Thank you');
        expect(out[1].notices.join(' ')).toMatch(/notes/);
    });

    it('keeps a closing subtitle on an end layout with a title, even when the slide has no title', async () => {
        const { profile, inspection } = await scannedProfile();
        // An end slide bound to a layout with a title placeholder (the divider's layout serves).
        const layout = inspection.layouts.find((l) => l.path === profile.bindings['section-divider']!.layoutPath)!;
        const endBinding = bindLayoutAs('end-slide', layout);
        expect(endBinding?.slots.title).toBeDefined();
        const p = { ...profile, bindings: { ...profile.bindings, 'end-slide': endBinding! } };
        const r = planTemplateSlides(deckOf(slide({ type: 'closing', title: '', subtitle: 'Questions welcome' })), p, inspection, 12);
        if (!r.ok) throw new Error(r.error);
        const end = r.value.plan[r.value.plan.length - 1];
        expect(end.archetype).toBe('end-slide');
        expect(end.slots.title).toBe('Questions welcome');
    });

    it('puts closing content on a content slide before the end slide', async () => {
        const out = await plan(deckOf(slide({ type: 'closing', title: 'Next steps', blocks: [bullets('Decide', 'Fund')] })));
        expect(out.map((o) => [o.archetype, o.part, o.sourceIndex])).toEqual([['content-slide', 'main', 0], ['end-slide', 'end', 0]]);
        expect(out[0].slots.title).toBe('Next steps');
    });

    it('falls back to the cover for sections and closings when only the required layouts are bound', async () => {
        const out = await plan(deckOf(slide({ type: 'section', title: 'Part two' }), slide({ type: 'closing', title: 'End' })), ['title-slide', 'content-slide']);
        expect(out.map((o) => o.archetype)).toEqual(['title-slide', 'title-slide']);
        expect(out[0].notices.join(' ')).toMatch(/no section-divider layout/);
    });

    it('moves cover blocks to a content slide after the cover', async () => {
        const out = await plan(deckOf(slide({ type: 'title', title: 'Deck', blocks: [para('Context')] })));
        expect(out.map((o) => o.archetype)).toEqual(['title-slide', 'content-slide']);
        expect(out[1].slots.body).toEqual([{ text: 'Context', bullet: false }]);
    });

    it('keeps every title, subtitle and block exactly once (coverage invariant)', async () => {
        const two = { kind: 'two-column', left: [para('L')], right: [table] } as unknown as Block;
        const twoText = { kind: 'two-column', left: [bullets('l1', 'l2')], right: [para('r1')] } as unknown as Block;
        const long = bullets(...Array.from({ length: 40 }, (_, i) => `Long point ${i} that wraps across the body width more than once`));
        const deck = deckOf(
            slide({ type: 'title', title: 'Cover', subtitle: 'Sub', blocks: [para('c1')] }),
            slide({ type: 'section', title: 'Sec', subtitle: 'S2' }),
            slide({ type: 'content', title: 'A', subtitle: 'K', blocks: [bullets('x', 'y'), table] }),
            slide({ type: 'content', title: 'B', blocks: [two] }),
            slide({ type: 'content', title: 'C', subtitle: 'K2', blocks: [twoText] }),
            slide({ type: 'content', title: 'D', blocks: [long], sources: ['Survey'] }),
            slide({ type: 'closing', title: 'Bye', subtitle: 'See you', blocks: [para('cta')] }),
            slide({ type: 'closing', title: 'Thanks', subtitle: 'All' }),
        );
        const leaves = (b: Block): string[] => {
            const x = b as unknown as { kind: string; text?: string; items?: string[]; left?: Block[]; right?: Block[] };
            if (x.kind === 'two-column') return [...(x.left ?? []).flatMap(leaves), ...(x.right ?? []).flatMap(leaves)];
            if (x.kind === 'bullets') return x.items ?? [];
            if (x.text !== undefined) return [x.text];
            return [JSON.stringify(b)];
        };
        const expected: string[] = [];
        for (const sl of deck.slides) expected.push(...[sl.title, sl.subtitle].filter((v): v is string => !!v), ...sl.blocks.flatMap(leaves));
        const out = await plan(deck);
        const actual: string[] = [];
        for (const o of out) {
            for (const v of [o.slots.title, o.slots.subtitle]) if (v) actual.push(...v.split('\n'));
            if (o.extraNotes) actual.push(...o.extraNotes.split(' — '));
            for (const p of [...(o.slots.body ?? []), ...(o.slots.left ?? []), ...(o.slots.right ?? [])]) actual.push(p.text);
            actual.push(...o.blocks.flatMap(leaves));
            if (o.extraNotes) expect(o.notices.join(' ')).toMatch(/notes/);
        }
        expect(actual.sort()).toEqual(expected.sort());
        expect(new Set(out.map((o) => o.sourceIndex))).toEqual(new Set(deck.slides.map((_, i) => i)));
    });

    it('refuses a profile whose required layouts cannot be used', async () => {
        const { profile, inspection } = await scannedProfile();
        const broken = { ...profile, bindings: { ...profile.bindings, 'content-slide': { ...profile.bindings['content-slide']!, layoutPath: 'ppt/slideLayouts/missing.xml' } } };
        expect(planTemplateSlides(deckOf(slide({ type: 'content', title: 'x' })), broken, inspection, 12)).toEqual({ ok: false, error: 'slide-template-not-confirmed' });
    });
});

describe('text fitting', () => {
    it('measures at the placeholder size and never below the body floor', async () => {
        const { inspection } = await scannedProfile();
        const body = inspection.layouts[1].placeholders.find((p) => p.key === 'obj:10')!;
        const paras = textParas([bullets(...Array.from({ length: 12 }, () => 'A line of text'))]);
        expect(fitsPlaceholder(paras, body, 12, false)).toBe(true);
        expect(fitsPlaceholder(paras, body, 40, false)).toBe(false);
    });
});

describe('two columns with a subtitle and no subtitle slot', () => {
    it('checks the fit of the left column including the subtitle it receives', async () => {
        const { profile, inspection } = await scannedProfile();
        const two = profile.bindings['content-two-column']!;
        const noSub = { ...profile, bindings: { ...profile.bindings, 'content-subtitle': undefined, 'content-two-column': { ...two, slots: { title: two.slots.title, 'body-left': two.slots['body-left'], 'body-right': two.slots['body-right'] } } } };
        const left = inspection.layouts.find((l) => l.path === two.layoutPath)!.placeholders.find((p) => p.key === two.slots['body-left'])!;
        // Fill the left column to just under its height, then add a long subtitle that tips it over.
        const lines: string[] = [];
        while (fitsPlaceholder(textParas([bullets(...lines, 'Another line of text')]), left, 12, false)) lines.push('Another line of text');
        const subtitle = 'A subtitle long enough to wrap onto several lines of the narrow left column, '.repeat(3);
        expect(fitsPlaceholder(textParas([bullets(...lines)]), left, 12, false)).toBe(true);
        const block = { kind: 'two-column', left: [bullets(...lines)], right: [para('b')] } as unknown as Block;
        const r = planTemplateSlides(deckOf(slide({ type: 'content', title: 'T', subtitle, blocks: [block] })), noSub, inspection, 12);
        if (!r.ok) throw new Error(r.error);
        expect(r.value.plan[0].archetype).toBe('content-slide');
        expect(r.value.plan[0].slots.left).toBeUndefined();
    });
});
