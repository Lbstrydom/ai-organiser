// @vitest-environment happy-dom
/** The settings search on the real page: marks on the rows, sections of features that are off, and settings that are gone. */
import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: vi.fn(),
}));

import { setupSettingsDom, makeSettingsPlugin, flushRender, recordedSettings } from './helpers/settingsHarness';
import AIOrganiserPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { AIOrganiserSettingTab } from '../src/ui/settings/AIOrganiserSettingTab';

let page: HTMLElement;
let tab: AIOrganiserSettingTab;
let plugin: AIOrganiserPlugin;
const t = en.settingsSearch;

beforeAll(async () => {
    setupSettingsDom();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    ({ plugin } = await makeSettingsPlugin({ Plugin: AIOrganiserPlugin, defaults: DEFAULT_SETTINGS, t: en }, { featureFlags: { newsletter: false, kindle: false } }));
    tab = new AIOrganiserSettingTab({} as never, plugin);
    page = document.createElement('div');
    tab.containerEl = page;
    await tab.render();
    await flushRender();
});

function search(words: string): void { (tab as unknown as { setSearch(q: string): void }).setSearch(words); }
const names = (root: ParentNode, selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector)).map((e) => e.querySelector('.setting-item-name')?.textContent);
const aside = () => names(page, '.ai-organiser-settings-search-aside .setting-item');
const marked = () => names(page, 'details .ai-organiser-settings-hit');
const emptyLine = () => page.querySelector('.ai-organiser-settings-search-empty')!;

describe('settings search on the page', () => {
    it('marks the rows that hold the words, and only those', () => {
        search(en.settings.tagging.outputLanguage);
        expect(marked()).toContain(en.settings.tagging.outputLanguage);
        search('debug mode');
        expect(marked()).toEqual([en.settings.llm.debugMode]);
    });

    it('opens a closed fold around a row that is found, and closes it when the search ends', () => {
        search('');
        const fold = page.querySelector<HTMLDetailsElement>('details.ai-organiser-settings-advanced')!;
        expect(fold.open).toBe(false);
        search('debug mode');
        expect(fold.open).toBe(true);
        search('');
        expect(fold.open).toBe(false);
    });

    it('a setting of a feature that is off: says which section, and the button goes to the switch without turning it on', () => {
        search(en.settings.newsletter.homeRegion);
        expect(aside()).toEqual([t.inOff.replace('{section}', en.settings.newsletter.title)]);
        expect(emptyLine().classList.contains('ai-organiser-hidden')).toBe(true);
        recordedSettings.at(-1)!.controls[0].click!();
        expect(aside()).toEqual([]);
        expect(page.querySelector<HTMLDetailsElement>('details[data-section-id="features"]')!.open).toBe(true);
        expect(plugin.settings.featureFlags.newsletter).toBe(false);
    });

    it('a setting that is gone: says what the app does now', () => {
        search('polish passes');
        expect(aside()).toHaveLength(1);
        expect(page.querySelector('.ai-organiser-settings-search-aside .setting-item-description')!.textContent).toContain('no effect');
    });

    it('nothing at all: says so', () => {
        search('zzzzz');
        expect(aside()).toEqual([]);
        expect(emptyLine().textContent).toContain('zzzzz');
        expect(emptyLine().classList.contains('ai-organiser-hidden')).toBe(false);
    });

    it('ending the search takes the marks and the extra lines away', () => {
        search('debug mode');
        search('');
        expect([marked(), aside()]).toEqual([[], []]);
    });
});
