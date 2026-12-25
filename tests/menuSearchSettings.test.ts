// @vitest-environment happy-dom
/** The settings in the search of the full window: every section of the real settings page is in the list, under the name it has there. */
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: vi.fn(),
}));

import { setupSettingsDom, makeSettingsPlugin, flushRender } from './helpers/settingsHarness';
import AIOrganiserPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { FEATURE_REGISTRY } from '../src/core/features';
import { en } from '../src/i18n/en';
import { AIOrganiserSettingTab } from '../src/ui/settings/AIOrganiserSettingTab';
import { SETTINGS_PLACES, findSettings } from '../src/ui/modals/settingsResults';

const none: ReadonlySet<never> = new Set();
const ids = (query: string, isEnabled: (f: string) => boolean = () => true, named = false): string[] => findSettings(en, query, isEnabled, named, none).rows.map((r) => r.id);

describe('against the settings page itself', () => {
    const drawn = new Map<string, { parent: string; title: string }>();

    beforeAll(async () => {
        setupSettingsDom();
        HTMLElement.prototype.scrollIntoView = vi.fn();
        const { plugin } = await makeSettingsPlugin({ Plugin: AIOrganiserPlugin, defaults: DEFAULT_SETTINGS, t: en }, { featureFlags: Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, true])) });
        Object.assign(plugin.app.vault, { configDir: '.config' });
        const tab = new AIOrganiserSettingTab({} as never, plugin);
        const page = document.createElement('div');
        tab.containerEl = page;
        await tab.render();
        await flushRender();
        for (const el of Array.from(page.querySelectorAll<HTMLElement>('details[data-section-id]'))) {
            const parent = el.parentElement?.closest<HTMLElement>('details[data-section-id]');
            drawn.set(el.dataset.sectionId!, { parent: (parent ?? el).dataset.sectionId!, title: el.querySelector('summary > div')?.textContent?.trim() ?? '' });
        }
    });

    it('every section is in the list, and nothing that is not there', () => {
        expect(drawn.size).toBeGreaterThan(30);
        expect(SETTINGS_PLACES.map((p) => p.id).sort()).toEqual([...drawn.keys()].sort());
    });

    it('in the place it has on the page', () => {
        expect(Object.fromEntries(SETTINGS_PLACES.map((p) => [p.id, p.parent]))).toEqual(Object.fromEntries([...drawn].map(([id, { parent }]) => [id, parent])));
    });

    it('under the title it has on the page, found by that title', () => {
        const wrong = [...drawn].flatMap(([id, { title }]) => {
            const row = findSettings(en, title, () => true, false, none).rows.find((r) => r.id === id);
            return row?.title === title ? [] : [[id, title, row?.title]];
        });
        expect(wrong).toEqual([]);
    });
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
        const { rows } = findSettings(en, en.settings.newsletter.title, (f) => f !== 'newsletter', false, none);
        expect(rows.find((r) => r.id === 'sub-newsletter')?.off).toBe('newsletter');
    });

    it('but not beside an action that turns the same feature on', () => {
        const { rows } = findSettings(en, en.settings.newsletter.title, (f) => f !== 'newsletter', false, new Set(['newsletter'] as const));
        expect(rows.map((r) => r.id)).not.toContain('sub-newsletter');
    });

    it('a setting that is gone says what the app does now, and nothing is there for a word that is nowhere', () => {
        expect(findSettings(en, 'polish passes', () => true, false, none).gone).toHaveLength(1);
        expect(findSettings(en, 'zzzz', () => true, false, none)).toEqual({ rows: [], gone: [] });
    });
});
