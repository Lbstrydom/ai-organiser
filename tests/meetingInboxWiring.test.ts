/** The meeting inbox through the real runtimes over an in-memory vault: off it does nothing at all, on it makes notes, and the timer follows the settings. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok } from '../src/core/result';
import { DEFAULT_SETTINGS, migrateOldSettings, type AIOrganiserSettings } from '../src/core/settings';
import { isMeetingNote } from '../src/services/meetingPipeline/meetingClaim';
import { INBOX_LOOK_MS } from '../src/services/meetingPipeline/meetingInboxScan';
import type { NoteContent } from '../src/services/meetingPipeline/meetingNoteFormat';
import type { QueuePorts } from '../src/services/meetingPipeline/processingQueue';
import type { ProcessingJournal } from '../src/services/meetingPipeline/processingJournal';
import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import type AIOrganiserPlugin from '../src/main';
import { createTFile, TFolder, type TFile } from './mocks/obsidian';
import { enc } from './helpers/testUtils';

const T0 = Date.parse('2026-12-15T10:00:00Z');
const DEVICE = 'abcdef012345';
const REC = 'Meeting inbox/Recording_20261214_093000.mp3';
const TRANSCRIPT = 'Meeting inbox/Weekly sync.vtt';
const VTT = 'WEBVTT\n\na/1-0\n00:00:03.000 --> 00:00:05.000\n<v Louis Strydom>Morning.</v>\n';
const WHO = { provider: 'p', host: 'h', deployment: 'd' };
const CONSENT = { at: '2026-12-01T00:00:00Z', recipients: { transcription: WHO, diarization: null, llm: WHO } };

function fakePlugin(over: Partial<AIOrganiserSettings>) {
    const files = new Map<string, string>();
    const folders = new Set<string>();
    const listed = vi.fn();
    const registerInterval = vi.fn();
    let data: Record<string, unknown> = {};
    const fileAt = (p: string): TFile => { const f = createTFile(p); f.stat = { mtime: T0, ctime: T0, size: enc(files.get(p)!).byteLength }; return f; };
    const vault = {
        configDir: '.obsidian',
        getFiles: () => { listed(); return [...files.keys()].map(fileAt); },
        getMarkdownFiles: () => [],
        getAbstractFileByPath: (p: string) => {
            if (files.has(p)) return fileAt(p);
            if (!folders.has(p)) return null;
            const d = new TFolder();
            d.path = p;
            return d;
        },
        adapter: { exists: (p: string) => Promise.resolve(files.has(p) || folders.has(p)) },
        createFolder: (p: string) => { folders.add(p); return Promise.resolve(); },
        create: (p: string, t: string) => { files.set(p, t); return Promise.resolve(fileAt(p)); },
        read: (f: TFile) => Promise.resolve(files.get(f.path)!),
        modify: (f: TFile, t: string) => { files.set(f.path, t); return Promise.resolve(); },
        process: (f: TFile, fn: (t: string) => string) => { const t = fn(files.get(f.path)!); files.set(f.path, t); return Promise.resolve(t); },
        readBinary: (f: TFile) => { const u = enc(files.get(f.path)!); return Promise.resolve(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength)); },
    };
    const settings = {
        ...structuredClone(DEFAULT_SETTINGS), featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true },
        plaudAutoCheck: false, plaudAutoProcess: true, plaudAutoProcessConsent: CONSENT, plaudImportDeviceId: DEVICE, ...over,
    } as AIOrganiserSettings;
    const plugin = {
        settings, registerInterval, manifest: { dir: '.obsidian/plugins/x' }, foregroundGate: { isActive: () => false },
        app: {
            vault, workspace: { iterateAllLeaves: () => undefined, getLeavesOfType: () => [], getActiveViewOfType: () => null },
            fileManager: { renameFile: (f: TFile, to: string) => { files.set(to, files.get(f.path)!); files.delete(f.path); return Promise.resolve(); } },
            metadataCache: { resolvedLinks: {}, getCache: () => null, getFileCache: () => null }, loadLocalStorage: () => DEVICE, saveLocalStorage: () => undefined,
        },
        loadData: () => Promise.resolve(structuredClone(data)),
        saveData: (d: Record<string, unknown>) => { data = structuredClone(d); return Promise.resolve(); },
        saveSettings: () => Promise.resolve(),
        t: { meetingPipeline: { inboxStarted: '{file}', inboxRefusedMany: '{count}' }, guidance: {} },
    } as unknown as AIOrganiserPlugin;
    return { plugin, settings, files, folders, listed, registerInterval, journal: () => (data['plaud-processing'] as ProcessingJournal | undefined)?.entries ?? {} };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('meeting inbox: the pipeline', () => {
    async function processing(over: Partial<AIOrganiserSettings>, owns = true) {
        const f = fakePlugin(over);
        const runtime = new ProcessingRuntime(f.plugin, {
            actions: () => { throw new Error('no actions here'); }, plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/T/Plaud', importFolder: () => '0 Inbox', ownsImport: () => owns, emit: () => undefined,
        });
        // The queue itself is tested elsewhere; here nothing may reach a provider.
        vi.spyOn(runtime, 'pump').mockImplementation(() => undefined);
        await runtime.start();
        let at = T0;
        const look = async (n: number): Promise<void> => {
            const clock = vi.spyOn(Date, 'now');
            for (let i = 0; i < n; i++) { clock.mockReturnValue(at); at += INBOX_LOOK_MS; await runtime.lookInInbox(); }
        };
        return { ...f, runtime, look };
    }

    it('off by default: no file is listed, nothing is written or recorded', async () => {
        expect(DEFAULT_SETTINGS).toMatchObject({ meetingInboxEnabled: false, meetingInboxFolder: 'Meeting inbox' });
        expect(migrateOldSettings({ meetingInboxEnabled: 'yes', meetingInboxFolder: 3 } as never)).toMatchObject({ meetingInboxEnabled: false, meetingInboxFolder: 'Meeting inbox' });
        const r = await processing({});
        r.files.set(REC, 'ID3one');
        await r.look(3);
        expect(r.listed).not.toHaveBeenCalled();
        expect([...r.files.keys()]).toEqual([REC]);
        expect(r.journal()).toEqual({});
    });

    const refusals: Array<[string, Partial<AIOrganiserSettings>, boolean]> = [
        ['automatic processing is off', { plaudAutoProcess: false }, true],
        ['there is no consent', { plaudAutoProcessConsent: null }, true],
        ['another computer imports', {}, false],
        ['the folder overlaps an inbox', { sweepInboxFolders: ['Meeting inbox'] }, true],
        ['the folder is protected', { protectedFolders: ['Meeting inbox'] }, true],
        ['the folder is kept out', { sweepExcludedFolders: ['Meeting inbox'] }, true],
    ];
    it.each(refusals)('on, it still does nothing when %s', async (_why, over, owns) => {
        const r = await processing({ meetingInboxEnabled: true, ...over }, owns);
        r.files.set(REC, 'ID3one');
        await r.look(3);
        expect(r.listed).not.toHaveBeenCalled();
        expect(r.journal()).toEqual({});
    });

    it('on: a recording and a transcript become claimed notes, with the transcript setting off, and the sources stay', async () => {
        const r = await processing({ meetingInboxEnabled: true, meetingTranscriptImport: false, sweepInboxFolders: ['0 Inbox'] });
        r.files.set(REC, 'ID3one');
        r.files.set(TRANSCRIPT, VTT);
        r.files.set('Elsewhere/other.mp3', 'ID3two');
        expect(r.runtime.inboxWaiting('Meeting inbox')).toBe(2);
        await r.look(2);
        const made = Object.values(r.journal());
        expect(made.map((e) => e.stage).sort()).toEqual(['queued', 'transcribed']);
        for (const e of made) expect(isMeetingNote(r.files.get(e.notePath)!)?.meetingId).toBe(e.meetingId);
        expect(r.files.get(REC)).toBe('ID3one');
        expect(r.files.get(TRANSCRIPT)).toBe(VTT);
        // What turning it on again would announce: neither is counted twice.
        expect(r.runtime.inboxWaiting('Meeting inbox')).toBe(0);
        expect(r.runtime.pump).toHaveBeenCalled();
        // Importing one chosen file keeps its own switch.
        expect(await r.runtime.importTranscript({ path: TRANSCRIPT, basename: 'x', extension: 'vtt', mtime: 0 })).toEqual({ ok: false, error: 'meeting-transcript-off' });
    });

    it('a transcript claims nothing when the inbox is turned off while it is read', async () => {
        const r = await processing({ meetingInboxEnabled: true });
        r.files.set(TRANSCRIPT, VTT);
        await r.look(1);
        const { vault } = r.plugin.app;
        const read = vault.readBinary.bind(vault);
        let reads = 0;
        // The second read is the import's own, after the look's last check of the settings.
        vi.spyOn(vault, 'readBinary').mockImplementation((f) => { if (++reads === 2) r.settings.meetingInboxEnabled = false; return read(f); });
        await r.look(1);
        expect(reads).toBe(2);
        expect(r.journal()).toEqual({});
        expect([...r.files.keys()]).toEqual([TRANSCRIPT]);
        // Nor when it is turned off at the last step before the claim: nothing has been written by then.
        r.settings.meetingInboxEnabled = true;
        const folder = vi.spyOn(vault, 'createFolder').mockImplementation((p) => { r.settings.meetingInboxEnabled = false; r.folders.add(p); return Promise.resolve() as never; });
        r.folders.clear();
        await r.look(2);
        expect(folder).toHaveBeenCalled();
        expect(r.journal()).toEqual({});
        expect([...r.files.keys()]).toEqual([TRANSCRIPT]);
    });

    it('a claim whose last save failed is settled at the next look, without a restart', async () => {
        const r = await processing({ meetingInboxEnabled: true });
        r.files.set(REC, 'ID3one');
        await r.look(1);
        const save = r.runtime.store.save.bind(r.runtime.store);
        let n = 0;
        // Claimed (1), then the step to `queued` fails (2).
        const broken = vi.spyOn(r.runtime.store, 'save').mockImplementation((j) => (++n === 2 ? Promise.resolve({ ok: false, error: 'plaud-process-journal-corrupt' }) : save(j)));
        await r.look(1);
        expect(Object.values(r.journal()).map((e) => e.stage)).toEqual(['importing']);
        broken.mockRestore();
        await r.look(1);
        expect(Object.values(r.journal()).map((e) => e.stage)).toEqual(['queued']);
        expect(r.runtime.inboxRefusals()).toEqual([]);
        expect([...r.files.keys()].filter((p) => p.endsWith('.md') && p.startsWith('0 Inbox/'))).toHaveLength(1);
    });

    it('importing the same recording from Plaud is refused while its inbox note is there, and allowed once that note is gone', async () => {
        const r = await processing({ meetingInboxEnabled: true });
        r.files.set(REC, 'ID3one');
        await r.look(2);
        const [e] = Object.values(r.journal());
        const claim = { plaudId: 'a'.repeat(32), kind: 'meeting' as const, kindSource: 'guessed' as const, notePath: '0 Inbox/2026-12-14 Same.md', audioPath: 'A/Same.mp3', audioSha256: e.audioSha256 };
        const hooks = r.runtime.hooks()!;
        expect(await hooks.onImporting(claim)).toEqual({ ok: false, error: 'plaud-in-meeting-inbox' });
        expect(Object.keys(r.journal())).toEqual([e.plaudId]);
        // A note that cannot be read is neither a confirmed copy nor gone.
        const unreadable = vi.spyOn(r.plugin.app.vault, 'read').mockRejectedValue(new Error('locked'));
        expect(await hooks.onImporting(claim)).toEqual({ ok: false, error: 'plaud-inbox-note-unreadable' });
        unreadable.mockRestore();
        // Another recording is not affected.
        expect(await hooks.onImporting({ ...claim, plaudId: 'b'.repeat(32), audioSha256: 'f'.repeat(64) })).toMatchObject({ ok: true });
        r.files.delete(e.notePath);
        expect(await hooks.onImporting(claim)).toMatchObject({ ok: true });
    });

    it('the production writer and rename finish its note: title, name, record, and the recording still embedded', async () => {
        const r = await processing({ meetingInboxEnabled: true });
        r.files.set(REC, 'ID3one');
        await r.look(2);
        const [e] = Object.values(r.journal());
        const content = { kind: 'meeting', title: 'Budget review', glance: { purpose: 'Budget.', keyFacts: [], options: [], nextSteps: [] }, actions: [], minutes: 'M' };
        const ports = (r.runtime as unknown as { queuePorts(): QueuePorts }).queuePorts();
        const done = await ports.write(e, content as unknown as NoteContent, new AbortController().signal);
        expect(done).toMatchObject({ ok: true, value: { stage: 'written', notePath: '0 Inbox/2026-12-14 Budget review.md' } });
        expect(r.files.has(e.notePath)).toBe(false);
        const note = r.files.get('0 Inbox/2026-12-14 Budget review.md')!;
        expect(note).toContain('# Budget review');
        expect(note).not.toContain('# Recording 093000');
        expect(note).toContain(`![[${REC}]]`);
        expect(isMeetingNote(note)?.meetingId).toBe(e.meetingId);
        expect(r.journal()[e.plaudId]).toMatchObject({ stage: 'written', notePath: '0 Inbox/2026-12-14 Budget review.md', audioPath: REC });
        expect(r.files.get(REC)).toBe('ID3one');
    });
});

describe('meeting inbox: the timer', () => {
    async function boot(over: Partial<AIOrganiserSettings>) {
        vi.stubGlobal('window', { setInterval: vi.fn(() => 7), clearInterval: vi.fn() });
        const f = fakePlugin(over);
        const rt = new PlaudRuntime(f.plugin);
        rt.start();
        for (let i = 0; i < 50; i++) await new Promise((r) => { setTimeout(r, 1); });
        return { ...f, rt, window: window as unknown as { setInterval: ReturnType<typeof vi.fn>; clearInterval: ReturnType<typeof vi.fn> } };
    }

    it('there is none while it is off or another computer imports', async () => {
        const off = await boot({});
        expect(off.rt.processing.isStarted()).toBe(true);
        expect(off.window.setInterval).not.toHaveBeenCalled();
        const other = await boot({ meetingInboxEnabled: true, plaudImportDeviceId: 'ffffffff0000' });
        expect(other.window.setInterval).not.toHaveBeenCalled();
    });

    it('follows the setting, and stops with the runtime', async () => {
        const on = await boot({ meetingInboxEnabled: true });
        expect(on.window.setInterval).toHaveBeenCalledTimes(1);
        expect(on.window.setInterval).toHaveBeenCalledWith(expect.any(Function), INBOX_LOOK_MS);
        on.rt.afterSave();
        expect(on.window.setInterval).toHaveBeenCalledTimes(1);
        on.settings.meetingInboxEnabled = false;
        on.rt.afterSave();
        expect(on.window.clearInterval).toHaveBeenCalledTimes(1);
        on.settings.meetingInboxEnabled = true;
        on.rt.afterSave();
        on.rt.stop();
        expect(on.window.clearInterval).toHaveBeenCalledTimes(2);
    });

    it('turning it on asks first, makes this the importing computer without any Plaud tool, creates the folder and starts the looks', async () => {
        const f = await boot({ plaudImportDeviceId: '' });
        f.files.set(REC, 'ID3one');
        expect(await f.rt.turnInboxOn(() => Promise.resolve(false))).toEqual(ok('cancelled'));
        expect(f.settings).toMatchObject({ meetingInboxEnabled: false, plaudImportDeviceId: '' });
        const asked = vi.fn(() => Promise.resolve(true));
        expect(await f.rt.turnInboxOn(asked)).toEqual(ok('on'));
        expect(asked).toHaveBeenCalledWith('Meeting inbox', 1);
        expect(f.settings).toMatchObject({ meetingInboxEnabled: true, plaudImportDeviceId: DEVICE });
        expect(f.folders.has('Meeting inbox')).toBe(true);
        f.rt.afterSave();
        expect(f.window.setInterval).toHaveBeenCalledTimes(1);
    });

    it('a pending attempt never overrides what the person did since', async () => {
        const f = await boot({ plaudImportDeviceId: '' });
        const yes = (): Promise<boolean> => Promise.resolve(true);
        // Turned off while it was being made ready (the first save is the claim of this computer).
        const save = vi.spyOn(f.plugin, 'saveSettings').mockImplementationOnce(() => { f.rt.inboxTouched(); return Promise.resolve(); });
        expect(await f.rt.turnInboxOn(yes)).toEqual(ok('cancelled'));
        expect(save).toHaveBeenCalledTimes(1);
        // Another folder typed while the question was open.
        expect(await f.rt.turnInboxOn(() => { f.settings.meetingInboxFolder = 'Other folder'; return yes(); })).toEqual(ok('changed'));
        expect(f.settings.meetingInboxEnabled).toBe(false);
        expect(f.folders.has('Other folder')).toBe(false);
        // Not saved: not on.
        save.mockRejectedValueOnce(new Error('disk'));
        expect(await f.rt.turnInboxOn(yes)).toEqual({ ok: false, error: 'plaud-import-failed' });
        expect(f.settings.meetingInboxEnabled).toBe(false);
        expect(await f.rt.turnInboxOn(() => Promise.reject(new Error('window')))).toEqual({ ok: false, error: 'plaud-import-failed' });
        // An old attempt whose save fails late leaves a newer one, already on, alone.
        let failOld: (e: Error) => void = () => undefined;
        save.mockImplementationOnce(() => new Promise((_ok, no) => { failOld = no; }));
        const old = f.rt.turnInboxOn(yes);
        await vi.waitFor(() => { expect(f.settings.meetingInboxEnabled).toBe(true); });
        expect(await f.rt.turnInboxOn(yes)).toEqual(ok('on'));
        failOld(new Error('disk'));
        expect(await old).toEqual(ok('cancelled'));
        expect(f.settings.meetingInboxEnabled).toBe(true);
    });

    it('the pipeline starts once, also when the inbox is turned on while the app is still starting', async () => {
        vi.stubGlobal('window', { setInterval: vi.fn(() => 7), clearInterval: vi.fn() });
        const f = fakePlugin({});
        const rt = new PlaudRuntime(f.plugin);
        const started = vi.spyOn(rt.processing, 'start');
        rt.start();
        expect(await rt.turnInboxOn(() => Promise.resolve(true))).toEqual(ok('on'));
        await new Promise((r) => { setTimeout(r, 20); });
        expect(started).toHaveBeenCalledTimes(1);
        expect(rt.processing.isStarted()).toBe(true);
    });
});

describe('Import on this computer instead', () => {
    it('starts what an imported transcript needs to become a note, without a reload', async () => {
        const f = fakePlugin({ plaudImportDeviceId: 'another00000' });
        const runtime = new PlaudRuntime(f.plugin);
        const processing = (runtime as unknown as { processing: ProcessingRuntime }).processing;
        vi.spyOn(processing, 'pump').mockImplementation(() => undefined);
        runtime.start();
        await vi.waitFor(() => expect(runtime.ownership()).toBe('other'));
        expect(processing.isStarted()).toBe(false);
        expect((await runtime.claim()).ok).toBe(true);
        expect(processing.isStarted()).toBe(true);
        runtime.stop();
    });
});
