/**
 * The search index: every piece of text with its vector, in memory, and an exact search over all of them. With `files` it is also kept on disk.
 */

import { IVectorStore, VectorDocument, SearchResult, IndexMetadata, FileChangeTracker, INDEX_SCHEMA_VERSION } from './types';
import { isPeopleFile } from '../../core/peopleFiles';
import { dotProduct } from './vectorMath';
import { logger } from '../../utils/logger';
import { SimpleFileChangeTracker } from './fileChangeTracker';
import { IndexModel, storedText } from './indexModel';
import type { IndexFiles } from './indexFiles';

/** On a slow device a search over a large index takes half a second: after this time it lets the window do something else. */
const SLICE_MS = 30;
/** How often the clock is looked at: a note with thousands of pieces must not hold the app either. */
const PIECES_PER_LOOK = 256;
const SPARE = 50;

export class SimpleVectorStore implements IVectorStore {
    /** The pieces of each note, by id. */
    private notes = new Map<string, Map<string, VectorDocument>>();
    private noteOf = new Map<string, string>();
    /** Notes that differ from the last save. */
    private changed = new Set<string>();
    /** The length of each vector, so that a search only has to multiply. */
    private lengths = new Map<string, number>();
    private saving: Promise<void> = Promise.resolve();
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

    /** Told when something other than the caller changed what must be saved: a first search records the model of an older index. */
    onChange: (() => void) | null = null;

    /** @param files where the index is kept; without them it lasts for this session. */
    constructor(private readonly files: IndexFiles | null = null) {}

    private *documents(): Generator<VectorDocument> {
        for (const docs of this.notes.values()) yield* docs.values();
    }

    private put(doc: VectorDocument): void {
        this.drop(doc.id);
        const docs = this.notes.get(doc.filePath) ?? new Map<string, VectorDocument>();
        this.notes.set(doc.filePath, docs.set(doc.id, doc));
        this.noteOf.set(doc.id, doc.filePath);
        if (doc.embedding) this.lengths.set(doc.id, Math.sqrt(dotProduct(doc.embedding, doc.embedding)));
        this.changed.add(doc.filePath);
    }

    private drop(id: string): void {
        const path = this.noteOf.get(id);
        const docs = path === undefined ? undefined : this.notes.get(path);
        if (path === undefined || !docs) return;
        docs.delete(id);
        if (docs.size === 0) this.notes.delete(path);
        this.noteOf.delete(id);
        this.lengths.delete(id);
        this.changed.add(path);
    }

    private count(): void {
        this.metadata.totalDocuments = this.noteOf.size;
        this.metadata.totalNotes = this.notes.size;
        this.metadata.lastUpdated = Date.now();
    }

    upsert(documents: VectorDocument[]): Promise<void> {
        for (const doc of documents) this.put(doc.embedding ? { ...doc, embedding: Float32Array.from(doc.embedding) } : doc);
        this.count();
        // An index of an older version counts as current once a note was taken in, so that active users do not see "Index outdated" all the
        // time. Not when a piece has no vector: it cannot be found.
        if (documents.every((d) => d.embedding?.length)) this.metadata.version = INDEX_SCHEMA_VERSION;
        return Promise.resolve();
    }

    remove(ids: string[]): Promise<void> {
        for (const id of ids) this.drop(id);
        this.count();
        return Promise.resolve();
    }

    /** Folders the person keeps out of search. Nothing in them is ever a result, also while it is still in the index. */
    keptOut?: (path: string) => boolean;

    private isKeptOut(document: VectorDocument, keptOut = this.keptOut): boolean {
        const attachment = document.metadata.sourceAttachment?.path;
        return !!keptOut && (keptOut(document.filePath) || (!!attachment && keptOut(attachment)));
    }

    /** The same answer, asked once per path: a search looks at every piece of every note. */
    private keptOutOnce(): ((path: string) => boolean) | undefined {
        const ask = this.keptOut;
        if (!ask) return undefined;
        const known = new Map<string, boolean>();
        return (path) => known.get(path) ?? known.set(path, ask(path)).get(path)!;
    }

    /** Take what is in kept-out folders out of the index; answers how many notes it touched. No AI is asked. */
    async removeKeptOut(): Promise<number> {
        let touched = 0;
        for (const [path, docs] of [...this.notes]) {
            const ids = [...docs.values()].filter((d) => this.isKeptOut(d)).map((d) => d.id);
            if (ids.length === 0) continue;
            // The hash goes too, so the note is taken in again once its folder or its attachment is allowed.
            this.fileChangeTracker.removeHash(path);
            await this.remove(ids);
            touched++;
        }
        return touched;
    }

    async search(queryVector: number[], topK: number = 5, filter?: (doc: VectorDocument) => boolean): Promise<SearchResult[]> {
        const query = Float32Array.from(queryVector);
        const length = Math.sqrt(dotProduct(query, query));
        // Only the best are kept, with some to spare for what leaves the index during a pause.
        const keep = topK + SPARE;
        let found: Array<{ document: VectorDocument; score: number }> = [];
        let floor = 0;
        const best = (): typeof found => [...found].sort((a, b) => b.score - a.score).slice(0, keep);
        let since = performance.now();
        const keptOut = this.keptOutOnce();
        for (const [path, docs] of [...this.notes]) {
            // Also when an older build indexed it: the people named in meetings are never a search result.
            if (isPeopleFile(path)) continue;
            for (const [i, document] of [...docs.values()].entries()) {
                if (i % PIECES_PER_LOOK === 0 && performance.now() - since > SLICE_MS) {
                    await new Promise((resolve) => window.setTimeout(resolve, 0));
                    since = performance.now();
                }
                if (!document.embedding || this.isKeptOut(document, keptOut) || (filter && !filter(document))) continue;
                if (document.embedding.length !== query.length) continue;
                const score = dotProduct(query, document.embedding) / (length * (this.lengths.get(document.id) ?? 0));
                if (score <= floor || !Number.isFinite(score)) continue;
                found.push({ document, score });
                if (found.length < keep * 2) continue;
                found = best();
                floor = found[keep - 1].score;
            }
        }
        // Not what changed, left the index or was kept out during a pause.
        const there = best().filter(({ document: d }) => this.notes.get(d.filePath)?.get(d.id) === d && !this.isKeptOut(d));
        return there.slice(0, topK).map((r) => ({ ...r, highlightedText: `${r.document.content.substring(0, 200)}...` }));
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
        return Promise.resolve(this.notes.get(this.noteOf.get(id) ?? '')?.get(id) ?? null);
    }

    getDocumentsByFile(filePath: string): Promise<VectorDocument[]> {
        return Promise.resolve([...(this.notes.get(filePath)?.values() ?? [])]);
    }

    removeFile(filePath: string): Promise<void> {
        this.fileChangeTracker.removeHash(filePath);
        return this.remove([...(this.notes.get(filePath)?.keys() ?? [])]);
    }

    renameFile(oldPath: string, newPath: string): Promise<void> {
        // In one go: with a pause in between, an index that is emptied meanwhile would get these notes back.
        const docs = [...(this.notes.get(oldPath)?.values() ?? [])];
        for (const doc of docs) this.drop(doc.id);
        for (const doc of docs) this.put({ ...doc, filePath: newPath, id: `${newPath}-${doc.chunkIndex}` });
        this.count();
        const hash = this.fileChangeTracker.getTrackedFiles().get(oldPath);
        if (hash) this.fileChangeTracker.updateHash(newPath, hash);
        this.fileChangeTracker.removeHash(oldPath);
        return Promise.resolve();
    }

    accepts(service: import('../embeddings/types').IEmbeddingService | null | undefined): boolean {
        return this.model.accepts(this.metadata, service);
    }

    async confirmModel(service: import('../embeddings/types').IEmbeddingService | null | undefined, vector: number[]): Promise<boolean> {
        const known = this.metadata.builtWith;
        const match = this.model.confirm(this.metadata, this.documents(), service, vector);
        // Notes with vectors of another model leave with their hash, so the next update takes them in properly.
        if (match.ok) for (const path of match.odd) await this.removeFile(path);
        if (this.metadata.builtWith !== known) this.onChange?.();
        return match.ok;
    }

    setWholeNotes(value = true): void {
        this.metadata.wholeNotes = value;
    }

    getStoredText(): Map<string, { chars: number; pieces: number; last: string }> {
        return storedText(this.documents());
    }

    getMetadata(): Promise<IndexMetadata> {
        return Promise.resolve({ ...this.metadata });
    }

    clear(): Promise<void> {
        this.forgetNotes();
        this.count();
        this.metadata.version = INDEX_SCHEMA_VERSION;
        // Emptied is not new: without the person's consent it stays with the beginning of long notes, also after a restart.
        if (this.files) this.metadata.wholeNotes ??= false;
        this.model.forget(this.metadata);
        return Promise.resolve();
    }

    private forgetNotes(): void {
        for (const path of this.notes.keys()) this.changed.add(path);
        this.notes.clear();
        this.noteOf.clear();
        this.lengths.clear();
        this.fileChangeTracker.clear();
    }

    async rebuild(documents: VectorDocument[]): Promise<void> {
        await this.clear();
        await this.upsert(documents);
    }

    /** Writes the notes that changed since the last save. One save at a time. */
    save(): Promise<void> {
        const run = this.saving.then(() => this.writeFiles());
        this.saving = run.catch(() => undefined);
        return run;
    }

    private async writeFiles(): Promise<void> {
        if (!this.files) return;
        // As it is now: a note that changes during the write belongs to the next save.
        const state = {
            // A new index has said by now that it takes whole notes. Without that it must not look new at the next start.
            metadata: { ...this.metadata, wholeNotes: this.metadata.wholeNotes ?? false },
            hashes: this.fileChangeTracker.getTrackedFiles(),
            notes: new Map([...this.notes].map(([path, docs]) => [path, [...docs.values()]])),
        };
        const { changed } = this;
        this.changed = new Set();
        try {
            await this.files.save(state, changed);
        } catch (error) {
            for (const path of changed) this.changed.add(path);
            throw error;
        }
    }

    async load(): Promise<void> {
        if (!this.files) return;
        const found = await this.files.load();
        if (found.kind === 'none') this.setWholeNotes(); // A new index. One that cannot be read is not new.
        if (found.kind !== 'read') return;
        this.metadata = found.state.metadata;
        // Nothing was ever taken in. An index whose parts are lost is empty now too, but it still says how much it held.
        if (this.metadata.totalDocuments === 0 && this.metadata.wholeNotes === undefined) this.setWholeNotes();
        for (const docs of found.state.notes.values()) for (const doc of docs) this.put(doc);
        this.changed.clear();
        for (const [path, hash] of found.state.hashes) this.fileChangeTracker.updateHash(path, hash);
        this.metadata.totalDocuments = this.noteOf.size;
        this.metadata.totalNotes = this.notes.size;
        if (found.save) this.onChange?.();
    }

    /** Lets go of the memory. The service has saved what changed before this. */
    dispose(): Promise<void> {
        this.forgetNotes();
        return Promise.resolve();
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
