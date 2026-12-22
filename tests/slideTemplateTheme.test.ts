import { describe, expect, it } from 'vitest';
import { profileTheme, templateTheme } from '../src/services/slideTemplate/templateTheme';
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
