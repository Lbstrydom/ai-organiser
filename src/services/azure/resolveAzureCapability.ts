/**
 * Azure capability resolution — the SINGLE decision owner for "in Azure mode,
 * where does specialist capability X get served": the configured Azure surface,
 * an explicit bring-your-own (BYO) provider, or unavailable (with a reason).
 *
 * Pure DECISION helper: returns a typed discriminated union, NEVER throws,
 * NEVER shows a Notice (the calling feature entry does that), NEVER constructs
 * a client. `isByoConfigured` uses LOW-LEVEL SecretStorage/settings primitives —
 * it never calls the resolver-aware key helpers, so there is no recursion (G1),
 * and the reason lives on the caller's stack frame, so there is no shared
 * mutable state / race (G3).
 *
 * Plan: docs/plans/azure-capability-flexibility.md
 */

import type AIOrganiserPlugin from '../../main';
import type { AdapterType } from '../adapters';
import { PLUGIN_SECRET_IDS, STANDARD_SECRET_IDS } from '../../core/secretIds';
import {
    getCapability,
    defaultModeFor,
    type AzureCapabilityId,
    type AzureCapabilityChoice,
    type ByoConfigKind,
    type AzureSurface,
} from './azureCapabilities';
import {
    isAzureMode,
    getWhisperEndpoint,
    getTranscriptionDeployment,
    getOpenAIEmbeddingsEndpoint,
    getClaudeMessagesEndpoint,
    getSpeechEndpoint,
    getFoundryImageEmbeddingsEndpoint,
    getSpeechRealtimeTtsEndpoint,
    getSpeechFastTranscriptionEndpoint,
} from './endpointResolver';
import { getAzureApiKey, getFoundryApiKey } from './azureKey';
import { wayByRoute, waysFor } from '../aiJobs';
import { keyMayGoTo } from '../keyCompany';
import { resolveAzureSpeechCredential } from './azureSpeechCredential';
import { azureWhisperRetirement } from '../adapters/modelCapabilities';
import { formatGuidance } from '../../core/friendlyErrors';
import { getTranslations } from '../../i18n';

export type AzureUnavailableReason =
    | 'off' | 'no-deployment' | 'no-endpoint' | 'no-key' | 'no-byo-key' | 'no-azure-path'
    // azure-speech surface (azure-audio-adapters plan D3/D10/D11):
    | 'no-region' | 'no-voice';

export type AzureCapabilityResolution =
    | { kind: 'azure'; surface: AzureSurface; deployment: string; key: string; endpoint: string }
    | { kind: 'byo'; byoConfigKind: ByoConfigKind }
    | { kind: 'unavailable'; reason: AzureUnavailableReason };

/** The stored choice for a capability, falling back to the shared default rule (H5). */
export function capabilityChoice(plugin: AIOrganiserPlugin, capId: AzureCapabilityId): AzureCapabilityChoice {
    const stored = plugin.settings.azureCapabilities?.[capId];
    if (stored && (stored.mode === 'azure' || stored.mode === 'byo' || stored.mode === 'off')) return stored;
    return { mode: defaultModeFor(getCapability(capId)) };
}

/** Low-level "is the BYO provider configured?" — primitives only (no resolver-aware helpers → no recursion). */
export async function isByoConfigured(plugin: AIOrganiserPlugin, kind: ByoConfigKind): Promise<boolean> {
    const s = plugin.secretStorageService;
    const settings = plugin.settings;
    const has = async (secretId: string): Promise<boolean> => {
        try { return !!(s.isAvailable() && await s.getSecret(secretId)); } catch { return false; }
    };
    const provKey = (p: AdapterType): boolean => !!settings.providerSettings?.[p]?.apiKey;
    const providerKey = async (p: AdapterType): Promise<boolean> => {
        try { return !!(s.isAvailable() && await s.getProviderKey(p)); } catch { return false; }
    };
    const geminiConfigured = async (): Promise<boolean> => provKey('gemini') || await providerKey('gemini');

    switch (kind) {
        case 'embedding': {
            const prov = settings.embeddingProvider;
            if (prov === 'local-onnx' || prov === 'ollama') return true; // no API key required
            const secret = async (id: string): Promise<string | null> => s.isAvailable() ? s.getSecret(id).catch(() => null) : null;
            const company = await secret(PLUGIN_SECRET_IDS.EMBEDDING_COMPANY);
            for (const key of [settings.embeddingApiKey, await secret(PLUGIN_SECRET_IDS.EMBEDDING)]) {
                if (key && await keyMayGoTo(prov, key, company)) return true;
            }
            // Full inheritance chain: dedicated key → provider key (SecretStorage + settings) → openai secret.
            if (provKey(prov as AdapterType) || await providerKey(prov as AdapterType)) return true;
            return prov === 'openai' && await has(STANDARD_SECRET_IDS.OPENAI);
        }
        case 'transcription': {
            if (settings.audioTranscriptionApiKey) return true;
            if (await has(PLUGIN_SECRET_IDS.AUDIO)) return true;
            // Check the SELECTED provider's key, not "any of openai/groq" (G4) —
            // selecting groq with only an openai key must NOT read as configured.
            const p = (wayByRoute('recordings', settings.audioTranscriptionProvider) ?? waysFor('recordings')[0]).route as AdapterType;
            return provKey(p) || await providerKey(p); // the key store's id of a company is the one place for its key
        }
        case 'visual-embedding':
            // DEDICATED check (Gemini-R3 G2): ONLY the canonical Cohere visual BYO secret
            // (C22). Never the text-lane 'embedding' chain — text-embedding config must
            // not silently authorize page-image transmission (C5 consent isolation).
            return has(PLUGIN_SECRET_IDS.COHERE_VISUAL);
        case 'tts':
            // Narration TTS provider is Gemini (NOT the optional llm-enhancement key — G3).
            return geminiConfigured();
        case 'research': {
            const p = settings.researchProvider;
            if (p === 'tavily') return has(PLUGIN_SECRET_IDS.RESEARCH_TAVILY_API_KEY);
            if (p === 'brightdata-serp') return has(PLUGIN_SECRET_IDS.BRIGHT_DATA_SERP_KEY);
            return false;
        }
        case 'youtube':
            return !!settings.youtubeGeminiApiKey || await has(PLUGIN_SECRET_IDS.YOUTUBE) || await geminiConfigured();
        default:
            return false;
    }
}

/** Does this capability's azure resolution genuinely require a deployment name to be set? */
function azureNeedsDeployment(capId: AzureCapabilityId, settings: AIOrganiserPlugin['settings']): boolean {
    if (capId === 'websearch') return true; // the Claude deployment is always required
    // The Foundry `/models` routes are model-in-body — the deployment/model name is
    // ALWAYS required regardless of routing mode (no conventional default; H6 no-fabrication).
    if (capId === 'visual-embeddings') return true;
    // The Azure OpenAI audio upload route is deployment-qualified in either routing mode.
    if (capId === 'transcription') return true;
    // OpenAI-surface capabilities only need a named deployment in deployment-based routing.
    return settings.azureRoutingMode === 'deployment-based';
}

/** Resolve the azure deployment string for a capability (SSOT + sensible fallbacks). */
function azureDeploymentFor(capId: AzureCapabilityId, plugin: AIOrganiserPlugin): string {
    const settings = plugin.settings;
    // Defensive: persisted JSON may be malformed (non-string) — never throw (H7).
    const rawDep = settings.azureCapabilities?.[capId]?.deployment;
    const cap = typeof rawDep === 'string' ? rawDep.trim() : '';

    // Web search FIRST (G3): on azure-claude main the MAIN Claude deployment
    // (cloudModel) IS the surface deployment and takes precedence over any stray
    // capability deployment. On azure-openai main, the explicit capability
    // deployment is required.
    if (capId === 'websearch') {
        return settings.cloudServiceType === 'azure-claude' ? (settings.cloudModel || '') : cap;
    }

    if (cap) return cap;
    // No fabrication (H6): return the explicitly-configured deployment or ''.
    // The endpoint builders apply their own conventional default for direct callers.
    // ('visual-embeddings' has NO legacy fallback field — capability deployment only.)
    if (capId === 'transcription') return getTranscriptionDeployment(settings);
    if (capId === 'embeddings') return settings.azureDeployments?.embeddings || '';
    return '';
}

function azureEndpointFor(capId: AzureCapabilityId, plugin: AIOrganiserPlugin): string {
    const settings = plugin.settings;
    switch (capId) {
        case 'transcription': return getWhisperEndpoint(settings);
        case 'embeddings': return getOpenAIEmbeddingsEndpoint(settings);
        case 'websearch': return getClaudeMessagesEndpoint(settings);
        // Primary (image) endpoint; the visual lane resolves the text-query endpoint
        // separately via getFoundryTextEmbeddingsEndpoint (same resource, same key).
        case 'visual-embeddings': return getFoundryImageEmbeddingsEndpoint(settings);
        case 'tts': return getSpeechEndpoint(settings);
        default: throw new Error(`no azure endpoint for ${capId}`);
    }
}

/**
 * Resolve the in-region azure-speech surface for an audio capability
 * (azure-audio-adapters plan D3). Readiness is per-op (D10): TTS = region +
 * voice + key; Fast Transcription = explicit custom-domain endpoint + key.
 * The endpoint builders validate + host-anchor (R2-M2) — never a guessed
 * string. No deployment concept on this surface (deployment = '').
 */
async function resolveSpeechSurface(
    plugin: AIOrganiserPlugin,
    capId: 'tts' | 'transcription',
): Promise<AzureCapabilityResolution> {
    const settings = plugin.settings;
    let endpoint: string;
    if (capId === 'tts') {
        const ep = getSpeechRealtimeTtsEndpoint(settings);
        if (!ep.ok) return { kind: 'unavailable', reason: ep.error === 'bad-endpoint' ? 'no-endpoint' : 'no-region' };
        // No usable empty voice default (plan D11) — unavailable until chosen.
        const voice = typeof settings.azureSpeechVoice === 'string' ? settings.azureSpeechVoice.trim() : '';
        if (!voice) return { kind: 'unavailable', reason: 'no-voice' };
        endpoint = ep.value;
    } else {
        const ep = getSpeechFastTranscriptionEndpoint(settings);
        if (!ep.ok) return { kind: 'unavailable', reason: 'no-endpoint' };
        endpoint = ep.value;
    }
    const cred = await resolveAzureSpeechCredential(plugin);
    if (!cred.ok) return { kind: 'unavailable', reason: 'no-key' };
    return { kind: 'azure', surface: 'azure-speech', deployment: '', key: cred.value.key, endpoint };
}

/**
 * Resolve where capability `capId` should be served. Call this at the feature/
 * resolution entry (never inside the BYO primitives). Returns immediately for
 * non-Azure mode callers should not invoke it; guarded anyway.
 */
export async function resolveAzureCapability(
    plugin: AIOrganiserPlugin,
    capId: AzureCapabilityId,
): Promise<AzureCapabilityResolution> {
    // Fail-closed off-Azure (H3): even if a stale `azureCapabilities` map exists,
    // a non-Azure main provider must NEVER get azure routing. Callers should also
    // gate with shouldUseAzureCapabilityRouting, but this is the hard guard.
    if (!isAzureMode(plugin.settings)) return { kind: 'unavailable', reason: 'no-azure-path' };

    const def = getCapability(capId);
    const choice = capabilityChoice(plugin, capId);

    if (choice.mode === 'off') return { kind: 'unavailable', reason: 'off' };

    // ── Audio capabilities: azure-speech surface (azure-audio-adapters plan D3) ──
    if (capId === 'tts' || capId === 'transcription') {
        if (plugin.settings.azureSpeechRequired === true) {
            // STRICT (compliance): azure-speech ONLY. Legacy Whisper//audio/speech
            // (Global-Standard) AND byo are refused fail-closed — unconfigured
            // Speech surfaces a typed reason, NEVER a silent fallback (R1-H2).
            return resolveSpeechSurface(plugin, capId);
        }
        if (choice.mode === 'azure') {
            // Strict OFF: prefer azure-speech once configured (DP-1); otherwise
            // fall through to the legacy azure-openai path (backward-compat #18 —
            // the UI discloses the legacy path is Global-Standard, not in-region).
            const speech = await resolveSpeechSurface(plugin, capId);
            if (speech.kind === 'azure') return speech;
        }
    }

    // No-Azure-path capability (youtube) can never be 'azure' — coerce to byo intent.
    // (`azure-speech` never appears in registry defs — its resolution is the explicit
    // branch above; the guard also narrows the type for getAzureApiKey.)
    if (choice.mode === 'azure' && def.support !== 'none' && def.surface && def.surface !== 'azure-speech') {
        const surface = def.surface;
        const deployment = azureDeploymentFor(capId, plugin);
        if (azureNeedsDeployment(capId, plugin.settings) && !deployment) {
            return { kind: 'unavailable', reason: 'no-deployment' };
        }
        // The Foundry `/models` routes call the direct Foundry host, which rejects an
        // API-gateway key: always the Foundry key, even in Claude-via-gateway mode.
        const keyLookup = capId === 'visual-embeddings'
            ? getFoundryApiKey(plugin)
            : getAzureApiKey(plugin, surface);
        const key = await keyLookup.catch(() => null);
        if (!key) return { kind: 'unavailable', reason: 'no-key' };
        let endpoint: string;
        try {
            endpoint = azureEndpointFor(capId, plugin); // SSOT helpers throw on missing/bad base URL
        } catch {
            return { kind: 'unavailable', reason: 'no-endpoint' }; // never-throws contract (G4)
        }
        return { kind: 'azure', surface, deployment, key, endpoint };
    }

    // BYO (explicit alternative). Configured → defer to the existing specialist path; else unavailable.
    if (def.support === 'none' || choice.mode === 'byo') {
        const ok = await isByoConfigured(plugin, def.byoConfigKind);
        return ok ? { kind: 'byo', byoConfigKind: def.byoConfigKind } : { kind: 'unavailable', reason: 'no-byo-key' };
    }

    return { kind: 'unavailable', reason: 'no-azure-path' };
}

/**
 * True when Azure OpenAI Whisper is what transcription would call. False when it is off or
 * brought your own, when strict mode forbids it, or when Azure AI Speech serves instead.
 */
export async function usesWhisperDeployment(plugin: AIOrganiserPlugin): Promise<boolean> {
    if (capabilityChoice(plugin, 'transcription').mode !== 'azure') return false;
    if (plugin.settings.azureSpeechRequired === true) return false;
    const serving = await resolveAzureCapability(plugin, 'transcription');
    return !(serving.kind === 'azure' && serving.surface === 'azure-speech');
}

/** The retirement notice for the Whisper deployment transcription would call, else null. */
export async function whisperRetirementNotice(
    plugin: AIOrganiserPlugin,
    now: Date = new Date(),
): Promise<string | null> {
    if (!isAzureMode(plugin.settings) || !await usesWhisperDeployment(plugin)) return null;
    const retirement = azureWhisperRetirement(getTranscriptionDeployment(plugin.settings), now);
    if (!retirement) return null;
    const az = getTranslations().settings.llm.azure;
    return (retirement.retired ? az.whisperRetiredNotice : az.whisperRetiringNotice)
        .replace('{date}', retirement.date);
}

/**
 * What to tell a user whose transcription could not be resolved: the Azure setup guidance
 * when no deployment is named, otherwise the caller's own message.
 */
export async function transcriptionUnavailableMessage(
    plugin: AIOrganiserPlugin,
    fallback: string,
): Promise<string> {
    if (!isAzureMode(plugin.settings)) return fallback;
    const res = await resolveAzureCapability(plugin, 'transcription');
    return res.kind === 'unavailable' && res.reason === 'no-deployment'
        ? formatGuidance(plugin.t.guidance['azure-transcription-not-set-up'])
        : fallback;
}

/** Convenience guard for callers: only consult the resolver in Azure mode. */
export function shouldUseAzureCapabilityRouting(plugin: AIOrganiserPlugin): boolean {
    return isAzureMode(plugin.settings);
}
