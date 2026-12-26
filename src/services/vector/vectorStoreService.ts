/**
 * Vector Store Service
 * Manages lifecycle of vector store, handles embeddings, and coordinates indexing
 */

import { App, TFile, EventRef, Notice, Platform, loadPdfJs } from 'obsidian';
import { IVectorStore, VectorDocument, SearchResult, FileChangeTracker, INDEX_SCHEMA_VERSION } from './types';
import { IndexFiles } from './indexFiles';
import { SimpleVectorStore } from './simpleVectorStore';
import { VISUAL_INDEX_PATH } from '../visualEmbedding/visualIndexRepository';
import { AIOrganiserSettings, isKeptOutOfSearch, searchExcludedFolders } from '../../core/settings';
import { isInsideOrEqual } from '../../core/protectedPaths';
import { createContentHash } from './hashUtils';
import type { IEmbeddingService } from '../embeddings/types';
import type { EmbeddingQueue, ChunkTask } from './embeddingQueue';
import type { Result } from '../../core/result';
import { err, ok } from '../../core/result';
import { collectAttachmentChunks, type AttachmentExtractionDeps, type AttachmentRef } from './attachmentTextIndexer';
import { extractPdfTextBounded } from '../pdf/pdfPageRenderer';
import { SingleFlightCache, computeAttachmentContentHash } from './attachmentFingerprint';
import {
    captureAttachmentHosts,
    type AttachmentConsumer,
    type AttachmentChangeEvent,
    type MetadataLinkSource,
} from '../attachmentLifecycleCoordinator';
import { detectEmbeddedContent } from '../../utils/embeddedContentDetector';
import { DocumentExtractionService } from '../documentExtractionService';
import { withoutKept } from '../../utils/keptSection';
import { chunkPlainTextAsync } from '../../utils/textChunker';
import { getTranslations } from '../../i18n';
import { logger } from '../../utils/logger';
import { excalidrawIndexParts } from '../../utils/excalidrawContent';
import { normaliseFrontmatterTags } from '../../utils/tagFrontmatter';
import { isPeopleFile, notPeopleFile } from '../../core/peopleFiles';
import { modelOf } from './indexModel';

export { INDEX_SCHEMA_VERSION } from './types';

/**
 * Search cache entry
 */
interface CacheEntry {
    results: SearchResult[];
    timestamp: number;
}

/**
 * Simple search cache with TTL
 */
class SearchCache {
    private cache = new Map<string, CacheEntry>();
    private ttl: number; // milliseconds
    private maxSize: number;

    constructor(ttlMs: number = 5 * 60 * 1000, maxSize: number = 100) {
        this.ttl = ttlMs;
        this.maxSize = maxSize;
    }

    /**
     * Get cached results for a query
     */
    get(query: string, topK: number): SearchResult[] | null {
        const key = this.makeKey(query, topK);
        const entry = this.cache.get(key);

        if (!entry) return null;

        // Check if expired
        if (Date.now() - entry.timestamp > this.ttl) {
            this.cache.delete(key);
            return null;
        }

        return entry.results;
    }

    /**
     * Store results in cache
     */
    set(query: string, topK: number, results: SearchResult[]): void {
        const key = this.makeKey(query, topK);

        // Evict oldest entries if at capacity
        if (this.cache.size >= this.maxSize) {
            const oldestKey = this.findOldestKey();
            if (oldestKey) this.cache.delete(oldestKey);
        }

        this.cache.set(key, {
            results,
            timestamp: Date.now()
        });
    }

    /**
     * Clear the cache
     */
    clear(): void {
        this.cache.clear();
    }

    /**
     * Invalidate cache entries related to a file
     */
    invalidateForFile(_filePath: string): void {
        // Clear entire cache when a file changes
        // A more sophisticated approach would track which queries include which files
        this.clear();
    }

    private makeKey(query: string, topK: number): string {
        return `${query}::${topK}`;
    }

    private findOldestKey(): string | null {
        let oldestKey: string | null = null;
        let oldestTime = Infinity;

        for (const [key, entry] of this.cache.entries()) {
            if (entry.timestamp < oldestTime) {
                oldestTime = entry.timestamp;
                oldestKey = key;
            }
        }

        return oldestKey;
    }
}

/** Attachment-chunk `chunkIndex` offset so they never collide with note body chunk
 *  indices (cosmetic ordering field; ids are the real identity). */
const ATTACHMENT_CHUNK_INDEX_BASE = 1_000_000;

/** Safety limits for one note in an index that takes in whole notes. */
const WHOLE_NOTE_MAX_CHARS = 1_000_000;
const WHOLE_NOTE_MAX_PIECES = 5_000;

/**
 * Service for managing vector store operations
 */
/** `stopped`: the index was emptied or a newer rebuild took over, so the counts are not those of a whole index. */
export interface IndexRunResult { indexed: number; failed: number; stopped?: boolean }

export class VectorStoreService implements AttachmentConsumer {
    private static readonly METADATA_PREFIX_MAX_CHARS = 200;
    private static readonly BULK_RENAME_THRESHOLD = 10;
    private static readonly RENAME_DEBOUNCE_MS = 500;
    /** While notes change, what changed is written at most this often, and when Obsidian closes. */
    private static readonly SAVE_EVERY_MS = 5 * 60_000;
    private vectorStore: IVectorStore | null = null;
    private embeddingService: IEmbeddingService | null;
    private app: App;
    private settings: AIOrganiserSettings;
    /** Lazily-built document extractor for attachment text (Phase 1). */
    private documentExtractor: DocumentExtractionService | null = null;
    /** The index or rebuild run under way; there is never more than one. */
    private bulk: { kind: 'index' | 'rebuild'; epoch: number; done: Promise<IndexRunResult> } | null = null;
    /** Raised when the index is emptied or given another embedding service: a run or an embedding that started before writes nothing after. */
    private indexEpoch = 0;
    private get isIndexing(): boolean { return this.bulk !== null; }
    private searchCache = new SearchCache();
    private fileEventRefs: EventRef[] = [];
    private loadPromise: Promise<void> | null = null;
    /** The index differs from the one on disk. */
    private unsaved = false;
    private saveTimer: number | null = null;
    private saving: Promise<void> = Promise.resolve();
    private pendingRenames: Array<{ oldPath: string; newPath: string }> = [];
    private renameTimer: number | null = null;
    private hasWarnedIndexVersion = false;
    private peopleFilesDropped = false;
    /** Plugin-scoped serializer (D4.4). When present, all embedding work routes
     *  through it (cap-1 + cooldown + foreground-gated). Optional for legacy
     *  callers / tests, which fall back to direct embedding. */
    private embeddingQueue: EmbeddingQueue | null;

    constructor(
        app: App,
        settings: AIOrganiserSettings,
        embeddingService: IEmbeddingService | null,
        embeddingQueue: EmbeddingQueue | null = null
    ) {
        this.app = app;
        this.settings = settings;
        this.embeddingService = embeddingService;
        this.embeddingQueue = embeddingQueue;
    }

    /**
     * Create and initialize a vector store
     */
    public async createVectorStore(): Promise<IVectorStore> {
        if (this.vectorStore) {
            return this.vectorStore;
        }

        try {
            // Get embedding dimensions
            const embeddingInfo = this.embeddingService?.getModelInfo?.();
            const dims = embeddingInfo?.dimensions || 1536;
            const storagePath = this.settings.pluginFolder || 'AI-Organiser';
            const t = getTranslations(this.settings.interfaceLanguage);

            if (Platform.isMobile && this.settings.mobileIndexingMode === 'disabled') {
                this.vectorStore = new SimpleVectorStore();
                return this.vectorStore;
            }

            if (Platform.isMobile) {
                const indexSizeBytes = await new IndexFiles(this.app, storagePath).size();
                const limitBytes = Math.max(1, this.settings.mobileIndexSizeLimit) * 1024 * 1024;
                if (indexSizeBytes > limitBytes) {
                    const sizeMb = Math.ceil(indexSizeBytes / (1024 * 1024));
                    const limitMb = Math.max(1, this.settings.mobileIndexSizeLimit);
                    new Notice(
                        t.messages.mobileIndexTooLarge
                            .replace('{size}', String(sizeMb))
                            .replace('{limit}', String(limitMb)),
                        5000
                    );
                    this.vectorStore = new SimpleVectorStore();
                    return this.vectorStore;
                }
            }

            const store = new SimpleVectorStore(new IndexFiles(this.app, storagePath));
            store.onChange = () => this.saveLater(); // Windows search the store directly, and a first search can record the model.
            this.vectorStore = store;

            // Set embedding metadata
            (this.vectorStore as IVectorStore & { setEmbeddingMetadata?: (dims: number, model: string) => void }).setEmbeddingMetadata?.(
                dims,
                this.settings.embeddingModel
            );

            // Try to load existing index
            if (Platform.isMobile) {
                this.startIndexLoad();
            } else {
                await this.loadStore(this.vectorStore);
            }

            logger.debug('Search', 'Search index ready');
        } catch (error) {
            logger.error('Search', 'The search index on disk cannot be used; it is kept in memory only', error);
            
            // Fallback to simple in-memory store
            this.vectorStore = new SimpleVectorStore();
            
            const embeddingInfo = this.embeddingService?.getModelInfo?.();
            if (embeddingInfo) {
                (this.vectorStore as IVectorStore & { setEmbeddingMetadata?: (dims: number, model: string) => void }).setEmbeddingMetadata?.(
                    embeddingInfo.dimensions || 1536,
                    this.settings.embeddingModel
                );
            }
        }

        // From the first search on, also by readers that ask the store itself.
        await this.dropKeptOut();
        return this.vectorStore;
    }

    /**
     * Get the current vector store instance
     */
    public getVectorStore(): IVectorStore | null {
        return this.vectorStore;
    }

    /**
     * Update embedding service and reinitialize if needed
     */
    public async updateEmbeddingService(
        embeddingService: IEmbeddingService | null,
        shouldClear: boolean = false
    ): Promise<void> {
        this.embeddingService = embeddingService;
        if (shouldClear && this.vectorStore) {
            await this.clearIndex();
            this.hasWarnedIndexVersion = false;
        }
    }

    private async loadStore(store: IVectorStore): Promise<void> {
        await store.load();
        // Search was in use before whole notes were taken in, and no index was left on disk: still the person's choice.
        if (this.settings.askBeforeWholeNotes && (await store.getMetadata()).totalDocuments === 0) store.setWholeNotes(false);
    }

    /** Empty the index. A run under way stops, and embeddings it already asked for are dropped instead of written into the empty index. */
    public async clearIndex(): Promise<void> {
        this.indexEpoch++;
        if (this.loadPromise) await this.loadPromise; // A phone loads late: what it loads must not come back after the clear.
        await this.vectorStore?.clear();
        // Stale SearchResults (perhaps of another model or size) must not survive: clear the query cache too.
        this.searchCache.clear();
        this.unsaved = true;
        await this.saveQuietly();
    }

    /**
     * Index a single note (file)
     */
    public async indexNote(file: TFile): Promise<boolean> {
        // File-event path: fire-and-forget (the queue drains in the background).
        return this.indexNoteInternal(file, false);
    }

    /**
     * Force a host-note re-index even when its OWN body content is unchanged — used when
     * one of its ATTACHMENTS changed (the body hash would otherwise short-circuit the
     * re-index and leave stale/missing attachment chunks). (azure-capability-completion-v2 Phase 1.)
     */
    public async forceReindexNote(file: TFile): Promise<boolean> {
        return this.indexNoteInternal(file, false, true);
    }

    // ── Attachment lifecycle consumer (azure-capability-completion-v2 Phase 1) ──────────
    // Registered on the AttachmentLifecycleCoordinator (C12/C16). Self-gates on
    // `indexAttachmentText` so the coordinator can dispatch unconditionally.

    async onAttachmentChanged(ev: AttachmentChangeEvent): Promise<Result<void>> {
        if (!this.settings.indexAttachmentText) return ok(undefined);
        for (const hostPath of ev.hosts) {
            const f = this.app.vault.getAbstractFileByPath(hostPath);
            if (f instanceof TFile && f.extension === 'md') await this.forceReindexNote(f);
        }
        return ok(undefined);
    }

    async purgeByAttachmentPath(path: string): Promise<Result<{ removed: number }>> {
        if (!this.settings.indexAttachmentText) return ok({ removed: 0 });
        const hosts = captureAttachmentHosts(this.getLinkSource(), path);
        for (const hostPath of hosts) {
            const f = this.app.vault.getAbstractFileByPath(hostPath);
            if (f instanceof TFile && f.extension === 'md') await this.forceReindexNote(f);
        }
        return ok({ removed: hosts.length });
    }

    /** Live Obsidian link maps as a `MetadataLinkSource` (for host capture). */
    getLinkSource(): MetadataLinkSource {
        const mc = this.app.metadataCache as unknown as {
            resolvedLinks?: Record<string, Record<string, number>>;
            unresolvedLinks?: Record<string, Record<string, number>>;
        };
        return { resolvedLinks: mc.resolvedLinks ?? {}, unresolvedLinks: mc.unresolvedLinks ?? {} };
    }

    /** Build Obsidian-bound attachment-extraction deps with a fresh single-flight cache. */
    private buildAttachmentDeps(note: TFile): AttachmentExtractionDeps {
        if (!this.documentExtractor) this.documentExtractor = new DocumentExtractionService(this.app);
        const extractor = this.documentExtractor;
        const chunkSize = this.settings.chunkSize || 2000;
        const overlap = Math.max(0, Math.min(this.settings.chunkOverlap || 0, chunkSize - 1));
        const resolve = (ref: AttachmentRef): TFile | null => {
            const f = this.app.vault.getAbstractFileByPath(ref.path);
            return f instanceof TFile ? f : null;
        };
        return {
            detect: (noteContent: string): AttachmentRef[] => {
                const det = detectEmbeddedContent(this.app, noteContent, note);
                const seen = new Set<string>();
                const refs: AttachmentRef[] = [];
                for (const item of det.items) {
                    if ((item.type !== 'document' && item.type !== 'pdf') || item.isExternal) continue;
                    const f = item.resolvedFile;
                    if (!(f instanceof TFile) || seen.has(f.path) || isKeptOutOfSearch(this.settings, f.path)) continue;
                    seen.add(f.path);
                    refs.push({ name: f.basename, path: f.path, isPdf: item.type === 'pdf', size: f.stat?.size ?? 0 });
                }
                return refs;
            },
            extractText: async (ref: AttachmentRef) => {
                const f = resolve(ref);
                if (!f) return { ok: false, error: 'attachment not found' };
                const res = await extractor.extractText(f);
                return { ok: res.success, text: res.text, error: res.error };
            },
            // Phase 4: page-bounded PDF text via pdf.js (C21). No canvas needed for text.
            extractPdfText: async (ref: AttachmentRef, budgetChars: number) => {
                const f = resolve(ref);
                if (!f) return { ok: false, error: 'attachment not found' };
                return extractPdfTextBounded(f, {
                    loadPdfJs,
                    readBinary: (file) => this.app.vault.readBinary(file),
                }, budgetChars);
            },
            contentHash: async (ref: AttachmentRef) => {
                const f = resolve(ref);
                return f ? computeAttachmentContentHash(this.app, f) : '';
            },
            chunk: (text: string) => chunkPlainTextAsync(text, { maxChars: chunkSize, overlapChars: overlap }),
            cache: new SingleFlightCache<{ text: string; contentHash: string; extractedWithBudget?: number }>(),
        };
    }

    /**
     * Shared index implementation. `awaitCompletion=true` (rebuild/indexAllNotes)
     * resolves only after the queue finishes draining THIS note's batch, so the
     * UI can truthfully report "rebuild complete" (D4.4 / R3-H2). `false`
     * (file events) returns as soon as the work is enqueued.
     */
    private async indexNoteInternal(file: TFile, awaitCompletion: boolean, force = false): Promise<boolean> {
        const epoch = this.indexEpoch;
        const service = this.embeddingService;
        try {
            if (Platform.isMobile && this.settings.mobileIndexingMode !== 'full') {
                return false;
            }

            if (!notPeopleFile(file)) return true; // never indexed, whoever asks

            // Kept out of search: also when it just moved there.
            if (isKeptOutOfSearch(this.settings, file.path)) {
                this.embeddingQueue?.removePath(file.path);
                await this.vectorStore?.removeFile(file.path);
                return true;
            }

            if (!this.vectorStore) {
                logger.warn('Search', 'Vector store not initialized');
                return false;
            }

            if (!this.embeddingService) {
                logger.warn('Search', 'Embedding service not available for indexing');
                return false;
            }

            await this.ensureIndexLoaded();
            if (this.madeByOtherModel) return false;

            // Read file content
            const content = await this.app.vault.read(file);
            // An Excalidraw drawing is indexed by its words only (the compressed blob is noise). Its
            // change identity covers every input the index is built from: the words, the embedded-files
            // list when attachment indexing is on (that list is also all the attachment collector sees),
            // and the tags (they feed the metadata prefix). Every other note: its text without what is kept for
            // later, which is `content` itself, hashed as before, when nothing is.
            const tags = this.getFileTags(file);
            const drawing = excalidrawIndexParts(content, file.path);
            const indexable = withoutKept(drawing ? drawing.text : content);
            const drawingEmbeds = drawing && this.settings.indexAttachmentText ? drawing.embeds : '';
            const contentHash = await createContentHash(
                drawing ? [indexable, drawingEmbeds, tags.join(',')].join('\u0001') : indexable
            );
            const changeTracker = this.getChangeTracker();
            const hasChanged = changeTracker ? changeTracker.hasChanged(file.path, contentHash) : true;

            // Skip if unchanged — UNLESS forced (an attachment changed while the note body
            // did not; the body hash alone would orphan the stale attachment chunks).
            if (!hasChanged && !force) {
                return true;
            }

            if (epoch !== this.indexEpoch) return false;
            if (!indexable.trim() && !drawingEmbeds) {
                await this.dropNoteDocuments(file.path, contentHash);
                return true;
            }

            // Chunk splitting with optional overlap
            const chunks = await this.piecesOf(indexable);

            const folderPath = file.parent?.path || '';
            const metadataPrefix = this.buildMetadataPrefix(file.basename, folderPath, tags);

            // Create documents and embeddings
            const documents: VectorDocument[] = [];
            for (let i = 0; i < chunks.length; i++) {
                const chunk = chunks[i];
                const chunkHash = await createContentHash(chunk);

                documents.push({
                    id: `${file.path}-${i}`,
                    filePath: file.path,
                    chunkIndex: i,
                    content: chunk,
                    metadata: {
                        title: file.basename,
                        createdTime: file.stat?.ctime || Date.now(),
                        modifiedTime: file.stat?.mtime || Date.now(),
                        contentHash: chunkHash,
                        wordCount: chunk.split(/\s+/).length,
                        tokens: Math.ceil(chunk.length / 4)
                    }
                });
            }

            // Attachment text (azure-capability-completion-v2 Phase 1, gated): extract +
            // chunk Office-XML attachments and append them as same-note documents tagged
            // `sourceAttachment`. PDFs are deferred to Phase 4. The host note replace-on-
            // upsert (persist below removes ALL of this note's docs) keeps these in sync —
            // a deleted attachment's chunks drop on the next (forced) re-index. The exception
            // is a failed collection: the stored attachment docs stay until one succeeds.
            let attachmentsFailed = false;
            if (this.settings.indexAttachmentText) {
                // A drawing's embedded files live in its Embedded Files section; hand the collector exactly
                // what the change identity covers (and never the multi-megabyte blob).
                const attRes = await collectAttachmentChunks(
                    file.path,
                    drawing ? `${indexable}\n${drawingEmbeds}` : indexable,
                    this.settings.maxAttachmentCharsPerNote || 50_000,
                    this.buildAttachmentDeps(file),
                );
                if (attRes.ok) {
                    for (const ac of attRes.value.chunks) {
                        documents.push({
                            id: ac.id,
                            filePath: file.path,
                            chunkIndex: ATTACHMENT_CHUNK_INDEX_BASE + documents.length,
                            content: ac.content,
                            metadata: {
                                title: file.basename,
                                createdTime: file.stat?.ctime || Date.now(),
                                modifiedTime: file.stat?.mtime || Date.now(),
                                contentHash: ac.attachment.contentHash,
                                wordCount: ac.content.split(/\s+/).length,
                                tokens: Math.ceil(ac.content.length / 4),
                                sourceAttachment: { ...ac.attachment },
                            },
                        });
                    }
                    if (attRes.value.skipped.length > 0) {
                        logger.debug('Search', `Attachment indexing for ${file.path}: ${attRes.value.skipped.length} skipped`, attRes.value.skipped);
                    }
                } else {
                    attachmentsFailed = true;
                    logger.warn('Search', `Attachment collection failed for ${file.path}; keeping existing attachment documents`, attRes.error);
                }
            }

            // A drawing with no words and no extractable attachment text has nothing to embed:
            // drop its stale documents and record the new identity. A FAILED attachment collection is
            // not "no attachment text": keep what is indexed and leave the identity unrecorded so the
            // next pass retries.
            if (drawing && documents.length === 0) {
                if (attachmentsFailed) {
                    changeTracker?.removeHash(file.path); // a forced re-index may hold a matching one
                    return false;
                }
                if (epoch !== this.indexEpoch) return false;
                await this.dropNoteDocuments(file.path, contentHash);
                return true;
            }

            // Persistence step (shared by the queue path and the direct
            // fallback): assign embeddings, swap old docs for new, update the
            // note hash + cache. Runs only AFTER a successful embed so a failed
            // embed never marks the note up-to-date.
            const persist = async (embeddings: number[][]): Promise<void> => {
                if (!this.vectorStore || epoch !== this.indexEpoch) return;
                // Another model took over while this note waited: its vectors do not belong together. Not recorded, so it is tried again.
                if (modelOf(service) !== modelOf(this.embeddingService)) return;
                const real = embeddings.find((e) => e?.length > 0);
                if (real && !await this.vectorStore.confirmModel(service, real)) return;
                for (let i = 0; i < documents.length; i++) {
                    documents[i].embedding = embeddings[i] || [];
                }
                const oldDocs = await this.vectorStore.getDocumentsByFile(file.path);
                if (epoch !== this.indexEpoch) return;
                // A failed collection is not "no attachments": replace only the note's own text.
                const replaced = attachmentsFailed
                    ? oldDocs.filter(d => !d.metadata?.sourceAttachment)
                    : oldDocs;
                if (replaced.length > 0) {
                    await this.vectorStore.remove(replaced.map(d => d.id));
                }
                if (documents.length > 0) {
                    await this.vectorStore.upsert(documents);
                    // Incomplete: leave no identity (a forced re-index may hold a matching one) so the next pass retries.
                    if (attachmentsFailed) changeTracker?.removeHash(file.path);
                    else changeTracker?.updateHash(file.path, contentHash);
                    this.searchCache.invalidateForFile(file.path);
                }
                this.saveLater();
            };

            // Queue path (D4.4): split into chunk tasks and enqueue. One note =
            // one batch; the queue serializes + cooldown/foreground-gates it.
            if (this.embeddingQueue) {
                const tasks: ChunkTask[] = documents.map((doc, i) => ({
                    path: file.path,
                    chunkIndex: i,
                    text: metadataPrefix + doc.content,
                }));
                const completion = this.embeddingQueue.enqueue(tasks, persist);
                if (awaitCompletion) await completion;
                return true;
            }

            // Direct fallback (no queue — legacy callers / tests).
            const embeddingResult = await this.embeddingService.batchGenerateEmbeddings(
                documents.map(doc => metadataPrefix + doc.content)
            );

            if (!embeddingResult.success || !embeddingResult.embeddings) {
                logger.warn('Search', `Failed to generate embeddings for note ${file.path}`, embeddingResult.error);
                return false;
            }

            if (embeddingResult.embeddings.length !== documents.length) {
                logger.warn('Search', `Embedding count mismatch for note ${file.path}`);
            }

            await persist(embeddingResult.embeddings);
            return true;
        } catch (error) {
            logger.error('Search', `Error indexing note ${file.path}`, error);
            return false;
        }
    }

    /** The text of a note in pieces: the whole note, or its beginning when the person has not agreed yet to send more of an older index. */
    private async piecesOf(text: string): Promise<string[]> {
        const size = this.settings.chunkSize || 2000;
        const overlap = Math.max(0, Math.min(this.settings.chunkOverlap || 0, size - 1));
        const most = this.settings.maxChunksPerNote;
        if (!(await this.vectorStore?.getMetadata())?.wholeNotes) return this.splitIntoChunks(text.slice(0, most * size), size, overlap).slice(0, most);
        const longest = Math.max(WHOLE_NOTE_MAX_CHARS, most * size);
        // An overlap of nearly a whole piece would send the note many times over.
        // A piece that is there already adds nothing to find.
        const pieces = [...new Set(this.splitIntoChunks(text.slice(0, longest), size, Math.min(overlap, Math.floor(size / 2))))];
        const kept = pieces.slice(0, Math.max(WHOLE_NOTE_MAX_PIECES, most));
        if (text.length > longest || kept.length < pieces.length) logger.warn('Search', `Only the first part of a note of ${text.length} characters is indexed (${kept.length} pieces)`);
        return kept;
    }

    /** The files of an older version that this one does not need any more: their size, and the way to the trash. */
    public get oldFiles(): { size: () => Promise<number>; trash: () => Promise<Result<void>> } {
        const places = [this.settings.pluginFolder || 'AI-Organiser', VISUAL_INDEX_PATH].map((root) => new IndexFiles(this.app, root));
        return {
            size: async () => (await Promise.all(places.map((place) => place.leftOver()))).reduce((sum, bytes) => sum + bytes, 0),
            trash: async () => {
                for (const place of places) {
                    if (await place.leftOver() === 0) continue;
                    const moved = await place.trashOldForm();
                    if (!moved.ok) return moved;
                }
                return ok(undefined);
            },
        };
    }

    /** False on a phone or tablet that only searches. */
    public get canIndexHere(): boolean {
        return !Platform.isMobile || this.settings.mobileIndexingMode === 'full';
    }

    /** True when it is known that another model made the index: nothing is taken in or found until it is built again. */
    public get madeByOtherModel(): boolean {
        return !!this.vectorStore && !!this.embeddingService && !this.vectorStore.accepts(this.embeddingService);
    }

    private cutOffScan: Promise<Result<TFile[] | null>> | null = null;
    private cutOffFound: { at: number; notes: TFile[] } | null = null;

    /** The notes of which only the beginning is in the index; null when the index takes in whole notes. Two windows that ask at once share one look. */
    public longNotesCutOff(): Promise<Result<TFile[] | null>> {
        this.cutOffScan ??= this.findCutOffNotes()
            .then((notes) => ok(notes), (error: unknown) => {
                logger.error('Search', 'Could not look for long notes', error);
                return err<TFile[] | null>('index-notes-unreadable');
            })
            .finally(() => { this.cutOffScan = null; });
        return this.cutOffScan;
    }

    private async findCutOffNotes(): Promise<TFile[] | null> {
        await this.ensureIndexLoaded();
        const store = this.vectorStore;
        if (!store) return null;
        const { wholeNotes, totalDocuments, lastUpdated } = await store.getMetadata();
        // Nothing stored and no record: an index that could not be read, or a phone that keeps none. There is nothing to offer then.
        if (wholeNotes ?? totalDocuments === 0) return null;
        // A changed note is taken in again, which changes the index: until then the last look still holds.
        if (this.cutOffFound?.at === lastUpdated) return this.cutOffFound.notes;
        const cut: TFile[] = [];
        for (const [path, stored] of store.getStoredText()) {
            const file = this.app.vault.getFileByPath(path);
            // One piece and a file that is not larger: complete. With more pieces the overlap they were cut with is not known, so the note is read.
            if (!file || (stored.pieces === 1 && (file.stat?.size ?? Infinity) <= stored.chars)) continue;
            // A note that cannot be read now counts as cut off, so a later update tries it again.
            const content = await this.app.vault.cachedRead(file).catch(() => null);
            const text = content === null ? null : withoutKept(excalidrawIndexParts(content, path)?.text ?? content);
            // Complete when the last piece is the end of the note. When the same text also stands earlier in the note, that proves nothing.
            if (text === null || text.indexOf(stored.last) !== text.length - stored.last.length) cut.push(file);
        }
        this.cutOffFound = { at: lastUpdated, notes: cut };
        return cut;
    }

    /**
     * The person agreed: take in whole notes from now on, and the notes that were cut off now. The consent and the list of what is left (notes
     * without a hash) are saved together before anything is sent, so an interrupted run is finished by the next update.
     */
    public async includeWholeNotes(agreed?: () => Promise<void>): Promise<Result<IndexRunResult>> {
        // A run under way would be joined, and it may be past these notes already.
        await this.bulk?.done.catch(() => undefined);
        const found = await this.longNotesCutOff();
        if (!found.ok) return found;
        const cut = found.value;
        if (this.madeByOtherModel) return err('search-index-other-model');
        if (!cut || !this.vectorStore || !this.embeddingService || !this.canIndexHere) return err('index-notes-unreadable');
        const store = this.vectorStore;
        try {
            store.setWholeNotes();
            this.unsaved = true;
            for (const file of cut) this.getChangeTracker()?.removeHash(file.path);
            await this.saveIndex().catch((error: unknown) => {
                store.setWholeNotes(false);
                throw error;
            });
            // Before the long run, which can be cut short. The index itself holds the choice already.
            await agreed?.().catch((error: unknown) => logger.error('Search', 'The choice for whole notes could not be saved in the settings', error));
            return ok(await this.indexVault());
        } catch (error) {
            logger.error('Search', 'Including whole notes failed', error);
            return err('index-rebuild-failed');
        }
    }

    /** A note with nothing to embed: drop its stored documents, forget stale results, record the new identity. */
    private async dropNoteDocuments(path: string, contentHash: string): Promise<void> {
        if (!this.vectorStore) return;
        const oldDocs = await this.vectorStore.getDocumentsByFile(path);
        if (oldDocs.length > 0) {
            await this.vectorStore.remove(oldDocs.map(d => d.id));
            this.searchCache.invalidateForFile(path);
        }
        this.getChangeTracker()?.updateHash(path, contentHash);
        this.saveLater();
    }

    /** The notes that a whole index holds, and so what a rebuild sends. */
    notesToIndex(): TFile[] {
        return this.app.vault.getMarkdownFiles().filter(notPeopleFile).filter((file) => !isKeptOutOfSearch(this.settings, file.path));
    }

    /**
     * Shared indexing loop. Both indexVault() and rebuildVault() use this.
     */
    private async indexAllNotes(epoch: number): Promise<IndexRunResult> {
        let indexed = 0, failed = 0;
        for (const file of this.notesToIndex()) {
            if (epoch !== this.indexEpoch) return { indexed, failed, stopped: true };
            // Await the queue's per-batch completion (R3-H2) so a rebuild only
            // reports done once every note has actually drained.
            const success = await this.indexNoteInternal(file, true);
            if (success) indexed++; else failed++;
        }
        return epoch === this.indexEpoch ? { indexed, failed } : { indexed, failed, stopped: true };
    }

    /**
     * Start a run, or join the one that already does this. An update joins any current run. A rebuild joins a current rebuild and stops
     * anything else: side by side, one run would empty what the other had just paid to embed.
     */
    private runAlone(kind: 'index' | 'rebuild', work: (epoch: number) => Promise<IndexRunResult>): Promise<IndexRunResult> {
        const now = this.bulk;
        if (now && now.epoch === this.indexEpoch && (kind === 'index' || now.kind === 'rebuild')) return now.done;
        if (kind === 'rebuild') this.indexEpoch++;
        const epoch = this.indexEpoch;
        const done = (async (): Promise<IndexRunResult> => {
            // Its failure belongs to whoever started it.
            if (now) await now.done.catch(() => undefined);
            if (epoch !== this.indexEpoch) return { indexed: 0, failed: 0, stopped: true };
            return work(epoch);
        })().finally(() => { if (this.bulk?.done === done) this.bulk = null; });
        this.bulk = { kind, epoch, done };
        return done;
    }

    /**
     * Incremental index — skips unchanged files via hash check.
     */
    public async indexVault(): Promise<IndexRunResult> {
        if (!this.vectorStore) {
            logger.warn('Search', 'Vector store not initialized');
            return { indexed: 0, failed: 0 };
        }

        if (Platform.isMobile && this.settings.mobileIndexingMode !== 'full') {
            return { indexed: 0, failed: 0 };
        }

        const result = await this.runAlone('index', async (epoch) => {
            await this.ensureIndexLoaded();
            return this.indexAllNotes(epoch);
        });
        await this.saveQuietly();
        return result;
    }

    /**
     * Full rebuild — clears index, re-embeds all files, stamps version.
     */
    public async rebuildVault(): Promise<IndexRunResult> {
        if (!this.vectorStore || !this.embeddingService) {
            return { indexed: 0, failed: 0 };
        }

        if (Platform.isMobile && this.settings.mobileIndexingMode !== 'full') {
            return { indexed: 0, failed: 0 };
        }

        const result = await this.runAlone('rebuild', async (epoch) => {
            // Must wait for any in-progress load (mobile deferred load) before clearing
            await this.ensureIndexLoaded();
            if (epoch !== this.indexEpoch || !this.vectorStore) return { indexed: 0, failed: 0, stopped: true };
            // Clear everything — index data, change tracker, version
            await this.vectorStore.clear();
            this.unsaved = true;
            this.searchCache.clear();
            // After clear(), FileChangeTracker is empty → every indexNote() re-embeds
            const result = await this.indexAllNotes(epoch);
            // Version is already stamped by upsert() inside indexNote()
            if (!result.stopped) this.hasWarnedIndexVersion = false;
            return result;
        });
        await this.saveQuietly();
        return result;
    }

    /**
     * Remove note from index
     */
    public async removeNote(file: TFile): Promise<void> {
        // Drop any in-flight queued chunks for this path (R2-M1) so a deleted
        // note isn't embedded + re-persisted after removal.
        this.embeddingQueue?.removePath(file.path);
        if (this.vectorStore) {
            await this.ensureIndexLoaded();
            await this.vectorStore.removeFile(file.path);
            // Invalidate cache when content removed
            this.searchCache.invalidateForFile(file.path);
            this.saveLater();
        }
    }

    /**
     * Handle note rename
     */
    public async renameNote(oldPath: string, newPath: string): Promise<void> {
        if (!this.vectorStore) return;

        await this.ensureIndexLoaded();

        // An index of another model takes nothing in, so there the note only moves.
        if (this.embeddingService && !this.madeByOtherModel) {
            // Cancel any queued chunks under the OLD path (R2-M1) before re-indexing.
            this.embeddingQueue?.removePath(oldPath);
            await this.vectorStore.removeFile(oldPath);
            const file = this.app.vault.getFileByPath(newPath);
            if (file instanceof TFile) {
                await this.indexNote(file);
            }
        } else {
            await this.moveDocuments(oldPath, newPath);
        }

        this.searchCache.clear();
    }

    /** A note that now has the name of a people file leaves the index instead of moving in it. */
    private async moveDocuments(oldPath: string, newPath: string): Promise<void> {
        if (isPeopleFile(newPath)) await this.vectorStore?.removeFile(oldPath);
        else await this.vectorStore?.renameFile(oldPath, newPath);
        this.saveLater();
    }

    public queueRenameNote(oldPath: string, newPath: string): void {
        this.pendingRenames.push({ oldPath, newPath });

        if (this.renameTimer) {
            window.clearTimeout(this.renameTimer);
        }

        this.renameTimer = window.setTimeout(() => {
            void this.flushRenames();
        }, VectorStoreService.RENAME_DEBOUNCE_MS);
    }

    private async flushRenames(): Promise<void> {
        const batch = [...this.pendingRenames];
        this.pendingRenames = [];
        this.renameTimer = null;

        if (batch.length === 0 || !this.vectorStore) {
            return;
        }

        await this.ensureIndexLoaded();

        if (batch.length > VectorStoreService.BULK_RENAME_THRESHOLD) {
            new Notice(
                `${batch.length} notes moved. Run "Update Changed Files" in Manage Index to re-embed with updated paths.`,
                10000
            );
            for (const { oldPath, newPath } of batch) {
                await this.moveDocuments(oldPath, newPath);
            }
            this.searchCache.clear();
            return;
        }

        for (const { oldPath, newPath } of batch) {
            await this.renameNote(oldPath, newPath);
        }
    }

    /**
     * Register file event handlers for automatic indexing
     */
    public registerFileEventHandlers(): void {
        this.unregisterFileEventHandlers();
        if (Platform.isMobile && this.settings.mobileIndexingMode !== 'full') {
            return;
        }
        // Listen for file creation
        this.fileEventRefs.push(this.app.vault.on('create', async (file) => {
            if (file instanceof TFile && file.extension === 'md' && !this.isIndexing) {
                await this.indexNote(file);
            }
        }));

        // Listen for file modification
        this.fileEventRefs.push(this.app.vault.on('modify', async (file) => {
            if (file instanceof TFile && file.extension === 'md' && !this.isIndexing) {
                await this.indexNote(file);
            }
        }));

        // Listen for file deletion
        this.fileEventRefs.push(this.app.vault.on('delete', async (file) => {
            if (file instanceof TFile && file.extension === 'md' && !this.isIndexing) {
                await this.removeNote(file);
            }
        }));

        // Listen for file rename
        this.fileEventRefs.push(this.app.vault.on('rename', (file, oldPath) => {
            if (file instanceof TFile && file.extension === 'md' && !this.isIndexing) {
                this.queueRenameNote(oldPath, file.path);
            }
        }));
    }

    /**
     * Unregister file event handlers
     */
    public unregisterFileEventHandlers(): void {
        if (this.fileEventRefs.length === 0) return;

        for (const ref of this.fileEventRefs) {
            this.app.vault.offref(ref);
        }
        this.fileEventRefs = [];
    }

    /**
     * Search by query string (with caching)
     */
    public async search(query: string, topK: number = 5): Promise<SearchResult[]> {
        if (!this.vectorStore) {
            return [];
        }

        await this.ensureIndexLoaded();

        // Check cache first
        const cached = this.searchCache.get(query, topK);
        if (cached) {
            return cached;
        }

        // Perform search
        const results = await this.vectorStore.searchByContent(query, this.embeddingService, topK);

        // Cache results
        this.searchCache.set(query, topK, results);

        return results;
    }

    /**
     * Clear the search cache
     */
    public clearSearchCache(): void {
        this.searchCache.clear();
    }

    /**
     * Get indexing status
     */
    public isCurrentlyIndexing(): boolean {
        return this.isIndexing;
    }

    /**
     * Manually save the vector store to disk
     */
    public saveIndex(): Promise<void> {
        const save = this.saving.then(async () => {
            this.clearSaveTimer();
            if (!this.unsaved || !this.vectorStore) return;
            await this.ensureIndexLoaded();
            this.unsaved = false; // Before the write: a note that changes meanwhile is saved the next time.
            try {
                await this.vectorStore?.save();
            } catch (error) {
                this.unsaved = true;
                throw error;
            }
        });
        this.saving = save.catch(() => undefined);
        return save;
    }

    /** Without a saved index every note is sent again at the next start; a failure is tried again later. */
    private async saveQuietly(): Promise<void> {
        await this.saveIndex().catch((error: unknown) => {
            logger.error('Search', 'The search index could not be saved', error);
            this.saveLater();
        });
    }

    private saveLater(): void {
        if (!this.canIndexHere) return; // A phone that only searches never writes the index, which other devices use too.
        this.unsaved = true;
        this.saveTimer ??= window.setTimeout(() => void this.saveQuietly(), VectorStoreService.SAVE_EVERY_MS);
    }

    private clearSaveTimer(): void {
        if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
        this.saveTimer = null;
    }

    /**
     * Cleanup and dispose resources
     */
    public async dispose(): Promise<void> {
        // NOTE: the embeddingQueue is a plugin-scoped singleton (D4.4) — it is
        // disposed ONLY from the plugin's onunload, never here (this dispose
        // runs on settings re-init and would permanently kill the queue).
        this.unregisterFileEventHandlers();
        if (this.freedTimer !== null) window.clearTimeout(this.freedTimer);
        this.searchCache.clear();
        this.indexEpoch++;
        if (this.vectorStore) {
            await this.saveQuietly();
            this.clearSaveTimer();
            await this.vectorStore?.dispose();
            this.vectorStore = null;
        }
    }

    private getChangeTracker(): FileChangeTracker | null {
        return this.vectorStore?.getFileChangeTracker?.() || null;
    }

    private startIndexLoad(): void {
        if (!this.vectorStore || this.loadPromise) {
            return;
        }
        this.loadPromise = this.loadStore(this.vectorStore)
            .catch((error) => {
                logger.error('Search', 'Failed to load vector index', error);
            })
            .finally(() => {
                this.loadPromise = null;
            });
    }

    private async ensureIndexLoaded(): Promise<void> {
        if (this.loadPromise) {
            await this.loadPromise;
        }

        await this.checkIndexVersion();
        await this.dropPeopleFiles();
        await this.dropKeptOut();
    }

    /** The list of kept-out folders that the index was last cleared for. */
    private keptOutApplied: string | null = null;

    /** After the settings changed: what is newly kept out leaves the index now. */
    public async applyKeptOut(): Promise<void> {
        await this.ensureIndexLoaded();
    }

    private async dropKeptOut(): Promise<void> {
        const store = this.vectorStore;
        if (!(store instanceof SimpleVectorStore)) return;
        store.keptOut = (path) => isKeptOutOfSearch(this.settings, path);
        if (this.loadPromise) return; // still loading: cleared once it is there
        const folders = searchExcludedFolders(this.settings);
        const now = JSON.stringify(folders);
        if (now === this.keptOutApplied) return;
        const before = this.keptOutApplied === null ? [] : JSON.parse(this.keptOutApplied) as string[];
        this.keptOutApplied = now;
        this.searchCache.clear();
        // What waits to be embedded for a note that is now kept out is not sent any more.
        for (const file of this.app.vault.getMarkdownFiles()) {
            if (isKeptOutOfSearch(this.settings, file.path)) this.embeddingQueue?.removePath(file.path);
        }
        const removed = await store.removeKeptOut();
        if (removed > 0) {
            logger.debug('Search', `Notes taken out of the index because their folder is kept out of search: ${removed}`);
            this.saveLater();
        }
        // Allowed again: taken in where notes are indexed as they change, else by the next update. Not at once: the list is saved
        // while it is typed, and a half-typed folder name would send everything in the folder.
        for (const folder of before) if (folder !== '' && !folders.includes(folder)) this.freed.add(folder);
        if (this.freedTimer !== null) window.clearTimeout(this.freedTimer);
        this.freedTimer = this.freed.size === 0 ? null : window.setTimeout(() => this.indexFreed(), VectorStoreService.FREED_WAIT_MS);
    }

    private static readonly FREED_WAIT_MS = 30_000;
    private readonly freed = new Set<string>();
    private freedTimer: number | null = null;

    private indexFreed(): void {
        const freed = [...this.freed];
        this.freed.clear();
        this.freedTimer = null;
        if (this.fileEventRefs.length === 0) return;
        const isFreed = (path: string): boolean => freed.some((folder) => isInsideOrEqual(path, folder));
        for (const file of this.notesToIndex()) {
            if (isFreed(file.path)) void this.indexNote(file);
            // Its own text did not change, but an attachment in it may be read again.
            else if (this.settings.indexAttachmentText && Object.keys(this.app.metadataCache?.resolvedLinks[file.path] ?? {}).some((target) => !target.endsWith('.md') && isFreed(target))) void this.forceReindexNote(file);
        }
    }

    /** Once per session: people files an older version indexed leave the index. Until that works, search results leave them out (the stores do). */
    private async dropPeopleFiles(): Promise<void> {
        if (!this.vectorStore || this.peopleFilesDropped) return;
        this.peopleFilesDropped = true;
        try {
            for (const f of this.app.vault.getMarkdownFiles().filter((m) => isPeopleFile(m.path))) {
                if ((await this.vectorStore.getDocumentsByFile(f.path)).length === 0) continue;
                await this.vectorStore.removeFile(f.path);
                this.searchCache.invalidateForFile(f.path);
            }
        } catch (e) {
            this.peopleFilesDropped = false;
            logger.warn('Search', 'People files could not be taken out of the index yet', e);
        }
    }

    private async checkIndexVersion(): Promise<void> {
        if (!this.vectorStore || this.hasWarnedIndexVersion) {
            return;
        }

        const metadata = await this.vectorStore.getMetadata();
        if (metadata?.version !== INDEX_SCHEMA_VERSION) {
            this.hasWarnedIndexVersion = true;

            if (this.settings.autoIndexNewNotes && this.embeddingService) {
                logger.debug('Search', `Index version ${metadata?.version ?? 'unknown'} outdated — auto-rebuilding to ${INDEX_SCHEMA_VERSION}...`);
                new Notice('Index outdated — rebuilding automatically...', 4000);
                // Run rebuild in background so it doesn't block the current operation
                void this.rebuildVault().then(result => {
                    if (result.indexed > 0 && !result.stopped) {
                        new Notice(`Index rebuilt: ${result.indexed} notes indexed`, 4000);
                    }
                }).catch(err => {
                    logger.error('Search', 'Auto-rebuild failed', err);
                    new Notice('Index auto-rebuild failed. Rebuild manually via settings.', 5000);
                });
            } else {
                const msg = `Vector index version ${metadata?.version ?? 'unknown'} is outdated (current: ${INDEX_SCHEMA_VERSION}). Rebuild it in the settings of AI Organiser: Search and chat, Search index.`;
                logger.warn('Search', msg);
                new Notice(msg, 10000);
            }
        }
    }

    private splitIntoChunks(content: string, chunkSize: number, overlap: number): string[] {
        if (chunkSize <= 0) {
            return [];
        }

        const chunks: string[] = [];
        let start = 0;

        while (start < content.length) {
            const end = Math.min(start + chunkSize, content.length);
            chunks.push(content.substring(start, end));

            if (end >= content.length) {
                break;
            }

            start = Math.max(0, end - overlap);
        }

        return chunks;
    }

    private buildMetadataPrefix(title: string, folderPath: string, tags: string[]): string {
        const parts: string[] = [];
        if (title) parts.push(`Title: ${title}`);
        if (folderPath) parts.push(`Path: ${folderPath}`);
        if (tags.length > 0) parts.push(`Tags: ${tags.join(', ')}`);

        let prefix = parts.join('\n');
        if (prefix.length > VectorStoreService.METADATA_PREFIX_MAX_CHARS) {
            prefix = prefix.substring(0, VectorStoreService.METADATA_PREFIX_MAX_CHARS);
        }

        return prefix ? `${prefix}\n---\n` : '';
    }

    private getFileTags(file: TFile): string[] {
        const cache = this.app.metadataCache.getFileCache(file);
        if (!cache) return [];

        const tags: string[] = [];
        // Defensive coercion: frontmatter is user-authored YAML, so values
        // may be numbers (`tags: 2026`), null entries, or single non-array
        // values. See src/utils/tagFrontmatter.ts for the failure modes
        // this guards against.
        tags.push(...normaliseFrontmatterTags(cache.frontmatter?.tags));

        if (cache.tags) {
            tags.push(...cache.tags.map(tag => tag.tag.replace(/^#/, '')));
        }

        return [...new Set(tags)].filter(Boolean);
    }
}
