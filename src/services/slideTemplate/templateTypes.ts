/**
 * Slide template profiles: the vocabulary shared by the scanner, the deriver, the review window, the layout
 * resolver and the package writer. A port of storyline's template-profile contract (archetypes bound to real
 * layouts by slot roles, placeholder geometry in EMU), sized to the slides this plugin actually makes.
 *
 * Pure module: no Obsidian imports.
 */
import { z } from 'zod';
import { err, ok, type Result } from '../../core/result';

export const EMU_PER_IN = 914_400;

export const ARCHETYPE_IDS = ['title-slide', 'content-slide', 'section-divider', 'content-subtitle', 'content-two-column', 'end-slide'] as const;
export type ArchetypeId = (typeof ARCHETYPE_IDS)[number];

export const SLOT_ROLES = ['title', 'subtitle', 'body', 'body-left', 'body-right', 'caption'] as const;
export type SlotRole = (typeof SLOT_ROLES)[number];

export interface ArchetypeSpec {
    /** Roles a layout must bind for this archetype to be usable. */
    required: readonly SlotRole[];
    /** Roles bound when the layout has them. */
    optional: readonly SlotRole[];
    /** Every profile binds the two required archetypes; the rest are offered only when bound. */
    requiredForProfile: boolean;
    /** Content archetypes reserve the source band below their body regions. */
    content: boolean;
}

/** The archetype table. Adding one is a row here plus a resolver rule. */
export const ARCHETYPES: Readonly<Record<ArchetypeId, ArchetypeSpec>> = {
    'title-slide': { required: ['title'], optional: ['subtitle', 'caption'], requiredForProfile: true, content: false },
    'content-slide': { required: ['title', 'body'], optional: [], requiredForProfile: true, content: true },
    'section-divider': { required: ['title'], optional: ['subtitle'], requiredForProfile: false, content: false },
    'content-subtitle': { required: ['title', 'subtitle', 'body'], optional: [], requiredForProfile: false, content: true },
    'content-two-column': { required: ['title', 'body-left', 'body-right'], optional: ['subtitle'], requiredForProfile: false, content: true },
    'end-slide': { required: [], optional: ['title', 'body'], requiredForProfile: false, content: false },
};

/** Roles whose placeholder holds a block of text, and so must leave room to write in. */
export const BODY_ROLES: readonly SlotRole[] = ['body', 'body-left', 'body-right'];

/** Smallest usable body region (D11/audit R2 M3), after insets and the source band. */
export const MIN_BODY_W_EMU = Math.round(1.0 * EMU_PER_IN);
export const MIN_BODY_H_EMU = Math.round(0.75 * EMU_PER_IN);
/** The band reserved under a content slide's body for its source line. */
export const SOURCE_BAND_EMU = Math.round(0.35 * EMU_PER_IN);
/** PowerPoint's own slide-size limits (1 in to 56 in per side). */
export const MIN_SLIDE_EMU = 914_400;
export const MAX_SLIDE_EMU = 51_206_400;
export const WIDESCREEN = 16 / 9;
export const WIDESCREEN_TOLERANCE = 0.005;

export interface Rect { x: number; y: number; cx: number; cy: number }
export interface Insets { l: number; t: number; r: number; b: number }

/** One placeholder of a layout, with the geometry it really has once inheritance from the master is applied. */
export interface InspectedPlaceholder {
    /** Stable key within the layout: `<type or obj>:<idx or ->`. */
    key: string;
    /** OOXML `type`; null for an untyped (generic content) placeholder. */
    type: string | null;
    idx: number | null;
    rect: Rect;
    insets: Insets;
    /** Level-1 font size in points, from the layout, the master placeholder or the master text styles. */
    sizePt: number | null;
    /** The layout's own text in a footer placeholder (kept on the slide copy). */
    text?: string;
}

export interface HeaderFooter { sldNum: boolean; ftr: boolean; dt: boolean }

export interface InspectedLayout {
    /** Part path, the layout's identity (D9). */
    path: string;
    name: string;
    masterPath: string;
    /** 1-based position of its master, used to tell apart layouts that share a name. */
    masterOrdinal: number;
    placeholders: InspectedPlaceholder[];
    /** 'differs' when the layout overrides the master's colour map with a different one (D11). */
    colorMap: 'master' | 'differs';
    hf: HeaderFooter;
    pictureCount: number;
}

export interface InspectedMaster { path: string; themePath: string | null }

export const THEME_COLOR_SLOTS = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink'] as const;
export type ThemeColorSlot = (typeof THEME_COLOR_SLOTS)[number];

export interface InspectedTheme {
    /** Six-digit hex, no `#`, for each colour the theme defines. */
    colors: Partial<Record<ThemeColorSlot, string>>;
    majorFont: string | null;
    minorFont: string | null;
}

export interface TemplateLogo { ext: 'png' | 'jpg' | 'svg' | 'gif'; bytes: Uint8Array }

export interface TemplateInspection {
    slideSize: { cx: number; cy: number };
    masters: InspectedMaster[];
    layouts: InspectedLayout[];
    themes: Record<string, InspectedTheme>;
    hasNotesMaster: boolean;
    logo: TemplateLogo | null;
}

// ── The stored profile ──────────────────────────────────────────────────────

const SlotsSchema = z.object(Object.fromEntries(SLOT_ROLES.map((r) => [r, z.string().min(1).max(64).optional()])) as Record<SlotRole, z.ZodOptional<z.ZodString>>).strict();

const BindingSchema = z.object({
    layoutPath: z.string().min(1).max(256),
    layoutName: z.string().max(256),
    slots: SlotsSchema,
}).strict();
export type ArchetypeBinding = z.infer<typeof BindingSchema>;

export const TemplateProfileSchema = z.object({
    schemaVersion: z.literal(1),
    path: z.string().min(1).max(1024),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    confirmedAt: z.string().max(64),
    slideSize: z.object({ cx: z.number().int().positive(), cy: z.number().int().positive() }).strict(),
    bindings: z.object(Object.fromEntries(ARCHETYPE_IDS.map((a) => [a, BindingSchema.optional()])) as Record<ArchetypeId, z.ZodOptional<typeof BindingSchema>>).strict(),
}).strict();
export type TemplateProfile = z.infer<typeof TemplateProfileSchema>;

/** The one reader of a stored profile. Any other version, or a broken one, fails closed (D3): the user reviews again. */
export function parseTemplateProfile(raw: unknown): Result<TemplateProfile> {
    const parsed = TemplateProfileSchema.safeParse(raw);
    if (!parsed.success) return err('slide-template-not-confirmed');
    for (const a of ARCHETYPE_IDS) if (ARCHETYPES[a].requiredForProfile && !parsed.data.bindings[a]) return err('slide-template-not-confirmed');
    return ok(parsed.data);
}

// ── Binding checks, shared by the deriver, the review window and the renderer ──

export type BindingIssue =
    | 'layout-missing' | 'missing-role' | 'unknown-placeholder' | 'shared-placeholder'
    | 'too-small' | 'theme-differs' | 'colour-map-differs';

export function findLayout(inspection: TemplateInspection, path: string): InspectedLayout | undefined {
    return inspection.layouts.find((l) => l.path === path);
}

export function placeholderOf(layout: InspectedLayout, key: string | undefined): InspectedPlaceholder | undefined {
    return key === undefined ? undefined : layout.placeholders.find((p) => p.key === key);
}

/** The writable region of a body placeholder: its rect less insets and, for content archetypes, the source band. */
export function usableBodyRect(p: InspectedPlaceholder, content: boolean): Rect {
    const band = content ? SOURCE_BAND_EMU : 0;
    return {
        x: p.rect.x + p.insets.l,
        y: p.rect.y + p.insets.t,
        cx: p.rect.cx - p.insets.l - p.insets.r,
        cy: p.rect.cy - p.insets.t - p.insets.b - band,
    };
}

/** Issues with one archetype's binding on its own (layout, roles, placeholders, size). */
export function checkBinding(archetype: ArchetypeId, binding: ArchetypeBinding, inspection: TemplateInspection): BindingIssue[] {
    const spec = ARCHETYPES[archetype];
    const layout = findLayout(inspection, binding.layoutPath);
    if (!layout) return ['layout-missing'];
    const issues = new Set<BindingIssue>();
    for (const role of spec.required) if (!binding.slots[role]) issues.add('missing-role');
    const used = new Set<string>();
    for (const role of SLOT_ROLES) {
        const key = binding.slots[role];
        if (key === undefined) continue;
        if (!spec.required.includes(role) && !spec.optional.includes(role)) { issues.add('unknown-placeholder'); continue; }
        const p = placeholderOf(layout, key);
        if (!p) { issues.add('unknown-placeholder'); continue; }
        if (used.has(key)) issues.add('shared-placeholder');
        used.add(key);
        if (BODY_ROLES.includes(role)) {
            const r = usableBodyRect(p, spec.content);
            if (r.cx < MIN_BODY_W_EMU || r.cy < MIN_BODY_H_EMU) issues.add('too-small');
        }
    }
    if (layout.colorMap === 'differs') issues.add('colour-map-differs');
    return [...issues];
}

/** The theme part a bound layout uses (through its master). */
export function themeOfLayout(inspection: TemplateInspection, layout: InspectedLayout): string | null {
    return inspection.masters.find((m) => m.path === layout.masterPath)?.themePath ?? null;
}

/**
 * Issues per archetype for a whole set of bindings: each binding's own issues, plus `theme-differs` on every
 * binding whose layout uses a different theme from the content slide's (one effective theme per profile, D11).
 */
export function checkBindings(bindings: Partial<Record<ArchetypeId, ArchetypeBinding>>, inspection: TemplateInspection): Partial<Record<ArchetypeId, BindingIssue[]>> {
    const out: Partial<Record<ArchetypeId, BindingIssue[]>> = {};
    const content = bindings['content-slide'];
    const contentLayout = content ? findLayout(inspection, content.layoutPath) : undefined;
    const theme = contentLayout ? themeOfLayout(inspection, contentLayout) : undefined;
    for (const a of ARCHETYPE_IDS) {
        const b = bindings[a];
        if (!b) continue;
        const issues = checkBinding(a, b, inspection);
        const layout = findLayout(inspection, b.layoutPath);
        if (layout && theme !== undefined && themeOfLayout(inspection, layout) !== theme) issues.push('theme-differs');
        if (issues.length > 0) out[a] = issues;
    }
    return out;
}

/** Archetypes a confirmed profile can build: bound and free of issues. */
export function availableArchetypes(profile: Pick<TemplateProfile, 'bindings'>, inspection: TemplateInspection): Set<ArchetypeId> {
    const issues = checkBindings(profile.bindings, inspection);
    return new Set(ARCHETYPE_IDS.filter((a) => profile.bindings[a] !== undefined && issues[a] === undefined));
}

/** A label that tells apart layouts sharing a name (D9). */
export function layoutLabel(inspection: TemplateInspection, layout: InspectedLayout): string {
    const same = inspection.layouts.filter((l) => l.name === layout.name);
    if (same.length < 2) return layout.name;
    const masters = new Set(same.map((l) => l.masterOrdinal));
    if (masters.size > 1 && same.filter((l) => l.masterOrdinal === layout.masterOrdinal).length === 1) return `${layout.name} (master ${layout.masterOrdinal})`;
    return `${layout.name} (${same.indexOf(layout) + 1})`;
}
