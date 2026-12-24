/**
 * Related notes window: only the newest request may write to the window, and a failed
 * note open is reported instead of being discarded.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const notices = vi.hoisted(() => [] as string[]);
vi.mock('obsidian', async () => {
    const actual = await vi.importActual<typeof import('./mocks/obsidian')>('./mocks/obsidian');
    return { ...actual, Notice: class { constructor(message: string) { notices.push(message); } } };
});
vi.mock('../src/services/ragService', () => ({ RAGService: class {} }));
vi.mock('../src/services/featureService', () => ({ isFeatureEnabled: () => true }));

import { RelatedNotesModal } from '../src/ui/modals/RelatedNotesModal';
import { App, createTFile } from './mocks/obsidian';
import { en } from '../src/i18n/en';
import { flush } from './helpers/testUtils';

interface Deferred<T> { promise: Promise<T>; resolve: (v: T) => void; reject: (e: Error) => void }
function deferred<T>(): Deferred<T> {
    let resolve!: (v: T) => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

const hit = (path: string) => ({ document: { filePath: path } });
function makeModal() {
    const app = new App() as any;
    const active = createTFile('Notes/Active.md');
    app.workspace.getActiveFile = () => active;
    app.vault.cachedRead = vi.fn(async () => 'some words');
    const plugin = { t: en, settings: { relatedNotesCount: 5 }, embeddingService: {}, vectorStore: {} };
    const modal = new RelatedNotesModal(app, plugin as never) as any;
    const requests: Deferred<unknown[]>[] = [];
    modal.ragService = { getRelatedNotes: vi.fn(() => { const d = deferred<unknown[]>(); requests.push(d); return d.promise; }) };
    const status: string[] = [];
    modal.statusEl = { setText: (s: string) => { status.push(s); } };
    modal.listEl = { empty: vi.fn() };
    const rendered: string[][] = [];
    modal.renderResults = () => { rendered.push(modal.results.map((r: any) => r.document.filePath)); };
    return { app, modal, requests, status, rendered, plugin };
}

beforeEach(() => { notices.length = 0; });

describe('RelatedNotesModal requests', () => {
    it('ignores an older result that arrives after a newer one', async () => {
        const { modal, requests, rendered } = makeModal();
        const first = modal.fetchRelatedNotes();
        await flush();
        const second = modal.fetchRelatedNotes();
        await flush();

        requests[1].resolve([hit('new.md')]);
        await second;
        requests[0].resolve([hit('old.md')]);
        await first;

        expect(rendered).toEqual([['new.md']]);
        expect(modal.results).toEqual([hit('new.md')]);
    });

    it('ignores an older failure that arrives after a newer result', async () => {
        const { modal, requests, status } = makeModal();
        const first = modal.fetchRelatedNotes();
        await flush();
        const second = modal.fetchRelatedNotes();
        await flush();

        requests[1].resolve([hit('new.md')]);
        await second;
        requests[0].reject(new Error('boom'));
        await first;

        expect(status.at(-1)).toBe('');
    });

    it('says that another model made the index when the search itself shows it', async () => {
        const { modal, requests, status, plugin } = makeModal();
        const run = modal.fetchRelatedNotes();
        await flush();
        (plugin as any).vectorStoreService = { madeByOtherModel: true };
        requests[0].resolve([]);
        await run;
        expect(status.at(-1)).toContain(en.guidance['search-index-other-model'].message);
    });

    it('writes nothing after the window closed', async () => {
        const { modal, requests, rendered } = makeModal();
        modal.contentEl = { empty: () => {} };
        const run = modal.fetchRelatedNotes();
        await flush();
        modal.onClose();
        requests[0].resolve([hit('late.md')]);
        await run;
        expect(rendered).toEqual([]);
    });

    it('is about the note it was asked for, also when another one is open by then', async () => {
        const { app, plugin } = makeModal();
        const asked = createTFile('Notes/Asked.md');
        const modal = new RelatedNotesModal(app, plugin as never, asked) as any;
        const getRelatedNotes = vi.fn(async () => []);
        Object.assign(modal, { ragService: { getRelatedNotes }, statusEl: { setText: () => {} }, listEl: { empty: () => {} }, renderResults: () => {} });
        await modal.fetchRelatedNotes();
        expect(getRelatedNotes.mock.calls[0]).toContain(asked);
    });

    it('reports a note that fails to open', async () => {
        const { app, modal } = makeModal();
        app.vault.getFileByPath = () => createTFile('a.md');
        app.workspace.openLinkText = async () => { throw new Error('leaf gone'); };
        await expect(modal.openNote('a.md')).resolves.toBeUndefined();
        expect(notices).toEqual([expect.stringContaining(en.guidance['note-open-failed'].message)]);
    });

    it('reports a note that no longer exists', async () => {
        const { app, modal } = makeModal();
        app.vault.getFileByPath = () => null;
        await modal.openNote('gone.md');
        expect(notices).toEqual([expect.stringContaining(en.guidance['note-open-failed'].message)]);
    });
});
