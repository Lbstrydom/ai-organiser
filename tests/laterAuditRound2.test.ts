/** Audit round 2 of the Later folder: synced settings, a re-check after every await, Later never failing after the date, the folder change refusal, a YAML date in the list. */
import { describe, it, expect, vi } from 'vitest';
import { applySyncedLaterSettings, SyncedLaterReader } from '../src/core/syncedLaterSettings';
import { scanInbox } from '../src/services/filing/inboxScan';
import { changeLaterFolder } from '../src/services/filing/laterFolder';
import { DEFAULT_SETTINGS } from '../src/core/settings';

describe('synced Later settings', () => {
    it('copies only well-formed values and leaves the rest alone', () => {
        const target = { laterFolder: 'Later', laterDeviceId: 'a', feedsFolder: '', weeklyRhythm: true, sweepInboxFolders: ['0 Inbox'] };
        applySyncedLaterSettings(target, { laterFolder: 'Parked', laterDeviceId: 'b', feedsFolder: 7, weeklyRhythm: false, sweepInboxFolders: ['1 In', 'x'] });
        expect(target).toEqual({ laterFolder: 'Parked', laterDeviceId: 'b', feedsFolder: '', weeklyRhythm: false, sweepInboxFolders: ['1 In', 'x'] });
        applySyncedLaterSettings(target, { weeklyRhythm: 'yes', sweepInboxFolders: [1] });
        applySyncedLaterSettings(target, null);
        expect(target.weeklyRhythm).toBe(false);
        expect(target.sweepInboxFolders).toEqual(['1 In', 'x']);
    });
});

describe('the set-aside list', () => {
    it('writes a YAML date as the day, not as a Date string', () => {
        const file = { path: '2 Areas/plan.md', basename: 'plan', ctime: 0, mtime: 0, hasHandoff: false, frontmatter: { 'aio-later': new Date('2099-01-05T00:00:00Z') } };
        const scan = scanInbox([file], { inboxFolders: ['0 Inbox'], now: new Date('2026-12-21T12:00:00').getTime(), filingOn: true, claimed: new Set(), excluded: () => false });
        expect(scan.setAside[0].until).toBe('2099-01-05');
    });
});

describe('changing the Later folder setting', () => {
    const plugin = (laterFolder: string, notes: string[]) => ({
        settings: { ...DEFAULT_SETTINGS, featureFlags: { 'inbox-sweep': true }, weeklyRhythm: true, sweepInboxFolders: ['0 Inbox'], laterFolder, laterDeviceId: '' },
        saveSettings: async () => undefined,
        app: { vault: { getAbstractFileByPath: (p: string) => (p === laterFolder ? { children: notes.map((n) => ({ extension: 'md', path: `${laterFolder}/${n}`, name: n })) } : null) }, loadLocalStorage: () => 'aaaa1111-2222', saveLocalStorage: () => undefined },
    });
    it('is refused, changing nothing, while the old folder still holds notes — also when clearing it', async () => {
        const { TFolder, TFile } = await import('./mocks/obsidian');
        const p = plugin('Later', []);
        const folder = Object.assign(new TFolder(), { path: 'Later', children: [Object.assign(new TFile(), { path: 'Later/a.md', name: 'a.md', extension: 'md' })] });
        (p.app.vault as { getAbstractFileByPath: (x: string) => unknown }).getAbstractFileByPath = (x: string) => (x === 'Later' ? folder : null);
        const save = vi.fn(async () => 'saved' as const);
        expect(await changeLaterFolder(p as never, 'Parked', save)).toEqual({ kind: 'not-empty', count: 1, folder: 'Later' });
        expect(await changeLaterFolder(p as never, '', save)).toEqual({ kind: 'not-empty', count: 1, folder: 'Later' });
        expect(save).not.toHaveBeenCalled();
        folder.children = [];
        expect(await changeLaterFolder(p as never, 'Parked', save)).toEqual({ kind: 'saved', claimFailed: false });
        expect(save).toHaveBeenCalledWith('Parked');
    });
    it('an unchanged value and an invalid folder save nothing; the first folder claims the return', async () => {
        const p = plugin('', []);
        const save = vi.fn(async () => 'saved' as const);
        expect(await changeLaterFolder(p as never, '  ', save)).toEqual({ kind: 'unchanged' });
        expect(await changeLaterFolder(p as never, '0 Inbox/Later', save)).toEqual({ kind: 'invalid', code: 'later-folder-invalid' });
        expect(save).not.toHaveBeenCalled();
        expect(await changeLaterFolder(p as never, 'Later', save)).toEqual({ kind: 'saved', claimFailed: false });
        expect(p.settings.laterDeviceId).toBe('aaaa1111-2222');
        expect(await changeLaterFolder(p as never, 'Other', async () => 'failed')).toEqual({ kind: 'failed' });
    });
});

describe('reading the synced settings', () => {
    const target = () => ({ laterFolder: 'Later', laterDeviceId: 'a', feedsFolder: '', weeklyRhythm: true, sweepInboxFolders: ['0 Inbox'] });
    it('an older read that finishes last never overwrites a newer one', async () => {
        const t = target();
        const reader = new SyncedLaterReader(() => t, () => null);
        let slow!: (v: { laterDeviceId: string }) => void;
        const first = reader.apply(() => new Promise((r) => { slow = r; }));
        await reader.apply(async () => ({ laterDeviceId: 'newer' }));
        slow({ laterDeviceId: 'older' });
        await first;
        expect(t.laterDeviceId).toBe('newer');
    });
    it('a failed read pauses the return job once, and the next good read resumes it', async () => {
        const t = target();
        const calls: boolean[] = [];
        const reader = new SyncedLaterReader(() => t, () => ({ setSyncUnsure: (u) => { calls.push(u); } }));
        await reader.apply(async () => { throw new Error('unreadable'); });
        await reader.apply(async () => { throw new Error('unreadable'); });
        expect(calls).toEqual([true, true, true, true]);
        await reader.apply(async () => ({ laterDeviceId: 'b' }));
        expect(calls).toEqual([true, true, true, true, true, false]);
        expect(t.laterDeviceId).toBe('b');
    });
    it('a read with no snapshot or no readable owner is unsure and clears nothing', async () => {
        const t = target();
        const calls: boolean[] = [];
        const reader = new SyncedLaterReader(() => t, () => ({ setSyncUnsure: (u) => { calls.push(u); } }));
        await reader.apply(async () => null);
        await reader.apply(async () => ({ laterDeviceId: null }));
        await reader.apply(async () => ({ laterDeviceId: 5 }));
        expect(calls).toEqual([true, true, true, true, true, true]);
        expect(t.laterFolder).toBe('Later');
        await reader.apply(async () => ({ laterDeviceId: '' }));
        expect(calls.slice(6)).toEqual([true, false]);
    });
    it('pauses the return while a read is pending, and only a newest good read resumes it', async () => {
        const t = target();
        const calls: boolean[] = [];
        const reader = new SyncedLaterReader(() => t, () => ({ setSyncUnsure: (u) => { calls.push(u); } }));
        let finish!: (v: { laterDeviceId: string }) => void;
        const first = reader.apply(() => new Promise((r) => { finish = r; }));
        expect(calls).toEqual([true]);
        finish({ laterDeviceId: 'b' });
        await first;
        expect(calls).toEqual([true, false]);
        // a superseded read leaves the state to the newer one
        let slow!: (v: { laterDeviceId: string }) => void;
        const old = reader.apply(() => new Promise((r) => { slow = r; }));
        const newer = reader.apply(async () => { throw new Error('x'); });
        slow({ laterDeviceId: 'old' });
        await Promise.all([old, newer]);
        expect(calls.slice(2)).toEqual([true, true, true]);
        expect(t.laterDeviceId).toBe('b');
    });
    it('a snapshot with no owner field means no owner: well-formed, not unsure', async () => {
        const t = target();
        const calls: boolean[] = [];
        const reader = new SyncedLaterReader(() => t, () => ({ setSyncUnsure: (u) => { calls.push(u); } }));
        await reader.apply(async () => ({ laterFolder: 'Parked' }));
        expect(calls).toEqual([true, false]);
        expect([t.laterDeviceId, t.laterFolder]).toEqual(['', 'Parked']);
    });
});

