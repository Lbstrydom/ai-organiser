/**
 * The one list of what a person can do with the plugin: what each feature does and what it still needs.
 * The guide note reads it, and so can any screen. Pure: what one person has comes in as arguments.
 *
 * Nothing here restates a rule: on or off is `isFeatureEnabled` and the two switches' gates, the AI is `answerJob`, a set-up step
 * is `setupNeeds`, `evaluateSetup` and the capture inbox's own blocker. What cannot be read (a sign-in) is not claimed.
 */
import { FEATURE_REGISTRY, type FeatureId } from '../../core/features';
import type { AIOrganiserSettings } from '../../core/settings';
import { describeError } from '../../core/friendlyErrors';
import { evaluateSetup, type SetupId } from '../../core/setupState';
import type { Translations } from '../../i18n/types';
import { answerJob, jobNeedText, type AiFacts, type AiJobId } from '../aiJobs';
import { captureBlocker } from '../captureInbox/captureConfig';
import { desktopOnlyFeature } from '../featureActivation';
import { isFeatureEnabled } from '../featureService';
import { noteFilingOn } from '../filing/filingGate';
import { weeklyRhythmOn } from '../rhythm/rhythmGate';
import { setupNeeds, type SetupStep } from '../setupNeeds';

/** The flow a note goes through: the diagram's boxes. */
export const GUIDE_FLOW = ['capture', 'make', 'decide', 'file', 'find'] as const;
/** The groups of the list: the flow, then what stands beside it. */
export const GUIDE_STEPS = [...GUIDE_FLOW, 'apps'] as const;
export type GuideStep = (typeof GUIDE_STEPS)[number];

/** Things that have no tick of their own in the feature list: two jobs of summaries, and two settings switches. */
export type GuideExtraId = 'youtube' | 'pdf' | 'note-filing' | 'weekly-rhythm';
export type GuideItemId = Exclude<FeatureId, 'provider'> | GuideExtraId;

export interface GuideItem {
    step: GuideStep;
    /** What it needs the AI for. The first that nobody can do is the one said. */
    jobs?: readonly AiJobId[];
    /** The set-up that `core/setupState.ts` describes. */
    setupId?: SetupId;
}

/**
 * Every feature but the AI itself (`provider`), in the order in which a step lists them. A feature without an entry is a type error.
 */
export const GUIDE_ITEMS = {
    'capture-inbox': { step: 'decide', jobs: ['text'], setupId: 'capture-inbox' },
    'web-reader': { step: 'capture', jobs: ['text'] },
    research: { step: 'capture', jobs: ['text', 'web-research'] },
    newsletter: { step: 'capture', jobs: ['text'] },
    kindle: { step: 'capture' },
    'plaud-import': { step: 'capture' },
    'claude-import': { step: 'capture' },
    'cloud-inventory': { step: 'capture', setupId: 'cloud-inventory' },
    'onedrive-link': { step: 'capture' },
    sketch: { step: 'capture' },
    summarize: { step: 'make', jobs: ['text'] },
    youtube: { step: 'make', jobs: ['text', 'youtube'] },
    pdf: { step: 'make', jobs: ['pdf'] },
    minutes: { step: 'make', jobs: ['text', 'recordings'] },
    translate: { step: 'make', jobs: ['text'] },
    'smart-note': { step: 'make', jobs: ['text'] },
    digitisation: { step: 'make', jobs: ['text', 'pictures'] },
    presentation: { step: 'make', jobs: ['text'] },
    'mermaid-chat': { step: 'make', jobs: ['text'] },
    canvas: { step: 'make', jobs: ['text'] },
    flashcards: { step: 'make', jobs: ['text'] },
    'audio-narration': { step: 'make', jobs: ['read-aloud'] },
    export: { step: 'make' },
    'ai-workspaces': { step: 'apps' },
    'inbox-sweep': { step: 'decide', jobs: ['text'], setupId: 'inbox-sweep' },
    'google-tasks-export': { step: 'decide', setupId: 'google-tasks' },
    'weekly-rhythm': { step: 'decide' },
    tagging: { step: 'file', jobs: ['text'] },
    'note-filing': { step: 'file' },
    bases: { step: 'file' },
    'cloud-offload': { step: 'file' },
    'embed-scan': { step: 'file' },
    'vault-upkeep': { step: 'file', setupId: 'vault-upkeep' },
    'folder-holds': { step: 'file' },
    chat: { step: 'find', jobs: ['text'] },
    'semantic-search': { step: 'find', jobs: ['search'] },
    'visual-search': { step: 'find', jobs: ['page-pictures'] },
    'quick-peek': { step: 'make', jobs: ['text'] },
    'agent-index': { step: 'apps', setupId: 'agent-index' },
    'agent-connectors': { step: 'apps' },
    notebooklm: { step: 'apps' },
} satisfies Record<GuideItemId, GuideItem>;

export type GuideNeed =
    | { kind: 'switch-on' | 'first'; text: string }
    /** `step`: the one that only the person can do; without it the text says what is wrong. */
    | { kind: 'setup'; text: string; step?: SetupStep }
    | { kind: 'ai'; text: string; job: AiJobId };

export interface GuideEntry {
    id: GuideItemId;
    /** What to switch on; null for the two switches that stand in the settings of the features that fill an inbox. */
    featureId: FeatureId | null;
    step: GuideStep;
    name: string;
    sentence: string;
    on: boolean;
    /** What it still needs, as things are set now. Empty: nothing more. */
    needs: readonly GuideNeed[];
    computerOnly: boolean;
}

export interface GuideInput {
    settings: AIOrganiserSettings;
    /** Null: the AI could not be looked up, so nothing is claimed about it. */
    facts: AiFacts | null;
    /** Normalised paths of the folders that exist (`toFolderSet`); without it a missing folder is not noticed. */
    existingFolders?: Pick<ReadonlySet<string>, 'has'>;
}

interface Subject { featureId: FeatureId | null; name: string; on: boolean }

/** Every name comes from the key that names the thing elsewhere, so a rename reaches this list by itself. */
function subject(t: Translations, settings: AIOrganiserSettings, id: GuideItemId): Subject {
    switch (id) {
        case 'youtube':
        case 'pdf': {
            const on = isFeatureEnabled(settings, 'summarize') || (id === 'pdf' && isFeatureEnabled(settings, 'translate'));
            return { featureId: 'summarize', name: t.guide.extras[id], on };
        }
        case 'note-filing':
            return { featureId: null, name: t.filing.settingName, on: noteFilingOn(settings) };
        case 'weekly-rhythm':
            return { featureId: null, name: t.rhythm.settingName, on: weeklyRhythmOn(settings) };
        default:
            return { featureId: id, name: t.features[id].label, on: isFeatureEnabled(settings, id) };
    }
}

/** One text where the feature's own description serves; the guide's own only where it does not. */
function sentenceOf(t: Translations, id: GuideItemId): string {
    switch (id) {
        case 'youtube':
        case 'pdf':
        case 'note-filing':
        case 'weekly-rhythm':
            return t.guide.sentences[id];
        default:
            return t.guide.sentences[id] ?? t.features[id].desc;
    }
}

/** Every feature switched on, so the steps of a feature that is off are still known. */
export const ALL_ON = Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, true]));

type SetupLeft = Extract<GuideNeed, { kind: 'setup' }>;
const stepLeft = (t: Translations, step: SetupStep): SetupLeft => ({ kind: 'setup', step, text: t.settingsPages.needs[step].short });

/** What is left of the set-up, by its name. */
function setupLeft(t: Translations, featureId: FeatureId | null, setupId: SetupId | undefined, input: GuideInput): SetupLeft | null {
    const { settings } = input;
    // The steps only the person can do are listed in one place. A step that needs a computer is still said: the line says "Computer only".
    const step = featureId && setupNeeds({ ...settings, featureFlags: ALL_ON }, false, [featureId]).at(0)?.step;
    if (step) return stepLeft(t, step);
    if (!setupId) return null;
    const { state, reason } = evaluateSetup(setupId, settings, { existingFolders: input.existingFolders });
    // Whether a connection still answers is not looked at here, so nothing is said about it.
    if (reason && (state === 'not-set-up' || reason === 'incomplete' || reason === 'missing-folder')) return { kind: 'setup', text: t.setup.reasons[reason] };
    // The set-up description cannot express the keep-out rule; the capture inbox says it itself. The AI is asked about separately.
    const blocker = setupId === 'capture-inbox' ? captureBlocker(settings, true) : null;
    return blocker ? { kind: 'setup', text: describeError(t, blocker).message } : null;
}

function needsOf(t: Translations, input: GuideInput, id: GuideItemId, { featureId, on }: Subject): GuideNeed[] {
    const item: GuideItem = GUIDE_ITEMS[id];
    const needs: GuideNeed[] = [];
    if (!on) needs.push({ kind: 'switch-on', text: t.guide.need.switchOn });
    if (id === 'note-filing' || id === 'weekly-rhythm') {
        const feeders = ['capture-inbox', 'inbox-sweep', 'plaud-import'] as const;
        if (!feeders.some((f) => isFeatureEnabled(input.settings, f))) {
            const [a, b, c] = feeders.map((f) => t.features[f].label);
            needs.push({ kind: 'first', text: t.guide.need.inboxFirst.replace('{a}', a).replace('{b}', b).replace('{c}', c) });
        }
    }
    const facts = input.facts;
    if (facts) {
        for (const job of item.jobs ?? []) {
            const answer = answerJob(job, facts);
            if (answer.now !== null) continue;
            // Any company will do as the main AI, and naming them all on every line helps nobody.
            const text = job === 'text' && !answer.azure ? t.guide.need.mainAi : jobNeedText(t, answer);
            needs.push({ kind: 'ai', job, text });
            break;
        }
    }
    // A note is filed out of an inbox folder; an import can fill an inbox without one having been chosen.
    const noInbox = id === 'note-filing' && !input.settings.sweepInboxFolders.some((f) => f.trim() !== '');
    const left = noInbox ? stepLeft(t, 'inbox-folders') : setupLeft(t, featureId, item.setupId, input);
    if (left) needs.push(left);
    return needs;
}

/** Everything the person can do, step by step, with what each still needs. */
export function featureGuide(t: Translations, input: GuideInput): GuideEntry[] {
    const entries = (Object.keys(GUIDE_ITEMS) as GuideItemId[]).map((id) => {
        const thing = subject(t, input.settings, id);
        const { featureId, name, on } = thing;
        const sentence = sentenceOf(t, id);
        const computerOnly = featureId !== null && id !== 'youtube' && id !== 'pdf' && desktopOnlyFeature(featureId);
        return { id, featureId, step: GUIDE_ITEMS[id].step, name, sentence, on, needs: needsOf(t, input, id, thing), computerOnly };
    });
    return GUIDE_STEPS.flatMap((step) => entries.filter((e) => e.step === step));
}

/** The one line that says how a thing stands: on, or what it needs. */
export function guideStatus(t: Translations, entry: GuideEntry): string {
    const parts = entry.needs.map((n) => n.text);
    if (entry.on) parts.unshift(t.guide.need.on);
    if (entry.computerOnly) parts.push(t.guide.need.computerOnly);
    return parts.map((p) => (p.endsWith('.') ? p : `${p}.`)).join(' ');
}
