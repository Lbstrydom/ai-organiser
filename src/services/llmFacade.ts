import { MultimodalLLMService, SummarizableLLMService, SummarizeOptions, Fidelity } from './types';
import type { AiFailure } from './aiFailure';
import { ContentPart } from './adapters/types';
import { logger } from '../utils/logger';
import { aiErrorText, failureIn } from './aiFailure';

export type LLMCallResult = { success: boolean; content?: string; error?: string; failure?: AiFailure; fidelity?: Fidelity; partial?: boolean; truncated?: boolean };

export type ServiceTypeInfo = {
    mode: 'cloud' | 'local';
    provider: string;
};

export type LLMFacadeContext = {
    llmService: SummarizableLLMService;
    settings: {
        serviceType: 'cloud' | 'local';
        cloudServiceType: string;
    };
};

/**
 * Type guard to check if service implements MultimodalLLMService interface
 */
export function isMultimodalService(service: SummarizableLLMService): service is MultimodalLLMService {
    return 'sendMultimodal' in service && typeof (service as MultimodalLLMService).sendMultimodal === 'function'
        && 'getMultimodalCapability' in service && typeof (service as MultimodalLLMService).getMultimodalCapability === 'function';
}

export function getServiceType(context: LLMFacadeContext): ServiceTypeInfo {
    if (context.settings.serviceType === 'cloud') {
        return {
            mode: 'cloud',
            provider: context.settings.cloudServiceType
        };
    }

    return {
        mode: 'local',
        provider: 'local'
    };
}

/**
 * Create an LLMFacadeContext from a plugin instance.
 * DRY helper replacing 14+ repeated `{ llmService: plugin.llmService, settings: plugin.settings }` constructions.
 */
export function pluginContext(plugin: { llmService: SummarizableLLMService; settings: { serviceType: 'cloud' | 'local'; cloudServiceType: string } }): LLMFacadeContext {
    return { llmService: plugin.llmService, settings: plugin.settings };
}

export async function summarizeText(
    context: LLMFacadeContext,
    prompt: string,
    options?: SummarizeOptions
): Promise<LLMCallResult> {
    try {
        return await context.llmService.summarizeText(prompt, options);
    } catch (error) {
        logger.error('LLM', 'The call failed', error);
        return { success: false, error: aiErrorText(error), failure: failureIn(error) ?? 'no-answer' };
    }
}

/** Stream LLM response incrementally. Falls back to non-stream if provider
 *  doesn't support streaming or if streaming fails. */
export async function summarizeTextStream(
    context: LLMFacadeContext,
    prompt: string,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
    options?: SummarizeOptions
): Promise<LLMCallResult> {
    const service = context.llmService;
    // The positional signal wins; `options.signal` is honoured when there is none, so neither form is lost.
    signal = signal ?? options?.signal;

    // Track whether any chunk has reached the caller. Once true, a fallback
    // to non-stream would duplicate content (audit R1 H5/H16), so we must
    // fail-fast with a partial-stream error instead of replaying the whole
    // response.
    let emitted = false;
    const wrappedOnChunk = (chunk: string): void => {
        if (chunk.length > 0) emitted = true;
        onChunk(chunk);
    };

    // Check if streaming is supported at runtime
    if ('summarizeTextStream' in service && typeof service.summarizeTextStream === 'function') {
        try {
            const streamed = await service.summarizeTextStream(prompt, wrappedOnChunk, signal, options);
            // An empty stream (no chunk, no error) is a pre-first-chunk failure: eligible for the
            // same non-stream fallback as a throw before the first chunk (llm-option-fidelity D5).
            if (!streamed.success && streamed.code === 'STREAM_EMPTY' && !emitted && !signal?.aborted) {
                logger.warn('LLM', 'Stream returned no content, falling back to non-stream');
            } else {
                return streamed;
            }
        } catch (e) {
            // If aborted, propagate — do NOT fall back to a non-stream request
            if (signal?.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
                return { success: false, error: 'Aborted', ...(emitted ? { partial: true } : {}) };
            }
            if (emitted) {
                // Mid-stream failure: caller has already rendered partial
                // chunks. Surfacing a fallback would duplicate that output,
                // so return a partial-stream failure the caller can handle.
                const errorMessage = e instanceof Error ? e.message : 'Unknown error';
                logger.warn('LLM', 'Streaming failed mid-stream; no fallback to avoid duplication', e);
                logger.debug('LLM', 'Partial stream failure:', errorMessage);
                const said = aiErrorText(e);
                return { success: false, error: said === errorMessage ? `Partial stream failure: ${errorMessage}` : said, partial: true };
            }
            // Streaming failed pre-first-chunk — safe to fall back to non-stream
            logger.warn('LLM', 'Streaming failed pre-first-chunk, falling back to non-stream:', e);
        }
    }

    // Fallback: non-stream call, deliver entire content as single chunk.
    // Gemini-gate G1 (2026-04-20): pass the abort signal down so Cancel
    // works on the fallback path — without this, a stream-failed service
    // becomes unabortable and the Cancel button spins silently.
    // Gemini-R5-G3: MERGE options so a rate-limited fallback keeps its
    // retry-status callback + label.
    const result = await summarizeText(context, prompt, { ...options, signal });
    if (result.success && result.content) {
        onChunk(result.content);
    }
    return result;
}

export async function sendMultimodal(
    context: LLMFacadeContext,
    parts: ContentPart[],
    options?: { maxTokens?: number }
): Promise<LLMCallResult> {
    const { mode, provider } = getServiceType(context);

    if (mode !== 'cloud') {
        return { success: false, error: 'Multimodal analysis is only available for cloud providers' };
    }

    if (!isMultimodalService(context.llmService)) {
        return { success: false, error: `Multimodal analysis is not supported for provider ${provider}` };
    }

    try {
        return await context.llmService.sendMultimodal(parts, options);
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        return { success: false, error: errorMessage };
    }
}
