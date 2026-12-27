/** The one place a Scribe picture leaves the computer: to the person's AI for pictures, after their click. */
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import { readAiFacts } from '../aiJobFacts';
import { answerJob, companyName, jobNeedText } from '../aiJobs';
import { pluginContext, sendMultimodal, type LLMFacadeContext } from '../llmFacade';
import { ensureCompanyConsent, ensurePrivacyConsent } from '../privacyNotice';
import type { AdapterType } from '../adapters';
import { PROVIDER_DEFAULT_MODEL } from '../adapters/providerRegistry';
import { resolveProviderConnection, type ProviderConnection } from '../apiKeyHelpers';
import { azureCapabilityModel, effectiveAzureClaudeDeployment } from '../azure/azureModelSync';
import { isAzureMode } from '../azure/endpointResolver';
import { CloudLLMService } from '../cloudService';
import { buildScribeReadPrompt, SCRIBE_END } from '../prompts/scribePrompts';

const OUTPUT_TOKENS = 8_000;
const TIMEOUT_MS = 3 * 60_000;

/** A second AI that can read pictures, set up and not the main one. */
export interface OtherAi {
    name: string;
    /** Ask before the first picture goes to this company. */
    consent(): Promise<boolean>;
    read: ScribeAi['read'];
}

/** Blocks to read again with another AI. */
/** `unreadElsewhere`: the import also left pictures unread, which this second reading does not cover. */
export interface ReadAgain { ai: OtherAi; blocks: readonly string[]; pictures: number; unreadElsewhere?: boolean }

export interface ScribeAi {
    other(): Promise<OtherAi | null>;
    /** The company's name for a sentence, or what to do when nothing can read pictures. */
    who(): Promise<{ ready: boolean; name: string; need: string }>;
    /** Ask once, before the first picture is sent. */
    consent(): Promise<boolean>;
    read(picture: Uint8Array, kind: 'handwriting' | 'page', signal?: AbortSignal): Promise<Result<string>>;
}

export function toBase64(bytes: Uint8Array): string {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
}

/** A complete answer without its end line, or null when it was cut off or empty. */
export function completeAnswer(answer: string): string | null {
    const lines = answer.trimEnd().split('\n');
    if (lines.pop()?.trim() !== SCRIBE_END) return null;
    const text = lines.join('\n').trim();
    return text === '' ? null : text;
}

const NAMES: Partial<Record<AdapterType, string>> = { claude: 'Claude', 'azure-claude': 'Claude', openai: 'GPT', 'azure-openai': 'GPT', gemini: 'Gemini' };

/** In Azure mode only the person's own Azure, never a personal key. */
async function otherPictureAi(plugin: AIOrganiserPlugin): Promise<{ provider: AdapterType; model: string; connection: ProviderConnection } | null> {
    const s = plugin.settings;
    if (s.serviceType !== 'cloud') return null;
    const candidates: AdapterType[] = isAzureMode(s) ? ['azure-openai', 'azure-claude'] : ['claude', 'openai', 'gemini'];
    for (const provider of candidates) {
        if (provider === s.cloudServiceType) continue;
        const model = provider === 'azure-openai' ? s.azureGPTModel.trim()
            : provider === 'azure-claude' ? effectiveAzureClaudeDeployment(s) : PROVIDER_DEFAULT_MODEL[provider];
        const connection = model ? await resolveProviderConnection(plugin, provider) : null;
        if (connection) return { provider, model, connection };
    }
    return null;
}

async function readPicture(context: LLMFacadeContext, picture: Uint8Array, kind: 'handwriting' | 'page', signal?: AbortSignal): Promise<Result<string>> {
    if (signal?.aborted) return err('scribe-cancelled');
    const result = await sendMultimodal(context, [
        { type: 'text', text: buildScribeReadPrompt(kind) },
        { type: 'image', data: toBase64(picture), mediaType: 'image/jpeg' },
    ], { maxTokens: OUTPUT_TOKENS, timeoutMs: TIMEOUT_MS });
    const text = result.success && result.content ? completeAnswer(result.content) : null;
    if (text !== null) return ok(text);
    logger.warn('Scribe', `A picture could not be read: ${result.error ?? 'the answer was not complete'}`);
    return err(result.declined ? 'scribe-declined' : 'scribe-unread');
}

export function createScribeAi(plugin: AIOrganiserPlugin): ScribeAi {
    const company = (): string => plugin.settings.cloudServiceType;
    return {
        async who() {
            const facts = await readAiFacts(plugin);
            if (!facts.ok) return { ready: false, name: '', need: plugin.t.scribe.noAi };
            const answer = answerJob('pictures', facts.value);
            return { ready: answer.now !== null, name: plugin.settings.serviceType === 'cloud' ? companyName(company()) : plugin.t.scribe.localAi, need: jobNeedText(plugin.t, answer) };
        },
        consent: () => ensurePrivacyConsent(plugin, plugin.settings.serviceType === 'cloud' ? company() : 'local'),
        read: (picture, kind, signal) => readPicture(pluginContext(plugin), picture, kind, signal),
        async other() {
            const found = await otherPictureAi(plugin);
            if (!found) return null;
            const { provider, model, connection } = found;
            return {
                name: NAMES[provider] ?? companyName(provider),
                consent: () => ensureCompanyConsent(plugin, provider),
                async read(picture, kind, signal) {
                    const service = new CloudLLMService({
                        type: provider, modelName: model, ...connection,
                        capabilityModel: azureCapabilityModel(plugin.settings, provider, model),
                    }, plugin.app);
                    try {
                        return await readPicture({ llmService: service, settings: { serviceType: 'cloud', cloudServiceType: provider } }, picture, kind, signal);
                    } finally {
                        await service.dispose();
                    }
                },
            };
        },
    };
}
