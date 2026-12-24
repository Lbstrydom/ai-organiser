/**
 * The search index on disk, in a folder of its own (`<root>/search-index`):
 *
 * - `<time>-<random>.bin`: a part of a few MB with the text pieces and vectors (32-bit floats) of some notes. A part is never changed.
 * - `notes-a.json` and `notes-b.json`: which part holds each note, and its hash. Written in turn; the newest one that can be read counts.
 *
 * A save writes the changed notes into new parts, then the list that names them, and only then removes the parts that neither list names. So
 * a save that is cut off anywhere leaves the state of the save before it. All notes are in memory too: a part that another computer or a sync
 * service removed is written again by the next save.
 *
 * Versions up to 1.2.0 had two files, `index.voy` and `meta.json`, with every vector in both. `meta.json` is read once. Both files stay until
 * the person moves them to the trash (`oldIndexRow.ts`), so that such a version, here or on another computer, still finds its own index. It
 * never looks into the new folder.
 */
import type { App } from 'obsidian';
import { err, ok, type Result } from '../../core/result';
import { logger } from '../../utils/logger';
import type { IndexMetadata, VectorDocument } from './types';

/** Below the 5 MB per file that some sync services allow. A single note can be larger. */
const PART_BYTES = 4_000_000;
/** With more parts than this that are less than half full, they are put together. */
const SMALL_PARTS = 8;
/** An unknown part this young may belong to another computer whose list, or to a list whose part, is still on its way. */
const FOREIGN_PART_KEPT_MS = 30 * 24 * 3_600_000;
const OLD_FORM = ['index.voy', 'meta.json', 'metadata.json'] as const;
const LISTS = ['notes-a.json', 'notes-b.json'] as const;

export interface IndexState {
    metadata: IndexMetadata;
    hashes: Map<string, string>;
    notes: Map<string, VectorDocument[]>;
}

export type LoadedIndex =
    | { kind: 'none' }
    /** Something is there, but not an index that can be read. */
    | { kind: 'unreadable' }
    /** `save`: write it soon, because it came from the old form. */
    | { kind: 'read'; state: IndexState; save: boolean };

interface NoteList {
    form: 1;
    savedAt: number;
    metadata: IndexMetadata;
    /** Name and size of each part. */
    parts: Record<string, number>;
    /** Path, part (null: nothing to find in this note) and hash (null: to be taken in again). */
    notes: Array<[string, string | null, string | null]>;
}

type StoredPiece = Omit<VectorDocument, 'embedding'> & { size: number };

function encodePart(docs: VectorDocument[]): ArrayBuffer {
    const pieces = docs.map(({ embedding, ...doc }): StoredPiece => ({ ...doc, size: embedding?.length ?? 0 }));
    const head = new TextEncoder().encode(JSON.stringify(pieces));
    const start = 4 + Math.ceil(head.length / 4) * 4;
    const buffer = new ArrayBuffer(start + 4 * pieces.reduce((sum, p) => sum + p.size, 0));
    new DataView(buffer).setUint32(0, head.length, true);
    new Uint8Array(buffer, 4).set(head);
    let at = start;
    for (const { embedding } of docs) {
        if (!embedding?.length) continue;
        new Float32Array(buffer, at, embedding.length).set(embedding);
        at += 4 * embedding.length;
    }
    return buffer;
}

function decodePart(buffer: ArrayBuffer): VectorDocument[] {
    const length = new DataView(buffer).getUint32(0, true);
    const pieces = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length))) as StoredPiece[];
    let at = 4 + Math.ceil(length / 4) * 4;
    if (!pieces.every((p) => Number.isInteger(p.size) && p.size >= 0)) throw new Error('a vector has no size');
    if (at + 4 * pieces.reduce((sum, p) => sum + p.size, 0) !== buffer.byteLength) throw new Error('the vectors do not fit the text');
    return pieces.map(({ size, ...doc }) => {
        const embedding = new Float32Array(buffer.slice(at, at + 4 * size));
        at += 4 * size;
        return { ...doc, embedding };
    });
}

/** An estimate on the high side: some scripts take three bytes for each letter. */
const bytesOf = (docs: VectorDocument[]): number =>
    docs.reduce((sum, d) => sum + 4 * (d.embedding?.length ?? 0) + 3 * d.content.length + 1_000, 0);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isTextOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

function isNoteList(value: unknown): value is NoteList {
    return isRecord(value) && value.form === 1 && Number.isFinite(value.savedAt) && isRecord(value.metadata)
        && isRecord(value.parts) && Object.values(value.parts).every((bytes) => Number.isFinite(bytes)) && Array.isArray(value.notes)
        && value.notes.every((note) => Array.isArray(note) && typeof note[0] === 'string' && isTextOrNull(note[1]) && isTextOrNull(note[2]));
}

const newest = (lists: Array<NoteList | null>): NoteList | null =>
    lists.reduce((best, list) => (list && (!best || list.savedAt > best.savedAt) ? list : best), null);

export class IndexFiles {
    private readonly folder: string;
    /** The part on disk that holds each note. */
    private where = new Map<string, string>();
    /** The size of each part this session has read or written. */
    private sizes = new Map<string, number>();

    constructor(private readonly app: App, private readonly root: string) {
        this.folder = `${root}/search-index`;
    }

    /** What a load would read, for the limit on a phone. */
    async size(): Promise<number> {
        const list = newest(await this.readLists());
        return list ? Object.values(list.parts).reduce((sum, bytes) => sum + bytes, 0) : this.sizeOfOldForm();
    }

    /** The size of the files of an older version, once this form is there too; else 0. */
    async leftOver(): Promise<number> {
        return newest(await this.readLists()) ? this.sizeOfOldForm() : 0;
    }

    /** Reads this form back and counts it. Only when it is complete, the files of an older version go to the trash. */
    async trashOldForm(): Promise<Result<void>> {
        try {
            const list = newest(await this.readLists());
            const found = list && await new IndexFiles(this.app, this.root).loadParts(list);
            const pieces = found?.kind === 'read' ? [...found.state.notes.values()].reduce((sum, docs) => sum + docs.length, 0) : -1;
            if (pieces !== list?.metadata.totalDocuments) return err('index-not-complete');
            const adapter = this.app.vault.adapter;
            for (const path of await this.oldForm()) if (!await adapter.trashSystem(path)) await adapter.trashLocal(path);
            return ok(undefined);
        } catch (error) {
            logger.warn('Search', 'The files of the older search index could not be moved', error);
            return err('index-old-files-stay');
        }
    }

    private async sizeOfOldForm(): Promise<number> {
        const sizes = await Promise.all((await this.oldForm()).map(async (path) => (await this.app.vault.adapter.stat(path))?.size ?? 0));
        return sizes.reduce((sum, bytes) => sum + bytes, 0);
    }

    async load(): Promise<LoadedIndex> {
        const adapter = this.app.vault.adapter;
        const list = newest(await this.readLists());
        if (list) return this.loadParts(list);
        const old = await this.oldForm();
        const meta = old.find((p) => p.endsWith('/meta.json')) ?? old.find((p) => p.endsWith('/metadata.json'));
        if (meta) {
            try {
                return { kind: 'read', state: readOldForm(await adapter.read(meta)), save: true };
            } catch (error) {
                logger.error('Search', 'The search index of an older version could not be read', error);
            }
        }
        return { kind: old.length > 0 || (await adapter.exists(this.folder)) ? 'unreadable' : 'none' };
    }

    private async loadParts(list: NoteList): Promise<LoadedIndex> {
        const state: IndexState = { metadata: list.metadata, hashes: new Map(), notes: new Map() };
        const partOf = new Map(list.notes.map(([path, part]) => [path, part]));
        for (const [part, bytes] of Object.entries(list.parts)) {
            try {
                const buffer = await this.app.vault.adapter.readBinary(`${this.folder}/${part}`);
                if (buffer.byteLength !== bytes) throw new Error(`${buffer.byteLength} bytes instead of ${bytes}`);
                for (const doc of decodePart(buffer)) {
                    if (partOf.get(doc.filePath) !== part) continue; // A newer part holds this note.
                    const docs = state.notes.get(doc.filePath);
                    if (docs) docs.push(doc); else state.notes.set(doc.filePath, [doc]);
                    this.where.set(doc.filePath, part);
                }
                this.sizes.set(part, bytes);
            } catch (error) {
                // Its notes lose their hash below, so the next update takes them in again.
                logger.error('Search', `A part of the search index could not be read: ${part}`, error);
            }
        }
        for (const [path, part, hash] of list.notes) if (hash !== null && (part === null || state.notes.has(path))) state.hashes.set(path, hash);
        return { kind: 'read', state, save: false };
    }

    /** @param changed notes that differ from the last save. */
    async save(state: IndexState, changed: ReadonlySet<string>): Promise<void> {
        const adapter = this.app.vault.adapter;
        for (const dir of [this.root, this.folder]) if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
        const onDisk = new Set((await adapter.list(this.folder)).files.map((p) => p.slice(p.lastIndexOf('/') + 1)).filter((n) => n.endsWith('.bin')));
        const lists = await this.readLists();
        const last = newest(lists);

        const where = new Map<string, string>();
        for (const path of state.notes.keys()) {
            const part = this.where.get(path);
            if (part && !changed.has(path) && onDisk.has(part) && this.sizes.has(part)) where.set(path, part);
        }
        this.leaveSmallParts(state, where);
        for (const group of groups(state.notes, (path) => !where.has(path))) {
            const buffer = encodePart(group.flatMap((path) => state.notes.get(path) ?? []));
            const part = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}.bin`;
            this.sizes.set(part, buffer.byteLength);
            await adapter.writeBinary(`${this.folder}/${part}`, buffer);
            for (const path of group) where.set(path, part);
        }

        const list: NoteList = {
            form: 1,
            savedAt: Math.max(Date.now(), (last?.savedAt ?? 0) + 1),
            metadata: state.metadata,
            parts: Object.fromEntries([...new Set(where.values())].map((part) => [part, this.sizes.get(part) ?? 0])),
            notes: [...new Set([...state.notes.keys(), ...state.hashes.keys()])].map((path) => [path, where.get(path) ?? null, state.hashes.get(path) ?? null]),
        };
        // Over the older list, so the newer one stays good if this write is cut off.
        const slot = (lists[0]?.savedAt ?? -1) <= (lists[1]?.savedAt ?? -1) ? 0 : 1;
        await adapter.write(`${this.folder}/${LISTS[slot]}`, JSON.stringify(list));
        this.where = where;

        const other = lists[1 - slot];
        for (const part of onDisk) {
            if (part in list.parts || (other && part in other.parts)) continue;
            const foreign = !this.sizes.has(part) && Date.now() - parseInt(part, 36) < FOREIGN_PART_KEPT_MS;
            if (!foreign && await this.removeFile(`${this.folder}/${part}`)) this.sizes.delete(part);
        }
    }

    /** Many small changes leave many small parts, and parts of which little is still valid: then their notes are written together again. */
    private leaveSmallParts(state: IndexState, where: Map<string, string>): void {
        const used = new Map<string, number>();
        for (const [path, part] of where) used.set(part, (used.get(part) ?? 0) + bytesOf(state.notes.get(path) ?? []));
        const small = new Set([...used].filter(([, bytes]) => bytes < PART_BYTES / 2).map(([part]) => part));
        if (small.size <= SMALL_PARTS) return;
        for (const [path, part] of [...where]) if (small.has(part)) where.delete(path);
    }

    private async readLists(): Promise<Array<NoteList | null>> {
        return Promise.all(LISTS.map(async (name) => {
            const path = `${this.folder}/${name}`;
            try {
                if (!(await this.app.vault.adapter.exists(path))) return null;
                const list: unknown = JSON.parse(await this.app.vault.adapter.read(path));
                if (!isNoteList(list)) throw new Error('not a list of notes');
                return list;
            } catch (error) {
                logger.warn('Search', `${name} of the search index cannot be read; the other one is used`, error);
                return null;
            }
        }));
    }

    private async oldForm(): Promise<string[]> {
        const paths = OLD_FORM.map((name) => `${this.root}/${name}`);
        const there = await Promise.all(paths.map((path) => this.app.vault.adapter.exists(path)));
        return paths.filter((_, i) => there[i]);
    }

    /** What stays behind is tried again by the next save. */
    private async removeFile(path: string): Promise<boolean> {
        try {
            await this.app.vault.adapter.remove(path);
            return true;
        } catch (error) {
            logger.warn('Search', `Could not remove ${path}`, error);
            return false;
        }
    }
}

/** The notes that must be written, in groups of one part each. */
function* groups(notes: Map<string, VectorDocument[]>, wanted: (path: string) => boolean): Generator<string[]> {
    let group: string[] = [];
    let bytes = 0;
    for (const [path, docs] of notes) {
        if (!wanted(path)) continue;
        const size = bytesOf(docs);
        if (group.length > 0 && bytes + size > PART_BYTES) {
            yield group;
            group = [];
            bytes = 0;
        }
        group.push(path);
        bytes += size;
    }
    if (group.length > 0) yield group;
}

function readOldForm(json: string): IndexState {
    const data = JSON.parse(json) as { metadata: IndexMetadata; documents: Array<[string, VectorDocument]>; fileHashes?: Array<[string, string]>; changeTracker?: Array<[string, string]> };
    const notes = new Map<string, VectorDocument[]>();
    for (const [, doc] of data.documents) {
        const own = { ...doc, embedding: new Float32Array(doc.embedding ?? []) };
        const docs = notes.get(doc.filePath);
        if (docs) docs.push(own); else notes.set(doc.filePath, [own]);
    }
    return { metadata: data.metadata, hashes: new Map(data.fileHashes ?? data.changeTracker ?? []), notes };
}
