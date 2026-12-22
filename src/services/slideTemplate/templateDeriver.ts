/**
 * Proposes which template layout serves each slide kind, and which placeholder holds each role. A port of
 * storyline's manifest deriver: placeholders are classified, then ordered rules pick the first matching layout per
 * archetype. Every optional proposal and the cover are guesses the user confirms in the review window.
 *
 * Pure: no Obsidian imports, no I/O.
 */
import { err, ok, type Result } from '../../core/result';
import {
    ARCHETYPE_IDS, checkBinding, themeOfLayout,
    type ArchetypeBinding, type ArchetypeId, type InspectedLayout, type InspectedPlaceholder, type SlotRole, type TemplateInspection,
} from './templateTypes';

export type ReviewReason = 'no-title' | 'ambiguous-body' | 'untyped-and-unindexed-placeholder' | 'archetype-guess';

export interface ReviewNote { archetype?: ArchetypeId; layoutPath: string; reason: ReviewReason }

export interface Derivation {
    bindings: Partial<Record<ArchetypeId, ArchetypeBinding>>;
    review: ReviewNote[];
}

type Klass = 'title' | 'body' | 'chrome' | 'other';
const TITLE_TYPES = new Set(['title', 'ctrTitle']);
const BODY_TYPES = new Set(['body', 'subTitle', 'obj', 'tbl', 'chart', 'clipArt', 'dgm', 'media', 'pic']);
const CHROME_TYPES = new Set(['ftr', 'dt', 'sldNum', 'hdr']);
/** A body-like placeholder no taller than this is a one-line strip, not a region. */
export const STRIP_MAX_EMU = 600_000;
/** Two regions are side by side when their tops are this close. */
const SIDE_BY_SIDE_EMU = 100_000;

export function classify(type: string | null): Klass {
    if (type === null) return 'body';
    if (TITLE_TYPES.has(type)) return 'title';
    if (BODY_TYPES.has(type)) return 'body';
    if (CHROME_TYPES.has(type)) return 'chrome';
    return 'other';
}

interface Shape {
    titles: InspectedPlaceholder[];
    bodies: InspectedPlaceholder[];
    strips: InspectedPlaceholder[];
    /** Text regions: body-like, taller than a strip, not a picture or a subtitle. */
    regions: InspectedPlaceholder[];
    pictures: InspectedPlaceholder[];
    nonChrome: number;
}

function shapeOf(layout: InspectedLayout): Shape {
    const titles = layout.placeholders.filter((p) => classify(p.type) === 'title');
    const bodies = layout.placeholders.filter((p) => classify(p.type) === 'body');
    const strips = bodies.filter((p) => p.type !== 'pic' && p.rect.cy <= STRIP_MAX_EMU);
    const regions = bodies.filter((p) => p.type !== 'pic' && p.type !== 'subTitle' && p.rect.cy > STRIP_MAX_EMU);
    const pictures = bodies.filter((p) => p.type === 'pic');
    const nonChrome = layout.placeholders.filter((p) => classify(p.type) !== 'chrome').length;
    return { titles, bodies, strips, regions, pictures, nonChrome };
}

const area = (p: InspectedPlaceholder): number => p.rect.cx * p.rect.cy;
const largest = (ps: InspectedPlaceholder[]): InspectedPlaceholder => ps.reduce((a, b) => (area(b) > area(a) ? b : a));

const binding = (layout: InspectedLayout, slots: Partial<Record<SlotRole, string>>): ArchetypeBinding => ({ layoutPath: layout.path, layoutName: layout.name, slots });

/** Rule 1: an end slide has no non-chrome placeholder and a closing-like name. */
function endRule(l: InspectedLayout, s: Shape): ArchetypeBinding | null {
    return /\bend\b|closing|thank/i.test(l.name) && s.nonChrome === 0 ? binding(l, {}) : null;
}

/** Rule 2: a divider is one title, a divider-like name, no text region. */
function dividerRule(l: InspectedLayout, s: Shape): ArchetypeBinding | null {
    if (s.titles.length !== 1 || !/divid|section/i.test(l.name) || s.regions.length > 0) return null;
    const subtitle = s.strips.length === 1 ? { subtitle: s.strips[0].key } : {};
    return binding(l, { title: s.titles[0].key, ...subtitle });
}

/** Rule 3: a cover is a centred title with one subtitle and at most one strip besides. */
function coverRule(l: InspectedLayout, s: Shape): ArchetypeBinding | null {
    if (/divid|section/i.test(l.name)) return null;
    if (s.titles.length !== 1 || s.titles[0].type !== 'ctrTitle') return null;
    const subs = s.bodies.filter((p) => p.type === 'subTitle');
    const others = s.bodies.filter((p) => p.type !== 'subTitle');
    if (subs.length !== 1 || others.length > 1 || others.some((p) => p.type === 'pic' || p.rect.cy > STRIP_MAX_EMU)) return null;
    return binding(l, { title: s.titles[0].key, subtitle: subs[0].key, ...(others[0] ? { caption: others[0].key } : {}) });
}

/** Rule 3 fallback: one title and no body at all. */
function plainTitleRule(l: InspectedLayout, s: Shape): ArchetypeBinding | null {
    return s.titles.length === 1 && s.bodies.length === 0 ? binding(l, { title: s.titles[0].key }) : null;
}

/** Rule 4: one title and exactly one text region (preferred). */
function plainContentRule(l: InspectedLayout, s: Shape): ArchetypeBinding | null {
    if (s.titles.length !== 1 || s.regions.length !== 1 || s.pictures.length > 0) return null;
    if (s.bodies.length - s.strips.length !== 1) return null;
    return binding(l, { title: s.titles[0].key, body: s.regions[0].key });
}

/** Rule 4 fallback: one title and any body; the largest is used and the choice is flagged. */
function anyContentRule(l: InspectedLayout, s: Shape): ArchetypeBinding | null {
    // A subtitle or a one-line strip is never a content body.
    const candidates = s.regions;
    if (s.titles.length !== 1 || candidates.length === 0) return null;
    return binding(l, { title: s.titles[0].key, body: largest(candidates).key });
}

/** Rule 5: one title, one strip, one region, no picture. */
function subtitleRule(l: InspectedLayout, s: Shape): ArchetypeBinding | null {
    if (s.titles.length !== 1 || s.strips.length !== 1 || s.regions.length !== 1 || s.pictures.length > 0) return null;
    return binding(l, { title: s.titles[0].key, subtitle: s.strips[0].key, body: s.regions[0].key });
}

/** Rule 6: one title, two regions side by side, no picture. */
function twoColumnRule(l: InspectedLayout, s: Shape): ArchetypeBinding | null {
    if (s.titles.length !== 1 || s.regions.length !== 2 || s.pictures.length > 0) return null;
    const [a, b] = [...s.regions].sort((x, y) => x.rect.x - y.rect.x);
    if (Math.abs(a.rect.y - b.rect.y) >= SIDE_BY_SIDE_EMU || a.rect.x + a.rect.cx > b.rect.x) return null;
    const subtitle = s.strips.length === 1 ? { subtitle: s.strips[0].key } : {};
    return binding(l, { title: s.titles[0].key, 'body-left': a.key, 'body-right': b.key, ...subtitle });
}

type Rule = (l: InspectedLayout, s: Shape) => ArchetypeBinding | null;

/** The ordered rules per archetype: the first rule that matches any layout wins, layouts in package order. */
const RULES: Readonly<Record<ArchetypeId, readonly Rule[]>> = {
    'end-slide': [endRule],
    'section-divider': [dividerRule],
    'title-slide': [coverRule, plainTitleRule],
    'content-slide': [plainContentRule, anyContentRule],
    'content-subtitle': [subtitleRule],
    'content-two-column': [twoColumnRule],
};

interface Candidate { binding: ArchetypeBinding; rule: number }

/** Every structural match for an archetype, in rule order then package order (the order of preference). */
function candidates(layouts: InspectedLayout[], shapes: Map<string, Shape>, rules: readonly Rule[]): Candidate[] {
    const out: Candidate[] = [];
    for (let i = 0; i < rules.length; i++) {
        for (const l of layouts) {
            const b = rules[i](l, shapes.get(l.path) as Shape);
            if (b) out.push({ binding: b, rule: i });
        }
    }
    return out;
}

export function deriveBindings(inspection: TemplateInspection): Result<Derivation> {
    const shapes = new Map(inspection.layouts.map((l) => [l.path, shapeOf(l)] as const));
    const themeOf = (b: ArchetypeBinding): string | null => {
        const l = inspection.layouts.find((x) => x.path === b.layoutPath);
        return l ? themeOfLayout(inspection, l) : null;
    };
    // A candidate counts only if it is usable as bound (size, roles, colour map) and shares the content layout's
    // theme (D11); the first such candidate in preference order wins, so package order never hides a usable layout.
    const usable = (a: ArchetypeId, theme: string | null) => (c: Candidate): boolean =>
        checkBinding(a, c.binding, inspection).length === 0 && themeOf(c.binding) === theme;
    const all = Object.fromEntries(ARCHETYPE_IDS.map((a) => [a, candidates(inspection.layouts, shapes, RULES[a])])) as Record<ArchetypeId, Candidate[]>;
    let content: Candidate | undefined;
    let cover: Candidate | undefined;
    for (const c of all['content-slide'].filter((x) => checkBinding('content-slide', x.binding, inspection).length === 0)) {
        const theme = themeOf(c.binding);
        const t = all['title-slide'].find(usable('title-slide', theme));
        if (t) { content = c; cover = t; break; }
    }
    if (!content || !cover) return err('slide-template-no-layouts');
    const theme = themeOf(content.binding);
    const chosen: Partial<Record<ArchetypeId, Candidate>> = { 'content-slide': content, 'title-slide': cover };
    for (const a of ARCHETYPE_IDS) {
        if (chosen[a]) continue;
        const c = all[a].find(usable(a, theme));
        if (c) chosen[a] = c;
    }
    const bindings: Partial<Record<ArchetypeId, ArchetypeBinding>> = {};
    const review: ReviewNote[] = [];
    for (const a of ARCHETYPE_IDS) {
        const c = chosen[a];
        if (!c) continue;
        const b = c.binding;
        bindings[a] = b;
        if (a === 'content-slide' && c.rule > 0) review.push({ archetype: a, layoutPath: b.layoutPath, reason: 'ambiguous-body' });
        if (a !== 'content-slide') review.push({ archetype: a, layoutPath: b.layoutPath, reason: 'archetype-guess' });
        const layout = inspection.layouts.find((l) => l.path === b.layoutPath) as InspectedLayout;
        const sh = shapes.get(layout.path) as Shape;
        if (layout.placeholders.some((p) => p.type === null && p.idx === null)) review.push({ archetype: a, layoutPath: layout.path, reason: 'untyped-and-unindexed-placeholder' });
        if (b.slots.title !== undefined && sh.titles.length !== 1) review.push({ archetype: a, layoutPath: layout.path, reason: 'no-title' });
    }
    return ok({ bindings, review });
}

/**
 * The role → placeholder assignment for a layout the user picked by hand, using the same rules restricted to that
 * layout. Null when the layout cannot serve the archetype.
 */
export function bindLayoutAs(archetype: ArchetypeId, layout: InspectedLayout): ArchetypeBinding | null {
    const s = shapeOf(layout);
    for (const rule of RULES[archetype]) {
        const b = rule(layout, s);
        if (b) return b;
    }
    // A hand pick may be named anything: the name tests are dropped, the shape tests kept (no content region on a
    // cover, a divider or an end slide, which have nowhere to put content).
    if (s.regions.length > 0 || (s.pictures.length > 0 && archetype !== 'end-slide')) return null;
    if (archetype === 'end-slide') return s.titles.length <= 1 ? binding(layout, s.titles.length === 1 ? { title: s.titles[0].key } : {}) : null;
    if (archetype === 'section-divider' && s.titles.length === 1) return binding(layout, { title: s.titles[0].key, ...(s.strips.length === 1 ? { subtitle: s.strips[0].key } : {}) });
    if (archetype === 'title-slide' && s.titles.length === 1) {
        const sub = s.bodies.find((p) => p.type === 'subTitle') ?? (s.strips.length === 1 ? s.strips[0] : undefined);
        return binding(layout, { title: s.titles[0].key, ...(sub ? { subtitle: sub.key } : {}) });
    }
    return null;
}

/** Layouts the review window offers for an archetype: those `bindLayoutAs` can bind. */
export function compatibleLayouts(archetype: ArchetypeId, inspection: TemplateInspection): InspectedLayout[] {
    return inspection.layouts.filter((l) => bindLayoutAs(archetype, l) !== null);
}
