import type AIOrganiserPlugin from '../main';
import { PLUGIN_SECRET_IDS } from '../core/secretIds';
import { PdfContent } from './pdfService';
import { isAzureMode } from './azure/endpointResolver';
import { getAzureApiKey, resolveEndpoint } from './apiKeyHelpers';
import { azureCapabilityModel, effectiveAzureClaudeDeployment } from './azure/azureModelSync';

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
): Promise<{ success: boolean; content?: string; error?: string }> {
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

        // If main provider matches PDF provider, use existing service
        if (pdfUsesMainService(plugin.settings, pdfConfig)) {
            const cloudService = plugin.llmService as InstanceType<typeof CloudLLMService>;
            const parts = [
                { type: 'document' as const, data: pdfContent.base64Data, mediaType: 'application/pdf' },
                { type: 'text' as const, text: prompt }
            ];
            const response = await cloudService.sendMultimodal(parts, { maxTokens: 4096 });
            return response;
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
            const parts = [
                { type: 'document' as const, data: pdfContent.base64Data, mediaType: 'application/pdf' },
                { type: 'text' as const, text: prompt }
            ];
            return await pdfCloudService.sendMultimodal(parts, { maxTokens: 4096 });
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
