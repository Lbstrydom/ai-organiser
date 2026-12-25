/**
 * Secret Storage Identifiers
 *
 * Centralized secret IDs for SecretStorage API integration.
 * Supports cross-plugin key sharing with standard identifiers.
 */

import type { AdapterType } from '../services/adapters';

/**
 * Standard cross-plugin secret identifiers
 * These IDs are shared across multiple Obsidian AI plugins for key reuse
 */
export const STANDARD_SECRET_IDS = {
    OPENAI: 'openai-api-key',
    ANTHROPIC: 'anthropic-api-key',
    GOOGLE_AI: 'google-ai-api-key',
    GROQ: 'groq-api-key',
    COHERE: 'cohere-api-key',
    VOYAGE: 'voyage-api-key',
    DEEPSEEK: 'deepseek-api-key',
    MISTRAL: 'mistral-api-key',
    OPENROUTER: 'openrouter-api-key',
    GROK: 'grok-api-key',
    OPENAI_COMPATIBLE: 'openai-compatible-api-key',
    GITHUB: 'github-api-key',
    PERPLEXITY: 'perplexity-api-key',
    FIREWORKS: 'fireworks-api-key',
} as const;

/**
 * Plugin-specific secret identifiers
 * These are unique to AI Organiser for specialized features
 */
export const PLUGIN_SECRET_IDS = {
    EMBEDDING: 'ai-organiser-embedding-key',
    // Not a key: the company the search key belongs to (keyCompany.ts). The other shared keys have one too: their own id + '-company'.
    EMBEDDING_COMPANY: 'ai-organiser-embedding-key-company',
    // Visual-search Cohere v4 BYO key — DEDICATED + canonical (C22): independently consented
    // and revocable, never silently sharing the text-lane embedding/Cohere key.
    COHERE_VISUAL: 'ai-organiser-cohere-visual-key',
    YOUTUBE: 'ai-organiser-youtube-key',
    PDF: 'ai-organiser-pdf-key',
    AUDIO: 'ai-organiser-audio-key',
    BRIGHT_DATA_BROWSER: 'ai-organiser-bright-data-browser',
    KINDLE_COOKIES: 'ai-organiser-kindle-cookies',
    AMAZON_EMAIL: 'ai-organiser-amazon-email',
    AMAZON_PASSWORD: 'ai-organiser-amazon-password',
    RESEARCH_TAVILY_API_KEY: 'ai-organiser-research-tavily-key',
    BRIGHT_DATA_SERP_KEY: 'ai-organiser-bright-data-serp-key',
    BRIGHT_DATA_WEB_UNLOCKER_KEY: 'ai-organiser-bright-data-web-unlocker-key',
    RESEARCH_CLAUDE_WEB_SEARCH_KEY: 'ai-organiser-research-claude-ws-key',
    DEEPGRAM: 'ai-organiser-deepgram-key',
    LLM_ENHANCER_GEMINI: 'ai-organiser-llm-enhancer-gemini-key',
    LLM_ENHANCER_ANTHROPIC: 'ai-organiser-llm-enhancer-anthropic-key',
    AZURE_AI_FOUNDRY: 'ai-organiser-azure-ai-foundry-key',
    AZURE_OPENAI: 'ai-organiser-azure-openai-key',
    // Shared secret between the plugin and the user's own Drive inventory Apps Script (F4).
    CLOUD_INVENTORY: 'ai-organiser-cloud-inventory-secret',
    // Shared secret between the plugin and the user's own Google Tasks Apps Script (F6).
    GOOGLE_TASKS: 'ai-organiser-google-tasks-secret',
    // Azure AI Speech (Cognitive Services) — dedicated key for the in-region
    // azure-speech surface. Falls back to the shared Foundry key when unset
    // (resolveAzureSpeechCredential, plan D9).
    AZURE_SPEECH: 'ai-organiser-azure-speech-key',
} as const;

/**
 * Provider-to-SecretID mapping (single source of truth)
 * Maps each LLM adapter to its corresponding standard secret ID
 */
export const PROVIDER_TO_SECRET_ID: Partial<Record<AdapterType, string>> = {
    openai: STANDARD_SECRET_IDS.OPENAI,
    claude: STANDARD_SECRET_IDS.ANTHROPIC,
    gemini: STANDARD_SECRET_IDS.GOOGLE_AI,
    groq: STANDARD_SECRET_IDS.GROQ,
    cohere: STANDARD_SECRET_IDS.COHERE,
    deepseek: STANDARD_SECRET_IDS.DEEPSEEK,
    mistral: STANDARD_SECRET_IDS.MISTRAL,
    openrouter: STANDARD_SECRET_IDS.OPENROUTER,
    grok: STANDARD_SECRET_IDS.GROK,
    'openai-compatible': STANDARD_SECRET_IDS.OPENAI_COMPATIBLE,
    // Azure providers — `azure-openai` defaults to the shared Foundry key when
    // its own key is unset (handled in apiKeyHelpers via fallback lookup).
    'azure-claude': PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY,
    'azure-openai': PLUGIN_SECRET_IDS.AZURE_OPENAI,
    // Note: Not all adapter types have standard secret IDs
    // aliyun, vertex, bedrock, requesty don't have cross-plugin IDs yet
};

/**
 * Embedding provider type (subset of providers that offer embeddings)
 */
export type EmbeddingProviderType = 'openai' | 'gemini' | 'ollama' | 'openrouter' | 'cohere' | 'voyage' | 'local-onnx';

/**
 * Embedding provider to SecretID mapping
 * Maps embedding providers to their standard secret IDs
 * Note: Voyage is embedding-only (not an LLM adapter) so needs separate mapping
 */
export const EMBEDDING_PROVIDER_TO_SECRET_ID: Partial<Record<EmbeddingProviderType, string>> = {
    openai: STANDARD_SECRET_IDS.OPENAI,
    gemini: STANDARD_SECRET_IDS.GOOGLE_AI,
    openrouter: STANDARD_SECRET_IDS.OPENROUTER,
    cohere: STANDARD_SECRET_IDS.COHERE,
    voyage: STANDARD_SECRET_IDS.VOYAGE,
    // ollama doesn't need API key
};

/**
 * Key resolution options for inheritance chain
 */
export interface KeyResolutionOptions {
    /** Primary plugin-specific secret ID to check first */
    primaryId?: string;

    /** Provider to check as fallback */
    providerFallback?: AdapterType;

    /** Whether to fall back to main cloud provider key */
    useMainKeyFallback?: boolean;

    /** Plain-text settings to use as last resort (backward compat) */
    plainTextFallback?: {
        primaryKey?: string;
        providerKey?: string;
        mainCloudKey?: string;
    };
}

/**
 * Migration result from plain-text to SecretStorage
 */
export interface MigrationResult {
    /** Whether migration was successful */
    migrated: boolean;

    /** Reason if migration failed or was declined */
    reason?: string;

    /** List of migrated entries */
    entries?: MigrationEntry[];
}

/**
 * Single migration entry
 */
export interface MigrationEntry {
    /** Settings field that was migrated */
    field: string;

    /** Secret ID where the key was stored */
    secretId: string;

    /** Whether this entry was successful */
    success: boolean;
}
