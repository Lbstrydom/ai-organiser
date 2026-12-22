/**
 * The output-slide plan: which template layout each deck slide becomes, what goes into the layout's real
 * placeholders, and which blocks the renderer draws inside the body area. The renderer draws exactly this list and the
 * package writer checks against it, so the two can never disagree about slide count or layouts.
 *
 * Coverage invariant: every source title, subtitle and block appears in exactly one output slide, or in the notes
 * with a notice. Every fallback carries a notice; nothing is dropped silently.
 *
 * Pure: no Obsidian imports.
 */
import { err, ok, type Result } from '../../core/result';
import type { Block, SlideDeckIr, SlideIr } from '../presentationIr/slideIr';
import { estimateTextHeight } from '../presentationIr/irLayout';
import {
    ARCHETYPES, EMU_PER_IN, SOURCE_BAND_EMU, MIN_BODY_H_EMU, MIN_BODY_W_EMU, availableArchetypes, findLayout, placeholderOf, usableBodyRect,
    type ArchetypeBinding, type ArchetypeId, type InspectedPlaceholder, type Rect, type TemplateInspection, type TemplateProfile,
} from './templateTypes';

/** One paragraph written into a placeholder. */
export interface TextPara { text: string; bullet: boolean; ordered?: boolean; bold?: boolean }

export interface OutputSlots {
    title?: string;
    subtitle?: string;
    body?: TextPara[];
    left?: TextPara[];
    right?: TextPara[];
    /** An explicit frame for the body placeholder (EMU): set when the source band is reserved under it. */
    bodyFrame?: Rect;
}

/** A rectangle in inches on the template's slide. */
export interface RectIn { x: number; y: number; w: number; h: number }

export interface OutputSlide {
    sourceIndex: number;
    /** 'end' for the brand end slide appended after a closing slide's content. */
    part: 'main' | 'end';
    archetype: ArchetypeId;
    layoutPath: string;
    slots: OutputSlots;
    /** Blocks the renderer draws inside `bodyRect` (empty when everything sits in placeholders). */
    blocks: Block[];
    /** Where drawn blocks go (inches); null when the layout has no body region. */
    bodyRect: RectIn | null;
    /** The band under the body for the source line (inches); null when the slide has no sources or no body. */
    sourceBand: RectIn | null;
    /** Text moved into the speaker notes (with a notice). */
    extraNotes?: string;
    notices: string[];
}

export interface TemplateRenderTarget {
    slideSizeIn: { w: number; h: number };
    plan: OutputSlide[];
}

/** The size text is set at when neither the layout nor the master says. */
export const DEFAULT_PLACEHOLDER_PT = 18;

const TEXT_KINDS = new Set(['paragraph', 'bullets', 'subhead', 'heading']);
const isTextOnly = (blocks: readonly Block[]): boolean => blocks.length > 0 && blocks.every((b) => TEXT_KINDS.has(b.kind));

const toIn = (r: Rect): RectIn => ({ x: r.x / EMU_PER_IN, y: r.y / EMU_PER_IN, w: r.cx / EMU_PER_IN, h: r.cy / EMU_PER_IN });

export function textParas(blocks: readonly Block[]): TextPara[] {
    const out: TextPara[] = [];
    for (const b of blocks) {
        if (b.kind === 'paragraph') out.push({ text: b.text, bullet: false, ...(b.emphasis ? { bold: true } : {}) });
        else if (b.kind === 'subhead' || b.kind === 'heading') out.push({ text: b.text, bullet: false, bold: true });
        else if (b.kind === 'bullets') for (const item of b.items) out.push({ text: item, bullet: true, ...(b.ordered ? { ordered: true } : {}) });
    }
    return out;
}

/** Whether paragraphs fit a placeholder at its own size (never below the body floor), less the source band. */
export function fitsPlaceholder(paras: readonly TextPara[], p: InspectedPlaceholder, minBodyPt: number, band: boolean): boolean {
    const w = (p.rect.cx - p.insets.l - p.insets.r) / EMU_PER_IN;
    const h = (p.rect.cy - p.insets.t - p.insets.b - (band ? SOURCE_BAND_EMU : 0)) / EMU_PER_IN;
    if (w <= 0 || h <= 0) return false;
    const pt = Math.max(p.sizePt ?? DEFAULT_PLACEHOLDER_PT, minBodyPt);
    const needed = paras.reduce((sum, para) => sum + estimateTextHeight((para.bullet ? '•  ' : '') + para.text, para.bullet ? w - 0.3 : w, pt), 0);
    return needed <= h;
}

interface Env {
    profile: TemplateProfile;
    inspection: TemplateInspection;
    available: Set<ArchetypeId>;
    minBodyPt: number;
}

const hasFooter = (s: SlideIr): boolean => (s.sources?.length ?? 0) > 0 || (s.footnotes?.length ?? 0) > 0;

function bound(env: Env, a: ArchetypeId): ArchetypeBinding | undefined {
    return env.available.has(a) ? env.profile.bindings[a] : undefined;
}

function bodyPlaceholder(env: Env, b: ArchetypeBinding): InspectedPlaceholder | undefined {
    const layout = findLayout(env.inspection, b.layoutPath);
    return layout ? placeholderOf(layout, b.slots.body) : undefined;
}

/** Body rect and source band for drawn content on a binding's body placeholder. */
function drawArea(env: Env, a: ArchetypeId, b: ArchetypeBinding, band: boolean): { bodyRect: RectIn | null; sourceBand: RectIn | null } {
    const p = bodyPlaceholder(env, b);
    if (!p) return { bodyRect: null, sourceBand: null };
    const r = usableBodyRect(p, band && ARCHETYPES[a].content);
    const bodyRect = toIn(r);
    const sourceBand = band ? { x: bodyRect.x, y: bodyRect.y + bodyRect.h, w: bodyRect.w, h: SOURCE_BAND_EMU / EMU_PER_IN } : null;
    return { bodyRect, sourceBand };
}

function entry(source: number, a: ArchetypeId, b: ArchetypeBinding, part: 'main' | 'end' = 'main'): OutputSlide {
    return { sourceIndex: source, part, archetype: a, layoutPath: b.layoutPath, slots: {}, blocks: [], bodyRect: null, sourceBand: null, notices: [] };
}

/** Puts a content slide's blocks into the body placeholder when they are plain text that fits, else draws them. */
function fillBody(env: Env, out: OutputSlide, b: ArchetypeBinding, blocks: Block[], leadSubtitle: string | undefined, band: boolean): void {
    const p = bodyPlaceholder(env, b);
    const withLead = leadSubtitle ? [{ kind: 'subhead', text: leadSubtitle } as Block, ...blocks] : blocks;
    if (p && isTextOnly(withLead)) {
        const paras = textParas(withLead);
        if (fitsPlaceholder(paras, p, env.minBodyPt, band)) {
            out.slots.body = paras;
            if (band) out.slots.bodyFrame = { ...p.rect, cy: p.rect.cy - SOURCE_BAND_EMU };
            const area = drawArea(env, out.archetype, b, band);
            out.sourceBand = area.sourceBand;
            return;
        }
        out.notices.push('template: the text did not fit the layout\'s text box, so it is drawn instead');
    }
    Object.assign(out, drawArea(env, out.archetype, b, band));
    out.blocks = withLead;
}

function heroSlide(env: Env, i: number, s: SlideIr, prefer: ArchetypeId): OutputSlide[] {
    const a: ArchetypeId = bound(env, prefer) ? prefer : 'title-slide';
    const b = bound(env, a) as ArchetypeBinding;
    const out = entry(i, a, b);
    if (a !== prefer) out.notices.push(`template: no ${prefer} layout, so the cover layout is used`);
    if (s.title) out.slots.title = s.title;
    if (s.subtitle) {
        if (b.slots.subtitle) out.slots.subtitle = s.subtitle;
        else out.slots.title = [s.title, s.subtitle].filter(Boolean).join('\n');
    }
    if (s.blocks.length === 0) return [out];
    // The cover has no text region: its blocks go on a content slide right after it.
    const content = bound(env, 'content-slide') as ArchetypeBinding;
    const next = entry(i, 'content-slide', content);
    next.notices.push('template: this slide\'s content continues on a content slide after the cover');
    fillBody(env, next, content, s.blocks, undefined, hasFooter(s));
    return [out, next];
}

function contentSlide(env: Env, i: number, s: SlideIr): OutputSlide[] {
    const band = hasFooter(s);
    const two = s.blocks.length === 1 && s.blocks[0].kind === 'two-column' ? s.blocks[0] : null;
    const twoBinding = bound(env, 'content-two-column');
    if (two && twoBinding && isTextOnly(two.left) && isTextOnly(two.right)) {
        const layout = findLayout(env.inspection, twoBinding.layoutPath);
        const l = layout ? placeholderOf(layout, twoBinding.slots['body-left']) : undefined;
        const r = layout ? placeholderOf(layout, twoBinding.slots['body-right']) : undefined;
        // The exact paragraphs each column will hold, the subtitle included when it has no slot of its own, are what is measured.
        const subtitleInLeft = !!s.subtitle && !twoBinding.slots.subtitle;
        const left = [...(subtitleInLeft ? [{ text: s.subtitle as string, bullet: false, bold: true }] : []), ...textParas(two.left)];
        const right = textParas(two.right);
        if (l && r && !band && fitsPlaceholder(left, l, env.minBodyPt, false) && fitsPlaceholder(right, r, env.minBodyPt, false)) {
            const out = entry(i, 'content-two-column', twoBinding);
            if (s.title) out.slots.title = s.title;
            if (s.subtitle && !subtitleInLeft) out.slots.subtitle = s.subtitle;
            out.slots.left = left;
            out.slots.right = right;
            return [out];
        }
    }
    const subBinding = s.subtitle ? bound(env, 'content-subtitle') : undefined;
    const a: ArchetypeId = subBinding ? 'content-subtitle' : 'content-slide';
    const b = subBinding ?? (bound(env, 'content-slide') as ArchetypeBinding);
    const out = entry(i, a, b);
    if (s.title) out.slots.title = s.title;
    if (subBinding && s.subtitle) out.slots.subtitle = s.subtitle;
    fillBody(env, out, b, s.blocks, subBinding ? undefined : s.subtitle, band);
    return [out];
}

function closingSlide(env: Env, i: number, s: SlideIr): OutputSlide[] {
    const end = bound(env, 'end-slide');
    if (!end) return heroSlide(env, i, s, 'section-divider');
    const hasBlocks = s.blocks.length > 0;
    if (end.slots.title && (!hasBlocks || end.slots.body)) {
        const out = entry(i, 'end-slide', end);
        const words = [s.title, s.subtitle].filter(Boolean).join('\n');
        if (words) out.slots.title = words;
        if (hasBlocks) fillBody(env, out, end, s.blocks, undefined, false);
        return [out];
    }
    if (hasBlocks) {
        const content = bound(env, 'content-slide') as ArchetypeBinding;
        const body = entry(i, 'content-slide', content);
        if (s.title) body.slots.title = s.title;
        fillBody(env, body, content, s.blocks, s.subtitle, hasFooter(s));
        body.notices.push('template: the closing content sits on a content slide before the end slide');
        return [body, entry(i, 'end-slide', end, 'end')];
    }
    const out = entry(i, 'end-slide', end, 'end');
    const words = [s.title, s.subtitle].filter(Boolean).join(' — ');
    if (words) {
        out.extraNotes = words;
        out.notices.push('template: the end slide has no text box, so the closing words are in the notes');
    }
    return [out];
}

export function planTemplateSlides(deck: SlideDeckIr, profile: TemplateProfile, inspection: TemplateInspection, minBodyPt: number): Result<TemplateRenderTarget> {
    const available = availableArchetypes(profile, inspection);
    if (!available.has('title-slide') || !available.has('content-slide')) return err('slide-template-not-confirmed');
    const env: Env = { profile, inspection, available, minBodyPt };
    const plan: OutputSlide[] = [];
    deck.slides.forEach((s, i) => {
        if (s.type === 'title') plan.push(...heroSlide(env, i, s, 'title-slide'));
        else if (s.type === 'section') plan.push(...heroSlide(env, i, s, 'section-divider'));
        else if (s.type === 'closing') plan.push(...closingSlide(env, i, s));
        else plan.push(...contentSlide(env, i, s));
    });
    for (const o of plan) {
        if (o.blocks.length > 0 && (!o.bodyRect || o.bodyRect.w * EMU_PER_IN < MIN_BODY_W_EMU || o.bodyRect.h * EMU_PER_IN < MIN_BODY_H_EMU)) return err('slide-template-geometry');
    }
    const { cx, cy } = inspection.slideSize;
    return ok({ slideSizeIn: { w: cx / EMU_PER_IN, h: cy / EMU_PER_IN }, plan });
}
