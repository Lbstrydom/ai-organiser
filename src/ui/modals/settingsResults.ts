/**
 * The settings in the search of the full window: which sections hold the typed words, and what became of settings that are gone. The matching,
 * the texts and the list of gone settings are those of the settings page, so both searches answer alike. Pure.
 */
import type { Translations } from '../../i18n/types';
import { SECTION_FEATURE, type FeatureId } from '../../core/features';
import { SETTINGS_PAGES, sectionsOf } from '../../core/settingsPlaces';
import { foldWords, queryWords } from '../../core/actionSearch';
import { goneLines, matchesQuery, namesBefore } from '../settings/settingsSearch';
import { sectionTexts } from '../settings/sectionTexts';
import { SETTINGS_SECTIONS } from '../settings/settingsSections';

/** Everyday words that the texts of a section do not have. */
const WORDS: Readonly<Record<string, string>> = {
    'your-ai': 'key company provider model test connection what works missing',
    'ai-provider': 'key api model company openai chatgpt claude gemini azure ollama',
    'specialist-providers': 'key youtube pdf audio recording company model',
    'tagging': 'tags labels language',
    'summarization': 'summary style tone length persona',
    'ai-chat': 'memory projects folder',
    'sub-pres-models': 'presentation powerpoint',
    'sub-quick-commands': 'favourites star pin',
    'sub-interface': 'english translate',
    'sub-protected-folders': 'lock read only never change',
    'sub-mobile': 'phone tablet',
    'advanced': 'folder prompts files',
};

export interface SettingsRow {
    readonly id: string;
    readonly title: string;
    /** The section's own title holds the words */
    readonly titled: boolean;
    /** The text of the setting that holds the words; null when the section itself is meant */
    readonly text: string | null;
    /** The feature that has to be turned on before the section is there */
    readonly off: FeatureId | null;
}

export interface SettingsResults { readonly rows: readonly SettingsRow[]; readonly gone: Translations['settingsSearch']['gone'] }

/**
 * `named`: an action has every typed word in its name; then, as on the settings page, only sections titled so are offered.
 * `answered`: features that an action found by these words can turn on; their section is not offered as well.
 */
export function findSettings(t: Translations, query: string, isEnabled: (feature: FeatureId) => boolean, named: boolean, answered: ReadonlySet<FeatureId>): SettingsResults {
    // One or two letters are in nearly every text: that is not a search yet.
    if (query.trim().length < 3) return { rows: [], gone: [] };
    const was = (text: string): string => namesBefore(t.settingsSearch.renamed, text);
    const sections = SETTINGS_PAGES.flatMap((page) => sectionsOf(page).flatMap((id) => {
        const feature = page.cards.find((card) => card.sections.includes(id))?.feature;
        const off = feature && !isEnabled(feature) ? feature : null;
        if (off && answered.has(off)) return [];
        const own = sectionTexts(t, id)?.texts ?? [];
        const title = SETTINGS_SECTIONS[id].title(t);
        // The name a feature had before counts as its title
        const old = t.settingsSearch.oldNames[SECTION_FEATURE[id]!] ?? was(title);
        return [{ id, old, title, own, texts: WORDS[id] ? [...own, WORDS[id]] : own, off }];
    }));
    const found = sections.filter((s) => matchesQuery([s.title], query) || (s.old && matchesQuery([s.old], query)) || (!named && s.texts.some((x) => matchesQuery([s.title, x, was(x)], query))));
    // The page marks letters in a section the person sees; a row here needs a word that begins so ("ask" is not in "Tasks")
    const typed = queryWords(query);
    const begins = (texts: readonly string[]): boolean => { const words = foldWords(texts.join(' ')); return typed.every((w) => words.some((x) => x.startsWith(w))); };
    const titled = (title: string, old: string): boolean => begins([title]) || begins([old]);
    const rows = found.filter((s) => begins([s.title, s.old, ...s.texts, ...s.own.map(was)])).map(({ id, title, old, own, off }) => ({
        id, title, off, titled: titled(title, old), text: titled(title, old) ? null : own.find((x) => begins([title, x, was(x)])) ?? own.find((x) => matchesQuery([title, x, was(x)], query)) ?? null,
    }));
    return { rows: [...rows.filter((r) => r.titled), ...rows.filter((r) => !r.titled)], gone: goneLines(t.settingsSearch.gone, query, named) };
}
