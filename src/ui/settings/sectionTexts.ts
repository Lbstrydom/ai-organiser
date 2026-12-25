/**
 * Where the texts of a settings section stand in the language file. A section of a feature that is off is not drawn, so the settings search reads
 * its names and descriptions here. `tests/settingsSearch.test.ts` fails when a section of a feature that can be off is missing.
 */
import type { Translations } from '../../i18n/types';

/** The title of the section, and the part of the language file with its rows. */
const PARTS: Readonly<Record<string, (t: Translations) => readonly [title: string, ...parts: unknown[]]>> = {
    'summarization': (t) => [t.settings.summarization.title, t.settings.summarization],
    'meeting-minutes': (t) => [t.settings.minutes.title, t.settings.minutes],
    'sub-audio': (t) => [t.settings.audioTranscription.title, t.settings.audioTranscription],
    'sub-audio-narration': (t) => [t.settings.audioNarration.title, t.settings.audioNarration],
    'sub-digitisation': (t) => [t.settings.digitisation.title, t.settings.digitisation],
    'sub-sketch': (t) => [t.settings.sketch.title, t.settings.sketch],
    'sub-kindle': (t) => [t.settings.kindle.title, t.settings.kindle],
    'sub-semantic-search': (t) => [t.settings.semanticSearch.title, t.settings.semanticSearch, t.settings.visualSearch],
    'sub-canvas': (t) => [t.canvas.settingsTitle, t.canvas],
    'sub-mermaid': (t) => [t.modals.mermaidChat.settingsTitle, t.modals.mermaidChat],
    'sub-research': (t) => [t.settings.research.title, t.settings.research],
    'sub-bases': (t) => [t.settings.bases.title, t.settings.bases],
    'sub-notebooklm': (t) => [t.settings.notebookLM.title, t.settings.notebookLM],
    'sub-newsletter': (t) => [t.settings.newsletter.title, t.settings.newsletter],
    'sub-export': (t) => [t.settings.export.title, t.settings.export],
    'sub-brand': (t) => [t.settings.brand.title, t.settings.brand],
    'sub-agent-index': (t) => [t.agentIndex.sectionTitle, t.agentIndex],
    'sub-cloud-inventory': (t) => [t.cloudInventory.sectionTitle, t.cloudInventory, t.offload],
    'sub-inbox-sweep': (t) => [t.inboxSweep.sectionTitle, t.inboxSweep],
    'sub-capture-inbox': (t) => [t.captureInbox.sectionTitle, t.captureInbox],
    'sub-google-tasks': (t) => [t.googleTasks.sectionTitle, t.googleTasks],
    'sub-projects': (t) => [t.projects.sectionTitle, t.projects],
    'sub-ai-workspaces': (t) => [t.aiWorkspaces.sectionTitle, t.aiWorkspaces],
    'sub-vault-upkeep': (t) => [t.vaultUpkeep.sectionTitle, t.vaultUpkeep],
    'sub-find-embeds': (t) => [t.embedScan.settingsTitle, t.embedScan],
    'sub-agent-connectors': (t) => [t.agentConnectors.sectionTitle, t.agentConnectors],
    'sub-claude-import': (t) => [t.claudeImport.sectionTitle, t.claudeImport],
    'sub-pres-models': (t) => [t.presentationModels.settingsTitle, t.presentationModels, t.settings.aichat],
    'sub-plaud-import': (t) => [t.plaudImport.sectionTitle, t.plaudImport, t.meetingPipeline],
};

/** Every description has a name beside it (`x` and `xDesc`, or `xName` and `xDesc`): that pair is a row. Messages of the feature are left out. */
function rows(part: unknown): string[] {
    if (part === null || typeof part !== 'object') return [];
    const texts = part as Record<string, unknown>;
    return Object.entries(texts).flatMap(([key, value]) => {
        if (value !== null && typeof value === 'object') {
            const { name, description } = value as Record<string, unknown>;
            return typeof name === 'string' && typeof description === 'string' ? [`${name} ${description}`] : rows(value);
        }
        if (typeof value !== 'string' || !key.endsWith('Desc')) return [];
        const base = key.slice(0, -'Desc'.length);
        const name = texts[`${base}Name`] ?? texts[`${base}Label`] ?? texts[`${base}Title`] ?? texts[base];
        return typeof name === 'string' ? [`${name} ${value}`] : [];
    });
}

export function sectionTexts(t: Translations, id: string): { title: string; texts: string[] } | null {
    const [title, ...parts] = PARTS[id]?.(t) ?? [];
    return title === undefined ? null : { title, texts: parts.flatMap(rows) };
}
