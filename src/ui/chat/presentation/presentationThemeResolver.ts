/**
 * Presentation theme resolver (TD-SSR-02 Phase 4).
 *
 * Resolves the user's ExportTheme — shared by the IR→HTML preview pipeline
 * (generate / refine / polish / scoped-edit) AND the IR→PPTX exporter. Memoised
 * by a signature of the relevant export settings so repeated deck mutations
 * don't re-import + re-resolve on every call; recomputes when a setting changes.
 *
 * Extracted from PresentationModeHandler (was `resolveExportTheme` + its cache,
 * called from 6 sites) so the pipeline and the exporter share one cache instance
 * without either owning the other.
 */

import { TFile } from 'obsidian';
import type { ModalContext } from '../ChatModeHandler';
import type { ExportTheme } from '../../../services/export/exportTheme';
// Single shared brand-folder resolver + guidelines filename (audit M4/M9/M10).
import { getBrandFolder, BRAND_GUIDELINES_FILE, brandFontsSignature, getBrandFonts } from '../../../services/export/brand/brandAssets';

export class PresentationThemeResolver {
    private cache: { sig: string; theme: ExportTheme } | null = null;

    /**
     * Resolve the `ExportTheme` for the preview + PPTX. When `brandEnabled` AND a
     * brand file is present → the brand-derived theme; else the export-settings
     * theme. The full `BrandRenderContext` (incl. resolved assets) is built by the
     * handler in the renderer task — here we only thread `brandEnabled` so the
     * preview/theme colour+font is brand-correct.
     *
     * SEAM (renderer task): the resolved logo/icon assets are NOT wired here; the
     * handler resolves a `BrandRenderContext` and passes `brandAssets` into the
     * renderers separately. This method owns only the ExportTheme choice.
     */
    async resolve(ctx: ModalContext, brandEnabled: boolean): Promise<ExportTheme> {
        const s = ctx.fullPlugin.settings;
        // Cache key gains brandEnabled + brand-folder mtime so a brand-file edit
        // (or a toggle of the per-deck On-brand state) busts the cached theme.
        const folderPath = getBrandFolder(s);
        // Defensive: some call paths (and tests) provide a stub `app` without a
        // vault — only the brand path needs it, and only when brandEnabled.
        const folderFile = ctx.app?.vault?.getAbstractFileByPath
            ? ctx.app.vault.getAbstractFileByPath(`${folderPath}/${BRAND_GUIDELINES_FILE}`)
            : null;
        const brandMtime = folderFile instanceof TFile ? folderFile.stat.mtime : 0;
        // Embedded-font fingerprint busts the memo when a brand font is added/edited.
        const fontsSig = (brandEnabled && ctx.app?.vault) ? brandFontsSignature(ctx.app, s) : '';
        const sig = [
            String(brandEnabled), folderPath, String(brandMtime), fontsSig,
            s.exportColorScheme, s.exportPrimaryColor, s.exportAccentColor,
            s.exportFontFace, String(s.exportFontSize),
            String(s.exportMinFontBody), String(s.exportMinFontCaption), String(s.exportMinFontTable),
        ].join('|') + templateSignature(ctx, brandEnabled);
        if (this.cache?.sig === sig) return this.cache.theme;

        let theme: ExportTheme;
        // Real-app guard (audit M11): brand loading needs a real vault. In stub /
        // test contexts (`ctx.app` without a `vault`), skip the brand path and use
        // the export-settings theme rather than throwing inside `loadBrandTheme`.
        if (brandEnabled && ctx.app?.vault) {
            const { loadBrandTheme } = await import('../../../services/chat/brandThemeService');
            const brand = await loadBrandTheme(ctx.app, s);
            const { toExportTheme } = await import('../../../services/export/brand/brandExportTheme');
            if (brand.ok) {
                theme = toExportTheme(brand.value);
            } else {
                // On-brand but the brand file is missing/unreadable → the generic
                // EXAMPLE brand theme, matching the PPTX exporter's `'example'`
                // source. This keeps the HTML preview and the export in sync
                // (WYSIWYG — audit-Gemini G1); previously the preview fell through
                // to the export-settings theme while the exporter used `example`.
                const { exampleBrandTheme } = await import('../../../services/export/brand/exampleBrandTheme');
                theme = toExportTheme(exampleBrandTheme);
            }
            // A confirmed PowerPoint template owns colours and fonts (D6), so the preview matches the export, and
            // the brand fonts are not embedded only to be dropped. A template that cannot be used leaves the preview
            // on the brand theme; the export says why.
            if (s.slideTemplateEnabled) {
                const { templateServiceFor } = await import('../../../services/slideTemplate/templateProfileService');
                const active = await templateServiceFor(ctx.app).loadActive(s, true);
                if (active.ok && active.value) {
                    const { profileTheme, templateBrandTheme } = await import('../../../services/slideTemplate/templateTheme');
                    const { resolveTheme } = await import('../../../services/export/exportTheme');
                    const fallback = resolveTheme(
                        s.exportColorScheme, s.exportPrimaryColor, s.exportAccentColor, s.exportFontFace, s.exportFontSize,
                        s.exportMinFontBody, s.exportMinFontCaption, s.exportMinFontTable,
                    );
                    theme = templateBrandTheme(profileTheme(active.value.profile, active.value.inspection), fallback, brand.ok ? theme : null).theme;
                    this.cache = { sig, theme };
                    return theme;
                }
            }
            // Embed brand woff2 fonts (bound to the bare primary family) so the
            // preview/PDF render the true brand face. Absent fonts → undefined →
            // named-font + fallback (graceful). The real example theme has no
            // vault fonts, so this is a no-op there.
            const fonts = await getBrandFonts(ctx.app, s, theme.fontFace);
            if (fonts.faceCss) theme = { ...theme, fontFaceCss: fonts.faceCss };
            this.cache = { sig, theme };
            return theme;
        }
        const { resolveTheme } = await import('../../../services/export/exportTheme');
        theme = resolveTheme(
            s.exportColorScheme, s.exportPrimaryColor, s.exportAccentColor, s.exportFontFace, s.exportFontSize,
            s.exportMinFontBody, s.exportMinFontCaption, s.exportMinFontTable,
        );
        this.cache = { sig, theme };
        return theme;
    }
}

/** Busts the memo when the template switch, file or confirmation changes; empty while the switch is off. */
function templateSignature(ctx: ModalContext, brandEnabled: boolean): string {
    const s = ctx.fullPlugin.settings;
    if (!brandEnabled || !s.slideTemplateEnabled) return '';
    const file = ctx.app?.vault?.getAbstractFileByPath ? ctx.app.vault.getAbstractFileByPath(s.slideTemplatePath) : null;
    const stamp = file instanceof TFile ? `${file.stat.mtime}:${file.stat.size}` : '';
    const profile = s.slideTemplateProfile;
    return `|template:${s.slideTemplatePath}|${stamp}|${profile ? `${profile.sha256}:${profile.confirmedAt}` : ''}`;
}
