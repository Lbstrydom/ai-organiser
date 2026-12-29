// @vitest-environment happy-dom
/** The settings on the real page: nothing lost, nothing written by looking, and the ways between the pages. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';

vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: vi.fn(),
}));

import { requestUrl } from 'obsidian';
import { flushRender, makeSettingsPlugin, recordedSettings, setupSettingsDom } from './helpers/settingsHarness';
import AIOrganiserPlugin from '../src/main';
import { FEATURE_REGISTRY, type FeatureId } from '../src/core/features';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { PLACES, SETTINGS_PAGES, type SettingsPageId } from '../src/core/settingsPlaces';
import { en } from '../src/i18n/en';
import { AIOrganiserSettingTab } from '../src/ui/settings/AIOrganiserSettingTab';
import { RARE_ROWS } from '../src/ui/settings/moreOptions';

const p = en.settingsPages;
const flags = (on: boolean, ...not: FeatureId[]) => Object.fromEntries(FEATURE_REGISTRY.filter((f) => !f.core).map((f) => [f.id, not.includes(f.id) ? !on : on]));

async function open(over: Record<string, unknown> = {}) {
    const { plugin } = await makeSettingsPlugin({ Plugin: AIOrganiserPlugin, defaults: DEFAULT_SETTINGS, t: en }, { featureFlags: flags(true), ...over });
    const tab = new AIOrganiserSettingTab({} as never, plugin);
    const el = document.body.appendChild(document.createElement('div'));
    tab.containerEl = el;
    const show = async (page: SettingsPageId | null): Promise<void> => { tab.showPage(page); await tab.render(); await flushRender(); };
    return { plugin, tab, el, show };
}
const rowNames = (root: ParentNode): string[] => Array.from(root.querySelectorAll('.setting-item')).map((row) => row.querySelector('.setting-item-name')?.textContent ?? '');
const doors = (root: ParentNode) => Array.from(root.querySelectorAll<HTMLElement>('.ai-organiser-settings-door'));
const doorOf = (root: ParentNode, id: string) => root.querySelector<HTMLElement>(`[data-door="${id}"]`);
const cardsOn = (root: ParentNode) => Array.from(root.querySelectorAll<HTMLElement>('.ai-organiser-settings-card[data-feature-id]')).map((e) => e.dataset.featureId);
const cardsOff = (root: ParentNode) => Array.from(root.querySelectorAll<HTMLElement>('.ai-organiser-settings-also [data-feature-id]')).map((e) => e.dataset.featureId);

beforeAll(() => {
    setupSettingsDom();
    HTMLElement.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => { document.body.replaceChildren(); recordedSettings.length = 0; });

describe('leaving the settings', () => {
    it('while a page is still being drawn: it stops, takes no focus, and the next visit draws the first page', async () => {
        const { tab, el, show } = await open();
        await show('notes');
        const elsewhere = document.body.appendChild(document.createElement('input'));
        tab.go('making');
        tab.hide();
        elsewhere.focus();
        await flushRender();
        expect(document.activeElement).toBe(elsewhere);
        await tab.render();
        await flushRender();
        expect(el.querySelector('h2')).toBeNull();
        expect(doorOf(el, 'more')).not.toBeNull();
    });
});

it('with Azure, "Specialist providers" says what Azure cannot do as well', async () => {
    const { el, show } = await open({ cloudServiceType: 'azure-openai' });
    await show('your-ai');
    const part = el.querySelector('[data-section-id="specialist-providers"]')!;
    const row = Array.from(part.querySelectorAll('.setting-item')).find((r) => r.querySelector('.setting-item-name')?.textContent === en.aiJobs.names.recordings)!;
    const says = row.querySelector('.setting-item-description')!.textContent!;
    expect(says).not.toBe('');
    expect(says).not.toBe(en.yourAi.by.replace('{company}', 'Azure'));
});

describe('nothing is lost', () => {
    it('every setting of the old page is on one of the pages, in its section', async () => {
        const before = JSON.parse(fs.readFileSync('tests/fixtures/settings-rows-before.json', 'utf8')) as Record<string, string[]>;
        const { el, show } = await open();
        const now: Record<string, string[]> = {};
        for (const page of SETTINGS_PAGES) {
            await show(page.id);
            expect(el.querySelector('.ai-organiser-settings-part > .mod-warning')?.textContent ?? '', page.id).not.toContain('could not');
            for (const part of Array.from(el.querySelectorAll<HTMLElement>('[data-section-id]'))) now[part.dataset.sectionId!] = rowNames(part);
            if (page.id === 'tasks') now.integrations = rowNames(el);
        }
        // Moved on purpose: what asks before it changes a note stands with the privacy settings.
        now['sub-interface'].push(...now['sub-privacy']);
        // Which names are heard is one question now, and it stands with the meeting notes.
        now['sub-audio'].push(...now['meeting-minutes']);
        // Two cards of one page had them: the first that is on draws them.
        now['sub-capture-inbox'].push(...now['sub-inbox-sweep']);
        const names = new Map([...en.settingsSearch.renamed.flatMap(({ now: name, was }) => was.split(', ').map((x) => [x, name] as const)).concat([['Weekly review, return dates and agendas', 'Weekly review']]),
            ['Agent index', en.features['agent-index'].label], ['Drive folder inventory', en.features['cloud-inventory'].label]]);
        const lost = Object.entries(before).flatMap(([id, rows]) => rows.filter((row) => !now[id]?.includes(row) && !now[id]?.includes(names.get(row)!)).map((row) => `${id}: ${row}`));
        // The headings are made with their first entry now, for everybody. The other is a line without a control: it only said that the brand has a section
        // of its own. The search still answers to its name.
        // Retired: the AI mark is always kept in aio-status, so there is nothing to choose.
        expect(lost).toEqual(['tagging: Add note sections', 'sub-pres-models: Brand guidelines path', "sub-bases: Where the AI's processing mark is kept"]);
    }, 60000);

    it('every row that is put behind "More options" is drawn under that name', async () => {
        const { el, show } = await open({ researchPerspectivePreset: 'custom', enableResearchZoteroIntegration: true });
        const inFold: Record<string, string[]> = {};
        for (const page of SETTINGS_PAGES) {
            await show(page.id);
            for (const part of Array.from(el.querySelectorAll<HTMLElement>('[data-section-id]'))) {
                inFold[part.dataset.sectionId!] = Array.from(part.querySelectorAll('.ai-organiser-more-options')).flatMap(rowNames);
            }
        }
        const unknown = Object.entries(RARE_ROWS).flatMap(([id, names]) => names(en).filter((name) => !inFold[id]?.some((row) => row.startsWith(name))).map((name) => `${id}: ${name}`));
        expect(unknown).toEqual([]);
    }, 60000);

    it('looking at every page, twice, stores nothing and asks nobody', async () => {
        const { plugin, show } = await open();
        const before = JSON.stringify(plugin.settings);
        for (let i = 0; i < 2; i++) for (const page of [null, ...SETTINGS_PAGES.map((x) => x.id)]) await show(page);
        expect(JSON.stringify(plugin.settings)).toBe(before);
        expect(plugin.saveSettings).not.toHaveBeenCalled();
        expect(requestUrl).not.toHaveBeenCalled();
    }, 60000);
});

describe('the first page', () => {
    it('shows only the places in which something is on', async () => {
        const { el, show } = await open({ featureFlags: flags(false, 'kindle') });
        await show(null);
        const places = PLACES.filter((place) => doorOf(el, place.id)).map((place) => place.id);
        expect(places).toContain('reading');
        expect(places).not.toContain('ai-apps');
        expect(doorOf(el, 'reading')!.textContent).toContain(en.features.kindle.label);
        for (const id of ['more', 'privacy', 'advanced']) expect(doorOf(el, id), id).not.toBeNull();
    });

    it('without an AI the first line leads to connecting one', async () => {
        const { plugin, el, show } = await open();
        const openWelcome = vi.spyOn(plugin, 'openWelcome').mockImplementation(() => {});
        await show(null);
        expect(doors(el)[0].textContent).toContain(p.home.notConnected);
        doors(el)[0].click();
        expect(openWelcome).toHaveBeenCalledOnce();
    });

    it('"What do you want to do?" opens the ticks, and has their name', async () => {
        const { plugin, el, show } = await open();
        const list = vi.spyOn(plugin, 'openWantList').mockImplementation(() => {});
        await show(null);
        expect(doorOf(el, 'more')!.textContent).toContain(p.wants.title);
        doorOf(el, 'more')!.click();
        expect(list).toHaveBeenCalledOnce();
    });

    it('a line leads to its page, and back; the person stays where they were', async () => {
        const { el, show } = await open();
        await show(null);
        doorOf(el, 'reading')!.click();
        await flushRender();
        expect(el.querySelector('h2')!.textContent).toBe(p.pages.reading.name);
        expect(document.activeElement).toBe(el.querySelector('h2'));
        el.querySelector<HTMLElement>('.ai-organiser-settings-back')!.click();
        await flushRender();
        expect(document.activeElement).toBe(doorOf(el, 'reading'));
    });
});

describe('a page', () => {
    it('a feature that is on has a card with its sections; one that is off is a line under "Also possible here"', async () => {
        const { el, show } = await open({ featureFlags: flags(true, 'kindle') });
        await show('reading');
        expect(cardsOn(el)).toEqual(['research', 'web-reader', 'newsletter', 'audio-narration']);
        expect(cardsOff(el)).toEqual(['kindle']);
        expect(el.querySelector('[data-section-id="sub-kindle"]')).toBeNull();
        expect(el.querySelector('[data-feature-id="newsletter"] [data-section-id="sub-newsletter"]')).not.toBeNull();
    });

    it('a switch turns on that feature, and only that one', async () => {
        const { plugin, el, show } = await open({ featureFlags: flags(true, 'kindle') });
        const apply = vi.spyOn(plugin, 'applyFeatureFlags').mockResolvedValue();
        await show('reading');
        recordedSettings.filter((s) => s.name === en.features.kindle.label).at(-1)!.controls[0].change!(true);
        expect(apply).toHaveBeenCalledWith(flags(true));
        expect(el.querySelector('.ai-organiser-reload-pending')).toBeNull();
    });

    it('without an AI it asks for that one thing, and the first page counts no steps for it', async () => {
        const { plugin, el, show } = await open({ featureFlags: flags(false, 'minutes', 'kindle') });
        await show('meetings');
        const box = el.querySelector('.ai-organiser-settings-needs')!;
        expect(rowNames(box)).toEqual([p.connectAi.name]);
        const openWelcome = vi.spyOn(plugin, 'openWelcome').mockImplementation(() => {});
        recordedSettings.filter((s) => s.name === p.connectAi.name).at(-1)!.controls[0].click!();
        expect(openWelcome).toHaveBeenCalledOnce();
        await show(null);
        expect(doorOf(el, 'meetings')!.textContent).not.toContain(p.home.stepOne);
    });

    it('what two cards of a page share is drawn once, by the first that is on', async () => {
        const count = async (...on: FeatureId[]): Promise<number> => {
            const { el, show } = await open({ featureFlags: flags(false, ...on) });
            await show('tasks');
            return rowNames(el).filter((name) => name === en.filing.settingName).length;
        };
        expect(await count('inbox-sweep', 'capture-inbox')).toBe(1);
        expect(await count('capture-inbox')).toBe(1);
        expect(await count('inbox-sweep')).toBe(1);
    });

    it('names what is missing at the top', async () => {
        const { el, show } = await open({ newsletterScriptUrl: '' });
        await show('reading');
        const box = el.querySelector('.ai-organiser-settings-needs')!;
        expect(box.textContent).toContain(p.stillNeed);
        expect(box.textContent).toContain(p.needs.newsletter.name);
    });

    it('a fold that the person opened stays open when the page is drawn again, and closes when the settings are left', async () => {
        const { tab, el, show } = await open();
        const fold = () => el.querySelector<HTMLDetailsElement>('[data-section-id="sub-newsletter"] details.ai-organiser-more-options')!;
        await show('reading');
        expect(fold().open).toBe(false);
        fold().open = true;
        fold().dispatchEvent(new Event('toggle'));
        await show('reading');
        expect(fold().open).toBe(true);
        tab.hide();
        await show('reading');
        expect(fold().open).toBe(false);
    });

    it('a way in from elsewhere opens the fold around the row', async () => {
        const { tab, el } = await open();
        tab.reveal('sub-newsletter', en.settings.newsletter.homeRegion);
        await flushRender();
        await flushRender();
        const hit = el.querySelector<HTMLElement>('.ai-organiser-settings-hit')!;
        expect(hit.querySelector('.setting-item-name')!.textContent).toBe(en.settings.newsletter.homeRegion);
        expect(hit.closest('details')!.open).toBe(true);
    });

    it('two redraws at once draw every section once', async () => {
        const { tab, el } = await open();
        tab.showPage('reading');
        await Promise.all([tab.render(), tab.render(), tab.render()]);
        expect(el.querySelectorAll('[data-section-id="sub-newsletter"]')).toHaveLength(1);
    });
});

describe('search on the real pages', () => {
    async function search(words: string, over: Record<string, unknown> = {}) {
        const x = await open(over);
        await x.show(null);
        const input = x.el.querySelector<HTMLInputElement>('input[type="search"]')!;
        input.value = words;
        input.dispatchEvent(new Event('input'));
        await new Promise((r) => setTimeout(r, 170));
        for (let i = 0; i < 5; i++) await flushRender();
        const results = () => Array.from(x.el.querySelectorAll<HTMLElement>('.ai-organiser-settings-search .ai-organiser-settings-door'));
        const names = () => results().map((e) => e.querySelector('.ai-organiser-settings-door-name')!.textContent);
        return { ...x, results, names, status: () => x.el.querySelector('.ai-organiser-settings-search-status')!.textContent };
    }

    it('a feature whose part of the settings has its name is found once', async () => {
        const s = await search(en.features.minutes.label);
        expect(s.names().filter((name) => name === en.features.minutes.label)).toHaveLength(1);
    });

    it('the old name of the menu finds the favourites', async () => {
        expect((await search('picker')).names()).toContain('Favourites');
    });

    it('a setting by its name, and it leads there', async () => {
        const s = await search(en.settings.newsletter.homeRegion);
        expect(s.names()[0]).toBe(en.settings.newsletter.homeRegion);
        s.results()[0].click();
        await flushRender();
        await flushRender();
        expect(s.el.querySelector('h2')!.textContent).toBe(p.pages.reading.name);
        expect(s.el.querySelector('.ai-organiser-settings-hit .setting-item-name')!.textContent).toBe(en.settings.newsletter.homeRegion);
    });

    it('a setting of a feature that is off leads to its switch and turns nothing on', async () => {
        const s = await search(en.settings.newsletter.homeRegion, { featureFlags: flags(true, 'newsletter') });
        expect(s.names()).toEqual([en.features.newsletter.label]);
        expect(s.results()[0].textContent).toContain(p.off);
        s.results()[0].click();
        await flushRender();
        await flushRender();
        expect(s.el.querySelector<HTMLElement>('.ai-organiser-settings-hit')!.dataset.featureId).toBe('newsletter');
        expect(s.plugin.settings.featureFlags.newsletter).toBe(false);
    });

    it('a setting that is gone says what the app does now', async () => {
        const s = await search('polish passes');
        expect(s.el.querySelector('.ai-organiser-settings-gone')!.textContent).toContain('no effect');
    });

    it('nothing at all: says so and leaves the page in view', async () => {
        const s = await search('zzzzz');
        expect(s.names()).toEqual([]);
        expect(s.status()).toContain('zzzzz');
        expect(doorOf(s.el, 'advanced')!.closest('.ai-organiser-hidden')).toBeNull();
    });
});

it('what was focused on one page is not focused on another, whatever way leads there', async () => {
    const { tab } = await open();
    const ways = [() => tab.goTo({ page: 'reading' }), () => tab.revealSection('sub-kindle'), () => tab.hide()];
    for (const go of ways) {
        Object.assign(tab.yourAi, { focus: 'pdf' });
        go();
        expect(tab.yourAi).toMatchObject({ focus: null });
    }
});

it('a link to a section ends at that section, also when what stands above it fills in later', async () => {
    const { tab, el } = await open();
    const put = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    tab.revealSection('sub-brand');
    await tab.render();
    await flushRender();
    put.mockClear();
    await new Promise((done) => { window.setTimeout(done, 850); });
    expect(put.mock.contexts.at(-1)).toBe(el.querySelector('[data-section-id="sub-brand"]'));
    put.mockRestore();
});
