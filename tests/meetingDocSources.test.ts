import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, promises as fsp, realpath } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DocumentSources, MAX_DOCUMENT_BYTES, parseGoogleLink, parsePointer, suggestDocuments, type DiskPort } from '../src/services/meetingPipeline/meetingDocs/documentSources';
import type { SweepPolicy } from '../src/services/inboxSweep/sweepGuard';

const disk: DiskPort = {
    realpath: (p) => new Promise((ok, no) => realpath.native(p, (e, r) => (e ? no(e) : ok(r)))),
    size: async (p) => (await fsp.stat(p)).size,
    read: async (p) => new Uint8Array(await fsp.readFile(p)),
    relative: (a, b) => path.relative(a, b),
    isAbsolute: (p) => path.isAbsolute(p),
    join: (a, b) => path.join(a, b),
    sep: path.sep,
};

let root: string;
let vault: string;
const reads: string[] = [];
const policy = { protectedFolders: ['Private'], excludedFolders: ['Kept', 'Linked'], excludedTags: [], excludedProperties: [], excludedTerms: [], maxNoteChars: 1e9 } as unknown as SweepPolicy;
const signal = (): AbortSignal => new AbortController().signal;

const sources = (port: DiskPort = disk): DocumentSources => new DocumentSources({
    basePath: () => vault,
    size: (p) => (reads.push(`size ${p}`), 4),
    read: async (p) => (reads.push(`read ${p}`), new ArrayBuffer(4)),
}, () => port, () => policy);

beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'meetdoc-'));
    vault = path.join(root, 'Vault');
    for (const d of ['Vault/Private', 'Vault/Kept', 'Vault/Open', 'Vault-old', 'elsewhere']) mkdirSync(path.join(root, d), { recursive: true });
    for (const f of ['Vault/Private/a.pptx', 'Vault/Kept/a.pptx', 'Vault/Open/a.pptx', 'Vault-old/a.pptx', 'elsewhere/a.pptx']) writeFileSync(path.join(root, f), 'data');
    // junction/symlink: a kept-out folder of the vault that lives elsewhere, and a way into the vault from outside
    symlinkSync(path.join(root, 'elsewhere'), path.join(vault, 'Linked'), 'junction');
    symlinkSync(path.join(vault, 'Private'), path.join(root, 'door'), 'junction');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('guards before reading', () => {
    const refuses = async (file: string): Promise<string> => {
        reads.length = 0;
        const r = await sources().fromDisk(file, signal());
        expect(reads.filter((x) => x.startsWith('read'))).toEqual([]);
        return r.ok ? 'read' : r.error;
    };

    it('refuses protected and kept-out vault files however they are reached', async () => {
        expect((await sources().fromVault('Private/a.pptx'))).toMatchObject({ ok: false, error: 'meeting-docs-kept-out' });
        expect(await refuses(path.join(vault, 'Kept', 'a.pptx'))).toBe('meeting-docs-kept-out');
        expect(await refuses(path.join(root, 'door', 'a.pptx'))).toBe('meeting-docs-kept-out');
        expect(await refuses(path.join(root, 'elsewhere', 'a.pptx'))).toBe('meeting-docs-kept-out');
        if (process.platform === 'win32') expect(await refuses(path.join(vault.toUpperCase(), 'PRIVATE', 'a.pptx'))).toBe('meeting-docs-kept-out');
    });

    it('follows a link inside the vault to where the file really is, through both ways in', async () => {
        symlinkSync(path.join(vault, 'Private'), path.join(vault, 'Open', 'alias'), 'junction');
        expect(await sources().fromVault('Open/alias/a.pptx')).toMatchObject({ ok: false, error: 'meeting-docs-kept-out' });
        expect(await refuses(path.join(vault, 'Open', 'alias', 'a.pptx'))).toBe('meeting-docs-kept-out');
    });

    it('treats a vault file as one, and a folder with a similar name as outside', async () => {
        expect(await sources().fromDisk(path.join(vault, 'Open', 'a.pptx'), signal())).toMatchObject({ ok: true, value: { vaultPath: 'Open/a.pptx' } });
        const similar = await sources().fromDisk(path.join(root, 'Vault-old', 'a.pptx'), signal());
        expect(similar.ok && similar.value.vaultPath).toBeFalsy();
        expect(similar.ok).toBe(true);
    });

    it('names a pointer file and a file that cannot be resolved', async () => {
        expect(await refuses(path.join(root, 'x.gslides'))).toBe('meeting-docs-pointer-file');
        expect(await refuses(path.join(root, 'missing.pptx'))).toBe('meeting-docs-unreadable');
    });

    it('limits vault reads like disk reads: cancel, two hung at most, and the size of what was read', async () => {
        const hung = new DocumentSources({ basePath: () => null, size: () => 4, read: () => new Promise<ArrayBuffer>(() => {}) }, () => null, () => policy);
        for (let i = 0; i < 2; i++) {
            const stop = new AbortController();
            const pending = hung.fromVault('Open/a.pptx', stop.signal);
            stop.abort();
            expect(await pending).toMatchObject({ ok: false, error: 'meeting-docs-cancelled' });
        }
        expect(await hung.fromVault('Open/a.pptx')).toMatchObject({ ok: false, error: 'meeting-docs-folder-stuck' });
        // The same file picked through the system dialog waits for the same places.
        let started = 0;
        const viaDialog = new DocumentSources({ basePath: () => vault, size: () => 4, read: () => { started++; return new Promise<ArrayBuffer>(() => {}); } }, () => disk, () => policy);
        for (let i = 0; i < 2; i++) {
            const stop = new AbortController();
            const pending = viaDialog.fromVault('Open/a.pptx', stop.signal);
            // Only a read that has started can hang.
            await vi.waitFor(() => expect(started).toBe(i + 1));
            stop.abort();
            await pending;
        }
        expect(await viaDialog.fromDisk(path.join(vault, 'Open', 'a.pptx'), signal())).toMatchObject({ ok: false, error: 'meeting-docs-folder-stuck' });
        // Cancelled during the checks before the read: no read is started.
        const early = new AbortController();
        const fresh = new DocumentSources({ basePath: () => vault, size: () => 4, read: async () => { started++; return new ArrayBuffer(4); } }, () => disk, () => policy);
        const none = fresh.fromVault('Open/a.pptx', early.signal);
        early.abort();
        await none;
        await new Promise((r) => setTimeout(r, 30));
        expect(started).toBe(2);
        const grown = new DocumentSources({ basePath: () => null, size: () => 4, read: async () => new ArrayBuffer(MAX_DOCUMENT_BYTES + 1) }, () => null, () => policy);
        expect(await grown.fromVault('Open/a.pptx')).toMatchObject({ ok: false, error: 'meeting-docs-too-large' });
    });

    it('answers with a reason when a check before a vault read throws', async () => {
        const broken = new DocumentSources({ basePath: () => null, size: () => { throw new Error('gone'); }, read: async () => new ArrayBuffer(4) }, () => null, () => policy);
        expect(await broken.fromVault('Open/a.pptx')).toMatchObject({ ok: false, error: 'meeting-docs-unreadable' });
    });

    it('leaves at most two hung reads behind and keeps vault files working', async () => {
        const stuck: DiskPort = { ...disk, read: () => new Promise<Uint8Array>(() => {}) };
        const s = sources(stuck);
        const file = path.join(root, 'Vault-old', 'a.pptx');
        const read = vi.spyOn(stuck, 'read');
        for (let i = 0; i < 2; i++) {
            const stop = new AbortController();
            const pending = s.fromDisk(file, stop.signal);
            await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(i + 1));
            stop.abort();
            expect(await pending).toMatchObject({ ok: false, error: 'meeting-docs-cancelled' });
        }
        expect(await s.fromDisk(file, signal())).toMatchObject({ ok: false, error: 'meeting-docs-folder-stuck' });
        expect(read).toHaveBeenCalledTimes(2);
        expect((await s.fromVault('Open/a.pptx')).ok).toBe(true);
    });
});

describe('Google links', () => {
    const id = 'abcDEF123_-xyz';
    it('turns Slides and Docs links into the download address', () => {
        for (const link of [`https://docs.google.com/presentation/d/${id}/edit#slide=id.p`, `https://docs.google.com/presentation/u/1/d/${id}`]) {
            expect(parseGoogleLink(link)?.downloadUrl).toBe(`https://docs.google.com/presentation/d/${id}/export/pptx`);
        }
        expect(parseGoogleLink(`https://docs.google.com/document/d/${id}/edit`)?.downloadUrl).toBe(`https://docs.google.com/document/d/${id}/export?format=docx`);
        expect(parsePointer('a.gslides', JSON.stringify({ doc_id: id }))?.kind).toBe('slides');
    });
    it('refuses everything else', () => {
        for (const link of [`https://docs.google.com/spreadsheets/d/${id}`, `https://docs.google.com.example.invalid/presentation/d/${id}`, `http://docs.google.com/presentation/d/${id}`,
            `https://user@docs.google.com/presentation/d/${id}`, `https://docs.google.com/presentation/d/ab"cd`, 'not a link']) {
            expect(parseGoogleLink(link)).toBeNull();
        }
        expect(parsePointer('a.gslides', '{"url":"https://example.invalid/x"}')).toBeNull();
    });
});

describe('suggestions', () => {
    it('lists documents of the recording days, newest first, without claimed transcripts', () => {
        const day = 86_400_000;
        const f = (name: string, mtime: number) => ({ path: `In/${name}`, name, mtime });
        const got = suggestDocuments([f('this.pptx', 10 * day), f('last-week.pptx', 3 * day), f('talk.docx', 10 * day), f('audio.m4a', 10 * day), f('link.gslides', 9 * day)], 10 * day, new Set(['In/talk.docx']));
        expect(got.map((x) => x.name)).toEqual(['this.pptx', 'link.gslides']);
    });
});
