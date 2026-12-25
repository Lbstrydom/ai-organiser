/**
 * Embedding Service Types and Interfaces
 * Defines contracts for embedding generation used by semantic search
 */

/** The status in what `requestUrl` throws; 0 when nothing came back, nothing when a reply came that could not be read. */
export function statusIn(error: unknown): number | undefined {
    const status = (error as { status?: unknown } | null)?.status;
    if (typeof status === 'number') return status;
    return error instanceof SyntaxError || error instanceof TypeError ? undefined : 0;
}

/** The company's own words in a refusal. A gateway answers with a page of its own, and reading that as JSON throws. */
export function refusalText<T>(response: { status: number; json: T }, words: (body: T) => unknown): string {
    try {
        const text = words(response.json);
        if (typeof text === 'string' && text) return text;
    } catch { /* not JSON: the status says enough */ }
    return `HTTP ${response.status}`;
}

/**
 * Structured failure reason on embedding results (D4.2).
 * - `cooldown`  — short-circuited (no network) because a prior 429 set a cooldown window.
 * - `rate-limit` — a real 429 from the provider this call.
 * - `error`     — any other failure (network/parse/dimension/etc.).
 * Only network providers ever set `cooldown`/`rate-limit`. The queue maps
 * `{cooldown, rate-limit} → re-enqueue` (transient) and `error → drop+log`.
 */
export type EmbeddingFailureReason = 'cooldown' | 'rate-limit' | 'error';

/**
 * Result from generating a single embedding
 */
export interface EmbeddingResult {
    success: boolean;
    embedding?: number[];
    tokenCount?: number;
    error?: string;
    /** Set on failure to classify retry semantics (D4.2). */
    reason?: EmbeddingFailureReason;
    /** The HTTP status of a refusal; 0 when no reply came. Absent when it was something else. */
    status?: number;
}

/**
 * Result from generating multiple embeddings
 */
export interface BatchEmbeddingResult {
    success: boolean;
    embeddings?: number[][];
    totalTokens?: number;
    error?: string;
    /** Set on failure to classify retry semantics (D4.2). */
    reason?: EmbeddingFailureReason;
}

/**
 * Model information for an embedding provider
 */
export interface EmbeddingModelInfo {
    provider: string;
    model: string;
    dimensions: number;
    maxTokens: number;
}

/**
 * Core embedding service interface
 * All embedding providers must implement this interface
 */
export interface IEmbeddingService {
    /**
     * Max chunks per single network request (D4.4). The embedding queue
     * dequeues exactly this many chunks per drain iteration so one iteration =
     * exactly one provider request — a partial failure can never re-embed
     * already-completed chunks (no double-billing).
     */
    readonly maxBatchSize: number;

    /**
     * Generate embedding for a single text
     */
    generateEmbedding(text: string): Promise<EmbeddingResult>;

    /**
     * Generate embeddings for multiple texts (batch)
     */
    batchGenerateEmbeddings(texts: string[]): Promise<BatchEmbeddingResult>;

    /**
     * Get model dimensions
     */
    getModelDimensions(): number;

    /**
     * Get model name
     */
    getModelName(): string;

    /**
     * Get full model info
     */
    getModelInfo(): EmbeddingModelInfo;

    /**
     * Cleanup resources
     */
    dispose(): Promise<void>;
}

/**
 * Configuration for embedding service
 */
export interface EmbeddingServiceConfig {
    provider: 'openai' | 'claude' | 'gemini' | 'ollama' | 'openrouter' | 'cohere' | 'voyage' | 'local-onnx';
    model: string;
    apiKey?: string;
    endpoint?: string;
    /**
     * Auth header style for the OpenAI-compatible service. Defaults to 'bearer'
     * (OpenAI direct). Azure OpenAI embeddings ride the `openai` provider with
     * an Azure endpoint + 'api-key' auth.
     */
    authHeaderType?: 'bearer' | 'api-key' | 'azure';
    /** Shared cooldown circuit breaker (D4.2), injected for network providers. */
    cooldown?: import('./embeddingCooldown').EmbeddingCooldown;
}

/**
 * Embedding provider dimensions map
 * Used to determine vector dimensions for various models
 */
export const EMBEDDING_DIMENSIONS: Record<string, number> = {
    // OpenAI models
    'text-embedding-3-small': 1536,
    'text-embedding-3-large': 3072,
    'text-embedding-ada-002': 1536,

    // Ollama/local models
    'nomic-embed-text': 768,
    'all-minilm': 384,
    'all-minilm:l6-v2': 384,
    'mxbai-embed-large': 1024,
    'bge-small': 384,
    'bge-base': 768,
    'bge-large': 1024,

    // Cohere models
    'embed-english-v3.0': 1024,
    'embed-multilingual-v3.0': 1024,
    'embed-english-light-v3.0': 384,

    // Voyage models
    'voyage-3': 1024,
    'voyage-3-lite': 512,
    'voyage-code-3': 1024,

    // Default fallback
    'default': 1536
};

/**
 * Get embedding dimensions for a model
 */
export function getEmbeddingDimensions(model: string): number {
    return EMBEDDING_DIMENSIONS[model] || EMBEDDING_DIMENSIONS['default'];
}
