/**
 * The template's theme as an `ExportTheme`: the colours and fonts that drawn shapes use, so a chart or a pattern
 * drawn on a template slide matches the template's own placeholders (D6: the template owns fonts and colours).
 *
 * Many corporate themes set dark/light 1 and 2 to pure black and white and keep the brand colours in the accents, so
 * near-black and near-white slots are skipped when picking the primary and accent colours.
 *
 * Pure: no Obsidian imports.
 */
import type { ExportTheme } from '../export/exportTheme';
import { findLayout, themeOfLayout, type InspectedTheme, type TemplateInspection, type TemplateProfile } from './templateTypes';

const luminance = (hex: string): number => {
    const n = parseInt(hex, 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
};
const neutral = (hex: string): boolean => { const l = luminance(hex); return l < 0.08 || l > 0.92; };

/** The theme of the profile's content layout (one effective theme per profile, D11). */
export function profileTheme(profile: Pick<TemplateProfile, 'bindings'>, inspection: TemplateInspection): InspectedTheme | null {
    const b = profile.bindings['content-slide'];
    const layout = b ? findLayout(inspection, b.layoutPath) : undefined;
    const path = layout ? themeOfLayout(inspection, layout) : (inspection.masters[0]?.themePath ?? null);
    return path ? inspection.themes[path] ?? null : null;
}

/**
 * Template colours and fonts laid over `base` (the export theme the deck would otherwise use). Floors, safe areas,
 * embedded font CSS and house style are the caller's to merge; this sets only what the template owns.
 */
export function templateTheme(theme: InspectedTheme | null, base: ExportTheme): ExportTheme {
    if (!theme) return base;
    const c = theme.colors;
    const ordered = [c.dk2, c.accent1, c.accent2, c.accent3, c.accent4, c.accent5, c.accent6].filter((h): h is string => !!h);
    const strong = ordered.filter((h) => !neutral(h));
    // Every colour comes from the template (D6): the strongest slots first, then its own dark and accent slots, so a
    // black-and-white template draws in black and white, never in an unrelated brand colour.
    const dark = [c.dk2, c.dk1].find((h): h is string => !!h && luminance(h) < 0.5);
    const primary = strong[0] ?? dark ?? ordered[0];
    const accents = [c.accent1, c.accent2, c.accent3, c.accent4, c.accent5, c.accent6].filter((h): h is string => !!h && h !== primary);
    const accent = strong.find((h) => h !== primary) ?? accents.find((h) => luminance(h) <= 0.92) ?? accents[0] ?? primary;
    const text = [c.dk1, c.dk2].find((h): h is string => !!h && luminance(h) < 0.5);
    const font = theme.minorFont ?? theme.majorFont;
    const out: ExportTheme = { ...base };
    if (primary) { out.primaryColor = primary; out.sectionBg = primary; }
    if (accent) out.accentColor = accent;
    if (text) out.bodyColor = text;
    if (font) { out.fontFace = font; delete out.fontStack; delete out.fontFaceCss; }
    return out;
}

export interface TemplateBrandTheme { theme: ExportTheme; warnings: string[] }

/**
 * The theme a deck uses while a template is active (D6): the template's colours and fonts over the brand file's
 * floors, icons and house style when there is a brand file, else over `fallback` (the export settings, with their
 * floors). The brand file's safe areas and font files are dropped, because the template's layouts and fonts rule;
 * a warning names each one that was dropped.
 */
export function templateBrandTheme(theme: InspectedTheme | null, fallback: ExportTheme, brand: ExportTheme | null, opts: { brandFontFiles?: boolean } = {}): TemplateBrandTheme {
    const warnings: string[] = [];
    const base: ExportTheme = { ...(brand ?? fallback) };
    if (base.safeArea) {
        delete base.safeArea;
        if (brand) warnings.push('The brand file\'s safe areas are not used with a PowerPoint template; the template\'s layouts set the slide areas.');
    }
    if (brand?.fontFaceCss || (brand && opts.brandFontFiles)) warnings.push('The brand file\'s font files are not used with a PowerPoint template; the template\'s fonts apply.');
    // The brand file's fonts never apply in template mode: the template's font, else the export settings' font.
    if (brand) { base.fontFace = fallback.fontFace; delete base.fontStack; delete base.fontFaceCss; }
    return { theme: templateTheme(theme, base), warnings };
}
