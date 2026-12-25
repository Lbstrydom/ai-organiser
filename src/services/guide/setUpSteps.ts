/**
 * The way from "not there yet" to "ready" for one entry of the feature guide, as a list of steps that is worked out again from the settings each
 * time it is shown. Pure. What is missing is `featureGuide`'s answer; this only adds what is done already, and what stands at the end.
 */
import type { Translations } from '../../i18n/types';
import type { AiJobId } from '../aiJobs';
import { setupNeeds } from '../setupNeeds';
import { ALL_ON, featureGuide, GUIDE_ITEMS, type GuideEntry, type GuideInput, type GuideItem, type GuideItemId, type GuideNeed } from './featureGuide';

export interface SetUpStep {
    /** `look-up`: what the AI can do could not be read, so nobody knows whether something is missing. */
    readonly kind: GuideNeed['kind'] | 'look-up';
    readonly name: string;
    readonly text: string;
    readonly done: boolean;
    readonly job?: AiJobId;
    /** Of a step with an AI that is set up: what a test showed, as "Your AI" says it. */
    readonly tested?: AiTested['state'];
}

/** What "Your AI" knows of an AI that is set up. `testing`: the answer is still to come. */
export interface AiTested { readonly job: AiJobId; readonly state: 'worked' | 'failed' | 'no-answer' | 'testing'; readonly text: string }

/** The one that decides when a thing needs several: a failure before all, and "worked" only when all did. */
export function decides(tested: readonly AiTested[]): AiTested | null {
    for (const state of ['failed', 'testing', 'no-answer', 'worked'] as const) {
        const found = tested.find((x) => x.state === state);
        if (found) return found;
    }
    return null;
}

/** The action that shows what the entry is for, offered when nothing is missing. Null: it has none that starts from here. */
export const FIRST_ACTION: Readonly<Record<GuideItemId, string | null>> = {
    'capture-inbox': 'process-inbox', 'web-reader': 'web-reader', research: 'research-web', newsletter: 'newsletter-fetch', kindle: 'kindle-sync',
    'plaud-import': 'import-plaud-meetings', 'claude-import': 'import-from-claude', 'cloud-inventory': 'refresh-cloud-inventories',
    'onedrive-link': 'insert-onedrive-link', sketch: 'new-sketch', summarize: 'smart-summarize', youtube: 'smart-summarize', pdf: 'smart-summarize',
    minutes: 'create-meeting-minutes', translate: 'smart-translate', 'smart-note': 'enhance-note', digitisation: 'digitise-image',
    presentation: 'presentation-chat', 'mermaid-chat': 'edit-mermaid-diagram', canvas: 'build-cluster-canvas', flashcards: 'export-flashcards',
    'audio-narration': 'narrate-note', export: 'export-note', 'ai-workspaces': 'create-ai-context-pack', 'inbox-sweep': 'process-inbox',
    'google-tasks-export': 'make-google-task', 'weekly-rhythm': 'weekly-review', tagging: 'smart-tag', 'note-filing': 'file-note', bases: 'upgrade-metadata',
    'cloud-offload': null, 'embed-scan': 'find-embeds', 'vault-upkeep': 'run-vault-upkeep', 'folder-holds': null, chat: 'chat-with-ai',
    'semantic-search': 'manage-index', 'visual-search': 'manage-index', 'quick-peek': 'quick-peek', 'agent-index': 'build-agent-index',
    'agent-connectors': 'open-agent-connectors', notebooklm: 'notebooklm-export',
};

/** The settings cannot tell whether these are finished (a sign-in, a program, an index): their own window goes through the rest. */
export const OWN_WINDOW_GOES_ON: ReadonlySet<GuideItemId> = new Set<GuideItemId>(['kindle', 'plaud-import', 'agent-connectors', 'semantic-search', 'visual-search']);

export function isGuideItem(id: string): id is GuideItemId {
    return Object.prototype.hasOwnProperty.call(GUIDE_ITEMS, id);
}

export interface SetUpList { readonly entry: GuideEntry; readonly steps: readonly SetUpStep[]; readonly ready: boolean }

/** Nothing to choose is set, so every step that the settings know of is still open. */
const NOTHING_SET = { featureFlags: ALL_ON, newsletterScriptUrl: '', sweepInboxFolders: [], tasksScriptUrl: '', cloudInventoryScriptUrl: '', aiShareFolders: [], claudeImportSourceFolder: '' };

export function setUpSteps(t: Translations, input: GuideInput, id: GuideItemId, tested: AiTested | null = null): SetUpList {
    const entry = featureGuide(t, input).find((e) => e.id === id)!;
    const item: GuideItem = GUIDE_ITEMS[id];
    const s = t.guide.setUp;
    const need = (kind: GuideNeed['kind']): GuideNeed | undefined => entry.needs.find((n) => n.kind === kind);
    const step = (kind: GuideNeed['kind'], name: string, text?: string): SetUpStep => {
        const open = need(kind);
        return { kind, name, done: !open, text: open ? text ?? open.text : s.done, ...(open?.kind === 'ai' ? { job: open.job } : {}) };
    };

    const steps: SetUpStep[] = [];
    if (entry.featureId === null) steps.push(step('first', s.stepFirst));
    steps.push(step('switch-on', s.stepOn.replace('{name}', () => entry.name), s.off));
    if (item.jobs) {
        const ai = step('ai', s.stepAi);
        const shown: SetUpStep = ai.done && tested ? { ...ai, text: tested.text, job: tested.job, tested: tested.state, done: tested.state === 'worked' || tested.state === 'no-answer' } : ai;
        steps.push(input.facts ? shown : { kind: 'look-up', name: s.stepAi, text: t.pluginMenu.offer.unknown, done: false });
    }
    const named = entry.featureId === null ? 'inbox-folders' : setupNeeds(NOTHING_SET, false, [entry.featureId]).at(0)?.step;
    if (need('setup') || item.setupId || (named && entry.featureId !== null)) {
        const left = entry.needs.find((n) => n.kind === 'setup');
        // The folders are chosen, but something else is not right: the step then says that.
        const known = named && (!left || left.step) ? t.settingsPages.needs[named] : null;
        steps.push(step('setup', known?.name ?? s.stepSetUp, known?.desc ?? left?.text));
    }
    return { entry, steps, ready: steps.every((x) => x.done) };
}
