import type { App } from 'obsidian';
import type { SummarizableLLMService } from '../types';
import type { AuditProviderConfig } from '../apiKeyHelpers';
import { CloudLLMService } from '../cloudService';

/** The service an auditor calls: a dedicated cloud service when an audit provider is configured, else the main one. */
export function resolveAuditService(
    mainService: SummarizableLLMService,
    providerConfig?: AuditProviderConfig | null,
    app?: App
): SummarizableLLMService {
    if (providerConfig && app) {
        return new CloudLLMService({
            type: providerConfig.provider,
            endpoint: providerConfig.endpoint,
            apiKey: providerConfig.apiKey,
            modelName: providerConfig.model
        }, app);
    }
    return mainService;
}
