import { TaggingMode } from './prompts/types';
import { ContentPart } from './adapters/types';
import type { AdapterType } from './adapters';
import type { AiFailure } from './aiFailure';
import type { OptionName, DropReason, AdjustReason } from './llm/optionCapabilities';

export const MAX_CONCURRENT_REQUESTS = 3;

export type LanguageCode =
    | "default"
    | "en"
    | "ar"
    | "cs"
    | "da"
    | "de"
    | "es"
    | "fr"
    | "he"
    | "id"
    | "it"
    | "ja"
    | "ko"
    | "nl"
    | "no"
    | "pl"
    | "pt"
    | "pt-BR"
    | "ro"
    | "ru"
    | "tr"
    | "uk"
    | "zh"
    | "zh-TW";

export interface LLMResponse {
    suggestedTags?: string[];
    matchedExistingTags?: string[];
    success?: boolean;
    content?: string; // For summarization
}

export interface LLMServiceConfig {
    endpoint: string;
    modelName: string;
    apiKey?: string;
    apiSecret?: string;
    language?: LanguageCode;
    /** azure-claude only: the model behind `modelName` when that is a custom
     *  deployment name. Read for capabilities and limits, never sent. */
    capabilityModel?: string;
    /** azure-claude only: 'api-key' when routed through the OpenAI-compatible
     *  gateway (settings.ts azureClaudeViaOpenAIGateway), else native 'bearer'. */
    azureClaudeAuthHeader?: 'bearer' | 'api-key';
}

export interface GenerateTagsResponse {
    success: boolean;
    tags?: string[];
    suggestedTitle?: string;
    suggestedFolder?: string;
    error?: string;
    rawResponse?: string; // Raw AI response for custom parsing
}

/** Options for {@link LLMService.generateTags}. */
export interface GenerateTagsOptions {
    /**
     * Byte-stable instruction head of the tagging prompt, same contract as
     * `SummarizeOptions.stablePrefix`: Claude emits it as a cached `system`
     * block when it clears the model's cache minimum, every other path
     * (non-Claude, below the minimum, local) sends `prefix + "\n\n" + prompt`.
     * Pass it only when the call is known to repeat within ~5 minutes (a
     * multi-note batch); a one-shot call would pay the cache-write premium
     * for nothing.
     */
    stablePrefix?: string;
    /** Logical call label for the per-call cache usage log. Default `'tagging'`. */
    label?: string;
    /** Stops the request, its retries and the waits between them. */
    signal?: AbortSignal;
}

export interface LLMService {
    /**
     * @deprecated Use generateTags() instead for taxonomy-based tagging
     */
    analyzeTags(
        content: string,
        candidateTags: string[],
        mode: TaggingMode,
        maxTags: number,
        language?: LanguageCode
    ): Promise<LLMResponse>;

    /**
     * Generate tags from a pre-built prompt (taxonomy-based approach)
     * @param prompt - The complete prompt including content and taxonomy
     * @returns Promise resolving to tags generation result
     */
    generateTags(prompt: string, options?: GenerateTagsOptions): Promise<GenerateTagsResponse>;

    /** One small request, without retries. */
    testConnection(signal?: AbortSignal): Promise<{ result: ConnectionTestResult; error?: ConnectionTestError }>;

    formatRequest(prompt: string, language?: string): Record<string, unknown>;

    dispose(): Promise<void>;

    setDebugMode(enabled: boolean): void;

    /**
     * Set custom summarization timeout (for power users)
     * @param seconds - Timeout in seconds (30-900)
     */
    setSummarizeTimeout(seconds: number): void;

    /**
     * Get the current model name (optional method for metadata tracking)
     */
    getModelName?(): string;
}

/** Options for per-call LLM control (token budget, thinking, timeout). */
export interface SummarizeOptions {
    timeoutMs?: number;
    /** Override max output tokens for this call. Provider default used if omitted. */
    maxTokens?: number;
    /** Disable adaptive thinking (Claude) for this call. Reduces latency for structured output tasks. */
    disableThinking?: boolean;
    /** Force adaptive thinking (Claude) ON for this call even when the service default is
     *  `'standard'`. Symmetric twin of `disableThinking`, which WINS when both are set
     *  (presentation-depth-controls D1). No-op on a model that lacks adaptive thinking. */
    enableThinking?: boolean;
    /** Override the model ID for this call. Used by the presentation pipeline to route
     *  generation (Opus) and audits (Sonnet non-reasoning) to different models
     *  without creating temporary service instances. */
    modelOverride?: string;
    /** AbortSignal for cooperative cancellation. */
    signal?: AbortSignal;
    /**
     * Optional stable prefix prepended to the prompt. When provided and large
     * enough to clear Anthropic's minimum cacheable size, the Claude adapter
     * emits this as a separate `system` content block with
     * `cache_control: { type: 'ephemeral' }` so repeated calls with the same
     * prefix read at 0.1x instead of writing 1x. Non-Claude providers (and
     * Claude calls below the cache threshold) silently concatenate it onto
     * the prompt — callers don't need to branch.
     *
     * Use this for any flow that fires many calls within ~5 minutes sharing
     * an identical leading instruction block (chunked summarization, minutes
     * chunk extraction, batch tagging, multi-turn chat system + project
     * context). The caller MUST pass volatile content via `prompt` and stable
     * content via `stablePrefix` — never embed the prefix inside `prompt`.
     */
    stablePrefix?: string;
    /** Logical call label for per-call attribution (D5). Default `'chat'`. */
    label?: string;
    /**
     * Foreground 429 surfacing (D6). Called with the seconds the service is
     * about to back off so the UI can show "Rate limited — retrying in {n}s…".
     */
    onRetryStatus?: (seconds: number) => void;
}

/**
 * What a call actually did with the per-call options (llm-option-fidelity D1).
 * `requestedModel` (the id the request was sent with) and `reportedModel` (the id
 * the response body carried, when it carried one) are never merged: an alias, an
 * Azure deployment name and a response version are not comparable strings.
 */
export interface Fidelity {
    requestedModel: string;
    reportedModel?: string;
    /** How the model was chosen: in this call's body, by the service config, or by the deployment URL. */
    routing: 'per-call' | 'service-config' | 'deployment';
    provider: AdapterType | 'local';
    dropped: Array<{ option: OptionName; reason: DropReason }>;
    adjusted: Array<{ option: OptionName; requested: unknown; effective: unknown; reason: AdjustReason }>;
}

/** The result of a summarize call. `fidelity` is optional: a service that does not report leaves it out. */
export interface SummarizeResult {
    success: boolean;
    content?: string;
    error?: string;
    /** The kind of failure, when a request failed. */
    failure?: AiFailure;
    fidelity?: Fidelity;
    /** The reply stopped because it ran out of room: `content`, if any, is only the start. */
    truncated?: boolean;
    /** The AI service declined the request. Never with `success`, and no `content`: half an answer is no answer. */
    declined?: boolean;
}

/** Per-call options of a multimodal request. */
export interface MultimodalOptions {
    maxTokens?: number;
    /** Overrides the summarize timeout for this request. */
    timeoutMs?: number;
    /** A test of the job: one try, the kind of a failure in the result, and whoever tests decides what the answer is worth. */
    test?: boolean;
    /** Cancel: the call ends at once. A request already sent cannot be taken back. */
    signal?: AbortSignal;
}

/** The result of a multimodal request. */
export interface MultimodalResult {
    success: boolean;
    content?: string;
    error?: string;
    /** The reply stopped because it ran out of room: `content`, if any, is only the start. */
    truncated?: boolean;
    /** The output budget that was sent, reported with `truncated` (an adapter may raise the requested one). */
    outputBudget?: number;
    /** The AI service declined the request; no `content`. */
    declined?: boolean;
    /** The kind of a failure, only for a test. */
    failure?: AiFailure;
    /** The request ran out of time. Callers decide on this, never on the words of `error`. */
    timedOut?: boolean;
    /** The same would happen to the next request (key, access, credit, model, no network). */
    lasting?: boolean;
}

/**
 * The result of a streaming summarize call (llm-option-fidelity D5). `fidelity` is that of the
 * request attempt that produced the content. `partial` marks a failure after content was already
 * delivered to the caller (no fallback is possible then). `code` is a stable machine code.
 */
export interface StreamSummarizeResult extends SummarizeResult {
    partial?: boolean;
    code?: 'STREAM_EMPTY';
}

export interface SummarizableLLMService extends LLMService {
    summarizeText(prompt: string, options?: SummarizeOptions): Promise<SummarizeResult>;

    /** Optional streaming synthesis. Implementations that don't support streaming
     *  should NOT implement this method — the facade handles fallback.
     *  The trailing `options` threads label + onRetryStatus (D5/D6). */
    summarizeTextStream?(
        prompt: string,
        onChunk: (chunk: string) => void,
        signal?: AbortSignal,
        options?: SummarizeOptions
    ): Promise<StreamSummarizeResult>;
}

export interface MultimodalLLMService extends SummarizableLLMService {
    /**
     * Send multimodal content (text, images, documents) to the LLM
     * @param parts - Array of content parts (text, image, or document)
     * @param options - Optional configuration including maxTokens
     * @returns Promise resolving to LLM response
     */
    sendMultimodal(
        parts: ContentPart[],
        options?: MultimodalOptions
    ): Promise<MultimodalResult>;

    /**
     * Query the provider's multimodal capability level
     */
    getMultimodalCapability(): import('./adapters/types').MultimodalCapability;
}

export interface ConnectionTestError {
    /** Absent when no request was made: nothing is filled in, or the person stopped it. */
    failure?: AiFailure;
    message: string;
}

export enum ConnectionTestResult {
    Success = "success",
    Failed = "failed"
}
