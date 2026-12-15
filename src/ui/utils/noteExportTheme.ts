/**
 * The theme a note is exported with: the export settings, or the brand when "on brand by default" is on. Shared by the export window
 * and the meeting Word export.
 */
import type { App } from 'obsidian';
import type { AIOrganiserSettings } from '../../core/settings';
import { resolveBrandRenderContext } from '../../services/export/brand/brandRenderContext';
import { resolveTheme, type ExportTheme } from '../../services/export/exportTheme';
import { logger } from '../../utils/logger';

/**
 * Resolve the ExportTheme for this export. When the brand "on by default"
 * setting is on, resolve the brand render context (theme = brand colours +
 * font + min-font when a brand file is present, else the generic example);
 * otherwise the export-settings theme (unchanged). Falls back to the
 * export-settings theme on any resolver error.
 *
 * `onBrandByDefault` is added by the parallel settings task — read
 * defensively so this compiles + degrades to off-brand before it lands.
 */
export async function resolveNoteExportTheme(app: App, s: AIOrganiserSettings): Promise<ExportTheme> {
    const exportSettingsTheme = resolveTheme(
        s.exportColorScheme, s.exportPrimaryColor, s.exportAccentColor, s.exportFontFace, s.exportFontSize,
        s.exportMinFontBody, s.exportMinFontCaption, s.exportMinFontTable,
    );
    const onBrandByDefault = (s as typeof s & { onBrandByDefault?: boolean }).onBrandByDefault ?? false;
    if (!onBrandByDefault) return exportSettingsTheme;
    try {
        // Markdown/rich exports reference no IR icon concepts, so no icons
        // need rasterizing here — pass an empty concept set. The brand theme
        // (colours + font + min-font) is what these generators consume.
        const result = await resolveBrandRenderContext(app, s, true, [], exportSettingsTheme);
        if (!result.ok) {
            logger.warn('Export', `brand theme resolve failed: ${result.error}`);
            return exportSettingsTheme;
        }
        for (const w of result.value.warnings) logger.warn('Export', `brand: ${w}`);
        return result.value.theme;
    } catch (e) {
        logger.warn('Export', `brand theme resolution error: ${e instanceof Error ? e.message : String(e)}`);
        return exportSettingsTheme;
    }
}
