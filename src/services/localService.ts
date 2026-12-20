import { LLMResponse, LLMServiceConfig, ConnectionTestResult, ConnectionTestError, SummarizableLLMService, SummarizeOptions, SummarizeResult, StreamSummarizeResult, Fidelity, GenerateTagsOptions, LanguageCode } from './types';
import type { OptionName, DropReason, AdjustReason } from './llm/optionCapabilities';
import { StreamLifecycle } from './llm/streamLifecycle';
import { consumeSseResponse } from './llm/streamConsumer';
import { isClaudeModelId } from './adapters/modelCapabilities';
import { isTruncatedResponse } from './adapters/truncation';
import { abortableRequestUrl } from '../utils/abortableRequestUrl';
import { abortableSleep } from '../utils/abortableSleep';
import { joinPromptParts } from './prompts/promptParts';
import { SYSTEM_PROMPT } from '../utils/constants';
import { withModelGuidance } from './modelNames/modelNotFound';
import { BaseLLMService } from './baseService';
import { TaggingMode } from './prompts/types';
import { getProviderLimits } from './tokenLimits';
import { App } from 'obsidian';
import { extractAuthFromUrl } from './localModelFetcher';

export class LocalLLMService extends BaseLLMService implements SummarizableLLMService {
    private readonly MAX_CONTENT_LENGTH = 4000;
    private readonly MAX_RETRIES = 3;
    private readonly RETRY_DELAY = 1000; // 1 second
    
    constructor(config: LLMServiceConfig, app: App) {
        super(config, app);
        // Ensure endpoint ends with standard chat completions path
        this.endpoint = this.normalizeEndpoint(config.endpoint);
        this.validateLocalConfig(); // Validate on construction
    }

    // Store auth headers separately for use in requests
    private authHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
    
    private normalizeEndpoint(endpoint: string): string {
        endpoint = endpoint.trim();
        // Remove trailing slash if present
        endpoint = endpoint.replace(/\/$/, '');
        
        // Extract authentication if present in URL
        const { url, headers } = extractAuthFromUrl(endpoint);
        this.authHeaders = headers; // Store headers for later use
        endpoint = url; // Use clean URL without auth info
        
        // Handle common endpoint formats
        // Standard OpenAI-compatible format
        if (!endpoint.endsWith('/v1/chat/completions')) {
            // Check if we have a base URL only
            if (!endpoint.includes('/v1/')) {
                endpoint = `${endpoint}/v1/chat/completions`;
            }
        }
        
        return endpoint;
    }

    private validateLocalConfig(): string | null {
        const baseError = this.validateConfig();
        if (baseError) return baseError;

        try {
            new URL(this.endpoint);
            // We're not enforcing a specific endpoint format anymore
            // to support different API formats more flexibly
        } catch {
            return "Invalid endpoint URL format";
        }

        return null;
    }

    private async makeRequest(options: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<import('obsidian').RequestUrlResponse> {
        try {
            // Merge the stored authentication headers with the request headers
            const mergedHeaders = {
                ...this.authHeaders,
                ...(options.headers as Record<string, string> || {})
            };

            const response = await this.requestWithTimeout(
                abortableRequestUrl({
                    url: this.endpoint,
                    method: options.method as string || 'POST',
                    headers: mergedHeaders,
                    body: options.body as string,
                    throw: false
                }, { signal }),
                timeoutMs
            );
            return response;

        } catch (error) {
            // A caller abort is not a timeout: let it through untouched.
            if (signal?.aborted) throw error;
            if (error instanceof Error) {
                if (error.name === 'AbortError') {
                    throw new Error('Request timed out. Please check if your local LLM service is running and responsive.');
                }
            }
            throw error;
        }
    }

    /** The model a request body names (a per-call override), else the configured one. */
    private modelNameIn(body: RequestInit['body']): string {
        const named = typeof body === 'string' ? /"model":"([^"\\]+)"/.exec(body)?.[1] : undefined;
        return named ?? this.modelName;
    }

    private async makeRequestWithRetry(options: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<import('obsidian').RequestUrlResponse> {
        let lastError: Error | null = null;

        for (let i = 0; i < this.MAX_RETRIES; i++) {
            try {
                if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
                const response = await this.makeRequest(options, timeoutMs, signal);

                // For local service, we might want to retry on any error
                // as it could be starting up or processing another request
                // requestUrl returns {status, json, text, etc.} - status 200-299 is success
                if (response.status >= 200 && response.status < 300) {
                    return response;
                }

                // Read the error response
                const errorText = response.text;
                lastError = new Error(withModelGuidance(
                    `HTTP error ${response.status}: ${errorText || ''}`,
                    response.status, errorText || '', this.modelNameIn(options.body)));
            } catch (error) {
                // A caller abort ends the call: never retry it.
                if (signal?.aborted) throw error;
                lastError = error instanceof Error ? error : new Error('Unknown error');
            }

            await abortableSleep(this.RETRY_DELAY * (i + 1), signal);
        }

        throw lastError || new Error('Max retries exceeded');
    }

    async testConnection(): Promise<{ result: ConnectionTestResult; error?: ConnectionTestError }> {
        try {
            // Validate configuration first
            const validationError = this.validateLocalConfig();
            if (validationError) {
                return {
                    result: ConnectionTestResult.Failed,
                    error: {
                        type: "network",
                        message: validationError
                    }
                };
            }

            const response = await this.makeRequestWithRetry({
                method: 'POST',
                // Don't specify headers here as they will be merged with auth headers in makeRequest
                body: JSON.stringify({
                    model: this.modelName,
                    messages: [{
                        role: 'system',
                        content: 'Simple connection test'
                    }, {
                        role: 'user',
                        content: 'Hello'
                    }],
                    max_tokens: 5
                })
            }, 10000);

            const responseText = response.text;
            try {
                const data = JSON.parse(responseText);

                if (!data.choices || !Array.isArray(data.choices)) {
                    throw new Error('Invalid response format');
                }
            } catch {
                throw new Error('Failed to parse response from local service');
            }

            return { result: ConnectionTestResult.Success };
        } catch (error) {

            let testError: ConnectionTestError = {
                type: "unknown",
                message: "Unknown error"
            };

            if (error instanceof Error) {
                if (error.name === 'AbortError') {
                    testError = {
                        type: "timeout",
                        message: "Connection timeout, please check if the local LLM service is running"
                    };
                } else if (error.message.includes('Failed to fetch')) {
                    testError = {
                        type: "network",
                        message: "Network error, please check if the local service is accessible"
                    };
                } else if (error.message.includes('HTTP error')) {
                    testError = {
                        type: "network",
                        message: `Service error: ${error.message}`
                    };
                } else if (error.message.includes('Invalid response')) {
                    testError = {
                        type: "unknown",
                        message: "Invalid response format from local service"
                    };
                }
            }

            return {
                result: ConnectionTestResult.Failed,
                error: testError
            };
        }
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
     * @param options - A `stablePrefix` is joined ahead of the prompt (the local API has no prompt cache)
     * @returns Promise resolving to the response
     */
    protected async sendRequest(prompt: string, options?: GenerateTagsOptions): Promise<string> {
        const response = await this.makeRequestWithRetry({
            method: 'POST',
            // Don't specify headers here as they will be merged with auth headers in makeRequest
            body: JSON.stringify({
                model: this.modelName,
                messages: [
                    {
                        role: 'system',
                        content: SYSTEM_PROMPT
                    },
                    {
                        role: 'user',
                        content: joinPromptParts(options?.stablePrefix, prompt)
                    }
                ],
                ...this.samplingFields()
            })
        }, this.getRequestTimeoutMs(), options?.signal);

        if (response.status < 200 || response.status >= 300) {
            const errorText = response.text;
            throw new Error(`HTTP error ${response.status}: ${errorText || ''}`);
        }

        const data = JSON.parse(response.text);
        if (!data.choices || !Array.isArray(data.choices) || data.choices.length === 0) {
            throw new Error('Invalid response format from service');
        }

        return data.choices[0]?.message?.content || '';
    }

    /**
     * Gets the maximum content length for this service
     * @returns Maximum content length
     */
    protected getMaxContentLength(): number {
        return this.MAX_CONTENT_LENGTH;
    }

    /**
     * The one request body for summarize calls, shared by the non-stream and stream paths
     * (llm-option-fidelity D6). Honours a concrete `modelOverride` (Ollama and LM Studio accept
     * any model name in the body), `stablePrefix`, and a `maxTokens` clamped to the local ceiling.
     * An unresolved `latest-*` sentinel is never sent. Local has no thinking mode, so the flags
     * are reported as dropped, not sent.
     */
    private buildSummarizeBody(prompt: string, options?: SummarizeOptions): Record<string, unknown> {
        const override = options?.modelOverride?.trim();
        const model = override && !override.startsWith('latest-') ? override : this.modelName;
        return {
            model,
            messages: [
                {
                    role: 'system',
                    content: 'Complete the task in the user message and follow its output format exactly.'
                },
                {
                    role: 'user',
                    // `stablePrefix` is the instruction head callers split off for Claude's
                    // prompt cache; the local API has none, so it must be sent in full.
                    content: joinPromptParts(options?.stablePrefix, prompt)
                }
            ],
            ...(isClaudeModelId(model) ? {} : { temperature: 0.3 }),
            // Clamp to the local output ceiling so a large-storyboard request can't
            // exceed a small local model's context and 400 (Gemini G1). Local caps
            // the storyboard at ~3 slides anyway, which fits this budget.
            ...(options?.maxTokens ? { max_tokens: Math.min(options.maxTokens, getProviderLimits('local').maxOutputTokens) } : {})
        };
    }

    /** Report what a local call did with its per-call options (D1/D6), from the body that was sent. */
    private buildFidelity(options: SummarizeOptions | undefined, body: Record<string, unknown>, reportedModel?: string): Fidelity {
        const dropped: Array<{ option: OptionName; reason: DropReason }> = [];
        const adjusted: Array<{ option: OptionName; requested: unknown; effective: unknown; reason: AdjustReason }> = [];
        let routing: Fidelity['routing'] = 'service-config';

        const override = options?.modelOverride?.trim();
        if (override) {
            if (override.startsWith('latest-')) dropped.push({ option: 'modelOverride', reason: 'unresolved-sentinel' });
            else routing = 'per-call';
        }

        if (options?.enableThinking) {
            if (options.disableThinking) {
                adjusted.push({ option: 'enableThinking', requested: true, effective: false, reason: 'overruled-by-disable-thinking' });
            } else {
                dropped.push({ option: 'enableThinking', reason: 'no-model-capability' });
            }
        }

        if (options?.maxTokens && typeof body.max_tokens === 'number' && body.max_tokens !== options.maxTokens) {
            adjusted.push({ option: 'maxTokens', requested: options.maxTokens, effective: body.max_tokens, reason: 'clamped-to-model-limit' });
        }

        return {
            requestedModel: typeof body.model === 'string' ? body.model : this.modelName,
            ...(reportedModel ? { reportedModel } : {}),
            routing,
            provider: 'local',
            dropped,
            adjusted,
        };
    }

    /**
     * Summarize text content
     * @param prompt - The prompt containing the content and instructions
     * @returns Promise resolving to summarization result
     */
    async summarizeText(prompt: string, options?: SummarizeOptions): Promise<SummarizeResult> {
        try {
            const body = this.buildSummarizeBody(prompt, options);
            const response = await this.makeRequestWithRetry({
                method: 'POST',
                body: JSON.stringify(body)
            }, options?.timeoutMs ?? this.getSummarizeTimeoutMs(), options?.signal);

            if (response.status < 200 || response.status >= 300) {
                const errorText = response.text;
                throw new Error(`HTTP error ${response.status}: ${errorText || ''}`);
            }

            const data = JSON.parse(response.text);
            if (!data.choices || !Array.isArray(data.choices) || data.choices.length === 0) {
                throw new Error('Invalid response format from service');
            }

            const content = data.choices[0]?.message?.content || '';
            const reported = typeof data.model === 'string' && data.model.trim() ? data.model : undefined;
            return {
                success: true, content, fidelity: this.buildFidelity(options, body, reported),
                ...(isTruncatedResponse(data) ? { truncated: true } : {}),
            };
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            return { success: false, error: errorMessage };
        }
    }

    /** Parse an OpenAI-compatible SSE line into a content delta. */
    private parseSSELine(line: string): string | null {
        if (!line.startsWith('data: ')) return null;
        const data = line.slice(6).trim();
        if (data === '[DONE]') return null;
        try { return JSON.parse(data)?.choices?.[0]?.delta?.content ?? null; }
        catch { return null; }
    }

    /**
     * Stream LLM response via OpenAI-compatible SSE.
     * Ollama and LM Studio both support this format. Honours the same options as
     * `summarizeText`; `options.timeoutMs` is a time-to-first-byte deadline only (D5).
     */
    async summarizeTextStream(
        prompt: string,
        onChunk: (chunk: string) => void,
        signal?: AbortSignal,
        options?: SummarizeOptions
    ): Promise<StreamSummarizeResult> {
        const baseEndpoint = this.endpoint.replace(/\/v1\/chat\/completions\/?$/, '');
        const url = `${baseEndpoint}/v1/chat/completions`;

        const requestBody = this.buildSummarizeBody(prompt, options);
        const body = { ...requestBody, stream: true };
        const lifecycle = new StreamLifecycle(signal ?? options?.signal, options?.timeoutMs);

        try {
            let response: Response;
            try {
                // SSE streaming requires native fetch(); requestUrl doesn't support ReadableStream
                response = await window.fetch(url, {
                    method: 'POST',
                    headers: { ...this.authHeaders, 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                    signal: lifecycle.signal,
                });
            } catch (e) {
                throw lifecycle.classify(e);
            }

            if (!response.ok) {
                void response.body?.cancel().catch(() => undefined);
                throw new Error(`HTTP ${response.status}`);
            }

            return await consumeSseResponse({
                response,
                lifecycle,
                parseChunk: (line) => this.parseSSELine(line),
                onChunk,
                fidelity: (reportedModel) => this.buildFidelity(options, requestBody, reportedModel),
            });
        } finally {
            lifecycle.dispose();
        }
    }
}
