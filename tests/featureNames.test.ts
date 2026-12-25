// @vitest-environment happy-dom
/** Each feature has one name; the names it had before are no longer on the screen, and still lead to it. */
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => ({
    ...await import('./mocks/obsidian'),
    ...(await import('./helpers/settingsHarness')).settingsObsidianOverrides(),
    requestUrl: vi.fn(),
}));

import AIOrganiserPlugin from '../src/main';
import { FEATURE_REGISTRY, SECTION_FEATURE, type FeatureId } from '../src/core/features';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { SETTINGS_PAGES, sectionsOf } from '../src/core/settingsPlaces';
import { en } from '../src/i18n/en';
import { findSettings } from '../src/ui/modals/settingsResults';
import { AIOrganiserSettingTab } from '../src/ui/settings/AIOrganiserSettingTab';
import { settingsIndex } from '../src/ui/settings/settingsFinder';
import { sectionTexts } from '../src/ui/settings/sectionTexts';
import { findLines } from '../src/ui/settings/settingsSearch';
import { SETTINGS_SECTIONS } from '../src/ui/settings/settingsSections';
import { makeSettingsPlugin, setupSettingsDom } from './helpers/settingsHarness';

const { oldNames, renamed } = en.settingsSearch;
const old = Object.entries(oldNames).flatMap(([feature, names]) => names!.split(', ').map((name) => ({ feature: feature as FeatureId, name })));

const placed = SETTINGS_PAGES.flatMap(sectionsOf);

/** Names that a person must not read any more. Everyday words that are still in use (tagging, narration, export, canvas) are not on the list. */
const GONE = /\b(inbox )?sweeps?\b|\bswept\b|capture inbox|agent index|AI workspaces?\b|import from claude|connect an AI app|find embeds|vault upkeep|\bupkeep\b|drive folder inventory|(cloud|drive) inventor|\boffload|smart digitisation|\bdigitis|sketch pad|quick peek|web reader|mermaid chat|canvas boards|meeting minutes|import plaud|plaud import\b|semantic search|visual search|bases integration|smart notes?\b/i;

/** Where an old name stays: action names have an owner of their own, old names are there to be searched, and one title is written into notes and read back. */
const LEFT = /^(commands|contextMenu|modals\.commandPicker|settingsSearch\.(oldNames|renamed|synonyms|gone\.\d+\.was))(\.|$)|^aiWorkspaces\.blockTitle$/;

function* texts(value: unknown, path = ''): Generator<[string, string]> {
    if (typeof value === 'string') yield [path, value];
    else if (value !== null && typeof value === 'object') for (const [key, inner] of Object.entries(value)) yield* texts(inner, path ? `${path}.${key}` : key);
}

describe('one name for each feature', () => {
    it('no text uses a name that is gone', () => {
        expect([...texts(en)].filter(([path, text]) => !LEFT.test(path) && GONE.test(text)).map(([path, text]) => `${path}: ${text}`)).toEqual([]);
    });

    it('a card with one section has one title', () => {
        for (const { cards } of SETTINGS_PAGES) for (const { feature, sections } of cards) {
            if (sections.length === 1 && sectionTexts(en, sections[0])) expect(sectionTexts(en, sections[0])!.title, feature).toBe(SETTINGS_SECTIONS[sections[0]].title(en));
        }
        for (const id of ['sub-inbox-sweep', 'sub-ai-workspaces', 'meeting-minutes', 'tagging']) {
            const feature = SETTINGS_PAGES.flatMap((p) => p.cards).find((card) => card.sections.includes(id))!.feature;
            expect(SETTINGS_SECTIONS[id].title(en)).toBe(en.features[feature].label);
        }
    });
});

describe('the old names are still search words', () => {
    beforeAll(setupSettingsDom);

    it.each([true, false])('in the search of the settings page, with every feature on: %s', async (on) => {
        const featureFlags = Object.fromEntries(FEATURE_REGISTRY.filter((f) => !f.core).map((f) => [f.id, on]));
        const { plugin } = await makeSettingsPlugin({ Plugin: AIOrganiserPlugin, defaults: DEFAULT_SETTINGS, t: en }, { featureFlags });
        const index = await settingsIndex(plugin, new AIOrganiserSettingTab({} as never, plugin), document);
        for (const { feature, name } of old) expect(findLines(index, name).lines.some((e) => e.feature === feature), name).toBe(true);
        for (const { now, was } of renamed) if (index.some((e) => e.name === now)) expect(findLines(index, was).lines.map((e) => e.name), was).toContain(now);
        if (on) expect(renamed.filter(({ now }) => !index.some((e) => e.name === now)).map(({ now }) => now)).toEqual(['Turn on searching inside pictures']); // stands there while it is off
    }, 60000);

    it.each([true, false])('in the search of the full window, with everything on: %s', (on) => {
        for (const { feature, name } of old) {
            const first = Object.keys(SECTION_FEATURE).find((id) => SECTION_FEATURE[id] === feature && placed.includes(id));
            if (!first) continue;
            expect(findSettings(en, name, () => on, true, new Set()).rows.find((row) => row.id === first)?.titled, name).toBe(true);
        }
    });

    it('a renamed setting is found by the name it had, in the full window too', () => {
        expect(findSettings(en, 'visual search', () => true, false, new Set()).rows.map((row) => row.id)).toContain('sub-visual-search');
        const all = SETTINGS_PAGES.flatMap(sectionsOf).flatMap((id) => (sectionTexts(en, id)?.texts ?? []).map((text) => ({ id, text })));
        for (const { now, was } of renamed) {
            const home = all.find(({ text }) => text.startsWith(`${now} `));
            if (home) expect(findSettings(en, was, () => true, false, new Set()).rows.map((row) => row.id), was).toContain(home.id);
        }
    });
});
