/**
 * Giving one job another AI: first ask it, then store it. `prepareWay` stores nothing and `applyWay` asks nothing, so what is stored is
 * exactly what answered. The keys that exist stay; the text AI is chosen elsewhere (`mainAi.ts`).
 */
import type AIOrganiserPlugin from '../main';
import { PROVIDER_TO_SECRET_ID } from '../core/secretIds';
import type { AIOrganiserSettings } from '../core/settings';
import { err, ok, type Result } from '../core/result';
import { logger } from '../utils/logger';
import type { AdapterType } from './adapters';
import { askNow, askOf, asIf, type AddressFound, type Told } from './aiCheck';
import { isUnclear } from './aiFailure';
import type { AiUse } from './aiHeard';
import { azurePartOf, type AiJobId, type AiWay } from './aiJobs';
import { secretsFor } from './apiKeyHelpers';
import { modelAfterSwitch } from './embeddings/embeddingRegistry';
import { isAzureMode } from './azure/endpointResolver';
import { companyByShape } from './keyCompany';
import { changed, storeTogether } from './mainAi';
import { NARRATION_PROVIDERS, type NarrationProviderId } from './tts/ttsProviderRegistry';

/** A change that waits for a yes. Never changed after it is made. */
export interface Proposal {
    readonly job: AiJobId;
    readonly set: Readonly<Partial<AIOrganiserSettings>>;
    readonly secrets: Readonly<Record<string, string>>;
    /** What would do the job, and what it said; both absent for a change that was not asked. */
    readonly use?: AiUse;
    readonly told?: Told;
    readonly was: Readonly<Partial<AIOrganiserSettings>>;
}

/** Whatever else is set, a proposal was made for this main AI. */
const MAIN = ['serviceType', 'cloudServiceType', 'azureAIEndpoint', 'azureOpenAIEndpoint'] as const;

function snapshot(settings: AIOrganiserSettings, set: Partial<AIOrganiserSettings>): Partial<AIOrganiserSettings> {
    const fields = [...MAIN, ...Object.keys(set)] as Array<keyof AIOrganiserSettings>;
    return structuredClone(Object.fromEntries(fields.map((field) => [field, settings[field]]))) as Partial<AIOrganiserSettings>;
}

/** Name the way in the job's own setting, and in Azure say that this part is done outside. */
function choose(draft: AIOrganiserSettings, job: AiJobId, route: string, mode: 'byo' | 'azure' | 'off'): void {
    const part = isAzureMode(draft) ? azurePartOf(job) : null;
    if (part) draft.azureCapabilities = { ...draft.azureCapabilities, [part]: { ...draft.azureCapabilities?.[part], mode } };
    if (job === 'pdf') {
        draft.pdfProvider = route as typeof draft.pdfProvider;
        draft.pdfCompanyChosen = true;
    }
    if (job === 'recordings') draft.audioTranscriptionProvider = route as typeof draft.audioTranscriptionProvider;
    if (job === 'speakers') draft.audioDiarisationProvider = route as typeof draft.audioDiarisationProvider;
    if (job === 'web-research') draft.researchProvider = route as typeof draft.researchProvider;
    if (job === 'search') {
        draft.embeddingModel = modelAfterSwitch(draft.embeddingProvider, draft.embeddingModel, route);
        draft.embeddingProvider = route as typeof draft.embeddingProvider;
    }
    if (job === 'read-aloud') {
        draft.audioNarrationProvider = route as typeof draft.audioNarrationProvider;
        const { voices, defaultVoice } = NARRATION_PROVIDERS[route as NarrationProviderId];
        // Every company has voices of its own; the name of another one's is refused.
        if (!voices.some((voice) => voice.id === draft.audioNarrationVoice)) draft.audioNarrationVoice = defaultVoice;
    }
}

/** Where a key of this company belongs: the one place for all its jobs, else the box of the only job it serves. */
const boxOf = (way: AiWay): string | undefined => PROVIDER_TO_SECRET_ID[way.company as AdapterType] ?? way.ownSecret;

/** Ask this way, with a new key or with the one that is there. Stores nothing. Errors: the code of what is wrong before it could be asked, or `stopped`. */
export async function prepareWay(plugin: AIOrganiserPlugin, job: AiJobId, way: AiWay, key: string | null, signal: AbortSignal): Promise<Result<Proposal>> {
    const named = key ? companyByShape(key) : null;
    if (named && named !== way.company) return err('ai-key-other-company');
    const set = changed(plugin.settings, (draft) => choose(draft, job, way.route, 'byo'));
    const was = snapshot(plugin.settings, set);
    try {
        let secrets: Record<string, string> = {};
        if (key) {
            const box = way.takes === 'own-key' ? way.ownSecret : boxOf(way);
            if (!box || !plugin.secretStorageService.isAvailable()) return err('key-not-saved');
            secrets = await secretsFor(box, key, way.company);
        }
        let ask = await askOf(asIf(plugin, set, secrets), job);
        if (key && ask?.use.key !== key && way.ownSecret) {
            // A key entered for this job alone goes first: this one was entered for the job too, so it takes that place. A key that all the other jobs use stays.
            const shared = boxOf(way);
            const there = shared && await plugin.secretStorageService.getSecret(shared);
            secrets = { ...(there ? {} : secrets), ...await secretsFor(way.ownSecret, key, way.company) };
            ask = await askOf(asIf(plugin, set, secrets), job);
        }
        if (!ask || (key && ask.use.key !== key)) return err('ai-settings-changed');
        const told = await askNow(ask, signal);
        return signal.aborted ? err('stopped') : ok({ job, set, secrets, was, use: ask.use, told });
    } catch {
        logger.warn('AI', 'A way for a job could not be looked up'); // no error text: it could hold an address or a key
        return err('ai-facts-unreadable');
    }
}

/** An address that was found beside the main one, as a change that can be stored. */
export function proposeAddress(plugin: AIOrganiserPlugin, found: AddressFound): Proposal {
    return { job: found.job, set: found.set, secrets: {}, use: found.use, told: null, was: snapshot(plugin.settings, found.set) };
}

/** Back to the company's Azure for this job. For a job that Azure cannot do, that means nobody. Keys stay. */
export function proposeAzure(plugin: AIOrganiserPlugin, job: AiJobId): Proposal {
    const route = ({ search: 'openai', speakers: 'azure-speech', 'web-research': 'claude-web-search' } as Partial<Record<AiJobId, string>>)[job];
    const set = changed(plugin.settings, (draft) => {
        const part = azurePartOf(job);
        if (route) choose(draft, job, route, 'azure');
        else if (part) draft.azureCapabilities = { ...draft.azureCapabilities, [part]: { ...draft.azureCapabilities?.[part], mode: job === 'youtube' ? 'off' : 'azure' } };
    });
    return { job, set, secrets: {}, was: snapshot(plugin.settings, set) };
}

const sameUse = (a: AiUse | undefined, b: AiUse | undefined): boolean =>
    JSON.stringify([a?.company, a?.address, a?.model, a?.key]) === JSON.stringify([b?.company, b?.address, b?.model, b?.key]);

/** Store exactly this proposal, unless something it was made for has changed, and keep what the AI said. Never rejects. */
export async function applyWay(plugin: AIOrganiserPlugin, proposal: Proposal): Promise<Result<void>> {
    const { job, set, secrets, was, use, told } = proposal;
    if (told === 'key-refused') return err('ai-key-refused');
    const stored = await storeTogether(plugin, async () => {
        if (use && !sameUse(use, (await askOf(asIf(plugin, set, secrets), job))?.use)) return err('ai-settings-changed');
        return ok({ set, secrets, was });
    });
    if (stored.ok && use && told !== undefined) {
        await (isUnclear(told) ? plugin.aiHeard.noteUnclear(use, told) : plugin.aiHeard.note(use, told, true)).catch((error: unknown) => logger.warn('AI', 'What an AI answered could not be noted', error));
    }
    return stored;
}

