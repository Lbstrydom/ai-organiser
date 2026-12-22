import { beforeEach, describe, expect, it, vi } from 'vitest';
import { profileTheme, templateBrandTheme, templateTheme } from '../src/services/slideTemplate/templateTheme';

const loadActive = vi.fn();
vi.mock('../src/services/slideTemplate/templateProfileService', () => ({ templateServiceFor: () => ({ loadActive }) }));
vi.mock('../src/services/chat/brandThemeService', async () => {
    const actual = await vi.importActual<typeof import('../src/services/chat/brandThemeService')>('../src/services/chat/brandThemeService');
    return { ...actual, loadBrandTheme: vi.fn() };
});
vi.mock('../src/services/export/brand/brandAssets', async () => {
    const actual = await vi.importActual<typeof import('../src/services/export/brand/brandAssets')>('../src/services/export/brand/brandAssets');
    return { ...actual, getBrandFonts: vi.fn(async () => ({ faceCss: '@font-face{brand}', count: 1, skipped: [] })), inspectBrandFontCandidates: vi.fn(() => ({ count: 1 })), brandFontsSignature: vi.fn(() => ''), getBrandIcon: vi.fn(async () => null) };
});
import { resolveBrandRenderContext } from '../src/services/export/brand/brandRenderContext';
import { loadBrandTheme, type BrandTheme } from '../src/services/chat/brandThemeService';
import { err, ok } from '../src/core/result';
import type { App } from 'obsidian';
import type { AIOrganiserSettings } from '../src/core/settings';
import type { ExportTheme } from '../src/services/export/exportTheme';
import { scannedProfile } from './helpers/slideTemplateFixture';

const base: ExportTheme = { primaryColor: '1A3A5C', accentColor: 'F5C842', sectionBg: '1D6B4A', bodyColor: '2D4A5A', fontFace: 'Calibri', fontSize: 18, fontStack: 'x', fontFaceCss: '@font-face{}' } as ExportTheme;

describe('templateTheme', () => {
    it('takes the brand colours from the accents when dark/light slots are black and white', async () => {
        const { profile, inspection } = await scannedProfile();
        const t = templateTheme(profileTheme(profile, inspection), base);
        expect(t.primaryColor).toBe('1F4E79');
        expect(t.sectionBg).toBe('1F4E79');
        expect(t.accentColor).toBe('C55A11');
        expect(t.bodyColor).toBe('000000');
        expect(t.fontFace).toBe('Arial');
        expect(t.fontStack).toBeUndefined();
        expect(t.fontFaceCss).toBeUndefined();
        expect(t.fontSize).toBe(18);
    });

    it('leaves the base theme as it is without a template theme', () => {
        expect(templateTheme(null, base)).toBe(base);
    });

    it('uses a coloured dk2 as the primary when the template has one', () => {
        const t = templateTheme({ colors: { dk1: '111111', lt1: 'FFFFFF', dk2: '0B3D5C', lt2: 'EEEEEE', accent1: 'AA3300' }, majorFont: 'Georgia', minorFont: null } as never, base);
        expect(t.primaryColor).toBe('0B3D5C');
        expect(t.accentColor).toBe('AA3300');
        expect(t.fontFace).toBe('Georgia');
    });
});

describe('templates without a strong colour', () => {
    it('never keeps the base brand colours for a black-and-white template', () => {
        const mono = { colors: { dk1: '000000', lt1: 'FFFFFF', dk2: '000000', lt2: 'FFFFFF', accent1: '000000', accent2: 'FFFFFF', accent3: '7F7F7F' }, majorFont: null, minorFont: null } as never;
        const t = templateTheme(mono, base);
        for (const c of [t.primaryColor, t.accentColor, t.sectionBg, t.bodyColor]) expect(['000000', 'FFFFFF', '7F7F7F']).toContain(c);
        expect(t.accentColor).not.toBe('FFFFFF');
    });

    it('takes the accent from the template when it has only one strong colour', () => {
        const one = { colors: { dk1: '000000', lt1: 'FFFFFF', dk2: '000000', lt2: 'FFFFFF', accent1: '1F4E79', accent2: '000000' }, majorFont: null, minorFont: null } as never;
        const t = templateTheme(one, base);
        expect(t.primaryColor).toBe('1F4E79');
        expect(t.accentColor).not.toBe(base.accentColor);
    });
});

const brandFile = (): BrandTheme => ({
    css: '', promptRules: '', auditChecklist: [],
    colors: { primary: '#112233', secondary: '#445566', accent: '#AABBCC', background: '#FFFFFF', text: '#222222', link: '#0000EE' },
    font: 'Noto Sans', fontFallback: 'system-ui, sans-serif', bodyFontPt: 16,
    minFont: { body: 13, caption: 10, table: 12, footer: 9 },
    layout: { headerBandIn: 1, contentTopIn: 1.95, footerBandIn: 7.23, logoReserveIn: 2.25, sideMarginIn: 0.25 },
    warnings: [],
} as BrandTheme);
const APP = {} as App;
const fallback: ExportTheme = { primaryColor: '1A3A5C', accentColor: 'F5C842', sectionBg: '1D6B4A', bodyColor: '2D4A5A', fontFace: 'Inter', fontSize: 14 };
const settingsWith = (on: boolean) => ({ brandFolderPath: '999_Brand', slideTemplateEnabled: on, slideTemplatePath: 'Brand/t.potx', slideTemplateProfile: null }) as unknown as AIOrganiserSettings;

describe('the template as a brand source (D6)', () => {
    beforeEach(() => { vi.clearAllMocks(); });

    it('is exactly today\'s context while the template is off, and for callers that do not ask for it', async () => {
        vi.mocked(loadBrandTheme).mockResolvedValue(ok(brandFile()));
        const before = await resolveBrandRenderContext(APP, settingsWith(false), true, [], fallback);
        const off = await resolveBrandRenderContext(APP, settingsWith(false), true, [], fallback, { template: true });
        const notAsked = await resolveBrandRenderContext(APP, settingsWith(true), true, [], fallback);
        expect(off).toEqual(before);
        expect(notAsked).toEqual(before);
        expect(loadActive).not.toHaveBeenCalled();
    });

    it('takes colours and fonts from the template, floors and house style from the brand file, and drops its safe areas and font files', async () => {
        const { profile, inspection } = await scannedProfile();
        loadActive.mockResolvedValue(ok({ bytes: new Uint8Array(), profile, inspection }));
        vi.mocked(loadBrandTheme).mockResolvedValue(ok(brandFile()));
        const r = await resolveBrandRenderContext(APP, settingsWith(true), true, [], fallback, { template: true });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.source).toBe('template');
        expect(r.value.template?.profile).toBe(profile);
        expect(r.value.theme.primaryColor).toBe('1F4E79');
        expect(r.value.theme.fontFace).toBe('Arial');
        expect(r.value.theme.fontFaceCss).toBeUndefined();
        expect(r.value.theme.safeArea).toBeUndefined();
        expect(r.value.theme.minFont).toEqual(expect.objectContaining({ body: 13 }));
        expect(r.value.warnings.join(' ')).toMatch(/safe areas/);
        expect(r.value.warnings.join(' ')).toMatch(/font files/);
    });

    it('uses the export settings floors and no example-brand warning when there is no brand file', async () => {
        const { profile, inspection } = await scannedProfile();
        loadActive.mockResolvedValue(ok({ bytes: new Uint8Array(), profile, inspection }));
        vi.mocked(loadBrandTheme).mockResolvedValue(err('missing'));
        const r = await resolveBrandRenderContext(APP, settingsWith(true), true, [], { ...fallback, minFont: { body: 12, caption: 9, table: 10, footer: 8 } } as ExportTheme, { template: true });
        if (!r.ok) throw new Error(r.error);
        expect(r.value.source).toBe('template');
        expect(r.value.warnings).toEqual([]);
        expect(r.value.theme.minFont).toEqual({ body: 12, caption: 9, table: 10, footer: 8 });
        expect(r.value.theme.primaryColor).toBe('1F4E79');
    });

    it('stops the export with the template\'s guidance when the template cannot be used', async () => {
        loadActive.mockResolvedValue(err('slide-template-changed'));
        const r = await resolveBrandRenderContext(APP, settingsWith(true), true, [], fallback, { template: true });
        expect(r).toEqual({ ok: false, error: 'slide-template-changed' });
    });

    it('does not use the template for an off-brand deck', async () => {
        const r = await resolveBrandRenderContext(APP, settingsWith(true), false, [], fallback, { template: true });
        expect(r.ok && r.value.source).toBe('export-settings');
        expect(loadActive).not.toHaveBeenCalled();
    });

    it('templateBrandTheme keeps no safe area even from the fallback', () => {
        const t = templateBrandTheme(null, { ...fallback, safeArea: {} } as ExportTheme, null);
        expect(t.theme.safeArea).toBeUndefined();
        expect(t.warnings).toEqual([]);
    });
});

describe('brand font files with a template', () => {
    it('are dropped even when the template names no font', () => {
        const brand = { ...fallback, fontFace: 'Brand Sans', fontStack: "'Brand Sans', sans-serif", fontFaceCss: '@font-face{brand}' } as ExportTheme;
        for (const theme of [null, { colors: { accent1: '1F4E79' }, majorFont: null, minorFont: null } as never]) {
            const t = templateBrandTheme(theme, fallback, brand);
            expect(t.theme.fontFaceCss).toBeUndefined();
            expect(t.theme.fontFace).toBe(fallback.fontFace);
        }
    });
});

describe('brand context work in template mode', () => {
    it('does not embed brand fonts it would drop', async () => {
        const { getBrandFonts } = await import('../src/services/export/brand/brandAssets');
        vi.mocked(getBrandFonts).mockClear();
        const { profile, inspection } = await scannedProfile();
        loadActive.mockResolvedValue(ok({ bytes: new Uint8Array(), profile, inspection }));
        vi.mocked(loadBrandTheme).mockResolvedValue(ok(brandFile()));
        const r = await resolveBrandRenderContext(APP, settingsWith(true), true, [], fallback, { template: true });
        expect(r.ok && r.value.source).toBe('template');
        expect(getBrandFonts).not.toHaveBeenCalled();
    });
});

describe('preview theme with a template', () => {
    it('matches the export theme and does not embed brand fonts', async () => {
        const { PresentationThemeResolver } = await import('../src/ui/chat/presentation/presentationThemeResolver');
        const { DEFAULT_SETTINGS } = await import('../src/core/settings');
        const { getBrandFonts } = await import('../src/services/export/brand/brandAssets');
        vi.mocked(getBrandFonts).mockClear();
        const { profile, inspection } = await scannedProfile();
        loadActive.mockResolvedValue(ok({ bytes: new Uint8Array(), profile, inspection }));
        vi.mocked(loadBrandTheme).mockResolvedValue(ok(brandFile()));
        const settings = { ...DEFAULT_SETTINGS, slideTemplateEnabled: true, slideTemplatePath: 'Brand/t.potx', slideTemplateProfile: profile };
        const ctx = { fullPlugin: { settings }, app: { vault: { getAbstractFileByPath: () => null } } };
        const theme = await new PresentationThemeResolver().resolve(ctx as never, true);
        expect(theme.primaryColor).toBe('1F4E79');
        expect(theme.fontFace).toBe('Arial');
        expect(theme.fontFaceCss).toBeUndefined();
        expect(getBrandFonts).not.toHaveBeenCalled();
    });

    it('keeps today\'s preview, brand fonts included, when the template is off', async () => {
        const { PresentationThemeResolver } = await import('../src/ui/chat/presentation/presentationThemeResolver');
        const { DEFAULT_SETTINGS } = await import('../src/core/settings');
        const { getBrandFonts } = await import('../src/services/export/brand/brandAssets');
        vi.mocked(getBrandFonts).mockClear();
        loadActive.mockClear();
        vi.mocked(loadBrandTheme).mockResolvedValue(ok(brandFile()));
        const ctx = { fullPlugin: { settings: { ...DEFAULT_SETTINGS } }, app: { vault: { getAbstractFileByPath: () => null } } };
        const theme = await new PresentationThemeResolver().resolve(ctx as never, true);
        expect(theme.fontFaceCss).toBe('@font-face{brand}');
        expect(getBrandFonts).toHaveBeenCalledTimes(1);
        expect(loadActive).not.toHaveBeenCalled();
    });
});
