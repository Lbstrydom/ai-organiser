/**
 * The settings in the search of the full window: which sections hold the typed words, and what became of settings that are gone. The matching,
 * the texts and the list of gone settings are those of the settings page, so both searches answer alike. Pure.
 */
import type { Translations } from '../../i18n/types';
import { SECTION_FEATURE, type FeatureId } from '../../core/features';
import { foldWords, queryWords } from '../../core/actionSearch';
import { matchesQuery, planAside } from '../settings/settingsSearch';
import { sectionTexts } from '../settings/sectionTexts';

interface Place {
    readonly id: string;
    /** The section it stands in; its own id for one at the top */
    readonly parent: string;
    /** For a section whose texts `sectionTexts` does not have */
    readonly title?: (t: Translations) => string;
    /** Everyday words that its own texts do not have */
    readonly words?: string;
    /** For a section that belongs to a feature without being in SECTION_FEATURE */
    readonly feature?: FeatureId;
}

const under = (parent: string, ...ids: readonly string[]): Place[] => ids.map((id) => ({ id, parent }));

/** Every section of the settings page. `tests/menuSearchSettings.test.ts` draws the page and fails when this list no longer fits it. */
export const SETTINGS_PLACES: readonly Place[] = [
    { id: 'features', parent: 'features', title: (t) => t.features.title, words: 'turn on off switch' },
    { id: 'your-ai', parent: 'your-ai', title: (t) => t.yourAi.title, words: 'key company provider model test connection what works missing' },
    { id: 'ai-provider', parent: 'ai-provider', title: (t) => t.settings.llm.title, words: 'key api model company openai chatgpt claude gemini azure ollama' },
    { id: 'specialist-providers', parent: 'specialist-providers', title: (t) => t.settings.specialistProviders.title, words: 'key youtube pdf audio recording company model' },
    { id: 'tagging', parent: 'tagging', title: (t) => t.settings.tagging.title, words: 'tags labels language' },
    { id: 'summarization', parent: 'summarization', words: 'summary style tone length persona' },
    { id: 'capture-input', parent: 'capture-input', title: (t) => t.settings.captureInput.title },
    ...under('capture-input', 'sub-audio', 'sub-audio-narration', 'sub-digitisation', 'sub-sketch', 'sub-kindle'),
    { id: 'meeting-minutes', parent: 'meeting-minutes' },
    { id: 'vault-intelligence', parent: 'vault-intelligence', title: (t) => t.settings.vaultIntelligence.title },
    ...under('vault-intelligence', 'sub-semantic-search', 'sub-canvas', 'sub-mermaid', 'sub-agent-index', 'sub-agent-connectors', 'sub-research'),
    { id: 'sub-visual-search', parent: 'vault-intelligence', title: (t) => t.settings.visualSearch.title, feature: 'semantic-search' },
    { id: 'ai-chat', parent: 'ai-chat', title: (t) => t.settings.aichat.chatRootFolderTitle, words: 'memory projects folder' },
    { id: 'sub-pres-models', parent: 'ai-chat', title: (t) => t.presentationModels.settingsTitle, words: 'presentation powerpoint', feature: 'presentation' },
    { id: 'integrations', parent: 'integrations', title: (t) => t.settings.integrations.title },
    ...under('integrations', 'sub-bases', 'sub-notebooklm', 'sub-newsletter', 'sub-cloud-inventory', 'sub-inbox-sweep', 'sub-capture-inbox', 'sub-google-tasks', 'sub-projects', 'sub-ai-workspaces',
        'sub-claude-import', 'sub-plaud-import', 'sub-vault-upkeep', 'sub-find-embeds', 'sub-export', 'sub-brand'),
    { id: 'preferences', parent: 'preferences', title: (t) => t.settings.preferences.title },
    { id: 'sub-quick-commands', parent: 'preferences', title: (t) => t.settings.interface.pinnedTitle, words: 'favourites star pin' },
    { id: 'sub-interface', parent: 'preferences', title: (t) => t.settings.interface.title, words: 'english translate' },
    { id: 'sub-protected-folders', parent: 'preferences', title: (t) => t.protectedFolders.sectionTitle, words: 'lock read only never change' },
    { id: 'sub-mobile', parent: 'preferences', title: (t) => t.settings.mobile.title, words: 'phone tablet' },
    { id: 'advanced', parent: 'advanced', title: (t) => t.settings.configuration.title, words: 'folder prompts files' },
];

export interface SettingsRow {
    readonly id: string;
    readonly parent: string;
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
    const sections = SETTINGS_PLACES.flatMap((p) => {
        const known = sectionTexts(t, p.id);
        const title = p.title?.(t) ?? known?.title;
        if (!title) return [];
        const feature = p.feature ?? SECTION_FEATURE[p.id];
        const off = feature && !isEnabled(feature) ? feature : null;
        if (off && answered.has(off)) return [];
        return [{ id: p.id, parent: p.parent, title, own: known?.texts ?? [], texts: [...(known?.texts ?? []), ...(p.words ? [p.words] : [])], off }];
    });
    const plan = planAside(sections, t.settingsSearch.gone, query, named);
    // The page marks letters in a section the person sees; a row here needs a word that begins so ("ask" is not in "Tasks")
    const typed = queryWords(query);
    const begins = (texts: readonly string[]): boolean => { const words = foldWords(texts.join(' ')); return typed.every((w) => words.some((x) => x.startsWith(w))); };
    const titled = (title: string): boolean => begins([title]);
    const rows = plan.off.filter((s) => begins([s.title, ...s.texts])).map(({ id, parent, title, own, off }) => ({
        id, parent, title, off, titled: titled(title), text: titled(title) ? null : own.find((x) => begins([title, x])) ?? own.find((x) => matchesQuery([title, x], query)) ?? null,
    }));
    return { rows: [...rows.filter((r) => r.titled), ...rows.filter((r) => !r.titled)], gone: plan.gone };
}
