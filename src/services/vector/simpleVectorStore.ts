/**
 * Simple In-Memory Vector Store Implementation
 * Phase 4.2 baseline implementation for semantic search
 * Can be upgraded to Voy WASM later for better performance
 */

import { IVectorStore, VectorDocument, SearchResult, IndexMetadata, FileChangeTracker, INDEX_SCHEMA_VERSION } from './types';
import { isPeopleFile } from '../../core/peopleFiles';
import { cosineSimilarity } from './vectorMath';
import { logger } from '../../utils/logger';
import { SimpleFileChangeTracker } from './fileChangeTracker';
import { IndexModel, storedText } from './indexModel';

/**
 * Simple in-memory vector store
 * Stores documents and embeddings in memory with cosine similarity search
 */
export class SimpleVectorStore implements IVectorStore {
    private documents: Map<string, VectorDocument> = new Map();
    private embeddings: Map<string, number[]> = new Map();
    private fileChangeTracker: FileChangeTracker = new SimpleFileChangeTracker();
    private model = new IndexModel();
    private metadata: IndexMetadata = {
        totalDocuments: 0,
        totalNotes: 0,
        lastUpdated: Date.now(),
        embeddingDims: 1536, // Default OpenAI
        embeddingModel: 'unknown',
        version: INDEX_SCHEMA_VERSION
    };

    upsert(documents: VectorDocument[]): Promise<void> {
        for (const doc of documents) {
            this.documents.set(doc.id, doc);
            if (doc.embedding) {
                this.embeddings.set(doc.id, doc.embedding);
            } else {
                // A replacement with no embedding is not searchable: never score the previous revision's vector against new content.
                this.embeddings.delete(doc.id);
            }
        }
        this.metadata.totalDocuments = this.documents.size;
        this.metadata.totalNotes = new Set([...this.documents.values()].map(d => d.filePath)).size;
        this.metadata.lastUpdated = Date.now();
        // Lazy Migration Strategy: see voyVectorStore.ts upsert() for rationale.
        this.metadata.version = INDEX_SCHEMA_VERSION;
        return Promise.resolve();
    }

    remove(ids: string[]): Promise<void> {
        for (const id of ids) {
            this.documents.delete(id);
            this.embeddings.delete(id);
        }
        this.metadata.totalDocuments = this.documents.size;
        this.metadata.totalNotes = new Set([...this.documents.values()].map(d => d.filePath)).size;
        this.metadata.lastUpdated = Date.now();
        return Promise.resolve();
    }

    search(queryVector: number[], topK: number = 5, filter?: (doc: VectorDocument) => boolean): Promise<SearchResult[]> {
        const results: Array<{ id: string; score: number }> = [];

        for (const [id, embedding] of this.embeddings.entries()) {
            // Also when an older build indexed it: the people named in meetings are never a search result.
            if (isPeopleFile(this.documents.get(id)?.filePath ?? '')) continue;
            // Skip docs that don't pass filter before computing similarity
            if (filter) {
                const doc = this.documents.get(id);
                if (!doc || !filter(doc)) continue;
            }
            const score = cosineSimilarity(queryVector, embedding);
            if (score > 0) {
                results.push({ id, score });
            }
        }

        // Sort by similarity score descending
        results.sort((a, b) => b.score - a.score);

        // Return top K results
        return Promise.resolve(results.slice(0, topK).map(r => ({
            document: this.documents.get(r.id)!,
            score: r.score,
            highlightedText: this.documents.get(r.id)?.content.substring(0, 200) || ''
        })));
    }

    async searchByContent(
        query: string,
        embeddingService: import('../embeddings/types').IEmbeddingService | null | undefined,
        topK: number = 5,
        filter?: (doc: VectorDocument) => boolean
    ): Promise<SearchResult[]> {
        try {
            if (!embeddingService || typeof embeddingService.generateEmbedding !== 'function') {
                logger.warn('Search', 'Invalid embedding service provided');
                return [];
            }

            if (!this.accepts(embeddingService)) return [];

            // Generate embedding for the query
            const result = await embeddingService.generateEmbedding(query);
            if (!result.success || !result.embedding) {
                logger.warn('Search', 'Failed to generate query embedding');
                return [];
            }

            if (!await this.confirmModel(embeddingService, result.embedding)) return [];

            // Use the vector search
            return this.search(result.embedding, topK, filter);
        } catch (error) {
            logger.error('Search', 'Error in semantic search', error);
            return [];
        }
    }

    getDocument(id: string): Promise<VectorDocument | null> {
        return Promise.resolve(this.documents.get(id) || null);
    }

    getDocumentsByFile(filePath: string): Promise<VectorDocument[]> {
        return Promise.resolve([...this.documents.values()].filter(d => d.filePath === filePath));
    }

    async removeFile(filePath: string): Promise<void> {
        const ids = [...this.documents.entries()]
            .filter(([, doc]) => doc.filePath === filePath)
            .map(([id]) => id);
        await this.remove(ids);
        this.fileChangeTracker.removeHash(filePath);
    }

    async renameFile(oldPath: string, newPath: string): Promise<void> {
        const documents = await this.getDocumentsByFile(oldPath);
        const moved: VectorDocument[] = [];
        for (const doc of documents) {
            // Rekey: the old id must leave both maps, and its vector moves with it (as voyVectorStore.renameFile does).
            const vector = this.embeddings.get(doc.id);
            this.documents.delete(doc.id);
            this.embeddings.delete(doc.id);
            moved.push({ ...doc, filePath: newPath, id: `${newPath}-${doc.chunkIndex}`, ...(vector ? { embedding: vector } : {}) });
        }
        await this.upsert(moved);
        const existingHash = this.fileChangeTracker.getTrackedFiles().get(oldPath);
        if (existingHash) {
            this.fileChangeTracker.updateHash(newPath, existingHash);
        }
        this.fileChangeTracker.removeHash(oldPath);
    }

    accepts(service: import('../embeddings/types').IEmbeddingService | null | undefined): boolean {
        return this.model.accepts(this.metadata, service);
    }

    async confirmModel(service: import('../embeddings/types').IEmbeddingService | null | undefined, vector: number[]): Promise<boolean> {
        const match = this.model.confirm(this.metadata, this.documents.values(), service, vector);
        // Notes with vectors of another model leave with their hash, so the next update takes them in properly.
        if (match.ok) for (const path of match.odd) await this.removeFile(path);
        return match.ok;
    }

    setWholeNotes(value = true): void {
        this.metadata.wholeNotes = value;
    }

    getStoredText(): Map<string, { chars: number; pieces: number; last: string }> {
        return storedText(this.documents.values());
    }

    getMetadata(): Promise<IndexMetadata> {
        return Promise.resolve({ ...this.metadata });
    }

    clear(): Promise<void> {
        this.documents.clear();
        this.embeddings.clear();
        this.fileChangeTracker.clear();
        this.metadata.totalDocuments = 0;
        this.metadata.totalNotes = 0;
        this.metadata.lastUpdated = Date.now();
        this.model.forget(this.metadata);
        return Promise.resolve();
    }

    async rebuild(documents: VectorDocument[]): Promise<void> {
        await this.clear();
        await this.upsert(documents);
    }

    async save(): Promise<void> {
        // In-memory store doesn't need to save
        // TODO: Add persistence if needed
    }

    async load(): Promise<void> {
        // In-memory store doesn't need to load
        // TODO: Add persistence if needed
    }

    async dispose(): Promise<void> {
        await this.clear();
    }

    /**
     * Get file change tracker
     */
    public getFileChangeTracker(): FileChangeTracker {
        return this.fileChangeTracker;
    }

    /**
     * Set embedding metadata
     */
    public setEmbeddingMetadata(dims: number, model: string): void {
        this.metadata.embeddingDims = dims;
        this.metadata.embeddingModel = model;
    }
}
