/**
 * The Later folder through the real write path (`applyNoteEdit`, `moveNoteToFolder`) with a fake vault: validation, Later with a move, its Undo,
 * the person's Bring back, the scheduled return and the rescue. Names are invented.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTFile, createTFolder } from './mocks/obsidian';
import type { TFile, TFolder } from './mocks/obsidian';
import { getTranslations } from '../src/i18n';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { setLater } from '../src/services/filing/laterNote';
import { readFrontmatterRecord } from '../src/utils/frontmatterKeys';
import {
    activeLaterFolder, bringBackNow, changeLaterFolder, claimLaterDevice, emptyLaterFolder, laterFolderCount, laterFolderState, laterOwnership, returnDue, setLaterAndPark, undoLater,
} from '../src/services/filing/laterFolder';

const NOW = new Date('2026-12-21T12:00:00').getTime();
const PAST = '2026-12-20';
const FAR = '2099-01-05';
const TOMORROW = '2026-12-22';
const DEVICE = 'aaaa1111-2222';
const PLAIN = '---\ntitle: Call\n---\nBody.\n';
const DATED = (day: string): string => `---\ntitle: Call\naio-later: "${day}"\n---\nBody.\n`;

class World {
    disk = new Map<string, string>();
    files = new Map<string, TFile | TFolder>();
    afterRename: (() => void) | null = null;
    failProcess = false;
    failRename = false;
    settings: AIOrganiserSettings;
    private plug: unknown = null;
    renameFile = vi.fn(async (f: TFile, to: string) => {
        if (this.failRename) throw new Error('disk');
        const text = this.disk.get(f.path) ?? '';
        const old = this.files.get(f.path.slice(0, f.path.lastIndexOf('/'))) as TFolder | undefined;
        if (old) old.children = old.children.filter((c) => c !== f);
        this.disk.delete(f.path); this.files.delete(f.path);
        f.path = to; f.name = to.slice(to.lastIndexOf('/') + 1);
        this.disk.set(to, text); this.files.set(to, f);
        (this.files.get(to.slice(0, to.lastIndexOf('/'))) as TFolder | undefined)?.children.push(f);
        this.afterRename?.();
    });

    constructor(over: Partial<AIOrganiserSettings> = {}) {
        this.settings = {
            ...DEFAULT_SETTINGS, featureFlags: { 'inbox-sweep': true }, weeklyRhythm: true, sweepInboxFolders: ['0 Inbox'], protectedFolders: [],
            laterFolder: 'Later', laterDeviceId: DEVICE, sweepApprovals: [], ...over,
        } as AIOrganiserSettings;
        for (const f of ['0 Inbox', 'Later', '2 Areas/Health']) this.folder(f);
    }
    folder(path: string): TFolder { const f = createTFolder(path); this.files.set(path, f); return f; }
    add(path: string, text: string): TFile {
        const f = createTFile(path);
        this.files.set(path, f); this.disk.set(path, text);
        (this.files.get(path.slice(0, path.lastIndexOf('/'))) as TFolder | undefined)?.children.push(f);
        return f;
    }
    text(path: string): string | undefined { return this.disk.get(path); }
    plugin() {
        if (this.plug) return this.plug as never;
        const w = this;
        this.plug = {
            t: getTranslations('en'),
            settings: this.settings,
            saveSettings: async () => undefined,
            app: {
                vault: {
                    getAbstractFileByPath: (p: string) => w.files.get(p) ?? null,
                    read: async (f: { path: string }) => w.disk.get(f.path) ?? '',
                    cachedRead: async (f: { path: string }) => w.disk.get(f.path) ?? '',
                    process: async (f: { path: string }, fn: (d: string) => string) => { if (w.failProcess) throw new Error('disk'); const next = fn(w.disk.get(f.path) ?? ''); w.disk.set(f.path, next); return next; },
                    createFolder: async (p: string) => { w.folder(p); },
                },
                workspace: { getLeavesOfType: () => [] },
                fileManager: { renameFile: w.renameFile, trashFile: vi.fn() },
                metadataCache: { resolvedLinks: {}, getFileCache: (f: { path: string }) => ({ frontmatter: readFrontmatterRecord(w.disk.get(f.path) ?? '') ?? undefined }) },
                loadLocalStorage: () => DEVICE, saveLocalStorage: () => undefined,
            },
        };
        return this.plug as never;
    }
}

let w: World;
beforeEach(() => { w = new World(); });

describe('laterFolderState', () => {
    const st = (over: Partial<AIOrganiserSettings>) => laterFolderState({ ...w.settings, ...over });
    it('is off with no folder, and valid with a disjoint one (home = the first inbox folder)', () => {
        expect(st({ laterFolder: '' })).toEqual({ off: true });
        expect(st({ laterFolder: '  ' })).toEqual({ off: true });
        expect(st({ laterFolder: 'Later/' })).toEqual({ ok: true, folder: 'Later', home: '0 Inbox' });
        expect(st({ laterFolder: '7 Streams/Later', sweepInboxFolders: ['0 Inbox', '1 Other'] })).toMatchObject({ ok: true, home: '0 Inbox' });
    });
    it('is invalid when equal to, inside or containing an inbox folder', () => {
        for (const folder of ['0 Inbox', '0 Inbox/Later']) expect(st({ laterFolder: folder, sweepInboxFolders: ['0 Inbox'] }), folder).toEqual({ ok: false, code: 'later-folder-invalid' });
        expect(st({ laterFolder: '0 Inboxes', sweepInboxFolders: ['0 Inbox'] })).toMatchObject({ ok: true });
        expect(st({ laterFolder: 'Work', sweepInboxFolders: ['Work/Inbox'] })).toEqual({ ok: false, code: 'later-folder-invalid' });
    });
    it('is invalid against the Feeds folder and its destinations, protected folders and plugin output folders, in both directions', () => {
        expect(st({ feedsFolder: 'Streams', laterFolder: 'Streams/Later' })).toEqual({ ok: false, code: 'later-folder-invalid' });
        expect(st({ feedsFolder: 'Streams', laterFolder: 'Streams' })).toEqual({ ok: false, code: 'later-folder-invalid' });
        expect(st({ feedsFolder: 'Streams/Deep', laterFolder: 'Streams' })).toEqual({ ok: false, code: 'later-folder-invalid' });
        expect(st({ protectedFolders: ['Vault Private'], laterFolder: 'Vault Private/Later' })).toEqual({ ok: false, code: 'later-folder-invalid' });
        expect(st({ protectedFolders: ['Vault Private/Deep'], laterFolder: 'Vault Private' })).toEqual({ ok: false, code: 'later-folder-invalid' });
        expect(st({ pluginFolder: 'AI-Organiser', laterFolder: 'AI-Organiser/Later' })).toEqual({ ok: false, code: 'later-folder-invalid' });
    });
    it('is invalid with no inbox folder, and for a path that leaves the vault', () => {
        expect(st({ sweepInboxFolders: [] })).toEqual({ ok: false, code: 'later-folder-no-inbox' });
        expect(st({ laterFolder: 'C:/Later' })).toEqual({ ok: false, code: 'later-folder-invalid' });
        expect(st({ laterFolder: '../Later' })).toEqual({ ok: false, code: 'later-folder-invalid' });
    });
    it('is used only while the weekly rhythm is on', () => {
        expect(activeLaterFolder(w.settings)).toEqual({ folder: 'Later', home: '0 Inbox' });
        expect(activeLaterFolder({ ...w.settings, weeklyRhythm: false })).toBeNull();
        expect(activeLaterFolder({ ...w.settings, laterFolder: '' })).toBeNull();
    });
});

describe('who brings notes back', () => {
    it('is this computer, another, or none; the claim stores this computer and puts the old owner back when the save fails', async () => {
        const p = w.plugin();
        expect(laterOwnership(p)).toBe('this');
        w.settings.laterDeviceId = 'bbbb9999-0000';
        expect(laterOwnership(p)).toBe('other');
        w.settings.laterDeviceId = '';
        expect(laterOwnership(p)).toBe('none');
        expect((await claimLaterDevice(p)).ok).toBe(true);
        expect(w.settings.laterDeviceId).toBe(DEVICE);
        w.settings.laterDeviceId = 'bbbb9999-0000';
        (p as { saveSettings: () => Promise<void> }).saveSettings = async () => { throw new Error('disk'); };
        expect((await claimLaterDevice(p)).ok).toBe(false);
        expect(w.settings.laterDeviceId).toBe('bbbb9999-0000');
    });
});

describe('Later with a move', () => {
    it('moves an inbox note to the Later folder and sets the date, with a receipt', async () => {
        const file = w.add('0 Inbox/a.md', PLAIN);
        const r = await setLaterAndPark(w.plugin(), '0 Inbox/a.md', TOMORROW, NOW);
        expect(r.ok && r.value).toMatchObject({ file, from: '0 Inbox/a.md', to: 'Later/a.md', dayBefore: null, daySet: TOMORROW });
        expect(w.text('Later/a.md')).toContain(`aio-later: "${TOMORROW}"`);
        expect(w.text('0 Inbox/a.md')).toBeUndefined();
    });
    it('only sets the date on a note outside the inbox', async () => {
        w.add('2 Areas/Health/plan.md', PLAIN);
        const r = await setLaterAndPark(w.plugin(), '2 Areas/Health/plan.md', TOMORROW, NOW);
        expect(r.ok && r.value.to).toBeNull();
        expect(w.renameFile).not.toHaveBeenCalled();
        expect(w.text('2 Areas/Health/plan.md')).toContain(TOMORROW);
    });
    it('a refused move keeps the date, leaves the note in the inbox and says why', async () => {
        w.add('0 Inbox/a.md', PLAIN);
        w.add('Later/a.md', 'someone else');
        const r = await setLaterAndPark(w.plugin(), '0 Inbox/a.md', TOMORROW, NOW);
        expect(r.ok && [r.value.to, r.value.parkRefused]).toEqual([null, 'filing-name-taken']);
        expect(w.text('0 Inbox/a.md')).toContain(TOMORROW);
    });
    it('a move that throws keeps the date and the note where it was', async () => {
        w.add('0 Inbox/a.md', PLAIN);
        w.failRename = true;
        const r = await setLaterAndPark(w.plugin(), '0 Inbox/a.md', TOMORROW, NOW);
        expect(r.ok && [r.value.to, r.value.parkRefused]).toEqual([null, 'filing-failed']);
        expect(w.text('0 Inbox/a.md')).toContain(TOMORROW);
    });
    it('a protected home or note is refused the same way', async () => {
        w = new World({ protectedFolders: ['0 Inbox/Private'] });
        w.add('0 Inbox/Private/a.md', PLAIN);
        const r = await setLaterAndPark(w.plugin(), '0 Inbox/Private/a.md', TOMORROW, NOW);
        expect(r.ok).toBe(false);
        expect(w.text('0 Inbox/Private/a.md')).toBe(PLAIN);
    });
    it('a missing note changes nothing; a past date is refused', async () => {
        expect(await setLaterAndPark(w.plugin(), '0 Inbox/none.md', TOMORROW, NOW)).toEqual({ ok: false, error: 'filing-gone' });
        w.add('0 Inbox/a.md', PLAIN);
        expect(await setLaterAndPark(w.plugin(), '0 Inbox/a.md', PAST, NOW)).toEqual({ ok: false, error: 'filing-later-invalid' });
        expect(w.text('0 Inbox/a.md')).toBe(PLAIN);
    });
    it('with the rhythm off, or the folder invalid, Later is the date alone', async () => {
        for (const over of [{ weeklyRhythm: false }, { laterFolder: '0 Inbox/Later' }, { sweepInboxFolders: [] as string[] }]) {
            w = new World(over);
            w.add('0 Inbox/a.md', PLAIN);
            if (over.sweepInboxFolders) w.settings.sweepInboxFolders = [];
            const r = await setLaterAndPark(w.plugin(), '0 Inbox/a.md', TOMORROW, NOW);
            expect(r.ok && r.value.to, JSON.stringify(over)).toBeNull();
            expect(w.renameFile).not.toHaveBeenCalled();
        }
    });
    it('off (no folder) the bytes are exactly what setLater writes', async () => {
        const a = new World({ laterFolder: '' });
        a.add('0 Inbox/a.md', PLAIN);
        await setLaterAndPark(a.plugin(), '0 Inbox/a.md', TOMORROW, NOW);
        const b = new World({ laterFolder: '' });
        b.add('0 Inbox/a.md', PLAIN);
        await setLater(b.plugin(), '0 Inbox/a.md', TOMORROW, NOW);
        expect(a.text('0 Inbox/a.md')).toBe(b.text('0 Inbox/a.md'));
        expect(a.renameFile).not.toHaveBeenCalled();
    });
});

describe('Undo of Later', () => {
    const park = async () => {
        const r = await setLaterAndPark(w.plugin(), '0 Inbox/a.md', TOMORROW, NOW);
        if (!r.ok) throw new Error(r.error);
        return r.value;
    };
    it('after a move puts the note back and restores the date (none before: the original bytes)', async () => {
        w.add('0 Inbox/a.md', PLAIN);
        const receipt = await park();
        const back = await undoLater(w.plugin(), receipt);
        expect(back.errors).toEqual([]);
        expect(w.text('0 Inbox/a.md')).toBe(PLAIN);
        expect(w.text('Later/a.md')).toBeUndefined();
        expect(receipt.to).toBeNull();
    });
    it('restores the date the note had before', async () => {
        w.add('0 Inbox/a.md', DATED(FAR));
        const receipt = await park();
        expect(receipt.dayBefore).toBe(FAR);
        await undoLater(w.plugin(), receipt);
        expect(w.text('0 Inbox/a.md')).toBe(DATED(FAR));
    });
    it('without a move (a project note) is today\'s Undo', async () => {
        w.add('2 Areas/Health/plan.md', PLAIN);
        const r = await setLaterAndPark(w.plugin(), '2 Areas/Health/plan.md', TOMORROW, NOW);
        if (!r.ok) throw new Error(r.error);
        const back = await undoLater(w.plugin(), r.value);
        expect(back.errors).toEqual([]);
        expect(w.text('2 Areas/Health/plan.md')).toBe(PLAIN);
    });
    it('after a refused parking is the date-only Undo, the note still in the inbox', async () => {
        w.add('0 Inbox/a.md', PLAIN);
        w.add('Later/a.md', 'someone else');
        const receipt = await park();
        const back = await undoLater(w.plugin(), receipt);
        expect(back.errors).toEqual([]);
        expect(w.text('0 Inbox/a.md')).toBe(PLAIN);
        expect(w.text('Later/a.md')).toBe('someone else');
    });
    it('with the Later folder off is today\'s Undo', async () => {
        w = new World({ laterFolder: '' });
        w.add('0 Inbox/a.md', PLAIN);
        const receipt = await park();
        expect((await undoLater(w.plugin(), receipt)).errors).toEqual([]);
        expect(w.text('0 Inbox/a.md')).toBe(PLAIN);
    });
    it('refuses, changing nothing, when the date is another one by now', async () => {
        w.add('0 Inbox/a.md', PLAIN);
        const receipt = await park();
        await setLater(w.plugin(), 'Later/a.md', FAR, NOW);
        const back = await undoLater(w.plugin(), receipt);
        expect(back.errors[0].error).toBe('filing-undo-newer-date');
        expect(w.text('Later/a.md')).toContain(FAR);
        expect(receipt.to).toBe('Later/a.md');
    });
    it('refuses when the date was removed', async () => {
        w.add('0 Inbox/a.md', PLAIN);
        const receipt = await park();
        w.disk.set('Later/a.md', PLAIN);
        expect((await undoLater(w.plugin(), receipt)).errors[0].error).toBe('filing-undo-unavailable');
        expect(w.renameFile).toHaveBeenCalledTimes(1);
    });
    it('refuses when a different file now sits at the note\'s path', async () => {
        w.add('0 Inbox/a.md', PLAIN);
        const receipt = await park();
        w.files.delete('Later/a.md');
        w.add('Later/a.md', DATED(TOMORROW));
        expect((await undoLater(w.plugin(), receipt)).errors[0].error).toBe('filing-undo-unavailable');
        expect(w.renameFile).toHaveBeenCalledTimes(1);
    });
    it('refuses, changing nothing, when an unrelated file holds the old name', async () => {
        w.add('0 Inbox/a.md', PLAIN);
        const receipt = await park();
        w.add('0 Inbox/a.md', 'a new note');
        const back = await undoLater(w.plugin(), receipt);
        expect(back.errors[0].error).toBe('later-undo-taken');
        expect(w.text('Later/a.md')).toContain(TOMORROW);
        expect(w.text('0 Inbox/a.md')).toBe('a new note');
    });
    it('a date that cannot be restored after the move says so, and a second Undo finishes only the date', async () => {
        w.add('0 Inbox/a.md', DATED(FAR));
        const receipt = await park();
        w.afterRename = () => { w.failProcess = true; };
        const first = await undoLater(w.plugin(), receipt);
        expect(first.errors[0].error).toBe('later-undo-date');
        expect(w.files.get('0 Inbox/a.md')).toBe(receipt.file);
        expect(receipt.to).toBeNull();
        w.failProcess = false;
        const renames = w.renameFile.mock.calls.length;
        const second = await undoLater(w.plugin(), receipt);
        expect(second.errors).toEqual([]);
        expect(w.renameFile.mock.calls.length).toBe(renames);
        expect(w.text('0 Inbox/a.md')).toBe(DATED(FAR));
    });
});

describe('Bring back by hand', () => {
    it('with no Later folder is the plain bringBack', async () => {
        w = new World({ laterFolder: '' });
        w.add('0 Inbox/a.md', DATED(FAR));
        const r = await bringBackNow(w.plugin(), ['0 Inbox/a.md']);
        expect(r.items[0].state).toBe('changed');
        expect(w.text('0 Inbox/a.md')).toBe(PLAIN);
        expect(w.renameFile).not.toHaveBeenCalled();
    });
    it('a note outside the Later folder only loses its date', async () => {
        w.add('2 Areas/Health/plan.md', DATED(FAR));
        await bringBackNow(w.plugin(), ['2 Areas/Health/plan.md']);
        expect(w.text('2 Areas/Health/plan.md')).toBe(PLAIN);
        expect(w.renameFile).not.toHaveBeenCalled();
    });
    it('a note in the Later folder, even with a date still ahead, goes to the inbox and loses its date', async () => {
        w.add('Later/a.md', DATED(FAR));
        const r = await bringBackNow(w.plugin(), ['Later/a.md']);
        expect(r.errors).toEqual([]);
        expect(r.items[0]).toEqual({ path: '0 Inbox/a.md', state: 'changed' });
        expect(w.text('0 Inbox/a.md')).toBe(PLAIN);
    });
    it('a taken name changes nothing: the date stays and the note stays set aside', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.add('0 Inbox/a.md', 'other');
        const r = await bringBackNow(w.plugin(), ['Later/a.md']);
        expect(r.errors[0].error).toBe('later-return-taken');
        expect(w.text('Later/a.md')).toBe(DATED(FAR));
    });
    it('a move that fails changes nothing', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.failRename = true;
        const r = await bringBackNow(w.plugin(), ['Later/a.md']);
        expect(r.errors[0].error).toBe('filing-failed');
        expect(w.text('Later/a.md')).toBe(DATED(FAR));
    });
    it('a date that cannot be removed after the move leaves the note in the inbox with its date', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.afterRename = () => { w.failProcess = true; };
        const r = await bringBackNow(w.plugin(), ['Later/a.md']);
        expect(r.errors[0].error).toBe('later-bring-date');
        expect(w.text('0 Inbox/a.md')).toBe(DATED(FAR));
    });
    it('a Later folder that is no longer valid is today\'s behaviour: the date goes, nothing moves', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.settings.sweepInboxFolders = ['0 Inbox', 'Later'];
        await bringBackNow(w.plugin(), ['Later/a.md']);
        expect(w.text('Later/a.md')).toBe(PLAIN);
        expect(w.renameFile).not.toHaveBeenCalled();
    });
    it('works on a computer that does not own the return', async () => {
        w.settings.laterDeviceId = 'bbbb9999-0000';
        w.add('Later/a.md', DATED(FAR));
        expect((await bringBackNow(w.plugin(), ['Later/a.md'])).errors).toEqual([]);
        expect(w.text('0 Inbox/a.md')).toBe(PLAIN);
    });
    it('handles a mixed list in order', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.add('2 Areas/Health/plan.md', DATED(FAR));
        const r = await bringBackNow(w.plugin(), ['2 Areas/Health/plan.md', 'Later/a.md']);
        expect(r.items.map((i) => i.state)).toEqual(['changed', 'changed']);
        expect(w.text('0 Inbox/a.md')).toBe(PLAIN);
    });
});

describe('the return of due notes', () => {
    it('moves a due note to the inbox and keeps its date; a note not yet due, one without a date and one moved away by hand stay', async () => {
        w.add('Later/due.md', DATED(PAST));
        w.add('Later/today.md', DATED('2026-12-21'));
        w.add('Later/future.md', DATED(FAR));
        w.add('Later/nodate.md', PLAIN);
        w.add('2 Areas/Health/away.md', DATED(PAST));
        const r = await returnDue(w.plugin(), NOW);
        expect(r.items.sort()).toEqual(['0 Inbox/due.md', '0 Inbox/today.md']);
        expect(w.text('0 Inbox/due.md')).toBe(DATED(PAST));
        expect(w.text('Later/future.md')).toBe(DATED(FAR));
        expect(w.text('Later/nodate.md')).toBe(PLAIN);
        expect(w.text('2 Areas/Health/away.md')).toBe(DATED(PAST));
    });
    it('leaves a note whose name is taken and reports it; the next run brings it once the name is free', async () => {
        w.add('Later/a.md', DATED(PAST));
        const taken = w.add('0 Inbox/a.md', 'other');
        const first = await returnDue(w.plugin(), NOW);
        expect(first.errors).toEqual([{ source: 'Later/a.md', error: 'later-return-taken' }]);
        expect(w.text('Later/a.md')).toBe(DATED(PAST));
        w.files.delete('0 Inbox/a.md'); w.disk.delete('0 Inbox/a.md'); void taken;
        expect((await returnDue(w.plugin(), NOW)).items).toEqual(['0 Inbox/a.md']);
    });
    it('a protected home refuses', async () => {
        w = new World({ protectedFolders: ['0 Inbox'] });
        w.add('Later/a.md', DATED(PAST));
        const r = await returnDue(w.plugin(), NOW);
        expect(r.errors[0].error).toBe('filing-protected');
        expect(w.text('Later/a.md')).toBe(DATED(PAST));
    });
    it('does nothing on a computer that does not own it, with no owner, with the rhythm off or an invalid folder', async () => {
        for (const over of [{ laterDeviceId: 'bbbb9999-0000' }, { laterDeviceId: '' }, { weeklyRhythm: false }, { sweepInboxFolders: [] as string[] }, { laterFolder: '' }]) {
            w = new World(over);
            w.add('Later/a.md', DATED(PAST));
            const r = await returnDue(w.plugin(), NOW);
            expect([r.items, r.errors], JSON.stringify(over)).toEqual([[], []]);
            expect(w.text('Later/a.md')).toBe(DATED(PAST));
        }
    });
    it('stops before the next note when the owner changes mid-run', async () => {
        w.add('Later/a.md', DATED(PAST));
        w.add('Later/b.md', DATED(PAST));
        w.afterRename = () => { w.settings.laterDeviceId = 'bbbb9999-0000'; };
        const r = await returnDue(w.plugin(), NOW);
        expect(r.items).toHaveLength(1);
        expect(w.renameFile).toHaveBeenCalledTimes(1);
    });
    it('stops when told to, and when the note changed since the list was made', async () => {
        w.add('Later/a.md', DATED(PAST));
        w.add('Later/b.md', DATED(PAST));
        let stop = false;
        w.afterRename = () => { stop = true; };
        const r = await returnDue(w.plugin(), NOW, { stopped: () => stop });
        expect(r.items).toHaveLength(1);
        // a date pushed ahead on the live note before its turn: it stays
        w = new World();
        w.add('Later/c.md', DATED(PAST));
        const p = w.plugin();
        const cache = (p as { app: { metadataCache: { getFileCache: (f: unknown) => unknown } } }).app.metadataCache;
        cache.getFileCache = () => ({ frontmatter: { 'aio-later': PAST } });
        w.disk.set('Later/c.md', DATED(FAR));
        expect((await returnDue(p, NOW)).items).toEqual([]);
        expect(w.text('Later/c.md')).toBe(DATED(FAR));
    });
});

describe('the rescue', () => {
    it('brings every note home, future dates kept, whatever the rhythm and the owner say; a taken name stays listed', async () => {
        w = new World({ weeklyRhythm: false, laterDeviceId: 'bbbb9999-0000' });
        w.add('Later/a.md', DATED(FAR));
        w.add('Later/b.md', DATED(PAST));
        w.add('Later/c.md', PLAIN);
        w.add('0 Inbox/c.md', 'other');
        expect(laterFolderCount(w.plugin())).toBe(3);
        const r = await emptyLaterFolder(w.plugin());
        expect(r.items.sort()).toEqual(['0 Inbox/a.md', '0 Inbox/b.md']);
        expect(r.errors).toEqual([{ source: 'Later/c.md', error: 'later-return-taken' }]);
        expect(w.text('0 Inbox/a.md')).toBe(DATED(FAR));
        expect(laterFolderCount(w.plugin())).toBe(1);
    });
    it('does not move a note when the Later folder is protected, and says so', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.settings.protectedFolders = ['Later'];
        const r = await emptyLaterFolder(w.plugin());
        expect([r.items, r.errors.map((e) => e.error)]).toEqual([[], ['later-folder-protected']]);
        expect(w.text('Later/a.md')).toBe(DATED(FAR));
        expect(laterFolderCount(w.plugin())).toBe(1);
    });
    it('still works when another setting made the folder invalid (the inbox list now contains it): count and move by the configured path, to a home that does not overlap', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.settings.sweepInboxFolders = ['Later/Sub', '0 Inbox'];
        expect(laterFolderState(w.settings)).toEqual({ ok: false, code: 'later-folder-invalid' });
        expect(laterFolderCount(w.plugin())).toBe(1);
        const r = await emptyLaterFolder(w.plugin());
        expect(r.items).toEqual(['0 Inbox/a.md']);
        expect(w.text('0 Inbox/a.md')).toBe(DATED(FAR));
    });
    it('with no inbox folder that does not overlap there is nowhere to go', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.settings.sweepInboxFolders = ['Later'];
        const r = await emptyLaterFolder(w.plugin());
        expect(r.errors.map((e) => e.error)).toEqual(['later-folder-no-inbox']);
        expect(w.text('Later/a.md')).toBe(DATED(FAR));
    });
    it('clearing or changing the folder stays refused while notes remain, whatever made it invalid', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.settings.sweepInboxFolders = ['Later', '0 Inbox'];
        const save = vi.fn(async () => 'saved' as const);
        expect((await changeLaterFolder(w.plugin(), '', save)).kind).toBe('not-empty');
        expect(save).not.toHaveBeenCalled();
    });
});

describe('audit round 1', () => {
    it('Bring back reads the folder under each note\'s own lock: a setting change between two notes counts', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.add('Later/b.md', DATED(FAR));
        w.afterRename = () => { w.settings.laterFolder = ''; };
        const r = await bringBackNow(w.plugin(), ['Later/a.md', 'Later/b.md']);
        expect(r.errors).toEqual([]);
        expect(w.text('0 Inbox/a.md')).toBe(PLAIN);
        // the folder is off by the second note: its date goes, it does not move
        expect(w.text('Later/b.md')).toBe(PLAIN);
        expect(w.renameFile).toHaveBeenCalledTimes(1);
    });
    it('Bring back takes the current home and membership: a note moved out by hand while queued is date-only', async () => {
        const f = w.add('Later/a.md', DATED(FAR));
        const queued = bringBackNow(w.plugin(), ['Later/a.md']);
        // before the lock is reached, the note is moved by hand and the inbox list changes
        await w.renameFile(f, '2 Areas/Health/a.md');
        w.settings.sweepInboxFolders = ['1 Other'];
        const r = await queued;
        expect(r.items[0].state === 'missing' || r.items[0].state === 'changed').toBe(true);
        expect(w.files.has('1 Other/a.md')).toBe(false);
    });
    it('the rescue skips a note moved by hand or a folder changed after the list was made', async () => {
        const a = w.add('Later/a.md', DATED(FAR));
        w.add('Later/b.md', DATED(FAR));
        const running = emptyLaterFolder(w.plugin());
        await w.renameFile(a, '2 Areas/Health/a.md');
        const r = await running;
        expect(w.files.has('0 Inbox/a.md')).toBe(false);
        expect(r.items).toEqual(['0 Inbox/b.md']);
        w = new World();
        w.add('Later/a.md', DATED(FAR));
        w.add('Later/b.md', DATED(FAR));
        w.afterRename = () => { w.settings.laterFolder = '0 Inbox/Later'; };
        const r2 = await emptyLaterFolder(w.plugin());
        expect(r2.items).toHaveLength(1);
    });
    it('an empty aio-later is no date: not due, not moved; a malformed one still is', async () => {
        w.add('Later/empty.md', '---\ntitle: Call\naio-later:\n---\nBody.\n');
        w.add('Later/typo.md', '---\ntitle: Call\naio-later: soon\n---\nBody.\n');
        const r = await returnDue(w.plugin(), NOW);
        expect(r.items).toEqual(['0 Inbox/typo.md']);
        expect(w.files.has('Later/empty.md')).toBe(true);
    });
    it('one note that throws does not stop the others, and is reported with its path', async () => {
        w.add('Later/a.md', DATED(PAST));
        w.add('Later/b.md', DATED(PAST));
        let n = 0;
        w.renameFile.mockImplementationOnce(async () => { n++; throw new Error('disk'); });
        const r = await returnDue(w.plugin(), NOW);
        expect(n).toBe(1);
        expect(r.items).toHaveLength(1);
        expect(r.errors).toHaveLength(1);
        expect(r.errors[0].source).toMatch(/^Later\//);
    });
    it('a Bring back that cannot write keeps the specific code', async () => {
        w = new World({ laterFolder: '', protectedFolders: ['0 Inbox/Private'] });
        w.add('0 Inbox/Private/a.md', DATED(FAR));
        const r = await bringBackNow(w.plugin(), ['0 Inbox/Private/a.md']);
        expect(r.errors[0].error).toBe('protected-path');
    });
    it('Later never fails after the date is written: a throwing leftOut, busy check or move leaves the note in the inbox', async () => {
        w.add('0 Inbox/a.md', PLAIN);
        const deps = { busy: () => false, leftOut: async () => { throw new Error('boom'); }, undecided: async () => false, takeLater: async () => ({ ok: true as const, value: null }), putLater: async () => true, moved: async () => undefined };
        const r = await setLaterAndPark(w.plugin(), '0 Inbox/a.md', TOMORROW, NOW, deps);
        expect(r.ok && [r.value.to, r.value.parkRefused]).toEqual([null, 'filing-failed']);
        expect(w.text('0 Inbox/a.md')).toContain(TOMORROW);
        w.add('0 Inbox/b.md', PLAIN);
        const r2 = await setLaterAndPark(w.plugin(), '0 Inbox/b.md', TOMORROW, NOW, { ...deps, busy: () => { throw new Error('boom'); } });
        expect(r2.ok && r2.value.parkRefused).toBe('filing-failed');
    });
    it('the return checks owner and home again after reading the note', async () => {
        w.add('Later/a.md', DATED(PAST));
        const p = w.plugin() as { app: { vault: { read: (f: { path: string }) => Promise<string>; cachedRead: (f: { path: string }) => Promise<string> } } };
        const read = p.app.vault.cachedRead;
        p.app.vault.cachedRead = async (f) => { w.settings.laterDeviceId = 'bbbb9999-0000'; return read(f); };
        p.app.vault.read = p.app.vault.cachedRead;
        const r = await returnDue(w.plugin(), NOW);
        expect(r.items).toEqual([]);
        expect(w.renameFile).not.toHaveBeenCalled();
    });
    it('a folder change waits for a Later still in flight, then sees the note that landed', async () => {
        w.add('0 Inbox/a.md', PLAIN);
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const deps = { busy: () => false, leftOut: async () => { await gate; return false; }, undecided: async () => false, takeLater: async () => ({ ok: true as const, value: null }), putLater: async () => true, moved: async () => undefined };
        const park = setLaterAndPark(w.plugin(), '0 Inbox/a.md', TOMORROW, NOW, deps);
        const save = vi.fn(async () => 'saved' as const);
        const change = changeLaterFolder(w.plugin(), 'Parked', save);
        await Promise.resolve();
        expect(save).not.toHaveBeenCalled();
        release();
        await park;
        expect(await change).toEqual({ kind: 'not-empty', count: 1, folder: 'Later' });
        expect(save).not.toHaveBeenCalled();
    });
    it('an inbox folder that is the vault root makes the Later folder invalid', () => {
        expect(laterFolderState({ ...w.settings, sweepInboxFolders: [''] })).toEqual({ ok: false, code: 'later-folder-invalid' });
        expect(laterFolderState({ ...w.settings, sweepInboxFolders: ['0 Inbox', '/'] })).toEqual({ ok: false, code: 'later-folder-invalid' });
    });
    it('blocks the rescue when the Later folder overlaps the Feeds folder or an output folder', async () => {
        w.add('Later/a.md', DATED(FAR));
        w.settings.feedsFolder = 'Later';
        let r = await emptyLaterFolder(w.plugin());
        expect([r.items, r.errors.map((e) => e.error)]).toEqual([[], ['later-folder-invalid']]);
        w.settings.feedsFolder = '';
        w.settings.pluginFolder = 'Later/Output';
        r = await emptyLaterFolder(w.plugin());
        expect(r.errors.map((e) => e.error)).toEqual(['later-folder-invalid']);
        expect(w.text('Later/a.md')).toBe(DATED(FAR));
    });
});

