/**
 * Settings that existed once and are now decided by the app. This file is the only place in `src` where the old names still mean something, next to
 * the older one-time changes in `settings.ts` that read them. `main.ts` calls it at every load, because an older version on another device
 * writes the names back; `settingsCopy.ts` keeps the old values first.
 */
import { AZURE_DEFAULT_CLAUDE_MODEL } from './azureDefaults';

type Bag = Record<string, unknown>;

export const REMOVED_SETTINGS = [
    'azureFirstMode', 'preAzureFirstProvider', 'youtubeGeminiModel', 'pdfModel', 'researchClaudeUseDynamicFiltering', 'llmEnhancerReuseYoutubeKey',
    'flashcardProvider', 'flashcardModel', 'quickPeekProvider', 'quickPeekModel', 'auditModel', 'embeddingEndpoint',
    'enableResearchQualityScoring', 'researchVaultPrecheckMinSimilarity', 'researchWarnThresholdPercent', 'enableResearchStreamingSynthesis',
    'digitiseMaxDimension', 'digitiseImageQuality', 'mermaidChatExportScale', 'azureMaxConcurrentRequests', 'azurePdfDeployment',
    'enableVaultChat', 'aichatRefinementPasses', 'aichatBrandToggleDefault', 'includeModelInMetadata', 'newsletterSource', 'chatAutoCompaction',
    'ragIncludeMetadata', 'cloudInventoryMaxFolders', 'cloudInventoryMaxFiles', 'cloudInventoryDeadlineMinutes', 'sweepMaxChars', 'captureMinWords',
    'aiWorkspaceLiveDelayMinutes', 'claudeImportStabilitySeconds', 'claudeImportMaxKB', 'upkeepRunCapSeconds',
] as const;

const held = (stored: Bag, name: string): boolean => Object.prototype.hasOwnProperty.call(stored, name);

/** Whether a settings file still holds one of them. */
export function holdsRemoved(stored: unknown): stored is Bag {
    return stored !== null && typeof stored === 'object' && REMOVED_SETTINGS.some((name) => held(stored as Bag, name));
}

/** Flashcards or Quick peek ran on another company than the main AI, and now run on the main AI. */
export function usedOtherCompany(stored: Bag): boolean {
    const main = stored.serviceType === 'local' ? 'local' : stored.cloudServiceType;
    return [stored.flashcardProvider, stored.quickPeekProvider].some((company) => typeof company === 'string' && company !== '' && company !== 'main' && company !== main);
}

/** Write the one value that lives on under another name, then take the old names out. Safe to run any number of times. */
export function carryRemoved(settings: Bag): void {
    // With GPT as the main AI this could be the only place where the person ever wrote the name of their Claude deployment.
    const pdf = typeof settings.azurePdfDeployment === 'string' ? settings.azurePdfDeployment.trim() : '';
    const models = settings.taskModels as { chat?: unknown } | null | undefined;
    if (pdf && settings.cloudServiceType === 'azure-openai' && models && (!models.chat || models.chat === AZURE_DEFAULT_CLAUDE_MODEL)) {
        settings.taskModels = { ...models, chat: pdf };
    }
    for (const name of REMOVED_SETTINGS) delete settings[name];
}
