/**
 * Brand render context + resolver (plan §5a).
 *
 * ONE contract, all entry points. `resolveBrandRenderContext` is the single
 * service boundary where brand I/O happens (vault read + parse + sanitize +
 * raster); every export path consumes the PRE-RESOLVED `BrandRenderContext`
 * (plain `ExportTheme` + already-rasterized asset data-URIs). The renderers stay
 * synchronous + pure.
 *
 * Returns `Result<BrandRenderContext>` — never throws. Parse warnings travel on
 * the value (`ctx.warnings`).
 */

import type { App } from 'obsidian';
import type { AIOrganiserSettings } from '../../../core/settings';
import { type Result, err, ok } from '../../../core/result';
import type { ExportTheme } from '../exportTheme';
import { loadBrandTheme } from '../../chat/brandThemeService';
import { toExportTheme } from './brandExportTheme';
import { exampleBrandTheme } from './exampleBrandTheme';
import { getBrandIcon, getBrandFonts, inspectBrandFontCandidates, listBrandIconNames, normalizeBrandConcept } from './brandAssets';
import { MAX_ATTR_CHARS, MAX_IMAGE_COUNT, MAX_INPUT_CHARS } from '../../../utils/presentationSanitizePolicy';
import { collectDeckIconPlacements } from '../../presentationIr/deckIconConcepts';
import type { SlideDeckIr } from '../../presentationIr/slideIr';
import { logger } from '../../../utils/logger';
import { mapWithConcurrency } from '../../../utils/mapWithConcurrency';
import { templateServiceFor, type ActiveTemplate } from '../../slideTemplate/templateProfileService';
import { profileTheme, templateBrandTheme } from '../../slideTemplate/templateTheme';

/** Bound on concurrent brand-icon resolution (each concept = 2 file reads +
 *  rasters). Caps simultaneous vault I/O + offscreen raster work (audit M10/M14). */
const ICON_RESOLVE_CONCURRENCY = 6;

export interface ResolvedBrandAssets {
    logoLightPng?: string;
    logoDarkPng?: string;
    /** Per-concept icon data-URIs, BOTH variants resolved (plan G1). */
    icons: Map<string, { lightPng?: string; darkPng?: string }>;
}

export interface BrandRenderContext {
    /** The per-deck On-brand state. */
    enabled: boolean;
    /** Brand theme when enabled+available, else generic-example (on-brand) or
     *  export-settings (off-brand). */
    theme: ExportTheme;
    /** PRE-RESOLVED assets: read + sanitized + rasterized. */
    assets: ResolvedBrandAssets;
    source: 'brand' | 'example' | 'export-settings' | 'template';
    warnings: string[];
    /** The confirmed template read for this export (source `template` only), so the writer uses the same bytes. */
    template?: ActiveTemplate;
}

export interface BrandRenderOptions {
    /** Slide decks only: use the PowerPoint template when it is switched on. Absent → today's behaviour. */
    template?: boolean;
}

function emptyAssets(): ResolvedBrandAssets {
    return { icons: new Map() };
}

/**
 * Resolve the brand render context once, up front, for an export pass.
 *
 * - off-brand → `{ source: 'export-settings', theme: fallbackExportTheme }`, no assets.
 * - on-brand + brand file present → `toExportTheme(loadBrandTheme)` + resolve
 *   both logo variants + icons for `usedConcepts` only (light + dark each).
 * - on-brand + file absent/unreadable → `source: 'example'` (generic shipped
 *   theme) + a warning; no vault assets.
 *
 * `usedConcepts` bounds rasterization to the icons the deck actually references —
 * we never blindly rasterize the whole vault icon folder (plan G1).
 */
export async function resolveBrandRenderContext(
    app: App,
    settings: AIOrganiserSettings,
    brandEnabled: boolean,
    usedConcepts: string[],
    fallbackExportTheme: ExportTheme,
    options?: BrandRenderOptions,
): Promise<Result<BrandRenderContext>> {
    if (brandEnabled && options?.template && settings.slideTemplateEnabled) {
        // Fail closed (D7): a template that is switched on but cannot be used stops the export with its guidance.
        const active = await templateServiceFor(app).loadActive(settings, true);
        if (!active.ok) return err(active.error);
        if (active.value) {
            // The template's fonts rule, so the brand fonts are not embedded only to be dropped.
            const base = await resolveBrandContext(app, settings, true, usedConcepts, fallbackExportTheme, false);
            if (!base.ok) return base;
            const brand = base.value.source === 'brand' ? base.value.theme : null;
            const brandFontFiles = brand !== null && inspectBrandFontCandidates(app, settings).count > 0;
            const t = templateBrandTheme(profileTheme(active.value.profile, active.value.inspection), fallbackExportTheme, brand, { brandFontFiles });
            return ok({
                enabled: true,
                theme: t.theme,
                assets: base.value.assets,
                source: 'template',
                warnings: [...(brand ? base.value.warnings : []), ...t.warnings],
                template: active.value,
            });
        }
    }
    return resolveBrandContext(app, settings, brandEnabled, usedConcepts, fallbackExportTheme, true);
}

/** Today's brand context; `embedFonts` false skips the brand font files (template mode drops them). */
async function resolveBrandContext(
    app: App,
    settings: AIOrganiserSettings,
    brandEnabled: boolean,
    usedConcepts: string[],
    fallbackExportTheme: ExportTheme,
    embedFonts: boolean,
): Promise<Result<BrandRenderContext>> {
    if (!brandEnabled) {
        return ok({
            enabled: false,
            theme: fallbackExportTheme,
            assets: emptyAssets(),
            source: 'export-settings',
            warnings: [],
        });
    }

    const loaded = await loadBrandTheme(app, settings);
    if (!loaded.ok) {
        // On-brand but no readable brand file → generic example + a warning.
        return ok({
            enabled: true,
            theme: toExportTheme(exampleBrandTheme),
            assets: emptyAssets(),
            source: 'example',
            warnings: [`brand file unavailable (${loaded.error}); using example brand`],
        });
    }

    const brand = loaded.value;
    const warnings = [...brand.warnings];
    const theme = toExportTheme(brand);
    const icons = new Map<string, { lightPng?: string; darkPng?: string }>();

    // Brand asset I/O (font embed + icon raster) is wrapped so this service
    // boundary honours its "never throws" contract (audit H1/H3): an asset failure
    // degrades to a warning + the named-font/no-icon fallback, never an escaped
    // rejection. (The individual loaders are already fail-closed; this is a
    // belt-and-braces boundary so a future throwing dependency can't break it.)
    try {
        // Embed brand fonts (woff2 → @font-face) so the preview/PDF render the true
        // brand face. Bind to the bare primary family (`theme.fontFace`).
        if (embedFonts) {
            const fonts = await getBrandFonts(app, settings, theme.fontFace);
            if (fonts.faceCss) theme.fontFaceCss = fonts.faceCss;
            if (fonts.count === 0 && fonts.skipped.length > 0) {
                warnings.push(`brand fonts present but none embedded (${fonts.skipped.length} skipped); using named font + fallback`);
            }
        }

        // Logo DRAWING is deferred (no renderer consumer yet), so we do NOT resolve
        // + raster the logos here — that work would be wasted (audit M4).

        for (const [concept, pngs] of await resolveBrandIcons(app, settings, usedConcepts)) icons.set(concept, pngs);
    } catch (e) {
        warnings.push(`brand asset resolution degraded: ${e instanceof Error ? e.message : String(e)}`);
    }

    return ok({
        enabled: true,
        theme,
        // logoLightPng/logoDarkPng intentionally absent — logo draw deferred (M4).
        assets: { icons },
        source: 'brand',
        warnings,
    });
}

/** Share of the preview sanitiser's whole-document budget that brand icon data may take. */
const MAX_ICON_DOCUMENT_CHARS = MAX_INPUT_CHARS / 2;

/**
 * The preview sanitiser caps images and document size, so icons are kept by name, in deck order, while all of a
 * name's placements still fit. The export gets the same set, so the two outputs never differ.
 */
function withinPreviewBudget(icons: ResolvedBrandAssets['icons'], placements: string[]): ResolvedBrandAssets['icons'] {
    const counts = new Map<string, number>();
    for (const name of placements) counts.set(name, (counts.get(name) ?? 0) + 1);
    const kept: ResolvedBrandAssets['icons'] = new Map();
    let images = 0;
    let chars = 0;
    for (const [name, count] of counts) {
        const pngs = icons.get(name);
        if (!pngs) continue;
        const size = count * Math.max(pngs.lightPng?.length ?? 0, pngs.darkPng?.length ?? 0);
        if (images + count > MAX_IMAGE_COUNT || chars + size > MAX_ICON_DOCUMENT_CHARS) continue;
        images += count;
        chars += size;
        kept.set(name, pngs);
    }
    return kept;
}

/**
 * Icons for the used concepts only, light + dark each, read with bounded concurrency (audit M10/M14).
 * `usedConcepts` lists a name once per placement in the deck.
 */
async function resolveBrandIcons(app: App, settings: AIOrganiserSettings, usedConcepts: string[]): Promise<ResolvedBrandAssets['icons']> {
    const icons: ResolvedBrandAssets['icons'] = new Map();
    const unique = Array.from(new Set(usedConcepts.map(normalizeBrandConcept).filter((c) => c.length > 0)));
    // The preview sanitiser drops a longer attribute, so such a PNG is used in neither output.
    const usable = (png: string | null) => (png && png.length <= MAX_ATTR_CHARS ? png : null);
    await mapWithConcurrency(unique, ICON_RESOLVE_CONCURRENCY, async (concept) => {
        const [lightPng, darkPng] = (await Promise.all([
            getBrandIcon(app, settings, concept, 'light'),
            getBrandIcon(app, settings, concept, 'dark'),
        ])).map(usable);
        if (lightPng || darkPng) icons.set(concept, { ...(lightPng ? { lightPng } : {}), ...(darkPng ? { darkPng } : {}) });
    });
    return withinPreviewBudget(icons, usedConcepts.map(normalizeBrandConcept));
}

/** The brand-only icon names a deck may use: none when off-brand or without a readable brand file. */
export async function listDeckBrandIconNames(app: App, settings: AIOrganiserSettings, brandEnabled: boolean): Promise<string[]> {
    if (!brandEnabled) return [];
    try {
        if (!(await loadBrandTheme(app, settings)).ok) return [];
        return await listBrandIconNames(app, settings);
    } catch (e) {
        logger.warn('Brand', 'brand icon names unavailable', e);
        return [];
    }
}

/** The brand icons one deck draws in the preview: the same PNGs its PowerPoint export resolves. */
export async function resolveDeckBrandIcons(
    app: App,
    settings: AIOrganiserSettings,
    brandEnabled: boolean,
    deck: SlideDeckIr,
): Promise<ResolvedBrandAssets['icons']> {
    if (!brandEnabled) return new Map();
    try {
        if (!(await loadBrandTheme(app, settings)).ok) return new Map();
        const extra = new Set(await listBrandIconNames(app, settings));
        return await resolveBrandIcons(app, settings, collectDeckIconPlacements(deck, extra));
    } catch (e) {
        logger.warn('Brand', 'brand icons unavailable', e);
        return new Map();
    }
}
