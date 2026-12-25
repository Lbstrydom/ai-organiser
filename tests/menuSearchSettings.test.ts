// @vitest-environment happy-dom
/** The settings in the search of the full window: every section of the settings is found, under the name it has there. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: vi.fn(),
}));

import { en } from '../src/i18n/en';
import { SETTINGS_SECTIONS } from '../src/ui/settings/settingsSections';
import { findSettings } from '../src/ui/modals/settingsResults';

const none: ReadonlySet<never> = new Set();
const ids = (query: string, isEnabled: (f: string) => boolean = () => true, named = false): string[] => findSettings(en, query, isEnabled, named, none).rows.map((r) => r.id);

it('every section is found by the title it has on its page', () => {
    const wrong = Object.entries(SETTINGS_SECTIONS).flatMap(([id, { title }]) => {
        const row = findSettings(en, title(en), () => true, false, none).rows.find((r) => r.id === id);
        return row?.title === title(en) ? [] : [[id, title(en), row?.title]];
    });
    expect(wrong).toEqual([]);
});

describe('what a typed text finds', () => {
    it('a key: where the keys are', () => {
        expect(ids('key').slice(0, 2)).toEqual(['your-ai', 'ai-provider']);
    });

    it('a part inside a word is no reason', () => {
        expect(ids('oogle')).not.toContain('sub-google-tasks');
        expect(ids('task')).toContain('sub-google-tasks');
    });

    it('a setting inside a section says which one it is', () => {
        const text = en.settings.newsletter.homeRegion;
        expect(findSettings(en, text, () => true, false, none).rows.find((r) => r.id === 'sub-newsletter')).toMatchObject({ titled: false, text: expect.stringContaining(text) });
    });

    it('a section of a feature that is off says which feature', () => {
        const { rows } = findSettings(en, en.features.newsletter.label, (f) => f !== 'newsletter', false, none);
        expect(rows.find((r) => r.id === 'sub-newsletter')?.off).toBe('newsletter');
    });

    it('but not beside an action that turns the same feature on', () => {
        const { rows } = findSettings(en, en.features.newsletter.label, (f) => f !== 'newsletter', false, new Set(['newsletter'] as const));
        expect(rows.map((r) => r.id)).not.toContain('sub-newsletter');
    });

    it('a setting that is gone says what the app does now, and nothing is there for a word that is nowhere', () => {
        expect(findSettings(en, 'polish passes', () => true, false, none).gone).toHaveLength(1);
        expect(findSettings(en, 'zzzz', () => true, false, none)).toEqual({ rows: [], gone: [] });
    });
});
