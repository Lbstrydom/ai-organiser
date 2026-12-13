/**
 * Endpoint resolver — single source of truth for all Azure URL construction.
 * All adapters and services call this module. No manual URL concatenation elsewhere.
 */

import { AZURE_DEFAULT_GPT_MODEL } from '../../core/azureDefaults';
import { type Result, ok, err } from '../../core/result';
import { transcriptionModelFamily } from '../adapters/modelCapabilities';

// ── Path Constants ──────────────────────────────────────────────────────────────

const CLAUDE_MESSAGES_PATH = '/anthropic/v1/messages';
const OPENAI_CHAT_PATH = '/openai/v1/chat/completions';
const OPENAI_EMBEDDINGS_PATH = '/openai/v1/embeddings';
const WHISPER_PATH_PREFIX = '/openai/deployments/';

// The `/openai/v1/*` and `/anthropic/v1/*` routes take no api-version; only the
// operations below do. Live probes 2026-11-29 (whisper, speech, foundryModels).
const AZURE_API_VERSIONS = {
	// 2026-11-29: newer versions unverified. No transcription deployment existed on
	// either probed resource, so no real transcript could be produced.
	whisper: '2024-10-21',
	// `gpt-*-transcribe` deployments on the same route. From Microsoft's preview
	// reference, which lists them; not proven live (no such deployment existed).
	transcribe: '2025-04-01-preview',
	// Deployment-qualified chat/embeddings paths REQUIRE a DATED api-version.
	// (The undated `preview` sentinel belongs to the model-based `/openai/v1/*`
	// surface, which correctly omits the parameter entirely.)
	//
	// `2025-03-01-preview` matches the upstream claude-engineering-skills
	// contract (`DEPLOYMENT_API_VERSION_DEFAULT`) and is what current-generation
	// deployments + APIM front-ends expect. A resource on an older API surface
	// can pin back via `azureApiVersionOverride.chat` / `.embeddings`.
	chat: '2025-03-01-preview',
	// Embeddings is its own operation on its own cadence — a user pinning chat's
	// api-version must not silently repin embeddings (they were coupled before).
	embeddings: '2025-03-01-preview',
	// Speech (TTS) is a separate surface — give it its own version rather than
	// inheriting chat's (H5). Bump independently if Azure changes the Speech API.
	// Moved from 2024-10-21 on 2026-11-29, on ROUTING evidence only, not proven end
	// to end (no speech deployment existed). Microsoft's 2024-10-21 spec lists no
	// `audio/speech` route and the probed resource answered it like a made-up
	// version; this preview lists the route and got as far as the deployment lookup.
	// Deployment-based routing only.
	speech: '2025-04-01-preview',
	// Foundry Models inference routes (`/models/*` on the services.ai.azure.com
	// resource) — used by the Cohere embed-v-4-0 visual lane (Phase 5).
	// 2026-11-29: verified current. With a Foundry key a text embedding on
	// `/models/embeddings` succeeded on this version, while 2025-04-01 and
	// 2025-05-01-preview answered 404 like a made-up version. Do not bump.
	foundryModels: '2024-05-01-preview',
	// Azure AI Speech Fast Transcription (`:transcribe` synchronous REST) —
	// live-verified 2026-06-08 (2024-11-15 also works).
	speechFastTranscription: '2025-10-15',
} as const;

// ── Branded Endpoint Types (compile-time safety, zero runtime cost) ─────────

export type ClaudeMessagesEndpoint = string & { __brand: 'claude-messages' };
export type OpenAIChatEndpoint = string & { __brand: 'openai-chat' };
export type OpenAIEmbeddingsEndpoint = string & { __brand: 'openai-embeddings' };
export type WhisperEndpoint = string & { __brand: 'whisper' };
export type SpeechEndpoint = string & { __brand: 'speech' };
export type FoundryImageEmbeddingsEndpoint = string & { __brand: 'foundry-image-embeddings' };
export type FoundryTextEmbeddingsEndpoint = string & { __brand: 'foundry-text-embeddings' };

// ── Azure mode detection ────────────────────────────────────────────────────

/**
 * True when the main provider is ANY Azure surface (`azure-claude` or
 * `azure-openai`). Azure AI Foundry exposes both surfaces under ONE resource +
 * ONE shared key, so "Azure mode" must auto-serve ALL tasks (audio, embeddings,
 * PDF) from Azure regardless of which subtype the user picked as their MAIN
 * model. Use this everywhere instead of narrow `=== 'azure-openai'` checks.
 */
export function isAzureMode(settings: { cloudServiceType?: string }): boolean {
	return !!settings.cloudServiceType?.startsWith('azure');
}

// ── Settings Shape (minimal — only what resolver needs) ─────────────────────

interface EndpointSettings {
	azureAIEndpoint: string;
	azureOpenAIEndpoint: string;
	/** Azure AI Speech custom domain (`<resource>.cognitiveservices.azure.com`) — REQUIRED for Fast Transcription (plan D10). */
	azureSpeechEndpoint?: string;
	/** Azure AI Speech region (e.g. `swedencentral`) — builds the `{region}.tts.speech.microsoft.com` TTS host. */
	azureSpeechRegion?: string;
	azureWhisperDeployment?: string;
	azureRoutingMode?: 'model-based' | 'deployment-based';
	azureDeployments?: { chat?: string; embeddings?: string };
	azureGPTModel?: string;
	azureApiVersionOverride?: { whisper?: string; chat?: string; embeddings?: string; speech?: string };
	/** Per-capability deployment SSOT (H1). Read first; legacy fields are the one-release fallback. */
	azureCapabilities?: Partial<Record<string, { mode?: string; deployment?: string }>>;
	/** See settings.ts — routes Claude through the OpenAI-compatible gateway host/auth. */
	azureClaudeViaOpenAIGateway?: boolean;
}

/** Per-capability deployment is the SSOT (H1); legacy field is the fallback. */
function capabilityDeployment(settings: EndpointSettings, capId: string): string | undefined {
	const dep = settings.azureCapabilities?.[capId]?.deployment;
	// Defensive: persisted JSON may be malformed (non-string) — never throw (H7).
	return typeof dep === 'string' && dep.trim() ? dep.trim() : undefined;
}

// ── URL Normalization ───────────────────────────────────────────────────────

/** An endpoint whose path already contains the API route the builders append. */
const API_PATH_IN_BASE_RE = /\/(openai|anthropic)(\/|$)/i;

/**
 * Normalize an endpoint to `scheme://host[:port][/base-path]`, no trailing slash.
 *
 * A BASE PATH IS PRESERVED. An APIM front-end fronts the Azure surfaces under a
 * path prefix (e.g. `https://<apim>.azure-api.net/foundry`), and every builder
 * below concatenates its route onto this return value — so dropping the prefix
 * silently pointed every request at the APIM root. This used to throw on ANY
 * path, which made an APIM endpoint unconfigurable rather than merely wrong.
 *
 * The original rule was still guarding something real: pasting a full operation
 * URL as the endpoint yields `…/openai/v1/openai/v1/chat/completions`. That
 * footgun is kept as a narrow check on the API segments themselves, so a
 * legitimate prefix passes and a pasted route is still rejected loudly.
 *
 * Query/fragment are rejected — the builders append `?api-version=`, which a
 * pre-existing query string would corrupt into a second `?`.
 */
export function normalizeEndpointUrl(raw: string): string {
	if (!raw) throw new Error('Endpoint URL is required');

	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`Invalid endpoint URL: '${raw}'. Must be a valid URL (e.g., https://<your-resource>.openai.azure.com)`);
	}

	if (url.protocol !== 'https:') {
		throw new Error(`Endpoint must use HTTPS: '${raw}'`);
	}

	if (url.search || url.hash) {
		throw new Error(`Endpoint must not include a query string or fragment: '${raw}'`);
	}

	// Strip trailing slashes so concatenation never doubles up.
	const basePath = url.pathname.replace(/\/+$/, '');

	if (API_PATH_IN_BASE_RE.test(basePath)) {
		throw new Error(`Endpoint must not include the API path: '${raw}'. Use the host, optionally with an APIM base path (e.g., https://<your-resource>.openai.azure.com or https://<apim>.azure-api.net/foundry)`);
	}

	return url.origin + basePath; // scheme + host + port + optional base path
}

// ── Resolver Functions ──────────────────────────────────────────────────────

export function getClaudeMessagesEndpoint(settings: EndpointSettings): ClaudeMessagesEndpoint {
	if (settings.azureClaudeViaOpenAIGateway) {
		return (normalizeEndpointUrl(settings.azureOpenAIEndpoint) + CLAUDE_MESSAGES_PATH) as ClaudeMessagesEndpoint;
	}
	return (normalizeEndpointUrl(settings.azureAIEndpoint) + CLAUDE_MESSAGES_PATH) as ClaudeMessagesEndpoint;
}

export function getOpenAIChatEndpoint(settings: EndpointSettings): OpenAIChatEndpoint {
	if (settings.azureRoutingMode === 'deployment-based') {
		const dep = settings.azureDeployments?.chat ?? settings.azureGPTModel ?? AZURE_DEFAULT_GPT_MODEL;
		const apiVersion = settings.azureApiVersionOverride?.chat ?? AZURE_API_VERSIONS.chat;
		return (normalizeEndpointUrl(settings.azureOpenAIEndpoint) + `/openai/deployments/${dep}/chat/completions?api-version=${apiVersion}`) as OpenAIChatEndpoint;
	}
	return (normalizeEndpointUrl(settings.azureOpenAIEndpoint) + OPENAI_CHAT_PATH) as OpenAIChatEndpoint;
}

export function getOpenAIEmbeddingsEndpoint(settings: EndpointSettings): OpenAIEmbeddingsEndpoint {
	if (settings.azureRoutingMode === 'deployment-based') {
		const dep = capabilityDeployment(settings, 'embeddings') ?? settings.azureDeployments?.embeddings ?? 'text-embedding-3-large';
		// Own override key, falling back to `chat` so an existing pin keeps working.
		const apiVersion = settings.azureApiVersionOverride?.embeddings
			?? settings.azureApiVersionOverride?.chat
			?? AZURE_API_VERSIONS.embeddings;
		return (normalizeEndpointUrl(settings.azureOpenAIEndpoint) + `/openai/deployments/${dep}/embeddings?api-version=${apiVersion}`) as OpenAIEmbeddingsEndpoint;
	}
	return (normalizeEndpointUrl(settings.azureOpenAIEndpoint) + OPENAI_EMBEDDINGS_PATH) as OpenAIEmbeddingsEndpoint;
}

/** The Azure OpenAI deployment transcription would call; '' when none is named. */
export function getTranscriptionDeployment(settings: EndpointSettings): string {
	const shared = typeof settings.azureWhisperDeployment === 'string' ? settings.azureWhisperDeployment.trim() : '';
	return capabilityDeployment(settings, 'transcription') ?? shared;
}

/** The same upload URL on the `gpt-*-transcribe` api-version. A user's own pin is kept. */
export function withTranscribeApiVersion(url: string): string {
	return url.replace(
		`api-version=${AZURE_API_VERSIONS.whisper}`,
		`api-version=${AZURE_API_VERSIONS.transcribe}`,
	);
}

export function getWhisperEndpoint(settings: EndpointSettings): WhisperEndpoint {
	const deployment = getTranscriptionDeployment(settings);
	if (!deployment) throw new Error('Azure transcription deployment name is required');
	const pinned = transcriptionModelFamily(deployment) === 'gpt-transcribe'
		? AZURE_API_VERSIONS.transcribe
		: AZURE_API_VERSIONS.whisper;
	const apiVersion = settings.azureApiVersionOverride?.whisper ?? pinned;
	return (
		normalizeEndpointUrl(settings.azureOpenAIEndpoint) +
		WHISPER_PATH_PREFIX + deployment +
		`/audio/transcriptions?api-version=${apiVersion}`
	) as WhisperEndpoint;
}

/**
 * Foundry Models IMAGE-embeddings route (Cohere embed-v-4-0 visual lane, Phase 5).
 * Lives on the Foundry resource (`azureAIEndpoint`, services.ai.azure.com), NOT the
 * openai endpoint, and takes the Foundry key (`getFoundryApiKey`), never a gateway key.
 * Model name goes in the BODY (no deployment in the path), so this is
 * routing-mode-independent.
 * Request shape is the Azure AI inference schema (`{model, input:[{image}], input_type}`),
 * NOT Cohere's native v2 shape — the embedder branches its serializer per backend.
 */
export function getFoundryImageEmbeddingsEndpoint(settings: EndpointSettings): FoundryImageEmbeddingsEndpoint {
	return (normalizeEndpointUrl(settings.azureAIEndpoint) +
		`/models/images/embeddings?api-version=${AZURE_API_VERSIONS.foundryModels}`) as FoundryImageEmbeddingsEndpoint;
}

/** Foundry Models TEXT-embeddings route — the visual lane's QUERY side (C1: same
 *  space/model as the image side, so text queries retrieve page-image vectors). */
export function getFoundryTextEmbeddingsEndpoint(settings: EndpointSettings): FoundryTextEmbeddingsEndpoint {
	return (normalizeEndpointUrl(settings.azureAIEndpoint) +
		`/models/embeddings?api-version=${AZURE_API_VERSIONS.foundryModels}`) as FoundryTextEmbeddingsEndpoint;
}

/**
 * Azure OpenAI Speech (text-to-speech) endpoint. Model-based → `/openai/v1/audio/speech`
 * (deployment/voice in the body); deployment-based → the named-deployment path with
 * api-version. SSOT — the Azure Speech TTS engine MUST call this, no manual concat (G2).
 */
export function getSpeechEndpoint(settings: EndpointSettings): SpeechEndpoint {
	if (settings.azureRoutingMode === 'deployment-based') {
		const dep = capabilityDeployment(settings, 'tts') ?? 'tts';
		const apiVersion = settings.azureApiVersionOverride?.speech || AZURE_API_VERSIONS.speech;  // own surface — not chat's version (H5)
		return (normalizeEndpointUrl(settings.azureOpenAIEndpoint) + `/openai/deployments/${dep}/audio/speech?api-version=${apiVersion}`) as SpeechEndpoint;
	}
	return (normalizeEndpointUrl(settings.azureOpenAIEndpoint) + '/openai/v1/audio/speech') as SpeechEndpoint;
}

// ── Azure AI Speech (Cognitive Services) — the in-region `azure-speech` surface ──
//
// Distinct hosts + auth from Azure OpenAI (plan D1):
//   STT (Fast Transcription) → `<resource>.cognitiveservices.azure.com` custom domain
//     (the `{region}.stt.speech.microsoft.com` host 404s for `:transcribe` — §A).
//   TTS (real-time)          → `{region}.tts.speech.microsoft.com`.
// Builders return typed `Result` — NEVER a guessed string (plan D10): the STT
// endpoint is an explicit setting (no prefix derivation from azureOpenAIEndpoint,
// which is unsafe when the Speech resource differs), and hosts are anchored
// (R2-M2: suffix match on the parsed hostname, so
// `…cognitiveservices.azure.com.attacker.com` is rejected).

const SPEECH_COGNITIVE_DOMAIN_SUFFIX = '.cognitiveservices.azure.com';
const SPEECH_TTS_HOST_SUFFIX = '.tts.speech.microsoft.com';
/** Azure region names are lowercase alphanumerics (e.g. `swedencentral`). */
const SPEECH_REGION_RE = /^[a-z0-9]+$/;

export type SpeechEndpointError = 'no-endpoint' | 'bad-endpoint' | 'no-region' | 'bad-region';

function normalizeSpeechHost(raw: string, suffix: string): Result<string> {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return err('bad-endpoint');
	}
	if (url.protocol !== 'https:') return err('bad-endpoint');
	if (!url.hostname.endsWith(suffix)) return err('bad-endpoint');
	if (url.pathname !== '/' && url.pathname !== '') return err('bad-endpoint');
	return ok(url.origin);
}

/**
 * Fast Transcription synchronous REST endpoint (STT + inline diarization).
 * Requires the explicit `azureSpeechEndpoint` custom domain (plan D10).
 */
export function getSpeechFastTranscriptionEndpoint(settings: EndpointSettings): Result<string> {
	const raw = settings.azureSpeechEndpoint?.trim();
	if (!raw) return err('no-endpoint');
	const host = normalizeSpeechHost(raw, SPEECH_COGNITIVE_DOMAIN_SUFFIX);
	if (!host.ok) return host;
	return ok(`${host.value}/speechtotext/transcriptions:transcribe?api-version=${AZURE_API_VERSIONS.speechFastTranscription}`);
}

function speechTtsHost(settings: EndpointSettings): Result<string> {
	const region = settings.azureSpeechRegion?.trim().toLowerCase();
	if (!region) return err('no-region');
	if (!SPEECH_REGION_RE.test(region)) return err('bad-region');
	return ok(`https://${region}${SPEECH_TTS_HOST_SUFFIX}`);
}

/** Real-time TTS endpoint (SSML in, audio out) on the regional TTS host. */
export function getSpeechRealtimeTtsEndpoint(settings: EndpointSettings): Result<string> {
	const host = speechTtsHost(settings);
	if (!host.ok) return host;
	return ok(`${host.value}/cognitiveservices/v1`);
}

/** `voices/list` catalog endpoint (powers the voice picker + validation, plan D11). */
export function getSpeechVoicesListEndpoint(settings: EndpointSettings): Result<string> {
	const host = speechTtsHost(settings);
	if (!host.ok) return host;
	return ok(`${host.value}/cognitiveservices/voices/list`);
}
