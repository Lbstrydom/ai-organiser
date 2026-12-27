import { openaiUsesMaxCompletionTokens, openaiUsesReasoningParams } from './adapters/modelCapabilities';
import { LLMResponse, LLMServiceConfig, ConnectionTestResult, ConnectionTestError, MultimodalLLMService, SummarizeOptions, SummarizeResult, StreamSummarizeResult, Fidelity, GenerateTagsOptions, LanguageCode, MultimodalOptions, MultimodalResult } from './types';
import { isTruncatedResponse, TruncatedOutputError } from './adapters/truncation';
import { DeclinedError, isDeclinedHttp, isDeclinedResponse } from './adapters/declined';
import { getOptionCapabilities, type OptionName, type DropReason, type AdjustReason } from './llm/optionCapabilities';
import { requestedModelName, withModelGuidance } from './modelNames/modelNotFound';
import { AiRequestError, aiErrorText, aiFailureOf, connectionAnswer, failureIn, type AiFailure } from './aiFailure';
import type { AiJobId } from './aiJobs';
import { BaseLLMService, REQUEST_TIMEOUT_ERROR } from './baseService';
import { AdapterType, createAdapter, BaseAdapter } from './adapters';
import { ContentPart } from './adapters/types';
import { PROVIDER_DEFAULT_MODEL } from './adapters/providerRegistry';
import { claudeSupportsAdaptiveThinking, resolveRequestModels, claudeAlwaysThinkingParams, resolveLatestModel, isClaudeModelId } from './adapters/modelCapabilities';
import { buildClaudeCachedPrompt } from './adapters/claudePromptCache';
import { joinPromptParts } from './prompts/promptParts';
import { logLlmUsage } from './llm/llmUsageLog';
import { StreamLifecycle } from './llm/streamLifecycle';
import { consumeSseResponse } from './llm/streamConsumer';
import { PROVIDER_MODELS } from './adapters/modelRegistry';
import { getCachedModels } from './adapters/dynamicModelService';
import { getModelOutputLimit } from './tokenLimits';
import { TaggingMode } from './prompts/types';
import { App, requestUrl, type RequestUrlParam } from 'obsidian';
import { logger } from '../utils/logger';
import { abortableSleep } from '../utils/abortableSleep';
import { abortableRequestUrl } from '../utils/abortableRequestUrl';
import { withAzureLease, buildAzureClaudeDeploymentKey, buildAzureOpenAIDeploymentKey } from './azure/azureRequestPacer';
import { parseAzureRateLimitHeaders, computeAzureBackoffMs, classifyTpm, estimateMinProcessedTokens, estimateMultimodalMinTokens, logAzureRateLimitHeaders } from './azure/azureRateLimitHeaders';
import { AzureRateLimitError } from './azure/azureRateLimitError';

/**
 * Pure: the candidate model-id pool for `adapterType` — the live-fetched catalog
 * when populated this session (user clicked "Refresh models"), else the static
 * registry, with `latest-*` sentinels stripped from the pool (they're lookup
 * KEYS, never candidates). Reads only the module-level live cache (no service
 * instance state), so UI code may call it. (presentation-depth-controls D2/M1.)
 */
export function computeAvailableModelIds(adapterType: AdapterType): string[] {
    const liveCache = getCachedModels(adapterType);
    const staticIds = Object.keys(PROVIDER_MODELS[adapterType] || {})
        .filter(id => !id.startsWith('latest-'));
    return liveCache && liveCache.length > 0
        ? liveCache.map(m => m.id)
        : staticIds;
}

/**
 * Pure: resolve a per-call `modelOverride` to the concrete model id to send, or
 * `''` meaning "use the service model". Contract (presentation-depth-controls D2):
 *  - empty/blank override → `''`;
 *  - a `latest-*` sentinel is resolved against `availableIds`; if it STILL can't
 *    resolve (unknown alias / no catalog or live match — e.g. a `latest-*` on
 *    `azure-claude`, which has no resolver case) the override is DROPPED (`''`)
 *    rather than sending a literal sentinel the API would reject;
 *  - a concrete id passes through unchanged (even when absent from `availableIds`
 *    — only sentinels are pool-gated).
 */
export function resolveModelOverride(
    adapterType: AdapterType,
    override: string | undefined,
    availableIds: string[],
): string {
    const trimmed = override?.trim();
    if (!trimmed) return '';
    const resolved = resolveLatestModel(adapterType, trimmed, availableIds) ?? trimmed;
    if (resolved.startsWith('latest-')) return ''; // unresolved sentinel → drop
    return resolved;
}


/** Failures that a next request would meet again. */
const LASTING_FAILURES: ReadonlySet<AiFailure> = new Set(['key-refused', 'no-access', 'no-credit', 'model-unknown', 'not-there', 'no-connection', 'not-running']);
export class CloudLLMService extends BaseLLMService implements MultimodalLLMService {
    private adapter: BaseAdapter;
    private readonly adapterType: AdapterType;
    /** Injected by the plugin (D5) — bumps the logical LLM-call counter once per
     *  user-facing summarize/stream call (NOT per HTTP retry or chunk). */
    private onCall?: () => void;
    private readonly MAX_CONTENT_LENGTH = 4000; // Reasonable limit for most APIs
    private readonly MAX_RETRIES = 3;
    private readonly RETRY_DELAY = 1000; // 1 second base for exponential backoff
    /** Cap on fallback exponential backoff delay only. Explicit Retry-After values are honoured in full. */
    private readonly MAX_RETRY_DELAY_MS = 60_000; // 60 seconds

    constructor(config: Omit<LLMServiceConfig, 'type'> & { type: AdapterType; thinkingMode?: 'standard' | 'adaptive' }, app: App) {
        super(config, app, config.type);
        this.adapterType = config.type;
        // Resolve `latest-*` symbolic IDs to the newest concrete model in
        // that tier. Users on "latest-opus" follow the registry forward
        // automatically — no re-selection needed when the provider ships
        // a new version.
        //
        // Pool preference: live-fetched catalog if available in-session
        // (populated by user clicking "Refresh models"), otherwise the
        // hardcoded static registry. Live cache is the source of truth for
        // "newly released" models — static list may lag.
        const availableIds = computeAvailableModelIds(config.type);
        // Fill empty modelName with the registry default BEFORE resolving,
        // so a sentinel default (e.g. `latest-sonnet`) is resolved to a
        // concrete id rather than leaking past the adapter's own non-
        // resolver-aware fallback.
        const requestedModel = config.modelName || PROVIDER_DEFAULT_MODEL[config.type];
        const resolvedModel = resolveLatestModel(config.type, requestedModel, availableIds)
            ?? requestedModel;
        // Diagnosability hardening (presentation-depth-controls audit LOW): if the
        // configured service model is STILL an unresolved `latest-*` sentinel (no
        // catalog/live match — e.g. a hand-edited `latest-*` on a provider with no
        // resolver case), surface a warning instead of silently sending the literal
        // alias. No real trigger today (claude's static pool always resolves; Azure
        // uses concrete deployment names) — this just makes a misconfiguration
        // self-diagnosing rather than a cryptic provider error. Routing unchanged.
        if (resolvedModel.startsWith('latest-')) {
            logger.warn('LLM', `Configured ${config.type} model "${resolvedModel}" could not be resolved to a concrete id; sending it as-is. Pick a concrete model in settings.`);
        }
        this.adapter = createAdapter(config.type, {
            endpoint: config.endpoint,
            apiKey: config.apiKey || '',
            modelName: resolvedModel,
            language: config.language,
            thinkingMode: config.thinkingMode,
            capabilityModel: config.capabilityModel,
            azureClaudeAuthHeader: config.azureClaudeAuthHeader
        });
    }

    /** Inject the plugin's call counter hook (D5). */
    setOnCall(cb: () => void): void {
        this.onCall = cb;
    }

    /** Host of the active endpoint, for the attribution log line. */
    private endpointHost(): string {
        try {
            return new URL(this.adapter.getEndpoint()).host;
        } catch {
            return 'unknown';
        }
    }

    /** Emit one attribution debug line + bump the logical call counter (D5). */
    private noteCall(label: string): void {
        logger.debug('LLM', `${label} -> ${this.adapterType} host=${this.endpointHost()} model=${this.adapter['config']?.modelName ?? this.modelName}`);
        try {
            this.onCall?.();
        } catch {
            // A counter hook must never break an LLM call.
        }
    }

    private validateCloudConfig(): string | null {
        const baseError = this.validateConfig();
        if (baseError) return baseError;

        const adapterError = this.adapter.validateConfig();
        if (adapterError) return adapterError;

        return null;
    }

    /**
     * Request body for the tagging path. An adapter that implements
     * `formatCachedRequest` (Claude, Azure Claude) receives the split so the
     * stable head can be cached; every other adapter gets the joined text via
     * `formatRequest`, so a provider that doesn't understand the split can never
     * drop the prefix. Used for both the send and the Azure TPM fail-fast size
     * check, so the body that is measured is the body that is sent.
     */
    private buildTagRequestBody(prompt: string, opts?: GenerateTagsOptions): Record<string, unknown> {
        const prefix = opts?.stablePrefix;
        if (prefix && this.adapter.formatCachedRequest) {
            return this.adapter.formatCachedRequest(prompt, prefix);
        }
        return this.adapter.formatRequest(joinPromptParts(prefix, prompt));
    }

    /** Debug-log the cache-relevant token counts of a parsed response body. */
    private logResponseUsage(label: string, data: unknown): void {
        const body = data as { usage?: unknown; model?: string } | null | undefined;
        logLlmUsage(
            label,
            this.adapterType,
            body?.model ?? this.adapter['config']?.modelName ?? this.modelName,
            body?.usage,
        );
    }

    private async makeRequest(prompt: string, timeoutMs: number, opts?: GenerateTagsOptions): Promise<import('obsidian').RequestUrlResponse> {
        try {
            const validationError = this.validateCloudConfig();
            if (validationError) {
                throw new Error(validationError);
            }

            const response = await this.pacedRequestUrl({
                url: this.adapter.getEndpoint(),
                method: 'POST',
                headers: this.adapter.getHeaders(),
                body: JSON.stringify(this.buildTagRequestBody(prompt, opts)),
                throw: false
            }, timeoutMs, opts?.signal);
            return response;

        } catch (error) {
            // Stopped by the person, not by the clock.
            if (opts?.signal?.aborted) throw error;
            if (error instanceof Error && error.name === 'AbortError') {
                throw new Error('Request timed out');
            }
            throw error;
        }
    }

    // ── Azure rate-limit pacing (azure-429-throttling) ───────────────────────
    // Gate ONLY the Azure path; non-Azure is byte-identical.

    private isAzureAdapter(): boolean {
        return this.adapterType.startsWith('azure');
    }

    /** Per-deployment pacer key via the SSOT builders (azure-throttle-coverage):
     *  Claude vs OpenAI Foundry deployments get distinct, host+model-normalized
     *  buckets. Uses the CONCRETE model the adapter sends (never a `latest-*`
     *  sentinel) so the bucket matches the web-search adapter's for the same
     *  deployment (shared RPM budget).
     *
     *  `pacerModel` (presentation-depth-controls D2, Gemini-R2 G1): when a per-call
     *  `modelOverride` changes the effective azure-claude model (e.g. Sonnet→Opus),
     *  the request body carries the override model — so the RPM lease MUST key on
     *  that SAME resolved model, not the static service model, else Opus calls pace
     *  under Sonnet's deployment bucket. The summarize path passes the body's
     *  resolved model here; other paths (tagging/multimodal/stream) don't apply a
     *  per-call override and fall back to the service model. */
    private azurePacerKey(pacerModel?: string): string {
        const model = pacerModel
            || (this.adapter['config'] as { modelName?: string } | undefined)?.modelName
            || this.modelName;
        const endpoint = this.adapter.getEndpoint();
        return this.adapterType === 'azure-claude'
            ? buildAzureClaudeDeploymentKey(endpoint, model)
            : buildAzureOpenAIDeploymentKey(endpoint, model);
    }

    /** Run a `requestUrl` through the Azure pacer (concurrency + rolling-RPM) when
     *  on Azure — the lease is held ONLY for the in-flight HTTP (released before any
     *  backoff), so a backing-off request never stalls the pool. Logs the Azure
     *  rate-limit headers (debug). Non-Azure: a plain timed request.
     *
     *  `signal` propagation (audit H5): the summarize and tagging paths thread the
     *  caller's AbortSignal here, so a queued acquire and a request under way both
     *  end at once when the person stops. A caller without one passes none — queued waiters are
     *  never permanently stranded: they drain as the RPM window opens, and are rejected on `disposeAzurePacers()` at unload. */
    private async pacedRequestUrl(
        opts: RequestUrlParam,
        timeoutMs: number,
        signal?: AbortSignal,
        pacerModel?: string,
    ): Promise<import('obsidian').RequestUrlResponse> {
        if (!this.isAzureAdapter()) {
            return this.requestWithTimeout(signal ? abortableRequestUrl(opts, { signal }) : requestUrl(opts), timeoutMs);
        }
        // Reuse the shared lease wrapper (azure-throttle-coverage audit M4) — one
        // acquire/finally-release lifecycle for every Azure egress, no duplication.
        return withAzureLease(this.azurePacerKey(pacerModel), signal, async () => {
            const r = await this.requestWithTimeout(signal ? abortableRequestUrl(opts, { signal }) : requestUrl(opts), timeoutMs);
            logAzureRateLimitHeaders(parseAzureRateLimitHeaders(r.headers), this.adapterType);
            return r;
        });
    }

    /** Azure-aware backoff for a retriable response (exhausted-dimension reset →
     *  max-reset → exponential); falls back to the generic path off-Azure. */
    private azureBackoffMs(response: import('obsidian').RequestUrlResponse, attempt: number): number {
        return computeAzureBackoffMs(parseAzureRateLimitHeaders(response.headers), attempt);
    }

    /** Evidence-based >TPM fail-fast: throw a typed error (no further retry) when a
     *  429 names a token dimension AND a conservative estimate exceeds the TPM limit. */
    private azureTpmFailFast(response: import('obsidian').RequestUrlResponse, body: string): void {
        if (!this.isAzureAdapter() || response.status !== 429) return;
        const info = parseAzureRateLimitHeaders(response.headers);
        const errBody = response.json?.error?.message ?? response.text ?? '';
        const est = estimateMinProcessedTokens(body);
        if (classifyTpm(errBody, info, est)) {
            const k = (n?: number): string => (n == null ? '?' : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
            throw new AzureRateLimitError('tpm-exceeded', {
                limitTokens: info.limitTokens, estTokens: est,
                message: `This request (~${k(est)} tokens) exceeds your Azure deployment's per-minute token limit (~${k(info.limitTokens)}). Raise the TPM quota for this deployment, or split the input.`,
            });
        }
    }

    /** Case-insensitive header lookup. HTTP headers are case-insensitive (RFC 7230),
     *  and `RequestUrlResponse.headers` is a plain object whose key casing depends on the platform. */
    private getHeader(headers: Record<string, string> | undefined, name: string): string | undefined {
        if (!headers) return undefined;
        const lower = name.toLowerCase();
        const key = Object.keys(headers).find(k => k.toLowerCase() === lower);
        return key ? headers[key] : undefined;
    }

    /** Parse `Retry-After` header supporting both delta-seconds and HTTP-date formats.
     *  Returns raw milliseconds to wait, or 0 if absent/unparseable.
     *  HTTP-date clock skew: if client clock is ahead, `Date.now()` may exceed the server date,
     *  yielding 0 — this gracefully degrades to exponential backoff via the `headerMs > 0` guard. */
    private parseRetryAfterMs(header: string | undefined): number {
        if (!header) return 0;
        // Delta-seconds: "120"
        const secs = Number.parseInt(header, 10);
        if (!Number.isNaN(secs) && secs > 0) return secs * 1000;
        // HTTP-date: "Wed, 21 Oct 2025 07:28:00 GMT"
        const dateMs = Date.parse(header);
        if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now());
        return 0;
    }

    /** Retriable HTTP status codes: 429 rate-limit, Anthropic 529 overload, standard 5xx transients. */
    private readonly RETRIABLE_STATUSES = new Set([429, 502, 503, 504, 529]);

    /** Sleep with jitter on transient network errors. Returns false if retries exhausted (caller should rethrow).
     *  The backoff is abortable (D6/G2) so Cancel interrupts a stall immediately. */
    private async retryOnNetworkError(attempt: number, signal?: AbortSignal, onRetryStatus?: (seconds: number) => void): Promise<boolean> {
        if (attempt >= this.MAX_RETRIES - 1) return false;
        const jitteredMs = Math.min(
            this.RETRY_DELAY * Math.pow(2, attempt) * (0.5 + Math.random()),
            this.MAX_RETRY_DELAY_MS
        );
        const seconds = Math.round(jitteredMs / 1000);
        onRetryStatus?.(seconds);
        logger.warn('LLM', `Network error. Retrying in ${seconds}s (attempt ${attempt + 1}/${this.MAX_RETRIES})`);
        await abortableSleep(jitteredMs, signal);
        return true;
    }

    /** Evaluate HTTP status and sleep if the request should be retried.
     *  Returns false when the caller should stop retrying (non-retriable status or retries exhausted).
     *  Explicit `Retry-After` values are honoured in full — batch tasks use `setTimeout` which does not
     *  block the UI thread, so long server-directed waits are safe. The `MAX_RETRY_DELAY_MS` cap applies
     *  only to the fallback exponential delay when no `Retry-After` header is present. */
    private async retryOnHttpStatus(response: import('obsidian').RequestUrlResponse, attempt: number, signal?: AbortSignal, onRetryStatus?: (seconds: number) => void): Promise<boolean> {
        if (response.status === 401 || response.status === 403) return false;
        if (!this.RETRIABLE_STATUSES.has(response.status)) return false;
        if (attempt >= this.MAX_RETRIES - 1) return false;
        // Azure: use dimension-aware backoff (exhausted-dimension reset → max-reset
        // → exponential). Non-Azure keeps the existing Retry-After-or-exponential.
        let waitMs: number;
        if (this.isAzureAdapter()) {
            waitMs = this.azureBackoffMs(response, attempt);
        } else {
            const headerMs = this.parseRetryAfterMs(this.getHeader(response.headers, 'retry-after'));
            const fallbackMs = Math.min(
                this.RETRY_DELAY * Math.pow(2, attempt) * (0.5 + Math.random()),
                this.MAX_RETRY_DELAY_MS
            );
            waitMs = headerMs > 0 ? headerMs : fallbackMs;
        }
        const seconds = Math.round(waitMs / 1000);
        // D6: surface the 429 retry state to the UI, then back off abortably.
        onRetryStatus?.(seconds);
        logger.warn('LLM', `HTTP ${response.status}. Retrying in ${seconds}s (attempt ${attempt + 1}/${this.MAX_RETRIES})`);
        await abortableSleep(waitMs, signal);
        return true;
    }

    /** POST to `url` with retry/backoff on 429 rate-limit and transient 5xx responses.
     *  Never retries 401/403 or other client errors.
     *  `timeoutMs` applies per-attempt; total max duration = MAX_RETRIES × timeoutMs + backoff.
     *
     *  NOTE: A future transport-layer refactor should consolidate this and makeRequestWithRetry
     *  into a single retry primitive; for now they are intentionally kept separate to avoid
     *  touching the tagging path within this targeted bug-fix scope. */
    private async postWithRetry(
        url: string,
        headers: Record<string, string>,
        body: string,
        timeoutMs: number,
        signal?: AbortSignal,
        onRetryStatus?: (seconds: number) => void,
        pacerModel?: string,
    ): Promise<import('obsidian').RequestUrlResponse> {
        let lastResponse: import('obsidian').RequestUrlResponse | null = null;
        for (let attempt = 0; attempt < this.MAX_RETRIES; attempt++) {
            // D6/Gemini-R2-G3: an aborted op returns a definitive 'Aborted' error
            // (not the last 429 response) so the UI renders a clean cancellation,
            // not a network-error phase.
            if (signal?.aborted) throw new Error('Aborted');
            try {
                lastResponse = await this.pacedRequestUrl({ url, method: 'POST', headers, body, throw: false }, timeoutMs, signal, pacerModel);
            } catch (networkErr) {
                // A pacer queued-abort rejects with name 'AbortError' — treat as a
                // clean cancellation, not a retriable network error.
                if (signal?.aborted || (networkErr instanceof Error && networkErr.name === 'AbortError')) {
                    throw new Error('Aborted');
                }
                if (!await this.retryOnNetworkError(attempt, signal, onRetryStatus)) {
                    throw new AiRequestError(networkErr instanceof Error ? networkErr.message : 'Unknown error', 'no-connection');
                }
                if (signal?.aborted) throw new Error('Aborted');
                continue;
            }
            if (lastResponse.status >= 200 && lastResponse.status < 300) break;
            // Azure >TPM fail-fast: a token-dimension 429 too big for the per-minute
            // budget can never succeed — throw (no further retry) instead of looping.
            this.azureTpmFailFast(lastResponse, body);
            if (!await this.retryOnHttpStatus(lastResponse, attempt, signal, onRetryStatus)) break;
            if (signal?.aborted) throw new Error('Aborted');
        }
        return lastResponse!;
    }

    /** Add the next step when a failed response says the requested model does not exist. */
    private explainModelError(message: string, status: number, text: string, body?: unknown): string {
        return withModelGuidance(message, status, text,
            requestedModelName(body, this.adapter.getEndpoint(), this.modelName));
    }

    /** Extract the provider's actual error message from a non-2xx response
     *  body so callers see e.g. "model X not found" instead of just "404".
     *  Used by both retry and non-retry paths. */
    private formatHttpClientError(status: number, body: string): string {
        let detail = '';
        try {
            const j = JSON.parse(body);
            detail = j.error?.message || j.message || '';
        } catch {
            detail = body.slice(0, 300);
        }
        const suffix = detail ? `: ${detail}` : '';
        return `HTTP error ${status}${suffix}`;
    }

    /** True for client errors we should never retry (auth / missing resource). */
    private isNonRetriableClientError(status: number): boolean {
        return status === 401 || status === 403 || status === 404;
    }

    /** Handle a 429 rate-limit response: respect Retry-After, else exponential
     *  backoff. Returns the sleep duration (ms) the caller should wait. */
    private rateLimitBackoffMs(response: import('obsidian').RequestUrlResponse, attempt: number): number {
        const retryAfterSec = Number.parseInt(response.headers?.['retry-after'] ?? '0', 10);
        return retryAfterSec > 0
            ? retryAfterSec * 1000
            : this.RETRY_DELAY * Math.pow(2, attempt);
    }

    /** Discriminator for caught errors: non-retriable client errors surface
     *  verbatim so the loop can exit immediately, otherwise the outer
     *  exponential-backoff path takes over. */
    private isNonRetriableError(error: unknown): boolean {
        if (error instanceof AzureRateLimitError) return true; // >TPM / queue-full never retried
        if (error instanceof DeclinedError) return true; // asking again is not a way past the filter
        if (!(error instanceof Error)) return false;
        if (error.message.includes('Invalid API key')) return true;
        return /HTTP error 40[134]\b/.test(error.message);
    }

    /** One attempt of the retry loop. Returns the response on success, or
     *  records `lastError` and returns null to signal "keep trying". Throws
     *  immediately for non-retriable client errors. */
    private async tryOneRequest(
        prompt: string,
        timeoutMs: number,
        attempt: number,
        setLastError: (e: Error) => void,
        opts?: GenerateTagsOptions,
    ): Promise<import('obsidian').RequestUrlResponse | null> {
        try {
            const response = await this.makeRequest(prompt, timeoutMs, opts);
            if (response.status >= 200 && response.status < 300) return response;

            // Debug log the raw response on non-2xx. Critical when the
            // thrown-message body is empty/unparseable — the user can still
            // read the full text in the console (user report 2026-04-23:
            // "HTTP error 404" with nothing after the colon).
            logger.debug('LLM', `HTTP ${response.status} on ${this.adapter.getEndpoint()} — body: ${response.text?.slice(0, 500) || '(empty)'}`);

            if (isDeclinedHttp(response.status, response.text)) throw new DeclinedError();

            if (this.isNonRetriableClientError(response.status)) {
                this.tell('text', aiFailureOf(response.status, response.text));
                throw new Error(this.explainModelError(
                    this.formatHttpClientError(response.status, response.text),
                    response.status, response.text, this.buildTagRequestBody(prompt, opts)));
            }

            if (response.status === 429) {
                // Azure >TPM fail-fast (throws AzureRateLimitError → propagated as
                // non-retriable below) + dimension-aware backoff.
                if (this.isAzureAdapter()) {
                    this.azureTpmFailFast(response, JSON.stringify(this.buildTagRequestBody(prompt, opts)));
                }
                const waitMs = this.isAzureAdapter()
                    ? this.azureBackoffMs(response, attempt)
                    : this.rateLimitBackoffMs(response, attempt);
                if (attempt < this.MAX_RETRIES - 1) {
                    await abortableSleep(waitMs, opts?.signal);
                }
                setLastError(new Error('Rate limit exceeded (429): too many requests'));
                return null;
            }

            setLastError(new Error(`HTTP error ${response.status}`));
            return null;
        } catch (error) {
            if (this.isNonRetriableError(error)) throw error;
            setLastError(error instanceof Error ? error : new Error('Unknown error'));
            return null;
        }
    }

    private async makeRequestWithRetry(prompt: string, timeoutMs: number, opts?: GenerateTagsOptions): Promise<import('obsidian').RequestUrlResponse> {
        let lastError: Error | null = null;
        const setLastError = (e: Error): void => { lastError = e; };

        for (let i = 0; i < this.MAX_RETRIES; i++) {
            if (opts?.signal?.aborted) throw new Error('Aborted');
            const response = await this.tryOneRequest(prompt, timeoutMs, i, setLastError, opts);
            if (response) return response;
            if (i < this.MAX_RETRIES - 1) {
                await abortableSleep(this.RETRY_DELAY * Math.pow(2, i), opts?.signal);
            }
        }

        throw lastError ?? new Error('Max retries exceeded');
    }

    /** One small request with no text of the person, through the same adapter and Azure pacing as every other call. */
    async testConnection(signal?: AbortSignal): Promise<{ result: ConnectionTestResult; error?: ConnectionTestError }> {
        const invalid = this.validateCloudConfig();
        if (invalid) return { result: ConnectionTestResult.Failed, error: { message: invalid } };
        const answer = await connectionAnswer(signal, () => this.pacedRequestUrl({
            url: this.adapter.getEndpoint(),
            method: 'POST',
            headers: this.adapter.getHeaders(),
            body: JSON.stringify(this.buildTagRequestBody('Connection test')),
            throw: false,
        }, this.getRequestTimeoutMs(), signal));
        this.tell('text', answer.error ? answer.error.failure : null);
        return answer;
    }

    /**
     * Analyzes content and returns tag suggestions
     * @param content - Content to analyze
     * @param existingTags - Array of existing tags to consider
     * @param mode - Tagging mode
     * @param maxTags - Maximum number of tags to return
     * @param language - Language for generated tags
     * @returns Promise resolving to tag analysis result
     */
    async analyzeTags(content: string, existingTags: string[], mode: TaggingMode, maxTags: number, language?: LanguageCode): Promise<LLMResponse> {
        // Use the base class implementation
        return super.analyzeTags(content, existingTags, mode, maxTags, language);
    }

    /**
     * Sends a request to the LLM service and returns the response
     * @param prompt - The prompt to send
     * @param options - Optional cacheable `stablePrefix` and log label
     * @returns Promise resolving to the response
     */
    protected async sendRequest(prompt: string, options?: GenerateTagsOptions): Promise<string> {
        const response = await this.makeRequestWithRetry(prompt, this.getRequestTimeoutMs(), options);

        if (response.status < 200 || response.status >= 300) {
            const responseText = response.text;
            if (isDeclinedHttp(response.status, responseText)) throw new DeclinedError();
            try {
                const errorJson = JSON.parse(responseText);
                throw new Error(errorJson.error?.message || errorJson.message || `API error: ${response.status}`);
            } catch {
                throw new Error(`API error: ${response.status}`);
            }
        }

        const responseText = response.text;
        try {
            const data = JSON.parse(responseText);
            this.logResponseUsage(options?.label ?? 'tagging', data);
            if (isDeclinedResponse(data)) throw new DeclinedError();
            // Try to get the completion content based on adapter or standard format
            const content = this.adapter.parseResponseContent(data);
            if (!content) {
                throw new Error('No content found in response');
            }
            this.tell('text', null);
            return content;
        } catch (error) {
            if (error instanceof Error) {
                throw error;
            }
            throw new Error(`Failed to parse response: ${responseText.substring(0, 100)}...`);
        }
    }

    /**
     * Gets the maximum content length for this service
     * @returns Maximum content length
     */
    protected getMaxContentLength(): number {
        return this.MAX_CONTENT_LENGTH;
    }

    /**
     * Summarize text content
     * Uses a neutral system prompt instead of the tagging-focused one
     * @param prompt - The prompt containing the content and instructions
     * @returns Promise resolving to summarization result
     */
    async summarizeText(prompt: string, options?: SummarizeOptions): Promise<SummarizeResult> {
        this.noteCall(options?.label ?? 'chat');
        try {
            const { content, fidelity, truncated } = await this.sendSummarizeRequest(prompt, options);
            if (!options?.modelOverride) this.tell('text', null);
            return { success: true, content, fidelity, ...(truncated ? { truncated } : {}) };
        } catch (error) {
            const failure = failureIn(error);
            if (!options?.modelOverride) this.tell('text', failure);
            return { success: false, error: aiErrorText(error, failure), ...(failure ? { failure } : {}), ...(error instanceof TruncatedOutputError ? { truncated: true } : {}), ...(error instanceof DeclinedError ? { declined: true } : {}) };
        }
    }

    /**
     * Sends a summarization request without the tagging-focused system prompt
     * @param prompt - The prompt to send (should contain all necessary instructions)
     * @returns Promise resolving to the response content
     */
    /** Parse the raw text from a successful summarize response, throwing on empty/malformed content. */
    private parseSummarizeResponseText(responseText: string, label: string): { content: string; reportedModel?: string; truncated?: boolean } {
        const data = JSON.parse(responseText);
        this.logResponseUsage(label, data);
        logger.debug('LLM', 'Summarize response keys:', data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data) : typeof data);
        logger.debug('LLM', 'Summarize response preview:', responseText.substring(0, 300));
        if (isDeclinedResponse(data)) throw new DeclinedError();
        const content = this.adapter.parseResponseContent(data);
        logger.debug('LLM', 'Parsed content length:', content?.length ?? 0);
        logger.debug('LLM', 'Parsed content preview:', content?.substring(0, 300));
        if (content) {
            // llm-option-fidelity D1: the id the response carries, kept apart from the id requested.
            const reported = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>).model : undefined;
            return {
                content,
                ...(typeof reported === 'string' && reported.trim() ? { reportedModel: reported } : {}),
                ...(isTruncatedResponse(data) ? { truncated: true } : {}),
            };
        }
        // No content — classify why and throw a useful error. (Phase 1B F9)
        const stopReason = data.stop_reason ?? data.choices?.[0]?.finish_reason;
        if (stopReason) logger.debug('LLM', 'Stop reason:', stopReason);
        throw this.buildEmptyContentError(data, stopReason);
    }

    /** Build a descriptive error when the adapter parsed no visible text from
     *  the response. Separates OpenAI 'length' and Claude 'max_tokens' paths
     *  and distinguishes "thinking consumed all tokens" from generic truncation. */
    private buildEmptyContentError(data: Record<string, unknown>, stopReason: string | undefined): Error {
        const choices0Str = JSON.stringify((data.choices as unknown[] | undefined)?.[0])?.substring(0, 300);
        const responseKeys = typeof data === 'object' && !Array.isArray(data) ? Object.keys(data) : typeof data;
        const blocks = Array.isArray(data.content) ? data.content as Array<{ type?: string }> : [];
        const blockTypes = blocks.map((b) => b?.type).filter((t): t is string => !!t);
        if (isTruncatedResponse(data)) {
            const thinkingOnly = blockTypes.length > 0 && blockTypes.every((t) => t === 'thinking');
            logger.warn('LLM', 'Model output truncated at max_tokens with no visible text.', {
                stopReason, blockTypes, thinkingOnly, choices0: choices0Str,
            });
            return new TruncatedOutputError(thinkingOnly
                ? 'Model exhausted token budget on reasoning before producing output. Try a non-reasoning model for this task, or shorten the input.'
                : 'Model output truncated — the response exceeded the token limit. Try a shorter input.');
        }
        logger.warn('LLM', 'No content in summarize response.', {
            stopReason, responseKeys, choices0: choices0Str,
            contentBlockTypes: blockTypes.length > 0 ? blockTypes : undefined,
        });
        return new Error('No content found in response');
    }

    /**
     * The one request builder for summarize calls (llm-option-fidelity D5). The non-stream
     * path posts it as is; the stream path adds `stream: true`. An adapter-owned
     * `formatSummarizeRequest` (Bedrock) takes precedence over the three provider branches.
     */
    private buildSummarizeBody(prompt: string, options?: SummarizeOptions): { url: string; headers: Record<string, string>; body: Record<string, unknown> } {
        const body = this.adapter.formatSummarizeRequest
            ? this.adapter.formatSummarizeRequest(prompt, options)
            : this.buildSummarizeRequestBody(prompt, options);
        return { url: this.adapter.getEndpoint(), headers: this.adapter.getHeaders(), body };
    }

    private async sendSummarizeRequest(prompt: string, options?: SummarizeOptions): Promise<{ content: string; fidelity: Fidelity; truncated?: boolean }> {
        const validationError = this.validateCloudConfig();
        if (validationError) throw new Error(validationError);

        const { url: endpoint, headers: requestHeaders, body: requestBody } = this.buildSummarizeBody(prompt, options);
        const timeoutMs = options?.timeoutMs ?? this.getSummarizeTimeoutMs();

        logger.debug('LLM', 'Summarize request:', {
            adapterType: this.adapterType,
            endpoint,
            model: requestBody.model,
            promptLength: prompt.length,
            ...(options?.maxTokens ? { maxTokens: options.maxTokens } : {}),
            ...(options?.disableThinking ? { thinking: 'disabled' } : {})
        });

        // postWithRetry handles 429 backoff so batch operations (e.g. newsletter triage)
        // don't silently fall back to truncated content when a rate limit is hit.
        // D6: thread the abort signal + retry-status callback so Cancel interrupts
        // a backoff and the UI surfaces "retrying in Ns".
        // presentation-depth-controls D2 (Gemini-R2 G1): the body's resolved model
        // (which now honors a per-call modelOverride on the Claude path) is also the
        // Azure pacer-key identity — so an override-driven Sonnet→Opus call paces
        // under the Opus deployment's RPM bucket, not the static service model's.
        const pacerModel = typeof requestBody.model === 'string' ? requestBody.model : undefined;
        const response = await this.postWithRetry(
            endpoint,
            requestHeaders,
            JSON.stringify(requestBody),
            timeoutMs,
            options?.signal,
            options?.onRetryStatus,
            pacerModel,
        );

        if (response.status < 200 || response.status >= 300) {
            logger.debug('LLM', 'Summarize API error:', { status: response.status, response: response.text.substring(0, 500) });
            let errorMessage = `API error: ${response.status}`;
            try {
                const errorJson = JSON.parse(response.text);
                errorMessage = errorJson.error?.message || errorJson.message || errorMessage;
            } catch {
                errorMessage = `${errorMessage} - ${response.text.substring(0, 200)}`;
            }
            if (isDeclinedHttp(response.status, response.text)) throw new DeclinedError();
            throw new AiRequestError(this.explainModelError(errorMessage, response.status, response.text, requestBody), aiFailureOf(response.status, response.text));
        }

        const responseText = response.text;
        try {
            const parsed = this.parseSummarizeResponseText(responseText, options?.label ?? 'chat');
            return {
                content: parsed.content,
                fidelity: this.buildFidelity(options, requestBody, parsed.reportedModel),
                truncated: parsed.truncated,
            };
        } catch (error) {
            if (error instanceof Error) throw error;
            throw new Error(`Failed to parse response: ${responseText.substring(0, 100)}...`);
        }
    }

    /**
     * Report what a summarize call actually did with its per-call options
     * (llm-option-fidelity D1). Derived from the options, the capability table
     * and the body that was sent, so it states what reached the wire, never what
     * the caller hoped for. `requestedModel` and `reportedModel` stay separate.
     */
    private buildFidelity(options: SummarizeOptions | undefined, body: Record<string, unknown>, reportedModel?: string): Fidelity {
        const caps = getOptionCapabilities(this.adapterType);
        const serviceModel = (this.adapter['config']?.modelName && this.adapter['config'].modelName.trim())
            || PROVIDER_DEFAULT_MODEL[this.adapterType] || '';
        const requestedModel = typeof body.model === 'string' && body.model ? body.model : serviceModel;
        const dropped: Array<{ option: OptionName; reason: DropReason }> = [];
        const adjusted: Array<{ option: OptionName; requested: unknown; effective: unknown; reason: AdjustReason }> = [];

        let routing: Fidelity['routing'] = caps.modelOverride === 'deployment' ? 'deployment' : 'service-config';
        const requestedOverride = options?.modelOverride?.trim();
        if (requestedOverride) {
            if (caps.modelOverride === 'per-call') {
                const resolved = resolveModelOverride(this.adapterType, requestedOverride, computeAvailableModelIds(this.adapterType));
                if (!resolved) {
                    dropped.push({ option: 'modelOverride', reason: 'unresolved-sentinel' });
                } else {
                    routing = 'per-call';
                    if (resolved !== requestedOverride) {
                        adjusted.push({ option: 'modelOverride', requested: requestedOverride, effective: resolved, reason: 'sentinel-resolved' });
                    }
                }
            } else {
                dropped.push({
                    option: 'modelOverride',
                    reason: caps.modelOverride === 'deployment' ? 'deployment-routed' : 'unsupported-by-provider',
                });
            }
        }

        if (options?.enableThinking) {
            if (options.disableThinking) {
                adjusted.push({ option: 'enableThinking', requested: true, effective: false, reason: 'overruled-by-disable-thinking' });
            } else if (caps.thinking === 'none') {
                dropped.push({ option: 'enableThinking', reason: 'unsupported-by-provider' });
            } else if (!body.thinking) {
                dropped.push({ option: 'enableThinking', reason: 'no-model-capability' });
            }
        }

        if (options?.maxTokens) {
            const sent = body.max_tokens ?? body.max_completion_tokens;
            if (typeof sent === 'number' && sent !== options.maxTokens) {
                adjusted.push({
                    option: 'maxTokens', requested: options.maxTokens, effective: sent,
                    reason: sent < options.maxTokens ? 'clamped-to-model-limit' : 'raised-to-app-minimum',
                });
            }
        }

        return {
            requestedModel,
            ...(reportedModel ? { reportedModel } : {}),
            routing,
            provider: this.adapterType,
            dropped,
            adjusted,
        };
    }

    /**
     * Builds a request body for summarization without tagging system prompt
     * @param prompt - The user prompt
     * @returns Request body object
     */
    private buildSummarizeRequestBody(prompt: string, options?: SummarizeOptions): Record<string, unknown> {
        // Use a neutral, general-purpose system prompt
        const summarizeSystemPrompt = 'Complete the task in the user message and follow its output format exactly.';

        // Non-Claude providers don't have Anthropic-style ephemeral prompt
        // caching; concatenate `stablePrefix` onto the user prompt so callers
        // can pass the split prompt uniformly. Claude path handles
        // `stablePrefix` natively via `cache_control` blocks.
        const effectivePrompt = joinPromptParts(options?.stablePrefix, prompt);

        // Use the stored adapter type for reliable detection.
        // AZURE: azure-claude uses the native Anthropic wire format (it talks to
        // Azure's /anthropic/v1/messages passthrough), so it must build the
        // Anthropic-shaped body, not the OpenAI-compatible one.
        if (this.adapterType === 'claude' || this.adapterType === 'azure-claude') {
            return this.buildClaudeSummarizeBody(prompt, summarizeSystemPrompt, options);
        } else if (this.adapterType === 'gemini') {
            // Gemini's endpoint is the OpenAI-compat path
            // (/v1beta/openai/chat/completions), so send OpenAI-format body.
            // Previously built the native Gemini body (contents + systemInstruction
            // + generationConfig), which the OpenAI-compat endpoint rejects with
            // HTTP 400. Caught by persona round 10 multi-provider quality matrix
            // (tag worked because it routes through adapter.formatRequest which
            // is already OpenAI-format; summarize has its own path).
            // llm-option-fidelity D4: honour a per-call modelOverride (resolved like the
            // OpenAI and Claude branches) and clamp the cap to the resolved model's limit.
            const overrideModel = resolveModelOverride('gemini', options?.modelOverride, computeAvailableModelIds('gemini'));
            const modelName = overrideModel
                || this.adapter['config']?.modelName?.trim()
                || PROVIDER_DEFAULT_MODEL.gemini;
            return {
                model: modelName,
                messages: [
                    { role: 'system', content: summarizeSystemPrompt },
                    { role: 'user', content: effectivePrompt }
                ],
                max_tokens: Math.min(options?.maxTokens || 8192, getModelOutputLimit('gemini', modelName))
            };
        } else {
            // OpenAI-compatible format (default for openai, groq, deepseek, openrouter, etc.)
            // modelOverride allows per-call model switching (e.g., presentation pipeline
            // routes generation to Opus and audits to Sonnet non-reasoning). Routed through
            // the shared resolveModelOverride (presentation-depth-controls D2) so a `latest-*`
            // override resolves to a concrete id and an unresolvable sentinel is dropped
            // (never sent literally) — same resolver the Claude path uses.
            // AZURE: azure-openai's deployment-routed URL bakes the deployment into the
            // path and ignores body.model, so drop modelOverride for it (plan AD-4).
            const blockOverride = this.adapterType === 'azure-openai';
            const overrideModel = blockOverride
                ? ''
                : resolveModelOverride(this.adapterType, options?.modelOverride, computeAvailableModelIds(this.adapterType));
            const modelName = overrideModel
                || (this.adapter['config']?.modelName && this.adapter['config'].modelName.trim())
                || PROVIDER_DEFAULT_MODEL[this.adapterType]
                || PROVIDER_DEFAULT_MODEL.openai;

            // Detect OpenAI-family model capabilities by model name, not adapter type.
            // This ensures correct behavior when reasoning models are used via OpenRouter,
            // Groq, DeepSeek, or other OpenAI-compatible providers.
            const usesReasoningParams = openaiUsesReasoningParams(modelName);

            // Reasoning models (GPT-5 and later, the o-series, and any model ending in
            // '-reasoning') do not accept `temperature`. They also use
            // max_completion_tokens for BOTH internal reasoning tokens AND visible output.
            const isReasoningModel = usesReasoningParams || modelName.endsWith('-reasoning');

            const defaultTokens = isReasoningModel ? 16384 : 8192;
            // Reasoning models (GPT-5+/o-series) use max_completion_tokens for reasoning +
            // output and legitimately exceed the output ceiling — leave them unclamped.
            // NON-reasoning models (gpt-4o = 16384) MUST be clamped to the model output
            // limit, else a large-storyboard request (e.g. 52k) hard-400s (Gemini G1).
            const tokenBudget = isReasoningModel
                ? (options?.maxTokens || defaultTokens)
                : Math.min(options?.maxTokens || defaultTokens, getModelOutputLimit(this.adapterType, modelName));

            const baseRequest: Record<string, unknown> = {
                model: modelName,
                messages: [
                    { role: 'system', content: summarizeSystemPrompt },
                    { role: 'user', content: effectivePrompt }
                ],
            };

            // Reasoning models and Claude (via OpenRouter, Requesty, …) reject temperature — omit it.
            if (!isReasoningModel && !isClaudeModelId(modelName)) {
                baseRequest.temperature = 0.3;
            }

            if (openaiUsesMaxCompletionTokens(modelName)) {
                baseRequest.max_completion_tokens = tokenBudget;
            } else {
                baseRequest.max_tokens = tokenBudget;
            }

            return baseRequest;
        }
    }

    /**
     * Build Claude-specific request body, respecting per-call SummarizeOptions.
     * - disableThinking: skip adaptive thinking entirely (for structured extraction)
     * - maxTokens: override the default token budget
     * - When thinking is active and no explicit maxTokens, uses 64K default
     * - stablePrefix: when the model's documented cache minimum is known and the
     *   prefix clears it, emitted as a second `system` content block with
     *   `cache_control: {type: 'ephemeral'}` so repeated calls sharing the
     *   prefix read at 0.1x. Otherwise (below the minimum, or an undocumented
     *   model) it falls back to plain concatenation with no cache_control —
     *   see `buildClaudeCachedPrompt`.
     */
    private buildClaudeSummarizeBody(prompt: string, systemPrompt: string, options?: SummarizeOptions): Record<string, unknown> {
        const serviceModel = (this.adapter['config']?.modelName && this.adapter['config'].modelName.trim()) || PROVIDER_DEFAULT_MODEL[this.adapterType];
        // presentation-depth-controls D2: honor a per-call modelOverride on the Claude
        // path (previously a silent no-op — the core bug). `azure-claude` is model-in-body
        // (NOT deployment-routed) so it honors the override too; only `azure-openai` blocks
        // it (handled in the OpenAI branch). Unresolvable sentinel → '' → service model.
        const { bodyModel: modelName, capabilityModel } = resolveRequestModels(
            { modelName: serviceModel, capabilityModel: this.adapter['config']?.capabilityModel },
            resolveModelOverride(this.adapterType, options?.modelOverride, computeAvailableModelIds(this.adapterType)),
        );
        const thinkingMode = this.adapter['config']?.thinkingMode;

        // presentation-depth-controls D1: thinking is on when the service default is
        // adaptive OR the caller forces it via enableThinking — gated by model capability
        // (checked against the RESOLVED model, so an Opus override re-enables thinking and
        // a Haiku override disables it). disableThinking WINS over both.
        const wantThinking = thinkingMode === 'adaptive' || !!options?.enableThinking;
        const useThinking = wantThinking
            && claudeSupportsAdaptiveThinking(capabilityModel)
            && !options?.disableThinking;

        let maxTokens: number;
        if (options?.maxTokens) {
            // Caller specified an explicit budget — respect it.
            // The caller is responsible for budgeting thinking + output headroom.
            maxTokens = options.maxTokens;
        } else {
            // Default: 64K with thinking (gives ample room for reasoning), 8192 without
            maxTokens = useThinking ? 64000 : 8192;
        }
        // Clamp to the CONCRETE model's max output so a generous caller request (e.g. a
        // large storyboard scaling maxTokens by slide count) can't exceed the model limit
        // and 400 — model-aware so an older/smaller model below the provider flagship is
        // honoured (Claude 4.x are all 64k, but the helper keeps this correct generally).
        const modelMaxOut = getModelOutputLimit(this.adapterType, capabilityModel);
        if (maxTokens > modelMaxOut) maxTokens = modelMaxOut;

        const { systemField, userContent } = buildClaudeCachedPrompt(
            systemPrompt,
            prompt,
            capabilityModel,
            options?.stablePrefix,
        );

        const body: Record<string, unknown> = {
            model: modelName,
            max_tokens: maxTokens,
            system: systemField,
            messages: [{ role: 'user', content: userContent }]
        };

        if (useThinking) {
            body.thinking = { type: 'adaptive' };
        } else {
            // 5.x models think when `thinking` is omitted (a `disableThinking` caller
            // gets low effort, the nearest honest equivalent). No-op for 4.x / Haiku 4.5.
            Object.assign(body, claudeAlwaysThinkingParams(capabilityModel, maxTokens));
        }

        return body;
    }

    /**
     * Send multimodal content (text, images, documents) to the LLM
     * Unified method that replaces analyzeImage, summarizePdf, and analyzeMultipleContent
     * @param parts - Array of content parts (text, image, or document)
     * @param options - Optional configuration including maxTokens and a request timeout
     * @returns Promise resolving to LLM response. `truncated` marks a reply that ran out of room.
     */
    async sendMultimodal(
        parts: ContentPart[],
        options?: MultimodalOptions
    ): Promise<MultimodalResult> {
        // Read only for a test: why no answer came, as far as the request got.
        let failure: AiFailure = 'no-answer';
        const kind = (): Pick<MultimodalResult, 'failure'> => (options?.test ? { failure } : {});
        const tell = (job: AiJobId, told: AiFailure | null): void => { if (!options?.test) this.tell(job, told); };
        try {
            const validationError = this.validateCloudConfig();
            if (validationError) {
                throw new Error(validationError);
            }

            // Validate capability BEFORE processing — strict failure, no silent fallback
            const capability = this.adapter.getMultimodalCapability();
            const hasImage = parts.some(p => p.type === 'image');
            const hasDocument = parts.some(p => p.type === 'document');
            const job = hasDocument ? 'pdf' : hasImage ? 'pictures' : 'text';

            if (hasImage && capability === 'text-only') {
                return {
                    success: false,
                    error: 'Provider does not support image content. Switch to Claude, Gemini, or OpenAI.'
                };
            }
            if (hasDocument && (capability === 'text-only' || capability === 'image')) {
                return {
                    success: false,
                    error: 'Provider does not support document content. Switch to Claude or Gemini.'
                };
            }

            // Use adapter's formatMultimodalRequest method. A caller asks for the room its job needs; a model
            // with a lower ceiling refuses the request unless the ask is clamped to it.
            const requestBody = this.adapter.formatMultimodalRequest(parts, options?.maxTokens
                ? { ...options, maxTokens: Math.min(options.maxTokens, getModelOutputLimit(this.adapterType, this.modelName)) }
                : options);
            const opts = {
                url: this.adapter.getEndpoint(),
                method: 'POST' as const,
                headers: this.adapter.getHeaders(),
                body: JSON.stringify(requestBody),
                throw: false,
            };
            const timeoutMs = options?.timeoutMs ?? this.getSummarizeTimeoutMs(); // configurable summarize timeout for multimodal

            // Non-Azure: the existing single call (byte-identical). Azure: paced +
            // retried + conservative >TPM fail-fast (PDF is the high-TPM workload).
            failure = 'no-connection';
            const response = this.isAzureAdapter()
                ? await this.sendMultimodalAzure(opts, timeoutMs, options?.maxTokens, options?.test ? 1 : this.MAX_RETRIES, options?.signal)
                : await this.requestWithTimeout(options?.signal ? abortableRequestUrl(opts, { signal: options.signal }) : requestUrl(opts), timeoutMs);

            if (response.status < 200 || response.status >= 300) {
                const responseText = response.text;
                if (isDeclinedHttp(response.status, responseText)) throw new DeclinedError();
                failure = aiFailureOf(response.status, responseText);
                tell(job, failure);
                logger.error('LLM', `Multimodal API error ${response.status}:`, responseText?.substring(0, 500));
                logger.error('LLM', 'Request URL:', this.adapter.getEndpoint());
                const explain = (m: string): Error =>
                    new Error(this.explainModelError(m, response.status, responseText, requestBody));
                try {
                    const errorJson = JSON.parse(responseText);
                    const msg = errorJson.error?.message || errorJson.message || `API error: ${response.status}`;
                    throw explain(msg);
                } catch (parseError) {
                    if (parseError instanceof Error && parseError.message !== `API error: ${response.status}` && !parseError.message.startsWith('Unexpected')) {
                        throw parseError; // Re-throw the meaningful error from above
                    }
                    throw explain(`API error: ${response.status} - ${responseText?.substring(0, 200)}`);
                }
            }

            failure = 'not-there';
            const data = JSON.parse(response.text);
            failure = 'no-answer';
            this.logResponseUsage('multimodal', data);
            if (isDeclinedResponse(data)) throw new DeclinedError();
            const content = this.adapter.parseResponseContent(data);
            const sent: unknown = requestBody.max_tokens ?? requestBody.max_completion_tokens;
            const cutOff = isTruncatedResponse(data)
                ? { truncated: true, ...(typeof sent === 'number' ? { outputBudget: sent } : {}) }
                : {};

            if (!content) {
                return { success: false, error: 'No content found in response', ...cutOff, ...kind() };
            }

            tell(job, null);
            return { success: true, content, ...cutOff };

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            if (error instanceof AzureRateLimitError) failure = 'busy';
            logger.debug('LLM', 'The multimodal call failed:', errorMessage);
            if (error instanceof DeclinedError) return { success: false, declined: true, error: aiErrorText(error) };
            const said = failureIn(error) ?? (failure === 'no-answer' ? undefined : failure);
            const timedOut = errorMessage === REQUEST_TIMEOUT_ERROR || errorMessage === 'Request timed out';
            const lasting = said !== undefined && LASTING_FAILURES.has(said);
            return { success: false, error: aiErrorText(error, said), ...(timedOut ? { timedOut } : {}), ...(lasting ? { lasting } : {}), ...kind() };
        }
    }

    /** Build the actionable >TPM error (multimodal uses an output-budget-only est). */
    private azureTpmError(limitTokens: number | undefined, est: number): AzureRateLimitError {
        const k = (n?: number): string => (n == null ? '?' : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
        return new AzureRateLimitError('tpm-exceeded', {
            limitTokens, estTokens: est,
            message: `This request (~${k(est)} tokens) exceeds your Azure deployment's per-minute token limit (~${k(limitTokens)}). Raise the TPM quota for this deployment, or split the input.`,
        });
    }

    /** Azure multimodal egress: paced per-attempt + Azure backoff + a multimodal
     *  >TPM fail-fast (output-budget-only est — a base64 PDF/image body is not
     *  char≈token). Throws `AzureRateLimitError` on a genuine >TPM (immediate or on
     *  an exhausted token-dim 429); otherwise returns the last response for the
     *  caller's normal status handling. */
    private async sendMultimodalAzure(
        opts: RequestUrlParam,
        timeoutMs: number,
        maxTokens?: number,
        tries = this.MAX_RETRIES,
        signal?: AbortSignal,
    ): Promise<import('obsidian').RequestUrlResponse> {
        let last!: import('obsidian').RequestUrlResponse;
        for (let attempt = 0; attempt < tries; attempt++) {
            last = await this.pacedRequestUrl(opts, timeoutMs, signal);
            if (last.status >= 200 && last.status < 300) return last;

            const info = parseAzureRateLimitHeaders(last.headers);
            const errBody = last.json?.error?.message ?? last.text ?? '';
            if (last.status === 429) {
                const est = estimateMultimodalMinTokens(maxTokens);
                if (classifyTpm(errBody, info, est)) throw this.azureTpmError(info.limitTokens, est); // immediate >TPM
                if (attempt < tries - 1) {
                    await abortableSleep(computeAzureBackoffMs(info, attempt), signal);
                    continue;
                }
                // Exhausted on a token-dimension 429 (the conservative est couldn't
                // pre-empt) → still surface the actionable >TPM error (audit M4).
                if (info.limitTokens != null && /token/i.test(errBody)) throw this.azureTpmError(info.limitTokens, est);
            } else if (this.RETRIABLE_STATUSES.has(last.status) && attempt < tries - 1) {
                await abortableSleep(computeAzureBackoffMs(info, attempt), signal);
                continue;
            }
            return last; // non-retriable, or exhausted non-token-429 → caller formats it
        }
        return last;
    }

    /**
     * Get the multimodal capability of the current adapter
     * Allows callers to check capability before attempting multimodal operations
     * @returns The capability level: 'text-only' | 'image' | 'document' | 'image+document'
     */
    getMultimodalCapability(): import('./adapters/types').MultimodalCapability {
        return this.adapter.getMultimodalCapability();
    }

    /** `HTTP <status>`, plus the next step for a missing model. Tells what was heard, because a refused key can be a 400 that only its text explains. Always releases the body. */
    private async streamHttpError(response: Response, body: Record<string, unknown>, tell: boolean): Promise<string> {
        const message = `HTTP ${response.status}`;
        // 403 and 429 say in their text whether access or credit is missing.
        if (![400, 403, 404, 429].includes(response.status)) {
            void response.body?.cancel().catch(() => undefined);
            if (tell) this.tell('text', aiFailureOf(response.status));
            return message;
        }
        const text = await response.text().catch(() => '');
        if (isDeclinedHttp(response.status, text)) return aiErrorText(new DeclinedError());
        if (tell) this.tell('text', aiFailureOf(response.status, text));
        return this.explainModelError(message, response.status, text, body);
    }

    /**
     * Stream LLM response via SSE using native fetch().
     * Obsidian's requestUrl doesn't support streaming — native fetch is required.
     *
     * llm-option-fidelity D5: the request is the SAME body the non-stream path builds
     * (`buildSummarizeBody`) plus `stream: true`, so `maxTokens`, thinking, `modelOverride`
     * and `stablePrefix` reach the wire (previously dropped; Claude was capped at 4096).
     * `options.timeoutMs` is an attempt-level time-to-first-byte deadline only.
     */
    async summarizeTextStream(
        prompt: string,
        onChunk: (chunk: string) => void,
        signal?: AbortSignal,
        options?: SummarizeOptions
    ): Promise<StreamSummarizeResult> {
        this.noteCall(options?.label ?? 'chat');
        // Check adapter streaming support
        if (!this.adapter.supportsStreaming?.()) {
            throw new Error('Streaming not supported by this adapter');
        }

        const { url, headers, body } = this.buildSummarizeBody(prompt, options);
        const streamBody = { ...body, stream: true };
        const lifecycle = new StreamLifecycle(signal ?? options?.signal, options?.timeoutMs);
        const fidelity = (reportedModel?: string): Fidelity => this.buildFidelity(options, body, reportedModel);

        try {
            // SSE streaming requires native fetch(); requestUrl doesn't support ReadableStream
            const doFetch = (): Promise<Response> => window.fetch(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(streamBody),
                signal: lifecycle.signal,
            });

            let response: Response;
            try {
                if (!this.isAzureAdapter()) {
                    response = await doFetch(); // non-Azure: no pacing
                } else {
                    // Admission-ONLY lease (azure-throttle-coverage): the lease covers only
                    // the initial fetch + status read so the RPM start is counted, then it
                    // releases — the multi-minute stream body is consumed UN-leased (never
                    // ties up a concurrency slot). Initial-429 retries OUTSIDE the lease.
                    const key = this.azurePacerKey(typeof body.model === 'string' ? body.model : undefined);
                    const toObj = (h: Headers): Record<string, string> => {
                        const o: Record<string, string> = {};
                        h.forEach((v, k) => { o[k] = v; });
                        return o;
                    };
                    for (let attempt = 0; ; attempt++) {
                        if (lifecycle.signal.aborted) throw new DOMException('Aborted', 'AbortError');
                        response = await withAzureLease(key, lifecycle.signal, doFetch);
                        const info = parseAzureRateLimitHeaders(toObj(response.headers));
                        logAzureRateLimitHeaders(info, 'azure-stream');
                        if (response.ok) break;
                        if (response.status === 429 && attempt < this.MAX_RETRIES - 1) {
                            await abortableSleep(computeAzureBackoffMs(info, attempt), lifecycle.signal);
                            continue;
                        }
                        break; // reported below, like any other refused stream
                    }
                }
            } catch (e) {
                throw lifecycle.classify(e);
            }

            if (!response.ok) {
                const said = await this.streamHttpError(response, body, !options?.modelOverride);
                // A missing model is already explained; only a bare status needs words.
                const declined = said === aiErrorText(new DeclinedError());
                return { success: false, error: /^HTTP \d{3}$/.test(said) ? aiErrorText(said) : said, ...(declined ? { declined } : {}), fidelity: fidelity() };
            }

            const streamed = await consumeSseResponse({
                response,
                lifecycle,
                parseChunk: (line) => this.adapter.parseStreamingChunk!(line),
                onChunk,
                fidelity,
            });
            if (streamed.success && !options?.modelOverride) this.tell('text', null);
            return streamed;
        } finally {
            lifecycle.dispose();
        }
    }

}
