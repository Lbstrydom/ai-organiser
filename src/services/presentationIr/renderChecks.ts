/**
 * Code-measured render checks (slide designer plan, sections 5 and 5.1).
 *
 * Reads the REAL layout of a rendered deck (`getBoundingClientRect`, scroll sizes, computed style,
 * hit tests) and reports defects a model cannot see: overflow, cut text, an over-long title, a
 * hidden source line, a font below the brand minimum, colliding blocks and a reading order that
 * differs from the visual one.
 *
 * Only elements stamped by `renderDeckToHtml(..., { markers: true })` are inspected
 * (`data-aio-slide` on the slide, `data-aio-role` on the parts), never CSS classes. Every rect is
 * normalised by the slide element's own rect (`x' = (x - slide.left) / s`, `s = slide.width / 1920`)
 * so the preview scale and scroll do not matter.
 *
 * Read-only apart from a temporary scroll for hit tests, which is restored. Never throws.
 * Needs a real layout engine: under jsdom every slide is unmeasurable and the result is
 * `unavailable`, which is the honest answer rather than a pass.
 */

export const RENDER_SLIDE_W = 1920;
export const RENDER_SLIDE_H = 1080;

export type RenderRule =
    | 'render-overflow'
    | 'render-clipped'
    | 'title-too-long'
    | 'source-hidden'
    | 'font-below-minimum'
    | 'block-collision'
    | 'reading-order';

export interface RenderFinding {
    slideId: string;
    slideIndex: number;
    rule: RenderRule;
    severity: 'HIGH' | 'MEDIUM' | 'LOW';
    issue: string;
    suggestion: string;
}

export interface RenderCheckContext {
    doc: Document;
    /** Minimum computed font size in logical (1920 px wide) pixels, per role family. */
    minFontPx?: { title?: number; body?: number; footnote?: number };
}

export interface RenderCheckResult {
    outcome: 'complete' | 'partial' | 'unavailable';
    findings: RenderFinding[];
    /** Ids of slides that could not be (fully) measured; they are never reported as a pass. */
    unmeasured?: string[];
    /** Number of marked slides found (absent when there were none). */
    slideCount?: number;
}

interface Box { l: number; t: number; r: number; b: number }

const TOL = 1;             // px of slack for sub-pixel layout
const COLLISION_TOL = 2;   // plan: overlap beyond 2 px
const ROW_TOL = 40;        // blocks whose tops differ by less than this count as one visual row

function roleOf(el: Element): string { return el.getAttribute('data-aio-role') ?? ''; }

function toBox(r: DOMRect | { left: number; top: number; right: number; bottom: number }, slide: DOMRect, s: number): Box {
    return { l: (r.left - slide.left) / s, t: (r.top - slide.top) / s, r: (r.right - slide.left) / s, b: (r.bottom - slide.top) / s };
}

/** Scroll-size slack: glyph ascent/descent can poke past a tight line box by a fraction of the font
 *  size without any text being lost, so a scroll excess below ~25% of the font size is not a finding. */
function scrollSlack(view: Window | null, el: Element): number {
    const fs = view ? Number.parseFloat(view.getComputedStyle(el).fontSize) : Number.NaN;
    return Math.max(1, Number.isFinite(fs) ? fs * 0.25 : 1);
}

function lineHeightPx(cs: CSSStyleDeclaration): number {
    const lh = Number.parseFloat(cs.lineHeight);
    if (Number.isFinite(lh) && lh > 0) return lh;
    const fs = Number.parseFloat(cs.fontSize);
    return (Number.isFinite(fs) && fs > 0 ? fs : 16) * 1.2;   // `normal`
}

const round = (n: number): number => Math.round(n);

class SlideMeasure {
    readonly findings: RenderFinding[] = [];
    /** Set when a part of this slide could not be measured (never counted as a pass). */
    unmeasurable = false;

    constructor(
        private readonly doc: Document,
        private readonly slide: HTMLElement,
        readonly slideId: string,
        readonly slideIndex: number,
        private readonly rect: DOMRect,
        private readonly s: number,
        private readonly minFont: NonNullable<RenderCheckContext['minFontPx']>,
    ) {}

    private add(rule: RenderRule, severity: RenderFinding['severity'], issue: string, suggestion: string): void {
        this.findings.push({ slideId: this.slideId, slideIndex: this.slideIndex, rule, severity, issue, suggestion });
    }

    private box(el: Element): Box { return toBox(el.getBoundingClientRect(), this.rect, this.s); }

    private roleEls(): HTMLElement[] {
        return Array.from(this.slide.querySelectorAll<HTMLElement>('[data-aio-role]'));
    }

    private topBlocks(): HTMLElement[] {
        return this.roleEls().filter((e) => roleOf(e) === 'block' && !e.parentElement?.closest('[data-aio-role="block"]'));
    }

    run(): void {
        const els = this.roleEls();
        const overflowed = new Set<HTMLElement>();
        for (const el of els) this.checkOverflow(el, overflowed);
        for (const el of els) this.checkClipped(el);
        for (const el of els) if (roleOf(el) === 'title') this.checkTitle(el);
        for (const el of els) if (roleOf(el) === 'source') this.checkSource(el);
        for (const el of els) this.checkFont(el);
        const blocks = this.topBlocks();
        this.checkCollision(blocks);
        this.checkReadingOrder(blocks);
    }

    private checkOverflow(el: HTMLElement, overflowed: Set<HTMLElement>): void {
        const role = roleOf(el);
        const b = this.box(el);
        if (b.r - b.l <= 0 && b.b - b.t <= 0) return;   // not rendered: source-hidden handles the source
        const reasons: string[] = [];
        if (b.l < -TOL || b.t < -TOL || b.r > RENDER_SLIDE_W + TOL || b.b > RENDER_SLIDE_H + TOL) reasons.push('extends past the slide');
        if (role === 'block' && el.parentElement && el.parentElement !== this.slide) {
            const p = this.box(el.parentElement);
            if (b.b > p.b + TOL || b.r > p.r + TOL) reasons.push('extends past the content area');
        }
        if (el.clientHeight > 0 && el.scrollHeight > el.clientHeight + scrollSlack(this.doc.defaultView, el)) reasons.push('its content is taller than its box');
        if (reasons.length === 0) return;
        overflowed.add(el);
        this.add('render-overflow', 'HIGH', `The ${role} ${reasons.join(' and ')}.`,
            role === 'block' ? 'Shorten or split this block, or move part of it to another slide.' : `Shorten the ${role} so it fits on the slide.`);
    }

    private checkClipped(el: HTMLElement): void {
        const b = this.box(el);
        if (b.r - b.l <= 0 && b.b - b.t <= 0) return;
        const view0 = this.doc.defaultView;
        // Text cut inside the element: a descendant that clips (overflow not visible) and holds more than it shows.
        if (view0) {
            for (const d of [el, ...Array.from(el.querySelectorAll<HTMLElement>('*'))]) {
                const dcs = view0.getComputedStyle(d);
                if (dcs.overflowX === 'visible' && dcs.overflowY === 'visible') continue;
                if (d.clientHeight > 0 && (d.scrollHeight > d.clientHeight + scrollSlack(view0, d) || d.scrollWidth > d.clientWidth + 1)) {
                    this.add('render-clipped', 'HIGH', `Text inside the ${roleOf(el)} is cut off by a clipping container.`,
                        'Give the text more room or shorten it so nothing is hidden.');
                    return;
                }
            }
        }
        for (let a = el.parentElement; a && a !== this.slide; a = a.parentElement) {
            const cs = this.doc.defaultView?.getComputedStyle(a);
            if (!cs) return;
            const clips = (v: string): boolean => v !== 'visible';
            if (!clips(cs.overflowX) && !clips(cs.overflowY)) continue;
            const sizeExceeds = a.scrollHeight > a.clientHeight + scrollSlack(this.doc.defaultView, a) || a.scrollWidth > a.clientWidth + 1;
            if (!sizeExceeds) continue;
            const ab = this.box(a);
            if (b.b > ab.b + TOL || b.r > ab.r + TOL || b.t < ab.t - TOL || b.l < ab.l - TOL) {
                this.add('render-clipped', 'HIGH', `Part of the ${roleOf(el)} is cut off by its container.`,
                    'Give the text more room or shorten it so nothing is hidden.');
                return;
            }
        }
    }

    private checkTitle(el: HTMLElement): void {
        const cs = this.doc.defaultView?.getComputedStyle(el);
        if (!cs) { this.unmeasurable = true; return; }
        const b = this.box(el);
        const lh = lineHeightPx(cs);
        const lines = round((b.b - b.t) / lh);
        if (lines > 2) this.add('title-too-long', 'MEDIUM', `The title runs to ${lines} lines.`, 'Shorten the title to at most two lines.');
    }

    private checkSource(el: HTMLElement): void {
        const view = this.doc.defaultView;
        if (!view || typeof this.doc.elementFromPoint !== 'function') { this.unmeasurable = true; return; }
        const hidden = (why: string): void => this.add('source-hidden', 'HIGH', `The source line is ${why}.`,
            'Make sure the source line sits inside the slide, uncovered and unclipped.');
        const b = this.box(el);
        if (b.r - b.l <= 0 || b.b - b.t <= 0) { hidden('not visible'); return; }
        if (b.l < -TOL || b.t < -TOL || b.r > RENDER_SLIDE_W + TOL || b.b > RENDER_SLIDE_H + TOL) { hidden('outside the slide'); return; }
        // Laid out and hit-testable is not painted: an invisible or fully transparent line, or one
        // inside a transparent ancestor, is hidden too (audit C r2 H4).
        const own = view.getComputedStyle(el);
        if (own.visibility !== 'visible' || /rgba\([^)]*,\s*0\)$|transparent/.test(own.color)) { hidden('not painted'); return; }
        for (let a: HTMLElement | null = el; a; a = a.parentElement) {
            if (parseFloat(view.getComputedStyle(a).opacity) <= 0.01) { hidden('not painted'); return; }
        }

        const origX = view.scrollX; const origY = view.scrollY;
        try {
            // Bring the line into the viewport (restored in `finally`) so it can be hit-tested.
            const r0 = el.getBoundingClientRect();
            const dx = r0.left < 0 ? r0.left - 8 : (r0.right > view.innerWidth ? r0.right - view.innerWidth + 8 : 0);
            const dy = r0.top < 0 ? r0.top - 8 : (r0.bottom > view.innerHeight ? r0.bottom - view.innerHeight + 8 : 0);
            if (dx !== 0 || dy !== 0) view.scrollBy(dx, dy);
            const range = this.doc.createRange();
            range.selectNodeContents(el);
            const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
            if (rects.length === 0) { hidden('empty or not painted'); return; }
            for (const r of rects) {
                const y = r.top + r.height / 2;
                for (const x of [r.left + 1, r.left + r.width / 2, r.right - 1]) {
                    if (x < 0 || y < 0 || x >= view.innerWidth || y >= view.innerHeight) { this.unmeasurable = true; return; }
                    const hit = this.doc.elementFromPoint(x, y);
                    if (!hit) { this.unmeasurable = true; return; }
                    if (!el.contains(hit)) { hidden('covered or clipped by another element'); return; }
                }
            }
        } finally {
            view.scrollTo(origX, origY);
        }
    }

    private checkFont(el: HTMLElement): void {
        const role = roleOf(el);
        const min = role === 'title' ? this.minFont.title
            : (role === 'footnote' || role === 'source' || role === 'chart-label') ? this.minFont.footnote
                : this.minFont.body;
        if (min === undefined) return;
        const view = this.doc.defaultView;
        if (!view) return;
        const walker = this.doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
        let smallest = Number.POSITIVE_INFINITY;
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.textContent?.trim() || !n.parentElement) continue;
            // Text inside a nested marked element is measured under its own role (audit C r3 M1/M7).
            if (n.parentElement.closest('[data-aio-role]') !== el) continue;
            const fs = Number.parseFloat(view.getComputedStyle(n.parentElement).fontSize);
            if (Number.isFinite(fs) && fs < smallest) smallest = fs;
        }
        if (smallest < min - 0.01) {
            this.add('font-below-minimum', 'MEDIUM', `Text in the ${role} is ${Math.round(smallest * 10) / 10} px, below the ${min} px minimum.`,
                'Increase the font size or reduce the amount of text.');
        }
    }

    private checkCollision(blocks: HTMLElement[]): void {
        const boxes = blocks.map((e) => this.box(e));
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                const a = boxes[i]; const c = boxes[j];
                const w = Math.min(a.r, c.r) - Math.max(a.l, c.l);
                const h = Math.min(a.b, c.b) - Math.max(a.t, c.t);
                if (w > COLLISION_TOL && h > COLLISION_TOL) {
                    this.add('block-collision', 'MEDIUM', `Blocks ${i + 1} and ${j + 1} overlap.`, 'Move or resize the blocks so they do not overlap.');
                }
            }
        }
    }

    private checkReadingOrder(blocks: HTMLElement[]): void {
        const boxes = blocks.map((e) => this.box(e));
        for (let i = 0; i + 1 < boxes.length; i++) {
            const a = boxes[i]; const c = boxes[i + 1];
            const above = c.b <= a.t + COLLISION_TOL;
            const sameRowLeft = Math.abs(c.t - a.t) <= ROW_TOL && c.r <= a.l + COLLISION_TOL;
            if (above || sameRowLeft) {
                this.add('reading-order', 'LOW', `Block ${i + 2} is read after block ${i + 1} but sits ${above ? 'above' : 'to the left of'} it.`,
                    'Put the blocks in top-to-bottom, left-to-right order.');
                return;
            }
        }
    }
}

/** Run every render check on the slides stamped with `data-aio-slide`. Never throws. */
export function runRenderChecks(ctx: RenderCheckContext): RenderCheckResult {
    try {
        const slides = Array.from(ctx.doc.querySelectorAll<HTMLElement>('[data-aio-slide]'));
        if (slides.length === 0) return { outcome: 'unavailable', findings: [] };
        const findings: RenderFinding[] = [];
        const unmeasured: string[] = [];
        slides.forEach((slide, i) => {
            const slideId = slide.getAttribute('data-aio-slide') ?? '';
            const idx = Number.parseInt(slide.getAttribute('data-slide-index') ?? '', 10);
            const slideIndex = Number.isFinite(idx) ? idx : i;
            try {
                const rect = slide.getBoundingClientRect();
                if (!(rect.width > 0) || !(rect.height > 0)) { unmeasured.push(slideId); return; }
                const m = new SlideMeasure(ctx.doc, slide, slideId, slideIndex, rect, rect.width / RENDER_SLIDE_W, ctx.minFontPx ?? {});
                m.run();
                findings.push(...m.findings);
                if (m.unmeasurable) unmeasured.push(slideId);
            } catch {
                unmeasured.push(slideId);
            }
        });
        const slideCount = slides.length;
        if (unmeasured.length === slides.length && findings.length === 0) return { outcome: 'unavailable', findings, unmeasured, slideCount };
        return { outcome: unmeasured.length > 0 ? 'partial' : 'complete', findings, ...(unmeasured.length > 0 ? { unmeasured } : {}), slideCount };
    } catch {
        return { outcome: 'unavailable', findings: [] };
    }
}
