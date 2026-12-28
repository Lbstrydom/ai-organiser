/**
 * Which AI can do which job, and what it takes: the one list. Screens, menus and the features themselves read it here.
 *
 * Data and pure functions only: `aiJobFacts.ts` finds out what one person has, `answerJob` puts the two together.
 * The features keep their own key routes; `tests/aiJobsContract.test.ts` runs those routes and compares them with this list.
 * What is not in the list is not available. "Ready" means that everything is filled in, never that it was seen to work.
 */
import type { AIOrganiserSettings } from '../core/settings';
import type { FeatureId } from '../core/features';
import { PLUGIN_SECRET_IDS } from '../core/secretIds';
import type { Translations } from '../i18n/types';
import type { AdapterType } from './adapters';
import { ALL_ADAPTERS, PROVIDER_READS } from './adapters/providerRegistry';
import { assertAllowed, type AudioOp } from './azure/audioProviderPolicy';
import { getCapability, type AzureCapabilityId, type AzureSupport } from './azure/azureCapabilities';
import type { AzureUnavailableReason } from './azure/resolveAzureCapability';
import type { EmbeddingProvider } from './embeddings/embeddingRegistry';

export const AI_JOBS = [
    'text', 'pictures', 'pdf', 'recordings', 'speakers', 'youtube', 'search', 'read-aloud', 'podcast', 'web-research', 'page-pictures',
] as const;
export type AiJobId = (typeof AI_JOBS)[number];

/** A company with a key of its own, or an AI without one: the person's own server, or the model built into the plugin. */
export type AiCompany = AdapterType | 'voyage' | 'deepgram' | 'tavily' | 'brightdata' | 'own-server' | 'built-in';

/**
 * What a way needs:
 * `main` it must be the main AI; `key` a key of the company, wherever it was entered; `main-key` the company's key while it is the main AI
 * or while no other company of the job has a key entered for it;
 * `own-key` only a key entered for this job; `server` the person's own server; `consent` a yes to the model on this computer.
 * With `ownSecret`, a key entered for this job does as well.
 */
export type AiNeed = 'main' | 'key' | 'main-key' | 'own-key' | 'server' | 'consent';

export interface AiWay {
    company: AiCompany;
    /** The value that the job's own setting stores for this way. */
    route: string;
    takes: AiNeed;
    ownSecret?: string;
    /** Sound must pass the guard for sound: what it does, and the name the guard knows it by. */
    sound?: { op: AudioOp; providerId: string };
    /** Not taken while Azure is the main AI, which then does this part itself. */
    notWithAzure?: true;
}

const mainWays = (types: readonly AdapterType[]): AiWay[] => types
    .filter((type) => !type.startsWith('azure-'))
    .map((type) => ({ company: type, route: type, takes: 'main', notWithAzure: true }));

const SEARCH_WAYS: Record<EmbeddingProvider, Omit<AiWay, 'route' | 'ownSecret'>> = {
    'local-onnx': { company: 'built-in', takes: 'consent' },
    openai: { company: 'openai', takes: 'key', notWithAzure: true },
    gemini: { company: 'gemini', takes: 'key' },
    ollama: { company: 'own-server', takes: 'server' },
    openrouter: { company: 'openrouter', takes: 'key' },
    cohere: { company: 'cohere', takes: 'key' },
    voyage: { company: 'voyage', takes: 'own-key' },
};

/** Per job, in the order in which the feature tries them. */
const WAYS = {
    text: [...mainWays(ALL_ADAPTERS), { company: 'own-server', route: 'local', takes: 'server' }],
    pictures: mainWays(ALL_ADAPTERS.filter((type) => PROVIDER_READS[type].includes('image'))),
    pdf: [
        { company: 'claude', route: 'claude', takes: 'key', ownSecret: PLUGIN_SECRET_IDS.PDF, notWithAzure: true },
        { company: 'gemini', route: 'gemini', takes: 'key', ownSecret: PLUGIN_SECRET_IDS.PDF, notWithAzure: true },
    ],
    recordings: [
        { company: 'openai', route: 'openai', takes: 'key', ownSecret: PLUGIN_SECRET_IDS.AUDIO, sound: { op: 'stt', providerId: 'openai' } },
        { company: 'groq', route: 'groq', takes: 'key', ownSecret: PLUGIN_SECRET_IDS.AUDIO, sound: { op: 'stt', providerId: 'groq' } },
    ],
    speakers: [{ company: 'deepgram', route: 'deepgram', takes: 'own-key', ownSecret: PLUGIN_SECRET_IDS.DEEPGRAM, sound: { op: 'diarization', providerId: 'deepgram' } }],
    youtube: [{ company: 'gemini', route: 'gemini', takes: 'key', ownSecret: PLUGIN_SECRET_IDS.YOUTUBE }],
    search: (Object.keys(SEARCH_WAYS) as EmbeddingProvider[]).map((route) => ({
        route, ...SEARCH_WAYS[route], ...(SEARCH_WAYS[route].takes.endsWith('key') ? { ownSecret: PLUGIN_SECRET_IDS.EMBEDDING } : {}),
    })),
    'read-aloud': [
        { company: 'gemini', route: 'gemini', takes: 'key', sound: { op: 'tts', providerId: 'gemini' } },
        { company: 'openai', route: 'openai-gpt-audio', takes: 'key', sound: { op: 'tts', providerId: 'openai-gpt-audio' } },
    ],
    podcast: [{ company: 'gemini', route: 'gemini', takes: 'key', sound: { op: 'tts', providerId: 'gemini' } }],
    'web-research': [
        { company: 'claude', route: 'claude-web-search', takes: 'main-key', ownSecret: PLUGIN_SECRET_IDS.RESEARCH_CLAUDE_WEB_SEARCH_KEY, notWithAzure: true },
        { company: 'tavily', route: 'tavily', takes: 'own-key', ownSecret: PLUGIN_SECRET_IDS.RESEARCH_TAVILY_API_KEY },
        { company: 'brightdata', route: 'brightdata-serp', takes: 'own-key', ownSecret: PLUGIN_SECRET_IDS.BRIGHT_DATA_SERP_KEY },
    ],
    'page-pictures': [{ company: 'cohere', route: 'cohere', takes: 'own-key', ownSecret: PLUGIN_SECRET_IDS.COHERE_VISUAL }],
} satisfies Record<AiJobId, AiWay[]> as Record<AiJobId, readonly AiWay[]>;

/** Every way to do a job. Empty for a job this version does not know. */
export function waysFor(job: AiJobId): readonly AiWay[] {
    return Object.prototype.hasOwnProperty.call(WAYS, job) ? WAYS[job] : [];
}

/** The way that a setting's stored value stands for. */
export function wayByRoute(job: AiJobId, route: string | undefined): AiWay | undefined {
    return waysFor(job).find((way) => way.route === route);
}

/** What the feature does when the way that is set cannot be used: any other that is ready, the built-in model, or nothing. */
const OTHERWISE: Record<AiJobId, 'any' | 'built-in' | 'nothing'> = {
    text: 'any', pictures: 'any', pdf: 'any', recordings: 'any', speakers: 'nothing', youtube: 'any', search: 'built-in',
    'read-aloud': 'nothing', podcast: 'any', 'web-research': 'any', 'page-pictures': 'any',
};

/** What does the job in Azure. A name of `azureCapabilities` says how far; the rest is the main AI, Claude in Azure, or its speech service. */
const IN_AZURE: Record<AiJobId, AzureCapabilityId | 'main' | 'claude' | 'speech'> = {
    text: 'main', pictures: 'main', pdf: 'claude', recordings: 'transcription', speakers: 'speech', youtube: 'youtube', search: 'embeddings',
    'read-aloud': 'tts', podcast: 'tts', 'web-research': 'websearch', 'page-pictures': 'visual-embeddings',
};

/** How far Azure itself can do a job: `none` means that IT cannot add it, only another company can. */
export function azureSupportFor(job: AiJobId): AzureSupport {
    if (!AI_JOBS.includes(job)) return 'none';
    const by = IN_AZURE[job];
    return by === 'main' || by === 'claude' || by === 'speech' ? 'full' : getCapability(by).support;
}

/** The name under which the settings say whether Azure or another company does this part; null when there is no such choice. */
export function azurePartOf(job: AiJobId): AzureCapabilityId | null {
    const by = IN_AZURE[job];
    // Search has its own setting for the company.
    return by === 'main' || by === 'claude' || by === 'speech' || job === 'search' ? null : by;
}

/** Features that need a job; it is shown while one of them is on. None: always. */
export const JOB_FEATURES: Readonly<Record<AiJobId, readonly FeatureId[]>> = {
    text: [], pictures: ['digitisation'], pdf: ['summarize', 'translate'], recordings: ['minutes', 'summarize'], speakers: ['minutes'], youtube: ['summarize'],
    search: ['semantic-search'], 'read-aloud': ['audio-narration'], podcast: ['newsletter'], 'web-research': ['research'], 'page-pictures': ['visual-search'],
};

/** Where a job goes while Azure is the main AI: Azure itself, a way outside it, or nowhere, with the reason. */
export type AzureJobState = { by: 'azure' } | { by: 'outside' } | { by: 'nothing'; reason: AzureUnavailableReason };

/** What one person has. Yes and no only: a key never gets in here. */
export interface AiFacts {
    /** The company of the main AI as stored, also while the person's own server does the text. */
    cloud: AdapterType;
    ownServerIsMain: boolean;
    /** The main AI has its key (or address). */
    mainReady: boolean;
    /** Companies with a key that every job may use. */
    companyKeys: ReadonlySet<string>;
    /** Secret ids of the keys entered for one job, with the company the key is known to belong to, or null. The search key is in here only when it may go to the company that search uses. */
    ownKeys: ReadonlyMap<string, string | null>;
    /** The person chose their own server for search. */
    ownServerForSearch: boolean;
    builtInAllowed: boolean;
    strictSound: boolean;
    /** The way that the settings name, for the jobs that have a setting. */
    chosen: Partial<Record<AiJobId, string>>;
    /** The company chosen for PDFs goes before a main AI that reads them. */
    pdfCompanyChosen?: boolean;
    /** Null when Azure is not the main AI. */
    azure: Readonly<Record<AiJobId, AzureJobState>> | null;
}

export interface AiJobAnswer {
    /** What would do the job as things are set now; null when nothing would. */
    now: AiWay | 'azure' | null;
    /** Every way that has what it needs, also one that is not set. */
    ready: readonly AiWay[];
    /** Every other way that is allowed. */
    add: readonly AiWay[];
    /** Null when Azure is not the main AI. `reason` is there when Azure could do it but something is missing or turned off. */
    azure: { support: AzureSupport; reason?: AzureUnavailableReason } | null;
}

function allowed(way: AiWay, facts: AiFacts): boolean {
    if (facts.azure && way.notWithAzure) return false;
    if (!way.sound) return true;
    const settings: Partial<AIOrganiserSettings> = { cloudServiceType: facts.cloud, azureSpeechRequired: facts.strictSound };
    return assertAllowed({ settings }, way.sound).ok;
}

function hasWhatItNeeds(job: AiJobId, way: AiWay, facts: AiFacts): boolean {
    if (way.ownSecret && facts.ownKeys.has(way.ownSecret)) {
        // One key box for several companies: the key is for the company it names, else for the one that is set.
        const shared = waysFor(job).some((other) => other !== way && other.ownSecret === way.ownSecret);
        const named = facts.ownKeys.get(way.ownSecret);
        if (!shared || (named ? named === way.company : facts.chosen[job] === way.route)) return true;
    }
    switch (way.takes) {
        case 'main': return !facts.ownServerIsMain && facts.cloud === way.company && facts.mainReady;
        case 'key': return facts.companyKeys.has(way.company);
        case 'main-key': return facts.companyKeys.has(way.company)
            && (facts.cloud === way.company || !waysFor(job).some((other) => other !== way && other.ownSecret && facts.ownKeys.has(other.ownSecret)));
        case 'server': return job === 'search' ? facts.ownServerForSearch : facts.ownServerIsMain && facts.mainReady;
        case 'consent': return facts.builtInAllowed;
        default: return false;
    }
}

/** Who can do this job for this person: now, with what is there, and after one addition. */
export function answerJob(job: AiJobId, facts: AiFacts): AiJobAnswer {
    const ways = waysFor(job).filter((way) => allowed(way, facts));
    const ready = ways.filter((way) => hasWhatItNeeds(job, way, facts));
    const add = ways.filter((way) => !ready.includes(way));
    const inAzure = facts.azure?.[job];
    const azure = facts.azure
        ? { support: azureSupportFor(job), ...(inAzure?.by === 'nothing' ? { reason: inAzure.reason } : {}) }
        : null;
    if (inAzure?.by === 'azure') return { now: 'azure', ready, add, azure };
    if (facts.azure && inAzure?.by !== 'outside') return { now: null, ready, add, azure };

    const chosen = ready.find((way) => way.route === facts.chosen[job]);
    // A main AI that reads PDFs does so itself, unless the person chose another company for them.
    const main = job === 'pdf' && !(facts.pdfCompanyChosen && chosen) ? ready.find((way) => way.company === facts.cloud) : undefined;
    const other = OTHERWISE[job] === 'any' ? ready[0] : OTHERWISE[job] === 'built-in' ? ready.find((way) => way.takes === 'consent') : undefined;
    return { now: main ?? chosen ?? other ?? null, ready, add, azure };
}

/** The one name of every company. Brand names, so not translated. */
const COMPANY_NAMES: Record<Exclude<AiCompany, 'own-server' | 'built-in'>, string> = {
    openai: 'OpenAI', gemini: 'Gemini', deepseek: 'DeepSeek', aliyun: 'Aliyun', claude: 'Claude', groq: 'Groq', vertex: 'Vertex AI',
    openrouter: 'OpenRouter', bedrock: 'AWS Bedrock', requesty: 'Requesty', cohere: 'Cohere', grok: 'Grok', mistral: 'Mistral',
    'openai-compatible': 'OpenAI compatible', 'azure-claude': 'Claude', 'azure-openai': 'OpenAI',
    voyage: 'Voyage AI', deepgram: 'Deepgram', tavily: 'Tavily', brightdata: 'Bright Data',
};
/** Where the key comes from has another name than the AI. */
const MAKERS: Partial<Record<string, string>> = { claude: 'Anthropic', gemini: 'Google' };

/** The name of a company for a text; `withMaker` where the person looks for the key: "Gemini (Google)". */
export function companyName(company: string, withMaker = false): string {
    const name = (COMPANY_NAMES as Partial<Record<string, string>>)[company] ?? (company.charAt(0).toUpperCase() + company.slice(1));
    return withMaker && MAKERS[company] ? `${name} (${MAKERS[company]})` : name;
}

/** The name of the main AI in a sentence. */
export function mainAiName(t: Translations, company: AdapterType | 'own-server'): string {
    if (company === 'own-server') return t.welcome.thisComputer;
    return company.startsWith('azure-') ? t.welcome.inAzure.replace('{company}', companyName(company)) : companyName(company, true);
}

/** One short line for beside a tick or an action: does it work as things are set, and if not, what does it need. In Azure, Azure comes first. */
export function jobNeedText(t: Translations, answer: AiJobAnswer, short = false): string {
    const way = answer.now;
    const listed = (ways: readonly AiWay[]): string[] =>
        ways.filter((w) => w.takes !== 'server' && w.takes !== 'consent').map((w) => companyName(w.company, true));
    const oneOf = (names: string[]): string =>
        names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} ${t.aiJobs.or} ${names[names.length - 1]}`;
    if (way === 'azure') return t.aiJobs.worksInAzure;
    if (way) return way.takes === 'server' || way.takes === 'consent' ? t.aiJobs.worksHere : t.aiJobs.worksWithKey;
    if (answer.azure && answer.azure.support !== 'none') return answer.azure.reason === 'off' ? t.aiJobs.offInAzure : t.aiJobs.needsAzure;
    const there = listed(answer.ready);
    if (there.length > 0) return t.aiJobs.keyNotChosen.replace('{companies}', oneOf(there));
    const names = listed(answer.add);
    if (names.length === 0) return t.aiJobs.notAvailable;
    return (answer.add.some((w) => w.takes === 'main') ? t.aiJobs.needsMain : short ? t.aiJobs.needs : t.aiJobs.needsKey).replace('{companies}', oneOf(names));
}
