/**
 * Where the texts of a settings section stand in the language file. A section of a feature that is off is not drawn, so the settings search reads
 * its names and descriptions here. `tests/settingsSearch.test.ts` fails when a section of a feature that can be off is missing.
 */
import type { Translations } from '../../i18n/types';

/** The title of the section, and the part of the language file with its rows. */
const PARTS: Readonly<Record<string, (t: Translations) => readonly [title: string, ...parts: unknown[]]>> = {
    'summarization': (t) => [t.features.summarize.label, t.settings.summarization],
    'meeting-minutes': (t) => [t.features.minutes.label, t.settings.minutes, { q: t.questions.speaking }, { q: t.questions.look }],
    'sub-audio': (t) => [t.settings.audioTranscription.title, t.settings.audioTranscription],
    'sub-audio-narration': (t) => [t.features['audio-narration'].label, t.settings.audioNarration, { q: t.questions.aloud }],
    'sub-digitisation': (t) => [t.features.digitisation.label, t.settings.digitisation],
    'sub-sketch': (t) => [t.features.sketch.label, t.settings.sketch],
    'sub-kindle': (t) => [t.features.kindle.label, t.settings.kindle],
    'sub-semantic-search': (t) => [t.features['semantic-search'].label, t.settings.semanticSearch, t.settings.visualSearch],
    'sub-canvas': (t) => [t.features.canvas.label, t.canvas],
    'sub-mermaid': (t) => [t.features['mermaid-chat'].label, t.modals.mermaidChat, { q: t.questions.diagram }, { q: t.questions.outdated }],
    'sub-research': (t) => [t.features.research.label, t.settings.research, { q: t.questions.sources }],
    'sub-bases': (t) => [t.features.bases.label, t.settings.bases],
    'sub-notebooklm': (t) => [t.features.notebooklm.label, t.settings.notebookLM],
    'sub-newsletter': (t) => [t.features.newsletter.label, t.settings.newsletter],
    'sub-export': (t) => [t.features.export.label, t.settings.export],
    'sub-brand': (t) => [t.settings.brand.title, t.settings.brand],
    'sub-agent-index': (t) => [t.features['agent-index'].label, t.agentIndex],
    'sub-cloud-inventory': (t) => [t.features['cloud-inventory'].label, t.cloudInventory, t.offload],
    'sub-inbox-sweep': (t) => [t.features['inbox-sweep'].label, t.inboxSweep],
    'sub-capture-inbox': (t) => [t.features['capture-inbox'].label, t.captureInbox],
    'sub-google-tasks': (t) => [t.features['google-tasks-export'].label, t.googleTasks],
    'sub-projects': (t) => [t.projects.sectionTitle, t.projects],
    'sub-ai-workspaces': (t) => [t.features['ai-workspaces'].label, t.aiWorkspaces],
    'sub-vault-upkeep': (t) => [t.features['vault-upkeep'].label, t.vaultUpkeep],
    'sub-find-embeds': (t) => [t.features['embed-scan'].label, t.embedScan],
    'sub-agent-connectors': (t) => [t.features['agent-connectors'].label, t.agentConnectors],
    'sub-claude-import': (t) => [t.features['claude-import'].label, t.claudeImport],
    'sub-pres-models': (t) => [t.features.presentation.label, t.presentationModels, t.settings.aichat],
    'sub-plaud-import': (t) => [t.features['plaud-import'].label, t.plaudImport, t.meetingPipeline],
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
