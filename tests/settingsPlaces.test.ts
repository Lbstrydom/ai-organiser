import { describe, expect, it } from 'vitest';
import { FEATURE_REGISTRY, INFRA_SECTIONS, SECTION_FEATURE, SECTION_HOSTED_FEATURES } from '../src/core/features';
import { pageOfSection, SETTINGS_PAGES, sectionsOf } from '../src/core/settingsPlaces';
import { SETTINGS_SECTIONS } from '../src/ui/settings/settingsSections';
import { en } from '../src/i18n/en';

/** It asks for consent before it goes on, so it is drawn on the card of the search while its own feature is off. */
const VISUAL_SEARCH = 'sub-visual-search';
const cards = SETTINGS_PAGES.flatMap((page) => page.cards);
const placed = SETTINGS_PAGES.flatMap(sectionsOf);

describe('where a setting stands', () => {
    it('every feature with a switch stands on exactly one page; the others have their switch in another section', () => {
        const ids = cards.map((card) => card.feature);
        expect(new Set(ids).size).toBe(ids.length);
        const hosted: readonly string[] = SECTION_HOSTED_FEATURES;
        const missing = FEATURE_REGISTRY.filter((f) => !f.core && !ids.includes(f.id)).map((f) => f.id);
        for (const id of missing) expect(hosted, id).toContain(id);
    });

    it('every section stands in exactly one place, can be drawn, and belongs to the feature of its card', () => {
        expect(new Set(placed).size).toBe(placed.length);
        expect([...placed].sort()).toEqual([...Object.keys(SECTION_FEATURE), ...INFRA_SECTIONS, VISUAL_SEARCH].sort());
        expect([...placed].sort()).toEqual(Object.keys(SETTINGS_SECTIONS).sort());
        for (const { feature, sections } of cards) {
            for (const id of sections) expect(id === VISUAL_SEARCH ? 'semantic-search' : SECTION_FEATURE[id], id).toBe(feature);
        }
    });

    it('says its page for each section, and every page has a name and a line', () => {
        for (const id of placed) expect(pageOfSection(id), id).toBeDefined();
        expect(pageOfSection('no-such-section')).toBeUndefined();
        for (const { id, folds } of SETTINGS_PAGES) {
            expect(en.settingsPages.pages[id].name).toBeTruthy();
            expect(en.settingsPages.pages[id].desc).toBeTruthy();
            for (const fold of folds) expect(en.settingsPages.folds[fold], fold).toBeTruthy();
        }
    });
});
