/**
 * RAG (Retrieval-Augmented Generation) Service
 * Retrieves relevant context from vector store and formats for LLM prompts
 */

import { TFile } from 'obsidian';
import { IVectorStore, SearchResult, VectorDocument } from './vector/types';
import { IEmbeddingService } from './embeddings/types';
import { AIOrganiserSettings } from '../core/settings';
import { isFeatureEnabled } from './featureService';
import { isKeptOutOfSearch } from './visualEmbedding/visualStart';
import { logger } from '../utils/logger';
import type { VisualRetrievalService } from './visualEmbedding/visualRetrievalService';
import type { VisualHit } from './visualEmbedding/types';
import { mergeRagContext, type RagContextItem } from './ragContextMerger';

export interface RAGContext {
    chunks: SearchResult[];
    formattedContext: string;
    sources: string[];  // Unique file paths
    totalChunks: number;
    /** Merged text+visual evidence (Phase 7, C4) — set when a visual retrieval ran.
     *  Multimodal callers feed this to `buildRagParts` (ragPayloadBuilder); the
     *  `formattedContext` string already includes the visual page TEXT (DP-1 default). */
    items?: RagContextItem[];
}

export interface RAGOptions {
    maxChunks?: number;
    includeMetadata?: boolean;
    minSimilarity?: number;
    excludeCurrentFile?: boolean;
}

/** Default minimum similarity score for filtering search results. */
const DEFAULT_MIN_SIMILARITY = 0.5;
/** Maximum characters for the focused query embedding. Matches chunk granularity (2000 char chunks). */
const QUERY_MAX_CHARS = 2500;
/** Hard ceiling for over-fetch to keep the search fast. */
const MAX_FETCH_LIMIT = 200;

/**
 * `RelatedNotesDeduper` (azure-capability-completion-v2 C20): the text-only, related-notes
 * DISPLAY deduper. Groups search hits by host `filePath` (keeping the best-scoring chunk per
 * note), excludes the query note, sorts by score, and takes the top `limit`. This is distinct
 * from the prompt-evidence `RagContextMerger` (Phase 7, dedups by evidenceId) — final RAG
 * prompt construction must NOT apply this host-note filePath dedup before evidence merging.
 * Pure + exported for direct unit testing.
 */
export function dedupeRelatedByFile(results: SearchResult[], excludePath: string, limit: number): SearchResult[] {
    const bestByFile = new Map<string, SearchResult>();
    for (const r of results) {
        if (r.document.filePath === excludePath) continue;
        const existing = bestByFile.get(r.document.filePath);
        if (!existing || r.score > existing.score) bestByFile.set(r.document.filePath, r);
    }
    return Array.from(bestByFile.values())
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
}

/**
 * Service for retrieving and formatting context for RAG
 */
export class RAGService {
    private vectorStore: IVectorStore;
    private settings: AIOrganiserSettings;
    private embeddingService: IEmbeddingService | null;
    private visualRetrieval: VisualRetrievalService | null;

    constructor(
        vectorStore: IVectorStore,
        settings: AIOrganiserSettings,
        embeddingService?: IEmbeddingService | null,
        /** Phase 7 (optional, additive): the visual lane's query side. Absent ⇒ the
         *  service is byte-identical to the text-only behavior. */
        visualRetrieval?: VisualRetrievalService | null,
    ) {
        this.vectorStore = vectorStore;
        this.settings = settings;
        this.embeddingService = embeddingService || null;
        this.visualRetrieval = visualRetrieval || null;
    }

    /**
     * Retrieve relevant context for a query
     * @param options.folderScope Restrict results to this folder (and subfolders). null = whole vault.
     */
    public async retrieveContext(
        query: string,
        currentFile?: TFile,
        options: RAGOptions & { folderScope?: string | null } = {}
    ): Promise<RAGContext> {
        const {
            maxChunks = this.settings.ragContextChunks || 5,
            includeMetadata = true,
            minSimilarity = DEFAULT_MIN_SIMILARITY,
            excludeCurrentFile = false,
            folderScope
        } = options;

        try {
            // Build folder filter predicate if needed
            const filter = (folderScope && folderScope !== '' && folderScope !== '/')
                ? (doc: VectorDocument) => doc.filePath.startsWith(folderScope + '/')
                : undefined;

            // Get embedding service from vector store and search
            const results = await this.vectorStore.searchByContent(
                query,
                this.embeddingService,
                maxChunks * 2, // Get more results for filtering
                filter
            );

            // Filter results
            let filteredResults = results.filter((r: SearchResult) => r.score >= minSimilarity);

            // Exclude current file if requested
            if (excludeCurrentFile && currentFile) {
                filteredResults = filteredResults.filter(
                    (r: SearchResult) => r.document.filePath !== currentFile.path
                );
            }

            // Limit to max chunks
            const selectedChunks = filteredResults.slice(0, maxChunks);

            // Phase 7: ADDITIVE visual evidence (graceful — empty on any unavailability).
            // C18 #2 gate: when page-text consent is off, do not even retrieve.
            let visualHits: VisualHit[] = [];
            if (this.visualRetrieval && this.settings.allowVisualPageTextInRag) {
                const vr = await this.visualRetrieval.search(query, {
                    folderScope: (folderScope && folderScope !== '/' ? folderScope : undefined) || undefined,
                    currentFile: excludeCurrentFile ? currentFile?.path : undefined,
                }, Math.min(4, maxChunks));
                // A folder can be kept out after its PDFs were read: nothing of them is used from then on.
                if (vr.ok) visualHits = vr.value.filter((h) => !isKeptOutOfSearch(this.settings, h.hostNotePath) && !isKeptOutOfSearch(this.settings, h.pdfPath));
            }
            // C4/C20: prompt evidence merges by EVIDENCE identity (never host-filePath
            // dedup). The model id is constant within one retrieval pass, so '' suffices.
            const items = mergeRagContext(selectedChunks, visualHits, '');

            // Format context for LLM (visual page TEXT appended — DP-1 default payload)
            const formattedContext = this.formatContextForPrompt(
                selectedChunks,
                includeMetadata,
                items.filter((i) => i.kind === 'attachment-page'),
            );

            // Get unique sources (visual hits contribute their HOST notes)
            const sources = Array.from(new Set([
                ...selectedChunks.map((r: SearchResult) => r.document.filePath),
                ...visualHits.map((h: VisualHit) => h.hostNotePath),
            ]));

            return {
                chunks: selectedChunks,
                formattedContext,
                sources,
                totalChunks: selectedChunks.length,
                ...(visualHits.length > 0 ? { items } : {}),
            };
        } catch (error) {
            logger.error('Search', 'Error retrieving RAG context', error);
            return {
                chunks: [],
                formattedContext: '',
                sources: [],
                totalChunks: 0
            };
        }
    }

    /**
     * Format retrieved chunks into a context string for LLM prompt
     */
    private formatContextForPrompt(
        chunks: SearchResult[],
        includeMetadata: boolean,
        visualItems: RagContextItem[] = [],
    ): string {
        if (chunks.length === 0 && visualItems.length === 0) {
            return '';
        }

        const contextParts: string[] = [
            '# Relevant Context from Vault',
            '',
            'The following information was retrieved from your vault and may be relevant to your query:',
            ''
        ];

        chunks.forEach((result, index) => {
            const doc = result.document;
            
            contextParts.push(`## Source ${index + 1}`);
            
            if (includeMetadata) {
                contextParts.push(`**File:** ${doc.filePath}`);
                contextParts.push(`**Title:** ${doc.metadata.title}`);
                // Name the source attachment when this chunk came from a note's attachment
                // (Office-XML/PDF text), not the note body (azure-capability-completion-v2 Phase 1).
                if (doc.metadata.sourceAttachment) {
                    contextParts.push(`**From attachment:** ${doc.metadata.sourceAttachment.name}`);
                }
                contextParts.push(`**Relevance Score:** ${(result.score * 100).toFixed(1)}%`);
                contextParts.push('');
            }
            
            contextParts.push('**Content:**');
            contextParts.push(doc.content);
            contextParts.push('');
            contextParts.push('---');
            contextParts.push('');
        });

        // Visual evidence (Phase 7, DP-1): page TEXT + provenance. Images are NEVER
        // carried here — they materialise only on the gated multimodal path
        // (ragPayloadBuilder, C5).
        visualItems.forEach((item, index) => {
            if (item.kind !== 'attachment-page') return;
            contextParts.push(`## Source ${chunks.length + index + 1} (attachment page)`);
            if (includeMetadata) {
                contextParts.push(`**File:** ${item.filePath}`);
                contextParts.push(`**From attachment:** ${item.sourceAttachment.name} (page ${item.page})`);
                contextParts.push(`**Relevance Score:** ${(item.score * 100).toFixed(1)}%`);
                contextParts.push('');
            }
            contextParts.push('**Content:**');
            contextParts.push(item.text || '(figure page — no extractable text)');
            contextParts.push('');
            contextParts.push('---');
            contextParts.push('');
        });

        return contextParts.join('\n');
    }

    /**
     * Build a RAG-enhanced prompt
     */
    public buildRAGPrompt(
        userQuery: string,
        context: RAGContext,
        systemPrompt?: string
    ): string {
        // Visual-only context (text chunks empty but attachment pages matched) still counts.
        if (context.totalChunks === 0 && !(context.items && context.items.length > 0)) {
            return userQuery;
        }

        const parts: string[] = [];

        // System instruction
        if (systemPrompt) {
            parts.push(systemPrompt);
            parts.push('');
        }

        // Context section
        parts.push(context.formattedContext);
        parts.push('');

        // Instruction
        parts.push('# Task');
        parts.push('');
        parts.push(`Based on the context above from the user's vault, please answer the following question:`);
        parts.push('');
        parts.push(userQuery);
        parts.push('');
        parts.push('**Important:**');
        parts.push('- Base your answer primarily on the provided context');
        parts.push('- If the context doesn\'t contain enough information, acknowledge this');
        parts.push('- Cite specific sources when possible (e.g., "According to [filename]...")');
        parts.push('- Be specific and provide actionable information');

        return parts.join('\n');
    }

    /**
     * Get related notes for a file
     * @param options.folderScope Restrict results to this folder (and subfolders). null = whole vault.
     */
    public async getRelatedNotes(
        file: TFile,
        content: string,
        maxResults: number = 5,
        options?: { folderScope?: string | null }
    ): Promise<SearchResult[]> {
        // The note's own words are the question, so a kept-out note has no related notes.
        if (isKeptOutOfSearch(this.settings, file.path)) return [];
        try {
            // Clamp a possibly-garbage caller/setting value (audit H8): a negative / zero /
            // non-integer / huge maxResults would corrupt the fetch+slice math below.
            const limit = Math.max(1, Math.min(Math.floor(maxResults) || 5, 50));
            const body = content.replace(/^---[\s\S]*?---\n?/, '');
            const title = file.basename || file.path.split('/').pop()?.replace(/\.md$/i, '') || '';
            const queryContent = `${title}\n\n${body}`.substring(0, QUERY_MAX_CHARS);

            // Build folder filter predicate (single source of truth)
            const folderScope = options?.folderScope;
            const filter = (folderScope && folderScope !== '' && folderScope !== '/')
                ? (doc: VectorDocument) => doc.filePath.startsWith(folderScope + '/')
                : undefined;

            // C20: dedup-by-file is the DISPLAY-path `RelatedNotesDeduper`. The fix for the
            // dedup-before-limit shortfall (chunks from few files crowding out unique notes —
            // now likelier with attachment chunks sharing a host's filePath) is to WIDEN the
            // fetch until we have ≥ limit unique files (or the store is exhausted / cap hit),
            // not to dedup a too-small first page.
            let fetchLimit = Math.min(limit * 5, MAX_FETCH_LIMIT);
            let deduped: SearchResult[] = [];
            for (let attempt = 0; attempt < 3; attempt++) {
                const results = await this.vectorStore.searchByContent(
                    queryContent, this.embeddingService, fetchLimit, filter,
                );
                deduped = dedupeRelatedByFile(results, file.path, limit);
                const exhausted = results.length < fetchLimit;
                if (deduped.length >= limit || fetchLimit >= MAX_FETCH_LIMIT || exhausted) break;
                fetchLimit = Math.min(fetchLimit * 2, MAX_FETCH_LIMIT);
            }
            return deduped;
        } catch (error) {
            logger.error('Search', 'Error getting related notes', error);
            return [];
        }
    }

    /**
     * Format sources for display
     */
    public formatSources(sources: string[]): string {
        if (sources.length === 0) {
            return '';
        }

        return '\n\n---\n\n**Sources:**\n' + sources.map((s, i) => `${i + 1}. [[${s}]]`).join('\n');
    }

    /**
     * Check if RAG is available
     */
    public isAvailable(): boolean {
        return isFeatureEnabled(this.settings, 'semantic-search') && this.vectorStore !== null;
    }
}
