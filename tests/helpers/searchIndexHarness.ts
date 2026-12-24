/**
 * The real search index service and store, with the vault, the disk and the AI service in memory. `restart()` saves, forgets
 * everything in memory and loads from the "disk" again. Callers mock `obsidian` (mocks are hoisted per test file).
 */
import { vi } from 'vitest';
import { VectorStoreService } from '../../src/services/vector/vectorStoreService';
import type { IVectorStore } from '../../src/services/vector/types';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../../src/core/settings';
import { App, createTFile } from '../mocks/obsidian';

vi.stubGlobal('window', globalThis);

export interface FakeModel { provider: string; model: string; size: number }
export const CLOUD: FakeModel = { provider: 'openai', model: 'cloud-model', size: 8 };
export const LOCAL: FakeModel = { provider: 'local-onnx', model: 'local-model', size: 4 };

/** A vector that depends on the words, so a search finds the piece with the same word. */
function vectorOf(text: string, size: number): number[] {
    const vector = new Array<number>(size).fill(0.01);
    // Two texts never get the same vector; two equal texts do.
    let mark = 7;
    for (const char of text) mark = (mark * 31 + char.charCodeAt(0)) % 1_000_003;
    for (let i = 0; i < size; i++) vector[i] += Math.abs(Math.sin(mark * (i + 1))) / 100;
    for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) vector[(word.charCodeAt(0) + word.length) % size] += 1;
    return vector;
}

export function makeIndex(settings: Partial<AIOrganiserSettings> = {}) {
    const disk = new Map<string, string | ArrayBuffer>();
    const size = (p: string): number => { const d = disk.get(p); return typeof d === 'string' ? d.length : d?.byteLength ?? 0; };
    const notes = new Map<string, string>();
    /** Every text sent to an AI service, with the model it went to. */
    const sent: { model: string; text: string }[] = [];
    const files = new Map<string, ReturnType<typeof createTFile>>();
    const app = new App();
    app.vault.adapter = {
        exists: async (p: string) => [...disk.keys()].some((k) => k === p || k.startsWith(`${p}/`)),
        read: async (p: string) => String(disk.get(p) ?? ''),
        trashSystem: async (p: string) => disk.delete(p),
        readBinary: async (p: string) => { const d = disk.get(p); if (!(d instanceof ArrayBuffer)) throw new Error('gone'); return d; },
        writeBinary: async (p: string, d: ArrayBuffer) => { disk.set(p, d); }, remove: async (p: string) => { disk.delete(p); },
        list: async (p: string) => ({ files: [...disk.keys()].filter((k) => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes('/')), folders: [] }),
        write: async (p: string, d: string) => { disk.set(p, d); }, mkdir: async () => undefined, stat: async (p: string) => (disk.has(p) ? { size: size(p) } : null),
    };
    const read = async (f: { path: string }): Promise<string> => {
        const text = notes.get(f.path);
        if (text === undefined) throw new Error('gone');
        return text;
    };
    app.vault.read = read;
    (app.vault as unknown as { cachedRead: typeof read }).cachedRead = vi.fn(read);
    app.vault.getMarkdownFiles = () => [...files.values()];
    (app.vault as unknown as { getFileByPath: (p: string) => unknown }).getFileByPath = (p) => files.get(p) ?? null;

    const serviceFor = (m: FakeModel) => ({
        maxBatchSize: 100,
        generateEmbedding: vi.fn(async (text: string) => {
            sent.push({ model: m.model, text });
            return { success: true, embedding: vectorOf(text, m.size) };
        }),
        batchGenerateEmbeddings: vi.fn(async (texts: string[]) => {
            for (const text of texts) sent.push({ model: m.model, text });
            return { success: true, embeddings: texts.map((t) => vectorOf(t, m.size)), totalTokens: 1 };
        }),
        getModelInfo: () => ({ provider: m.provider, model: m.model, dimensions: m.size, maxTokens: 512 }),
        dispose: async () => undefined,
    });

    const all = { ...DEFAULT_SETTINGS, chunkSize: 100, chunkOverlap: 10, maxChunksPerNote: 3, autoIndexNewNotes: false, ...settings } as AIOrganiserSettings;
    const h = {
        app, disk, notes, sent, files, settings: all, serviceFor,
        service: null as unknown as VectorStoreService,
        store: null as unknown as IVectorStore,
        setNote(path: string, text: string) {
            notes.set(path, text);
            const file = files.get(path) ?? createTFile(path);
            (file as unknown as { stat: unknown }).stat = { size: text.length, ctime: 1, mtime: 1 };
            files.set(path, file);
            return file;
        },
        async start(model: FakeModel | null = CLOUD) {
            h.service = new VectorStoreService(app as never, all, (model && serviceFor(model)) as never);
            h.store = await h.service.createVectorStore();
        },
        async restart(model: FakeModel | null = CLOUD) {
            await h.store.save();
            await h.start(model);
        },
        /** Put on disk what version 1.2.0 wrote, instead of the present form. */
        async toOldForm() {
            const documents = (await Promise.all([...notes.keys()].map((p) => h.store.getDocumentsByFile(p)))).flat().map((d) => [d.id, { ...d, embedding: Array.from(d.embedding ?? []) }]);
            const fileHashes = [...h.store.getFileChangeTracker().getTrackedFiles()];
            disk.clear();
            disk.set(`${all.pluginFolder}/index.voy`, 'vectors');
            disk.set(`${all.pluginFolder}/meta.json`, JSON.stringify({ metadata: await h.store.getMetadata(), documents, fileHashes }));
        },
        /** Change what is on disk in the old form. */
        editMeta(change: (data: { metadata: Record<string, unknown>; documents: [string, { filePath: string; embedding?: number[] }][]; fileHashes?: [string, string][] }) => void) {
            const path = [...disk.keys()].find((p) => p.endsWith('/meta.json')) as string;
            const data = JSON.parse(String(disk.get(path)));
            change(data);
            disk.set(path, JSON.stringify(data));
        },
        texts: () => sent.map((s) => s.text),
        search: async (query: string) => (await h.service.search(query, 20)).map((r) => r.document.filePath),
    };
    return h;
}

/** An index as an older version left it: no record of the model, and only the beginning of long notes. */
export async function olderIndex(notes: Record<string, string>, settings: Partial<AIOrganiserSettings> = {}, model: FakeModel = CLOUD) {
    const h = makeIndex(settings);
    for (const [path, text] of Object.entries(notes)) h.setNote(path, text);
    await h.start(model);
    (h.store as unknown as { metadata: { wholeNotes?: boolean } }).metadata.wholeNotes = undefined;
    await h.service.indexVault();
    await h.toOldForm();
    h.editMeta((d) => { delete d.metadata.wholeNotes; delete d.metadata.builtWith; });
    h.sent.length = 0;
    return h;
}
