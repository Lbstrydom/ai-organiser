/**
 * Vector Store Types and Interfaces
 * Defines core types for semantic search and RAG functionality
 */

/**
 * Current schema version for the vector index.
 * Bump this when changing embedding models, chunking logic, or metadata structure.
 * Dimension changes require a full rebuild (Build button) — lazy migration in upsert()
 * only handles backward-compatible metadata additions.
 */
export const INDEX_SCHEMA_VERSION = '2.0.0';

/**
 * Represents a chunked document stored in the vector database
 */
export interface VectorDocument {
    id: string;                        // Unique identifier (usually filePath-chunkIndex)
    filePath: string;                  // Path to original note
    chunkIndex: number;                // Index of chunk within file
    content: string;                   // Actual text content
    embedding?: ArrayLike<number>;     // Vector embedding; the index holds it as 32-bit floats
    metadata: {
        title: string;                 // Note title
        createdTime: number;          // Creation time (ms)
        modifiedTime: number;         // Last modified time (ms)
        contentHash: string;          // Hash of original content
        wordCount: number;            // Approximate word count
        tokens: number;               // Estimated token count
        /** Set when this chunk is derived from a note's ATTACHMENT (Office-XML/PDF text),
         *  not the note body (azure-capability-completion-v2 Phase 1). The host note is
         *  still `filePath`; this names the source attachment for the RAG label + lifecycle. */
        sourceAttachment?: {
            name: string;
            path: string;
            contentHash: string;
        };
    };
}

/**
 * Search result from vector store
 */
export interface SearchResult {
    document: VectorDocument;
    score: number;                     // Cosine similarity score (0-1)
    highlightedText: string;          // Text snippet with query highlighted
}

/**
 * Index statistics and metadata
 */
export interface IndexMetadata {
    totalDocuments: number;            // Number of chunks indexed
    totalNotes: number;               // Number of unique notes
    lastUpdated: number;              // Timestamp of last update
    embeddingDims: number;            // Dimensions of embeddings
    embeddingModel: string;           // Model name
    version: string;                  // Index version
    /** The model that made the vectors. Absent in an index of an older version, and in an empty one. */
    builtWith?: string;
    /** Whole notes are taken in. False or absent: only the first `maxChunksPerNote` pieces, until the person agrees to send more. */
    wholeNotes?: boolean;
}

/**
 * Core vector store interface
 * Implementation: SimpleVectorStore
 */
export interface IVectorStore {
    /**
     * Add or update documents in the index
     */
    upsert(documents: VectorDocument[]): Promise<void>;

    /**
     * Remove document(s) from the index
     */
    remove(ids: string[]): Promise<void>;

    /**
     * Search for similar documents
     * @param filter Optional predicate to include only matching documents
     */
    search(queryVector: number[], topK?: number, filter?: (doc: VectorDocument) => boolean): Promise<SearchResult[]>;

    /**
     * Search by content (embeds query automatically)
     * @param filter Optional predicate to include only matching documents
     */
    searchByContent(query: string, embeddingService: import('../embeddings/types').IEmbeddingService | null | undefined, topK?: number, filter?: (doc: VectorDocument) => boolean): Promise<SearchResult[]>;

    /**
     * Get document by ID
     */
    getDocument(id: string): Promise<VectorDocument | null>;

    /**
     * Get all documents for a file
     */
    getDocumentsByFile(filePath: string): Promise<VectorDocument[]>;

    /**
     * Remove all documents from a file
     */
    removeFile(filePath: string): Promise<void>;

    /**
     * Rename file references in index
     */
    renameFile(oldPath: string, newPath: string): Promise<void>;

    /** False when another model made this index: nothing may be sent, stored or found with `service`. */
    accepts(service: import('../embeddings/types').IEmbeddingService | null | undefined): boolean;

    /** Check a real vector of `service` against the index before it is used, and record its model. False: do not use it. */
    confirmModel(service: import('../embeddings/types').IEmbeddingService | null | undefined, vector: number[]): Promise<boolean>;

    /** From now on this index takes in whole notes, or (when that could not be saved) not yet. */
    setWholeNotes(value?: boolean): void;

    /** For each note: the length of its stored text pieces together, how many there are, and the last one. Attachments are left out. */
    getStoredText(): Map<string, { chars: number; pieces: number; last: string }>;

    /**
     * Get index statistics
     */
    getMetadata(): Promise<IndexMetadata>;

    /**
     * Clear entire index
     */
    clear(): Promise<void>;

    /**
     * Get file change tracker for incremental indexing
     */
    getFileChangeTracker(): FileChangeTracker;

    /**
     * Rebuild index from vault
     */
    rebuild(documents: VectorDocument[]): Promise<void>;

    /**
     * Persist index to disk
     */
    save(): Promise<void>;

    /**
     * Load index from disk
     */
    load(): Promise<void>;

    /**
     * Close and cleanup resources
     */
    dispose(): Promise<void>;
}

/**
 * File change tracking for incremental indexing
 */
export interface FileChangeTracker {
    /**
     * Check if file has changed since last index
     */
    hasChanged(filePath: string, contentHash: string): boolean;

    /**
     * Update tracked hash for a file
     */
    updateHash(filePath: string, contentHash: string): void;

    /**
     * Remove tracked hash for a file
     */
    removeHash(filePath: string): void;

    /**
     * Get all tracked files
     */
    getTrackedFiles(): Map<string, string>;

    /**
     * Clear change tracking
     */
    clear(): void;
}

/**
 * Configuration for VectorStoreService
 */
export interface VectorStoreConfig {
    enableSemanticSearch: boolean;
    embeddingProvider: string;
    embeddingModel: string;
    chunkSize: number;
    chunkOverlap: number;
    maxChunksPerNote: number;
    autoIndexNewNotes: boolean;
    indexExcludedFolders: string[];
    storagePath?: string;
}
