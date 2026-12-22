// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import type { App } from 'obsidian';
import { createTFile } from './mocks/obsidian';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { isBrandAvailable, isOnBrandAvailable, loadBrandTheme } from '../src/services/chat/brandThemeService';
import { resolveBrandRenderContext } from '../src/services/export/brand/brandRenderContext';
import { PresentationThemeResolver } from '../src/ui/chat/presentation/presentationThemeResolver';
import type { ModalContext } from '../src/ui/chat/ChatModeHandler';
import { PresentationModeHandler } from '../src/ui/chat/PresentationModeHandler';
import type { ExportTheme } from '../src/services/export/exportTheme';

/** Every reader of the brand (switch, slides, preview, export) uses the file in the brand folder of the settings. */

const guide = (hex: string): string => `## Colors\n\n| Role | Name | Hex |\n|---|---|---|\n| Primary | Test | ${hex} |\n\n## Typography\n\n- Font: Lato\n`;
const FOLDER_FILE = 'Brand/House/brand-guidelines.md';
const CONFIG_FILE = 'AI-Organiser/Config/brand-guidelines.md';

function vaultWith(files: Record<string, string>): App {
    const map = new Map(Object.keys(files).map((p) => [p, createTFile(p)]));
    return { vault: {
        getAbstractFileByPath: (p: string) => map.get(p) ?? null,
        cachedRead: async (f: { path: string }) => files[f.path],
    } } as unknown as App;
}
const settings = (over: Partial<AIOrganiserSettings> = {}): AIOrganiserSettings =>
    ({ ...DEFAULT_SETTINGS, pluginFolder: 'AI-Organiser', configFolderPath: 'Config', brandFolderPath: 'Brand/House', ...over });
const primaryOf = async (app: App, s: AIOrganiserSettings): Promise<string | null> => {
    const r = await loadBrandTheme(app, s);
    return r.ok ? r.value.colors.primary.toUpperCase() : null;
};
const FALLBACK: ExportTheme = { primaryColor: '1A3A5C', accentColor: 'F5C842', sectionBg: '1D6B4A', bodyColor: '2D4A5A', fontFace: 'Inter', fontSize: 14 };

describe('the brand folder setting is the one home of the brand', () => {
    it('makes On-brand available from the folder alone', () => {
        const app = vaultWith({ [FOLDER_FILE]: guide('#112233') });
        expect(isBrandAvailable(app, settings())).toBe(true);
        expect(isOnBrandAvailable(app, settings())).toBe(true);
    });

    it('reads the folder file, not an older copy in the config folder', async () => {
        const app = vaultWith({ [FOLDER_FILE]: guide('#112233'), [CONFIG_FILE]: guide('#998877') });
        expect(await primaryOf(app, settings())).toBe('#112233');
    });

    it('reads the folder file, not the path once set for slides', async () => {
        const app = vaultWith({ [FOLDER_FILE]: guide('#112233'), 'Old/guide.md': guide('#998877') });
        expect(await primaryOf(app, settings({ presentationBrandGuidelinesPath: 'Old/guide.md' }))).toBe('#112233');
    });

    it('takes a folder typed with outer slashes', async () => {
        const app = vaultWith({ [FOLDER_FILE]: guide('#112233') });
        expect(await primaryOf(app, settings({ brandFolderPath: '/Brand/House/' }))).toBe('#112233');
    });

    it('gives the preview and the export the same colours, and follows a changed folder', async () => {
        const app = vaultWith({ [FOLDER_FILE]: guide('#112233'), 'Other/brand-guidelines.md': guide('#445566'), [CONFIG_FILE]: guide('#998877') });
        const s = settings();
        const ctx = { app, plugin: { settings: s }, fullPlugin: { settings: s } } as unknown as ModalContext;
        const resolver = new PresentationThemeResolver();
        const exported = async (): Promise<string> => {
            const r = await resolveBrandRenderContext(app, s, true, [], FALLBACK);
            if (!r.ok) throw new Error(r.error);
            expect(r.value.source).toBe('brand');
            return r.value.theme.primaryColor.toUpperCase();
        };
        expect((await resolver.resolve(ctx, true)).primaryColor.toUpperCase()).toBe('112233');
        expect(await exported()).toBe('112233');
        s.brandFolderPath = 'Other';
        expect((await resolver.resolve(ctx, true)).primaryColor.toUpperCase()).toBe('445566');
        expect(await exported()).toBe('445566');
    });
});

describe('an open slides window', () => {
    it('reads the brand again when the folder or the file changes, and only then', async () => {
        const files: Record<string, string> = { [FOLDER_FILE]: guide('#112233'), 'Other/brand-guidelines.md': guide('#445566') };
        const map = new Map(Object.keys(files).map((p) => [p, createTFile(p)]));
        let reads = 0;
        const app = { vault: { getAbstractFileByPath: (p: string) => map.get(p) ?? null, cachedRead: async (f: { path: string }) => { reads++; return files[f.path]; } } } as unknown as App;
        const s = settings();
        const ctx = { app, plugin: { settings: s }, fullPlugin: { settings: s } } as unknown as ModalContext;
        const h = new PresentationModeHandler() as unknown as { brandEnabled: boolean; getTheme(c: ModalContext): Promise<{ colors: { primary: string } }> };
        h.brandEnabled = true;
        const primary = async (): Promise<string> => (await h.getTheme(ctx)).colors.primary.toUpperCase();
        expect(await primary()).toBe('#112233');
        await primary();
        expect(reads).toBe(1);
        files[FOLDER_FILE] = guide('#778899');
        map.get(FOLDER_FILE)!.stat.mtime += 1000;
        expect(await primary()).toBe('#778899');
        s.brandFolderPath = 'Other';
        expect(await primary()).toBe('#445566');
    });
});

describe('a brand set up before the folder setting', () => {
    it('keeps working from the config folder while the brand folder has no file', async () => {
        expect(await primaryOf(vaultWith({ [CONFIG_FILE]: guide('#998877') }), settings())).toBe('#998877');
    });
    it('prefers the path once set for slides over the config folder', async () => {
        const app = vaultWith({ 'Old/guide.md': guide('#445566'), [CONFIG_FILE]: guide('#998877') });
        expect(await primaryOf(app, settings({ presentationBrandGuidelinesPath: 'Old/guide.md' }))).toBe('#445566');
    });
    it('is not available when there is no file anywhere, and the error names the brand folder', async () => {
        const app = vaultWith({});
        expect(isOnBrandAvailable(app, settings())).toBe(false);
        const r = await loadBrandTheme(app, settings());
        expect(r.ok ? '' : r.error).toContain(FOLDER_FILE);
    });
});
