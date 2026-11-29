import type AIOrganiserPlugin from '../main';
import { PLUGIN_SECRET_IDS } from '../core/secretIds';
import { PdfContent } from './pdfService';
import { isAzureMode } from './azure/endpointResolver';
import { getAzureApiKey, resolveEndpoint } from './apiKeyHelpers';
import { azureCapabilityModel, effectiveAzureClaudeDeployment } from './azure/azureModelSync';
import { getModelOutputLimit } from './tokenLimits';
import { logger } from '../utils/logger';
import { REQUEST_TIMEOUT_ERROR } from './baseService';
import type { ContentPart } from './adapters/types';
import type { MultimodalOptions, MultimodalResult } from './types';

/** The output budget of the first request; enough for a short PDF. */
const FIRST_PASS_TOKENS = 4096;
/** A reply at the model's full output limit takes minutes, far past the ordinary summarize timeout. */
const FULL_LENGTH_TIMEOUT_MS = 10 * 60 * 1000;

export interface PdfTranslationResult {
    success: boolean;
    content?: string;
    error?: string;
    /** Set when the translation is too long to finish in one reply. No partial text is returned. */
    code?: 'translation-truncated';
}

/**
 * Ask for the translation; if the reply is cut off, ask once more with the model's full output
 * limit. A cut-off reply is never returned as a translation. A second request that is cut off
 * or runs out of time is a length failure; any other failure of it is returned as it is.
 */
async function translateInFull(
    service: { sendMultimodal(parts: ContentPart[], options?: MultimodalOptions): Promise<MultimodalResult> },
    parts: ContentPart[],
    outputLimit: number,
): Promise<PdfTranslationResult> {
    const first = await service.sendMultimodal(parts, { maxTokens: FIRST_PASS_TOKENS });
    if (!first.truncated) return first;

    if (outputLimit > (first.outputBudget ?? FIRST_PASS_TOKENS)) {
        const full = await service.sendMultimodal(parts, { maxTokens: outputLimit, timeoutMs: FULL_LENGTH_TIMEOUT_MS });
        if (!full.truncated && full.error !== REQUEST_TIMEOUT_ERROR) return full;
        logger.warn('LLM', 'PDF translation did not complete at the full output limit:', full.error ?? 'truncated');
    }
    return { success: false, code: 'translation-truncated', error: 'PDF translation was cut off at the model output limit' };
}

export interface PdfProviderConfig {
    provider: 'claude' | 'gemini' | 'azure-claude';
    apiKey: string;
    model: string;
    /** Resolved endpoint URL. Only set for azure-claude (vault-local config). */
    endpoint?: string;
    /** The "Claude model" setting, when `model` is the main Azure Claude deployment. */
    capabilityModel?: string;
    /** azure-claude only: how a service built from this config authenticates. */
    azureClaudeAuthHeader?: 'bearer' | 'api-key';
    /** A deployment chosen for PDFs: the main service, which carries the chat model, must not answer. */
    ownModel?: boolean;
}

/** Whether the main service can answer this PDF request as it stands. */
export function pdfUsesMainService(
    settings: { serviceType?: string; cloudServiceType?: string },
    config: PdfProviderConfig,
): boolean {
    return settings.serviceType === 'cloud' && settings.cloudServiceType === config.provider && !config.ownModel;
}

/**
 * Get the PDF provider configuration
 * Returns the provider and API key to use for PDF processing
 * Priority: 0) Azure mode → azure-claude (no silent fallback), 1) main provider
 * if PDF-capable, 2) dedicated PDF provider, 3) auto-detect from available keys
 */
export async function getPdfProviderConfig(plugin: AIOrganiserPlugin): Promise<PdfProviderConfig | null> {
    const mainProvider = plugin.settings.cloudServiceType;
    const secretStorage = plugin.secretStorageService;

    // Azure mode (plan §4): PDF routes to azure-claude — the only Azure surface
    // with document multimodal capability. No silent fallback to a personal
    // Claude/Gemini key; if the Azure key/endpoint is missing we return null and
    // the caller surfaces "PDF provider not configured".
    if (isAzureMode(plugin.settings)) {
        const azureKey = await getAzureApiKey(plugin, 'azure-claude');
        const endpoint = resolveEndpoint('azure-claude', plugin);
        if (azureKey && endpoint) {
            // The Claude deployment, not the chat model: with GPT as main that is a GPT name.
            const claude = effectiveAzureClaudeDeployment(plugin.settings);
            const model = plugin.settings.azurePdfDeployment?.trim() || claude;
            return {
                provider: 'azure-claude',
                apiKey: azureKey,
                model,
                endpoint,
                capabilityModel: azureCapabilityModel(plugin.settings, 'azure-claude', model),
                azureClaudeAuthHeader: plugin.settings.azureClaudeViaOpenAIGateway ? 'api-key' : 'bearer',
                ...(model !== claude ? { ownModel: true } : {}),
            };
        }
        return null;
    }

    const resolveProviderKey = async (
        provider: 'claude' | 'gemini',
        options: { primaryId?: string; primaryPlain?: string; useMainKeyFallback?: boolean } = {}
    ): Promise<string | null> => {
        const { primaryId, primaryPlain, useMainKeyFallback = false } = options;
        if (secretStorage.isAvailable()) {
            return await secretStorage.resolveApiKey({
                primaryId,
                providerFallback: provider,
                useMainKeyFallback,
                plainTextFallback: {
                    primaryKey: primaryPlain,
                    providerKey: plugin.settings.providerSettings?.[provider]?.apiKey,
                    mainCloudKey: useMainKeyFallback ? plugin.settings.cloudApiKey : undefined
                }
            });
        }

        if (primaryPlain) return primaryPlain;
        if (plugin.settings.providerSettings?.[provider]?.apiKey) {
            return plugin.settings.providerSettings[provider]?.apiKey || null;
        }
        if (useMainKeyFallback && plugin.settings.cloudServiceType === provider && plugin.settings.cloudApiKey) {
            return plugin.settings.cloudApiKey;
        }
        return null;
    };

    // If main provider supports PDFs and has a key, use it
    if (mainProvider === 'claude' || mainProvider === 'gemini') {
        const mainKey = await resolveProviderKey(mainProvider, { useMainKeyFallback: true });
        if (mainKey) {
            return {
                provider: mainProvider,
                apiKey: mainKey,
                model: plugin.settings.cloudModel || ''
            };
        }
    }

    // Check if dedicated PDF provider is configured
    const pdfProvider = plugin.settings.pdfProvider;
    const pdfApiKey = plugin.settings.pdfApiKey;

    // If specific PDF provider is selected (not auto)
    if (pdfProvider !== 'auto') {
        // First try dedicated PDF API key
        const dedicatedKey = await resolveProviderKey(pdfProvider, {
            primaryId: PLUGIN_SECRET_IDS.PDF,
            primaryPlain: pdfApiKey,
            useMainKeyFallback: mainProvider === pdfProvider
        });
        if (dedicatedKey) {
            return {
                provider: pdfProvider,
                apiKey: dedicatedKey,
                model: plugin.settings.pdfModel || plugin.settings.providerSettings?.[pdfProvider]?.model || ''
            };
        }
    }

    // Auto mode: try to find any available PDF-capable provider
    // Check Claude provider settings
    const claudeKey = await resolveProviderKey('claude');
    if (claudeKey) {
        return {
            provider: 'claude',
            apiKey: claudeKey,
            model: plugin.settings.providerSettings?.claude?.model || ''
        };
    }

    const geminiKey = await resolveProviderKey('gemini');
    if (geminiKey) {
        return {
            provider: 'gemini',
            apiKey: geminiKey,
            model: plugin.settings.providerSettings?.gemini?.model || ''
        };
    }

    return null;
}

/**
 * Translate PDF using multimodal capabilities of available LLMs (Claude/Gemini)
 * @param plugin Plugin instance
 * @param pdfContent PDF content content
 * @param prompt Translation prompt
 */
export async function translatePdfWithLLM(
    plugin: AIOrganiserPlugin,
    pdfContent: PdfContent,
    prompt: string
): Promise<PdfTranslationResult> {
    try {
        const pdfConfig = await getPdfProviderConfig(plugin);

        if (!pdfConfig) {
            return {
                success: false,
                error: 'No valid PDF translation provider available (Claude/Gemini required)'
            };
        }

        // Create a cloud service with the PDF provider config
        const { CloudLLMService } = await import('./cloudService');
        const parts: ContentPart[] = [
            { type: 'document', data: pdfContent.base64Data, mediaType: 'application/pdf' },
            { type: 'text', text: prompt }
        ];
        const outputLimit = getModelOutputLimit(pdfConfig.provider, pdfConfig.capabilityModel || pdfConfig.model);

        // If main provider matches PDF provider, use existing service
        if (pdfUsesMainService(plugin.settings, pdfConfig)) {
            const cloudService = plugin.llmService as InstanceType<typeof CloudLLMService>;
            return await translateInFull(cloudService, parts, outputLimit);
        }

        // Create temporary service with PDF provider config. Azure-claude uses
        // the resolved vault-local endpoint; claude/gemini use static endpoints.
        const pdfCloudService = new CloudLLMService({
            type: pdfConfig.provider,
            endpoint: pdfConfig.endpoint
                ? pdfConfig.endpoint
                : pdfConfig.provider === 'claude'
                    ? 'https://api.anthropic.com/v1/messages'
                    : 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
            apiKey: pdfConfig.apiKey,
            // `latest-*` sentinels resolve inside CloudLLMService constructor
            // via the dynamic-model cache → static registry → passthrough,
            // so newly released Sonnet / Flash variants auto-upgrade without
            // a code change or settings migration.
            modelName: pdfConfig.model || (pdfConfig.provider === 'claude' ? 'latest-sonnet' : 'latest-flash'),
            capabilityModel: pdfConfig.capabilityModel,
            azureClaudeAuthHeader: pdfConfig.azureClaudeAuthHeader
        }, plugin.app);

        try {
            return await translateInFull(pdfCloudService, parts, outputLimit);
        } finally {
            // Dispose the temp service so any in-flight request timeout is cleared
            // and aborted (H13/M5) — it is not the long-lived plugin.llmService.
            await pdfCloudService.dispose();
        }
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        return { success: false, error: errorMessage };
    }
}
