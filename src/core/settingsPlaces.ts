/**
 * Which page of the settings holds what: the one list. A card is a feature with its switch and its own sections; who owns a section is still said by
 * `SECTION_FEATURE`. `tests/settingsPages.test.ts` fails when a feature or a section stands nowhere, or twice.
 */
import type { FeatureId } from './features';

export type PlaceId = 'notes' | 'meetings' | 'tasks' | 'files' | 'ask' | 'reading' | 'making' | 'ai-apps';
export type SettingsPageId = PlaceId | 'your-ai' | 'privacy' | 'advanced';

export interface SettingsCard { readonly feature: FeatureId; readonly sections: readonly string[] }
export interface SettingsPage {
    readonly id: SettingsPageId;
    readonly icon: string;
    /** Sections that belong to no switch, above the cards. */
    readonly sections: readonly string[];
    /** The same, but closed until they are asked for. */
    readonly folds: readonly string[];
    readonly cards: readonly SettingsCard[];
}

const card = (feature: FeatureId, ...sections: string[]): SettingsCard => ({ feature, sections });
const place = (id: PlaceId, icon: string, ...cards: SettingsCard[]): SettingsPage & { id: PlaceId } => ({ id, icon, sections: [], folds: [], cards });

export const PLACES: readonly (SettingsPage & { readonly id: PlaceId })[] = [
    place('notes', 'file-text',
        card('summarize', 'summarization'), card('tagging', 'tagging'), card('translate'), card('smart-note'), card('digitisation', 'sub-digitisation'),
        card('sketch', 'sub-sketch'), card('quick-peek'), card('flashcards'), card('bases', 'sub-bases')),
    place('meetings', 'mic', card('minutes', 'sub-audio', 'meeting-minutes'), card('plaud-import', 'sub-plaud-import')),
    place('tasks', 'inbox',
        card('inbox-sweep', 'sub-inbox-sweep'), card('capture-inbox', 'sub-capture-inbox'), card('google-tasks-export', 'sub-google-tasks', 'sub-projects')),
    place('files', 'folder',
        card('onedrive-link'), card('cloud-inventory', 'sub-cloud-inventory'), card('cloud-offload'), card('claude-import', 'sub-claude-import'),
        card('embed-scan', 'sub-find-embeds'), card('vault-upkeep', 'sub-vault-upkeep')),
    place('ask', 'message-square', card('chat', 'ai-chat'), card('semantic-search', 'sub-semantic-search', 'sub-visual-search')),
    place('reading', 'book-open',
        card('research', 'sub-research'), card('web-reader'), card('newsletter', 'sub-newsletter'), card('kindle', 'sub-kindle'),
        card('audio-narration', 'sub-audio-narration')),
    place('making', 'presentation',
        card('presentation', 'sub-pres-models'), card('export', 'sub-export', 'sub-brand'), card('canvas', 'sub-canvas'), card('mermaid-chat', 'sub-mermaid')),
    place('ai-apps', 'plug-zap',
        card('ai-workspaces', 'sub-ai-workspaces'), card('agent-connectors', 'sub-agent-connectors'), card('agent-index', 'sub-agent-index'),
        card('notebooklm', 'sub-notebooklm')),
];

export const SETTINGS_PAGES: readonly SettingsPage[] = [
    { id: 'your-ai', icon: 'bot', sections: ['your-ai'], folds: ['ai-provider', 'specialist-providers'], cards: [] },
    ...PLACES,
    { id: 'privacy', icon: 'shield', sections: ['sub-protected-folders', 'sub-privacy'], folds: [], cards: [card('folder-holds')] },
    { id: 'advanced', icon: 'wrench', sections: [], folds: ['sub-quick-commands', 'sub-interface', 'sub-mobile', 'advanced'], cards: [] },
];

/** Every section of a page, in its order. */
export const sectionsOf = (page: SettingsPage): string[] => [...page.sections, ...page.folds, ...page.cards.flatMap((c) => c.sections)];

export function pageOfSection(section: string): SettingsPage | undefined {
    return SETTINGS_PAGES.find((page) => sectionsOf(page).includes(section));
}
