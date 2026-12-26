import { LLMServiceConfig, LLMResponse, ConnectionTestResult, ConnectionTestError, GenerateTagsResponse, GenerateTagsOptions, LanguageCode } from './types';
import { aiErrorText } from './aiFailure';
import { buildTagPrompt } from './prompts/tagPrompts';
import { TaggingMode } from './prompts/types';
import { SYSTEM_PROMPT } from '../utils/constants';
import { isClaudeModelId } from './adapters/modelCapabilities';
import { App, Platform } from 'obsidian';
import { logger } from '../utils/logger';
import type { AiFailure } from './aiFailure';
import { heard, type AiUse } from './aiHeard';
import type { AiJobId } from './aiJobs';

/** The error text of a request that ran past its timeout. */
export const REQUEST_TIMEOUT_ERROR = 'Request timeout';

/**
 * Base class for LLM service implementations
 * Provides common functionality for tag analysis and request handling
 */
export abstract class BaseLLMService {
    protected endpoint: string;
    protected modelName: string;
    protected readonly TIMEOUT = 30000; // 30 seconds for quick requests
    protected readonly DEFAULT_SUMMARIZE_TIMEOUT = 300000; // 300 seconds default for summarization
    private _customSummarizeTimeoutMs: number | null = null; // User-configurable timeout
    private activeRequests = new Set<{ controller: AbortController; timeoutId?: number }>();
    protected readonly app: App;
    protected debugMode: boolean = false;
    /** What this service was made with. The settings can change while it works. */
    private readonly madeWith: Omit<AiUse, 'job'>;

    /**
     * Creates a new LLM service instance
     * @param config - Configuration for the LLM service
     * @param company - Who answers
     */
    constructor(config: LLMServiceConfig, app: App, company = 'own-server') {
        this.endpoint = config.endpoint.trim();
        this.modelName = config.modelName.trim();
        this.app = app;
        this.madeWith = { company, address: this.endpoint, model: this.modelName, key: config.apiKey ?? '' };
    }

    /** Exactly what would do this job through this service. */
    public use(job: AiJobId): AiUse {
        return { ...this.madeWith, job };
    }

    /** Pass on that this service answered (`null`) or why not. Nothing for a call without a failure of the AI, such as one that was stopped. */
    protected tell(job: AiJobId, failure: AiFailure | null | undefined): void {
        if (failure !== undefined) heard(this.use(job), failure);
    }

    /**
     * Sets debug mode for verbose logging
     * @param enabled - Whether to enable debug logging
     */
    public setDebugMode(enabled: boolean): void {
        this.debugMode = enabled;
    }

    /**
     * Sets custom summarization timeout (for power users)
     * @param seconds - Timeout in seconds (minimum 30, maximum 900)
     */
    public setSummarizeTimeout(seconds: number): void {
        // Clamp between 30 seconds and 15 minutes
        const clampedSeconds = Math.max(30, Math.min(900, seconds));
        this._customSummarizeTimeoutMs = clampedSeconds * 1000;
    }

    protected getRequestTimeoutMs(): number {
        return Platform.isMobile ? 60000 : this.TIMEOUT;
    }

    protected getSummarizeTimeoutMs(): number {
        const baseTimeout = this._customSummarizeTimeoutMs ?? this.DEFAULT_SUMMARIZE_TIMEOUT;
        // Mobile gets 50% more time due to slower connections
        return Platform.isMobile ? Math.round(baseTimeout * 1.5) : baseTimeout;
    }

    protected async requestWithTimeout<T>(request: Promise<T>, timeoutMs: number): Promise<T> {
        let timeoutId: number | null = null;
        const timeoutPromise = new Promise<never>((_, reject) => {
            timeoutId = window.setTimeout(() => reject(new Error(REQUEST_TIMEOUT_ERROR)), timeoutMs);
        });

        try {
            return await Promise.race([request, timeoutPromise]);
        } finally {
            if (timeoutId) {
                window.clearTimeout(timeoutId);
            }
        }
    }

    /**
     * Logs a debug message if debug mode is enabled
     * @param message - Message to log
     * @param data - Optional data to log
     */
    protected debugLog(message: string, data?: unknown): void {
        logger.debug('LLM', message, data);
    }

    /**
     * Formats a request for the LLM service
     * This serves as a default implementation. Specific service adapters should override as needed.
     * @param prompt - The prompt to send to the LLM
     * @param language - Optional language code
     * @returns Formatted request body
     */
    public formatRequest(prompt: string, _language?: string): Record<string, unknown> {
        // Default OpenAI-compatible format
        return {
            model: this.modelName,
            messages: [
                { role: 'system', content: SYSTEM_PROMPT },
                { role: 'user', content: prompt }
            ],
            ...this.samplingFields()
        };
    }

    /**
     * Sampling fields for an OpenAI-shaped body: `temperature: 0.3`, or none when the
     * model is Claude (OpenRouter `anthropic/claude-…`, a LiteLLM alias), which rejects them.
     */
    protected samplingFields(): { temperature?: number } {
        return isClaudeModelId(this.modelName) ? {} : { temperature: 0.3 };
    }

    /**
     * Registers an active request for cleanup
     * @param controller - AbortController for the request
     * @param timeoutId - Optional timeout ID
     * @returns Cleanup function
     */
    protected registerRequest(controller: AbortController, timeoutId?: number): () => void {
        const request = { controller, timeoutId };
        this.activeRequests.add(request);
        return () => {
            if (request.timeoutId) {
                window.clearTimeout(request.timeoutId);
            }
            this.activeRequests.delete(request);
        };
    }

    /**
     * Creates an AbortController with timeout for a request
     * @param timeoutMs - Timeout in milliseconds
     * @returns Controller and cleanup function
     */
    protected createRequestController(timeoutMs: number): { controller: AbortController; cleanup: () => void } {
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => {
            controller.abort(new Error('Request timeout'));
        }, timeoutMs);
        const cleanup = this.registerRequest(controller, timeoutId);
        return { controller, cleanup };
    }

    /**
     * Cleans up all active requests
     * Should be called when the service is no longer needed
     */
    public dispose(): Promise<void> {
        // Cancel all active requests
        this.activeRequests.forEach(request => {
            if (request.timeoutId) {
                window.clearTimeout(request.timeoutId);
            }
            request.controller.abort(new Error('Service disposed'));
        });
        this.activeRequests.clear();
        return Promise.resolve();
    }

    /**
     * Validates the service configuration
     * @returns Error message if invalid, null if valid
     */
    protected validateConfig(): string | null {
        if (!this.endpoint) {
            return "API endpoint is not configured";
        }
        if (!this.modelName) {
            return "Model name is not configured";
        }
        
        try {
            new URL(this.endpoint);
        } catch {
            return "Invalid API endpoint URL format";
        }

        return null;
    }

    /**
     * Extracts JSON content from an LLM response
     * @param response - Raw response from LLM
     * @param retryCount - Number of retries attempted
     * @returns Extracted JSON string
     * @throws Error if no valid JSON found
     */
    protected extractJSONFromResponse(response: string, retryCount = 0): string {
        // Try to find JSON content within markdown code blocks
        const markdownJsonRegex = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/;
        const markdownMatch = response.match(markdownJsonRegex);
        if (markdownMatch) {
            try {
                // Validate JSON is parseable
                JSON.parse(markdownMatch[1]);
                return markdownMatch[1];
            } catch {
                // Continue to next attempt if JSON is invalid
            }
        }

        // Try to find standalone JSON object
        const jsonRegex = /\{[\s\S]*\}/;
        const jsonMatch = response.match(jsonRegex);
        if (jsonMatch) {
            try {
                // Validate JSON is parseable
                JSON.parse(jsonMatch[0]);
                return jsonMatch[0];
            } catch {
                // Continue to next attempt if JSON is invalid
            }
        }
        
        // If we can't find JSON, try to manually construct it from the response
        if (retryCount === 0) {
            return this.extractJSONFromResponse(response.replace(/\n/g, ' '), 1);
        } else if (retryCount === 1) {
            // Try to extract tags directly if JSON parsing fails
            const tags = new Set<string>();
            
            // Look for hashtags in the response
            const hashtagRegex = /#[\p{Letter}\p{Number}-]+/gu;
            const hashtags = response.match(hashtagRegex);
            if (hashtags) {
                hashtags.forEach(tag => {
                    tags.add(tag);
                });
            }
            
            // Look for any words that might be tags (without the # symbol)
            const potentialTagsRegex = /["']([a-zA-Z0-9-]+)["']/g;
            let match;
            while ((match = potentialTagsRegex.exec(response)) !== null) {
                const tag = `#${match[1]}`;
                tags.add(tag);
            }
            
            if (tags.size > 0) {
                // Construct a JSON object with the extracted tags
                return JSON.stringify({
                    matchedTags: [],
                    newTags: Array.from(tags)
                });
            }
        }
        
        //console.error('Failed to extract JSON from response:', response);
        throw new Error('No valid JSON or tags found in response');
    }

    /**
     * Builds a prompt for tag analysis based on the specified mode
     * @param content - Content to analyze
     * @param candidateTags - Array of candidate tags
     * @param mode - Tagging mode
     * @param maxTags - Maximum number of tags to return
     * @param language - Language code for generated tags
     * @returns Formatted prompt string
     */
    protected buildPrompt(
        content: string, 
        candidateTags: string[], 
        mode: TaggingMode,
        maxTags: number,
        language?: LanguageCode
    ): string {
        return buildTagPrompt(content, candidateTags, mode, maxTags, language);
    }

    /**
     * Parses and validates LLM response
     * @param response - Raw response from LLM
     * @param mode - Tagging mode
     * @param maxTags - Maximum number of tags to return
     * @returns Parsed and validated response
     * @throws Error if response is invalid
     */
    protected parseResponse(response: string, mode: TaggingMode, maxTags: number): LLMResponse {
        try {
            this.debugLog(`Parsing LLM response for mode: ${mode}`);
            this.debugLog(`Raw response:`, response.substring(0, 500));

            // First, check if the response is already in JSON format
            try {
                const jsonResponse = JSON.parse(response.trim());
                this.debugLog(`Parsed JSON response:`, JSON.stringify(jsonResponse, null, 2));
                
                // For Hybrid mode, check for both matched and suggested tags
                if (mode === TaggingMode.Hybrid) {
                    // Check if the response has the expected hybrid format
                    if (Array.isArray(jsonResponse.matchedExistingTags) && Array.isArray(jsonResponse.suggestedTags)) {
                        this.debugLog(`Found hybrid format - matchedExistingTags:`, jsonResponse.matchedExistingTags);
                        this.debugLog(`Found hybrid format - suggestedTags:`, jsonResponse.suggestedTags);

                        const sanitizedMatched = jsonResponse.matchedExistingTags
                            .map((tag: unknown) => this.sanitizeTag(String(tag)))
                            .filter((tag: string) => tag.length > 0)
                            .slice(0, maxTags);

                        const sanitizedSuggested = jsonResponse.suggestedTags
                            .map((tag: unknown) => this.sanitizeTag(String(tag)))
                            .filter((tag: string) => tag.length > 0)
                            .slice(0, maxTags);

                        this.debugLog(`After sanitization - matchedExistingTags:`, sanitizedMatched);
                        this.debugLog(`After sanitization - suggestedTags:`, sanitizedSuggested);

                        return {
                            matchedExistingTags: sanitizedMatched,
                            suggestedTags: sanitizedSuggested
                        };
                    }

                    // Alternative fields that might be used
                    if (Array.isArray(jsonResponse.matchedTags) && Array.isArray(jsonResponse.newTags)) {
                        return {
                            matchedExistingTags: jsonResponse.matchedTags
                                .map((tag: unknown) => this.sanitizeTag(String(tag)))
                                .filter((tag: string) => tag.length > 0)
                                .slice(0, maxTags),
                            suggestedTags: jsonResponse.newTags
                                .map((tag: unknown) => this.sanitizeTag(String(tag)))
                                .filter((tag: string) => tag.length > 0)
                                .slice(0, maxTags)
                        };
                    }
                    
                    // If we have a tags array but no clear separation, try to extract both
                    if (Array.isArray(jsonResponse.tags)) {
                        // In this case, we don't know which are matched vs suggested
                        // We'll use the whole list as suggested tags (better than nothing)
                        const processedTags = this.processTagsFromResponse(jsonResponse);
                        return {
                            matchedExistingTags: [],
                            suggestedTags: processedTags.tags.slice(0, maxTags)
                        };
                    }
                }
                
                // If we have a valid JSON response with tags
                if (Array.isArray(jsonResponse.tags)) {
                    const processedTags = this.processTagsFromResponse(jsonResponse);
                    
                    // Apply tags according to mode
                    switch (mode) {
                        case TaggingMode.PredefinedTags:
                            return {
                                matchedExistingTags: processedTags.tags.slice(0, maxTags),
                                suggestedTags: []
                            };
                        
                        case TaggingMode.GenerateNew:
                        default:
                            return {
                                matchedExistingTags: [],
                                suggestedTags: processedTags.tags.slice(0, maxTags)
                            };
                    }
                }
                
                // Check for matchedTags or newTags fields (backward compatibility)
                if (Array.isArray(jsonResponse.matchedTags) && mode === TaggingMode.PredefinedTags) {
                    return {
                        matchedExistingTags: jsonResponse.matchedTags
                            .map((tag: unknown) => this.sanitizeTag(String(tag)))
                            .filter((tag: string) => tag.length > 0)
                            .slice(0, maxTags),
                        suggestedTags: []
                    };
                }

                if (Array.isArray(jsonResponse.newTags) && mode === TaggingMode.GenerateNew) {
                    return {
                        matchedExistingTags: [],
                        suggestedTags: jsonResponse.newTags
                            .map((tag: unknown) => this.sanitizeTag(String(tag)))
                            .filter((tag: string) => tag.length > 0)
                            .slice(0, maxTags)
                    };
                }
            } catch {
                // Not JSON, might be wrapped in markdown code fences
                this.debugLog(`Initial JSON parse failed, trying to extract from markdown`);
            }

            // Try to extract JSON from markdown code blocks
            const codeBlockRegex = /```(?:json)?\s*\n?([\s\S]*?)\n?```/;
            const codeBlockMatch = response.match(codeBlockRegex);

            if (codeBlockMatch) {
                this.debugLog(`Found markdown code block, extracting JSON`);
                try {
                    const jsonResponse = JSON.parse(codeBlockMatch[1].trim());
                    this.debugLog(`Successfully parsed JSON from code block:`, JSON.stringify(jsonResponse, null, 2));

                    // For Hybrid mode, check for both matched and suggested tags
                    if (mode === TaggingMode.Hybrid) {
                        if (Array.isArray(jsonResponse.matchedExistingTags) && Array.isArray(jsonResponse.suggestedTags)) {
                            this.debugLog(`Found hybrid format in code block - matchedExistingTags:`, jsonResponse.matchedExistingTags);
                            this.debugLog(`Found hybrid format in code block - suggestedTags:`, jsonResponse.suggestedTags);

                            const sanitizedMatched = jsonResponse.matchedExistingTags
                                .map((tag: unknown) => this.sanitizeTag(String(tag)))
                                .filter((tag: string) => tag.length > 0)
                                .slice(0, maxTags);

                            const sanitizedSuggested = jsonResponse.suggestedTags
                                .map((tag: unknown) => this.sanitizeTag(String(tag)))
                                .filter((tag: string) => tag.length > 0)
                                .slice(0, maxTags);

                            this.debugLog(`After sanitization - matchedExistingTags:`, sanitizedMatched);
                            this.debugLog(`After sanitization - suggestedTags:`, sanitizedSuggested);

                            return {
                                matchedExistingTags: sanitizedMatched,
                                suggestedTags: sanitizedSuggested
                            };
                        }
                    }

                    // Handle other modes from code block
                    if (Array.isArray(jsonResponse.tags)) {
                        const processedTags = this.processTagsFromResponse(jsonResponse);
                        switch (mode) {
                            case TaggingMode.PredefinedTags:
                                return {
                                    matchedExistingTags: processedTags.tags.slice(0, maxTags),
                                    suggestedTags: []
                                };
                            case TaggingMode.GenerateNew:
                            default:
                                return {
                                    matchedExistingTags: [],
                                    suggestedTags: processedTags.tags.slice(0, maxTags)
                                };
                        }
                    }
                } catch (jsonError) {
                    this.debugLog(`Failed to parse JSON from code block:`, jsonError);
                }
            }

            // Clean up the response for text parsing fallback
            let cleanedResponse = response
                .replace(/^```.*$/gm, '') // Remove code blocks
                .replace(/^\s*[-*]\s+/gm, '') // Remove list markers
                .replace(/^\s*\d+\.\s+/gm, '') // Remove numbered list markers
                .trim();

            // Process the text response
            const processedResponse = this.processTagsFromResponse(cleanedResponse);
            
            // Return tags according to mode
            switch (mode) {
                case TaggingMode.PredefinedTags:
                    return {
                        matchedExistingTags: processedResponse.tags.slice(0, maxTags),
                        suggestedTags: []
                    };
                
                case TaggingMode.Hybrid:
                    // For text responses in hybrid mode, we don't know which are matched vs suggested
                    // We'll conservatively use them all as suggested tags
                    return {
                        matchedExistingTags: [],
                        suggestedTags: processedResponse.tags.slice(0, maxTags)
                    };
                
                case TaggingMode.GenerateNew:
                default:
                    return {
                        matchedExistingTags: [],
                        suggestedTags: processedResponse.tags.slice(0, maxTags)
                    };
            }
        } catch (error) {
            //console.error('Error parsing LLM response:', error);
            throw new Error(`Invalid response format: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    /**
     * Sanitizes a tag by removing common malformed prefixes
     * @param tag - Tag to sanitize
     * @returns Cleaned tag
     */
    protected sanitizeTag(tag: string): string {
        if (!tag || typeof tag !== 'string') return '';

        const original = tag;
        let cleaned = tag.trim();

        // Remove common malformed prefixes that LLMs sometimes add
        const prefixPatterns = [
            /^tag:/i,
            /^matchedExistingTags-/i,
            /^suggestedTags-/i,
            /^matchedTags-/i,
            /^newTags-/i,
            /^tags-/i
        ];

        for (const pattern of prefixPatterns) {
            const beforeReplace = cleaned;
            cleaned = cleaned.replace(pattern, '');
            if (beforeReplace !== cleaned) {
                this.debugLog(`Sanitized tag: "${original}" -> "${cleaned}" (removed pattern: ${pattern})`);
            }
        }

        // Remove # symbol if present
        cleaned = cleaned.replace(/^#/, '');

        if (original !== cleaned) {
            this.debugLog(`Tag sanitization: "${original}" -> "${cleaned}"`);
        }

        return cleaned.trim();
    }

    /**
     * Process raw response content to extract tags
     * @param content - Raw content to process (string or object)
     * @returns Object with tags array
     */
    protected processTagsFromResponse(content: unknown): { tags: string[] } {
        try {
            // console.log('Processing tags from raw response:', JSON.stringify(content));
            
            // If content is empty, return empty array
            if (!content) {
                // console.log('Content is empty, returning empty tags array');
                return { tags: [] };
            }
            
            // Convert any input to a processable string
            let textContent: string = '';
            
            if (typeof content === 'string') {
                // Use string content directly
                textContent = content;
                //console.log('Response is string:', textContent);
            } else if (Array.isArray(content)) {
                // Convert array to comma-separated string
                textContent = content
                    .filter(item => item !== null && item !== undefined)
                    .join(', ');
                // console.log('Response is array, joined as:', textContent);
            } else if (typeof content === 'object' && content !== null) {
                const contentObj = content as Record<string, unknown>;
                //console.log('Response is object:', JSON.stringify(content));
                // Try multiple ways to extract tags
                // First check for standard tag fields
                const candidateFields = ['tags', 'tag', 'matchedExistingTags', 'suggestedTags', 'matchedTags', 'newTags', 'content', 'results'];

                for (const field of candidateFields) {
                    const fieldVal = contentObj[field];
                    if (Array.isArray(fieldVal)) {
                        // Prioritize array fields
                        textContent = fieldVal
                            .filter((tag: unknown) => tag !== null && tag !== undefined)
                            .map((tag: unknown) => String(tag))
                            .join(', ');
                        //console.log(`Found array field "${field}":`, textContent);
                        break;
                    } else if (typeof fieldVal === 'string' && fieldVal.trim()) {
                        // String fields can also be used
                        textContent = fieldVal.trim();
                        //console.log(`Found string field "${field}":`, textContent);
                        break;
                    }
                }

                // If no standard fields, try to extract any possible string
                if (!textContent) {
                    for (const value of Object.values(contentObj)) {
                        if (typeof value === 'string' && value.trim()) {
                            textContent = value.trim();
                            //console.log(`Using string value from field "${key}":`, textContent);
                            break;
                        } else if (Array.isArray(value) && value.length > 0) {
                            // Try simple arrays
                            textContent = value
                                .filter((item: unknown) => item !== null && item !== undefined)
                                .map((item: unknown) => String(item))
                                .join(', ');
                            //console.log(`Using array value from field "${key}":`, textContent);
                            break;
                        }
                    }
                }
            }
            
            // Return empty array for empty content
            if (!textContent.trim()) {
                //console.log('No valid text content extracted, returning empty tags array');
                return { tags: [] };
            }
            
            // Extract tags
            let tags: string[] = [];
            
            // Check if JSON format
            if (textContent.trim().startsWith('{') || textContent.trim().startsWith('[')) {
                try {
                    const jsonContent = JSON.parse(textContent);
                    if (Array.isArray(jsonContent)) {
                        // Use JSON array directly
                        tags = jsonContent
                            .map(item => typeof item === 'string' ? item.trim() : String(item).trim())
                            .filter(tag => tag.length > 0);
                        //console.log('Parsed JSON array format:', tags);
                    } else if (typeof jsonContent === 'object' && jsonContent !== null && Array.isArray(jsonContent.tags)) {
                        // Use JSON object with tags field
                        tags = jsonContent.tags
                            .map((tag: unknown) => typeof tag === 'string' ? tag.trim() : String(tag).trim())
                            .filter((tag: string) => tag.length > 0);
                        //console.log('Parsed JSON object with tags field:', tags);
                    }
                } catch {
                    // Not valid JSON, continue with text parsing;
                }
            }
            
            // If JSON parsing yielded no results, use text parsing
            if (tags.length === 0) {
                // Parse by comma (preferred)
                if (textContent.includes(',')) {
                    tags = textContent.split(',')
                        .map(tag => tag.trim())
                        .filter(tag => tag.length > 0);
                    //console.log('Parsed comma-separated tags:', tags);
                } else {
                    // Try splitting by line
                    tags = textContent.split(/[\n\r]+/)
                        .map(line => line.trim())
                        .filter(line => line.length > 0);
                    
                    // If line splitting produced long or sentence-containing lines, process further
                    if (tags.some(line => line.length > 30 || line.includes('.'))) {
                        // Try to find short words that look like tags
                        const potentialTags = [];
                        for (const line of tags) {
                            // Sentences might contain comma-separated tags
                            if (line.includes(',')) {
                                const parts = line.split(',')
                                    .map(part => part.trim())
                                    .filter(part => part.length > 0 && part.length < 30);
                                potentialTags.push(...parts);
                            } else if (line.length < 30) {
                                // Short lines might be tags
                                potentialTags.push(line);
                            }
                        }
                        
                        if (potentialTags.length > 0) {
                            tags = potentialTags;
                            // console.log('Extracted potential tags from long lines:', tags);
                        }
                    }
                    
                    // console.log('Parsed line-separated tags:', tags);
                }
            }
            
            // Remove duplicates, sanitize, and ensure strings
            const uniqueTags = [...new Set(tags.map(tag => this.sanitizeTag(tag.toString())))]
                .filter(tag => tag.length > 0);

            // console.log('Final extracted tags:', uniqueTags);
            return { tags: uniqueTags };
        } catch {
            return { tags: [] };
        }
    }

    /**
     * Handles errors consistently across the service
     * @param error - Error to handle
     * @param operation - Operation that failed
     * @throws Error with consistent format
     */
    protected handleError(error: unknown, operation: string): never {
        if (error instanceof Error) {
            if (error.name === 'AbortError') {
                throw new Error(`Operation timed out: ${operation}`);
            }
            throw new Error(`${operation} failed: ${error.message}`);
        }
        throw new Error(`${operation} failed with unknown error`);
    }

    /**
     * Analyzes content and generates tags
     * Template method implementation that handles common logic
     * @param content - Content to analyze
     * @param candidateTags - Array of candidate tags
     * @param mode - Tagging mode
     * @param maxTags - Maximum number of tags to return
     * @param language - Language code for tag generation
     * @returns Promise resolving to tag analysis result
     */
    async analyzeTags(
        content: string, 
        candidateTags: string[], 
        mode: TaggingMode = TaggingMode.GenerateNew,
        maxTags: number = 10,
        language?: LanguageCode
    ): Promise<LLMResponse> {
        try {
            // Validate content
            if (!content.trim()) {
                throw new Error('Empty content provided for analysis');
            }

            // Truncate overly long content
            const maxContentLength = this.getMaxContentLength();
            if (content.length > maxContentLength) {
                content = content.slice(0, maxContentLength) + '...';
            }

            // Build prompt based on mode
            let prompt: string;
            switch (mode) {
                case TaggingMode.GenerateNew:
                    // For new tag generation, ignore candidateTags and pass empty array
                    prompt = this.buildPrompt(content, [], mode, maxTags, language);
                    break;
                    
                case TaggingMode.PredefinedTags:
                    // For predefined tags mode, validate candidate tags exist
                    if (!candidateTags || candidateTags.length === 0) {
                        throw new Error('Predefined tags mode requires candidate tags');
                    }
                    prompt = this.buildPrompt(content, candidateTags, mode, maxTags, language);
                    break;
                    
                case TaggingMode.Hybrid:
                    // For hybrid mode, handle both predefined and new tags
                    if (!candidateTags || candidateTags.length === 0) {
                        // If no candidate tags are provided, fall back to GenerateNew mode
                        prompt = this.buildPrompt(content, [], TaggingMode.GenerateNew, maxTags, language);
                    } else {
                        // Use the hybrid mode prompt with candidate tags
                        prompt = this.buildPrompt(content, candidateTags, mode, maxTags, language);
                    }
                    break;
                    
                case TaggingMode.Custom:
                    // For custom mode, build prompt using the custom prompt from settings
                    // buildTagPrompt will access pluginSettings directly
                    prompt = this.buildPrompt(content, candidateTags, mode, maxTags, language);
                    break;
                default:
                    // Default behavior for future or unknown modes
                    prompt = this.buildPrompt(content, candidateTags, mode, maxTags, language);
            }

            if (!prompt.trim()) {
                throw new Error('Failed to build analysis prompt');
            }

            // Send request and get response
            const response = await this.sendRequest(prompt);
            
            // Parse response
            return this.parseResponse(response, mode, maxTags);
        } catch (error) {
            // Avoid double error handling
            if (error instanceof Error && error.message.startsWith('Tag analysis failed:')) {
                throw error;
            }
            this.handleError(error, 'Tag analysis');
        }
    }
    
    /**
     * Gets the maximum content length for the service implementation
     * Can be overridden by derived classes
     * @returns Maximum content length
     */
    protected getMaxContentLength(): number {
        return 4000; // Default maximum content length
    }

    /**
     * Generate tags from a pre-built prompt (taxonomy-based approach)
     * This is the new simplified method that takes a complete prompt
     * @param prompt - The complete prompt including content and taxonomy
     * @param options - Optional cacheable `stablePrefix` (a batch-repeated head) and log label
     * @returns Promise resolving to tags generation result with optional title and folder
     */
    async generateTags(prompt: string, options?: GenerateTagsOptions): Promise<GenerateTagsResponse> {
        try {
            this.debugLog('Generating tags with taxonomy-based prompt');

            // Send the prompt to the LLM
            const response = await this.sendRequest(prompt, options);
            this.debugLog('Raw LLM response:', response.substring(0, 500));

            // Parse the full response including tags, title, and folder
            const parsed = this.parseTagsResponse(response);

            this.debugLog('Extracted tags:', parsed.tags);
            this.debugLog('Suggested title:', parsed.suggestedTitle);
            this.debugLog('Suggested folder:', parsed.suggestedFolder);

            return {
                success: true,
                tags: parsed.tags,
                suggestedTitle: parsed.suggestedTitle,
                suggestedFolder: parsed.suggestedFolder,
                rawResponse: response
            };
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            this.debugLog('Error generating tags:', errorMessage);
            return { success: false, error: aiErrorText(error) };
        }
    }

    /**
     * Parse the full LLM response to extract tags, title, and folder
     * @param response - Raw response from LLM
     * @returns Parsed result with tags, suggestedTitle, and suggestedFolder
     */
    protected parseTagsResponse(response: string): { tags: string[]; suggestedTitle?: string; suggestedFolder?: string } {
        const result: { tags: string[]; suggestedTitle?: string; suggestedFolder?: string } = { tags: [] };

        try {
            // Try to parse as JSON first
            const codeBlockMatch = response.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
            const jsonStr = codeBlockMatch ? codeBlockMatch[1].trim() : response.trim();

            if (jsonStr.startsWith('{')) {
                const parsed = JSON.parse(jsonStr);

                // Extract tags
                if (Array.isArray(parsed.tags)) {
                    result.tags = parsed.tags.map((t: unknown) => this.sanitizeTag(String(t))).filter((t: string) => t.length > 0);
                }

                // Fallback: handle 3-tier taxonomy format { theme, discipline, topics }
                if (result.tags.length === 0 && (parsed.theme || parsed.discipline || parsed.topics)) {
                    const tierTags: string[] = [];
                    if (parsed.theme) tierTags.push(this.sanitizeTag(String(parsed.theme)));
                    if (parsed.discipline) tierTags.push(this.sanitizeTag(String(parsed.discipline)));
                    if (Array.isArray(parsed.topics)) {
                        tierTags.push(...parsed.topics.map((t: unknown) => this.sanitizeTag(String(t))));
                    }
                    result.tags = tierTags.filter(t => t.length > 0);
                }

                // Extract title
                if (typeof parsed.title === 'string' && parsed.title.trim()) {
                    result.suggestedTitle = parsed.title.trim();
                }

                // Extract folder
                if (typeof parsed.folder === 'string' && parsed.folder.trim()) {
                    result.suggestedFolder = parsed.folder.trim();
                }

                return result;
            }
        } catch {
            // Not valid JSON, fall back to text parsing
        }

        // Fall back to extracting tags from text response
        result.tags = this.extractTagsFromResponse(response);
        return result;
    }

    /**
     * Extract tags from LLM response
     * Handles various response formats (JSON, markdown, plain text)
     * @param response - Raw response from LLM
     * @returns Array of extracted tags
     */
    protected extractTagsFromResponse(response: string): string[] {
        const tags: string[] = [];

        // Try to parse as JSON first
        try {
            // Check for JSON in markdown code blocks
            const codeBlockMatch = response.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
            const jsonStr = codeBlockMatch ? codeBlockMatch[1].trim() : response.trim();

            if (jsonStr.startsWith('{') || jsonStr.startsWith('[')) {
                const parsed = JSON.parse(jsonStr);

                // Handle array format: ["tag1", "tag2"]
                if (Array.isArray(parsed)) {
                    return parsed.map(t => this.sanitizeTag(String(t))).filter(t => t.length > 0);
                }

                // Handle object format: { tags: [...] } or { theme: "...", discipline: "...", topics: [...] }
                if (typeof parsed === 'object' && parsed !== null) {
                    // Check for 3-tier taxonomy format
                    if (parsed.theme || parsed.discipline || parsed.topics) {
                        if (parsed.theme) tags.push(this.sanitizeTag(String(parsed.theme)));
                        if (parsed.discipline) tags.push(this.sanitizeTag(String(parsed.discipline)));
                        if (Array.isArray(parsed.topics)) {
                            tags.push(...parsed.topics.map((t: unknown) => this.sanitizeTag(String(t))));
                        }
                        return tags.filter(t => t.length > 0);
                    }

                    // Check for generic tags field
                    const tagFields = ['tags', 'suggestedTags', 'newTags', 'matchedTags'];
                    for (const field of tagFields) {
                        if (Array.isArray(parsed[field])) {
                            return parsed[field].map((t: unknown) => this.sanitizeTag(String(t))).filter((t: string) => t.length > 0);
                        }
                    }
                }
            }
        } catch {
            // Not valid JSON, continue with text parsing
        }

        // Fall back to text parsing - look for tags in various formats
        const lines = response.split('\n');
        for (const line of lines) {
            const trimmed = line.trim();

            // Skip empty lines and headers
            if (!trimmed || trimmed.startsWith('#')) continue;

            // Check for bullet points or numbered lists
            const listMatch = trimmed.match(/^(?:[-*]|\d+\.)\s*(.+)/);
            if (listMatch) {
                const tag = this.sanitizeTag(listMatch[1]);
                if (tag) tags.push(tag);
                continue;
            }

            // Check for hashtags
            const hashtagMatch = trimmed.match(/#([\w-]+)/g);
            if (hashtagMatch) {
                for (const hashtag of hashtagMatch) {
                    const tag = this.sanitizeTag(hashtag.substring(1));
                    if (tag) tags.push(tag);
                }
                continue;
            }

            // Check for comma-separated values
            if (trimmed.includes(',')) {
                const parts = trimmed.split(',');
                for (const part of parts) {
                    const tag = this.sanitizeTag(part);
                    if (tag && tag.length < 50) tags.push(tag);
                }
            }
        }

        // Remove duplicates
        return [...new Set(tags)];
    }

    /**
     * Sends a request to the LLM service
     * Must be implemented by derived classes
     * @param prompt - The prompt to send
     * @param options - Optional `stablePrefix` to send ahead of `prompt` (cached on Claude)
     * @returns Promise resolving to the response
     */
    protected abstract sendRequest(prompt: string, options?: GenerateTagsOptions): Promise<string>;

    /**
     * Tests connection to the LLM service
     * Must be implemented by derived classes
     * @returns Promise resolving to connection test result
     */
    abstract testConnection(signal?: AbortSignal): Promise<{ result: ConnectionTestResult; error?: ConnectionTestError }>;
}
