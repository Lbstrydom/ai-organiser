/**
 * With the weekly-rhythm switch off the plugin is what it was: the page's groups and count, the menu plan, the command list, the saved
 * settings and what filing does with a note that has a return date. Each expectation below is the pre-rhythm behaviour written out by hand.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { getTranslations } from '../src/i18n';
import { readWaiting } from '../src/services/process/waitingSources';
import { buildSnapshot } from '../src/services/process/waitingModel';
import { ACTIONS, ACTION_BY_ID } from '../src/core/actionRegistry';
import { registerCommands } from '../src/commands/index';
import { createTFile, createTFolder } from './mocks/obsidian';
import { fileNote, filingDeps } from '../src/services/filing/fileNote';
import { SeriesWorld, uuid } from './helpers/seriesWorld';
import { sweepLineText } from '../src/services/inboxSweep/sweepLineText';

const NOW = new Date('2026-12-17T12:00:00').getTime();
afterEach(() => { vi.useRealTimers(); });

function plugin(settings: Record<string, unknown>) {
    const notes: Array<[string, Record<string, unknown>]> = [
        ['0 Inbox/in.md', { 'aio-later': '2026-12-10' }],
        ['Projects/out.md', { 'aio-later': '2026-12-10' }],
        ['Projects/future.md', { 'aio-later': '2026-12-30' }],
    ];
    const files = notes.map(([path]) => ({ path, basename: path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, ''), stat: { ctime: NOW - 86400000, mtime: NOW - 86400000 } }));
    return {
        t: getTranslations('en'),
        settings: { ...DEFAULT_SETTINGS, featureFlags: { 'inbox-sweep': true }, sweepInboxFolders: ['0 Inbox'], ...settings },
        app: { vault: { getMarkdownFiles: () => files, getAbstractFileByPath: () => null }, metadataCache: { getFileCache: (f: { path: string }) => ({ frontmatter: notes.find(([p]) => p === f.path)![1] }) } },
    };
}

describe('the page', () => {
    it('filing on, rhythm off: only the note to file, the future date set aside, no Back today anywhere', async () => {
        vi.useFakeTimers(); vi.setSystemTime(NOW);
        const r = await readWaiting(plugin({ noteFiling: true }) as never);
        expect(r.groups.map((g) => g.group)).toEqual(['filing']);
        expect(r.groups[0].items.map((i) => [i.title, i.actions])).toEqual([['in', ['file', 'open']]]);
        expect(r.setAside).toEqual([{ path: 'Projects/future.md', title: 'future', until: '2026-12-30' }]);
        expect(r.dueAt).toBe(new Date('2026-12-30T00:00:00').getTime());
        expect(buildSnapshot(1, r.groups, r).count).toBe(1);
    });

    it('rhythm off, filing on: a meeting of a series whose day has come is the row it was, without its open points', async () => {
        vi.useFakeTimers(); vi.setSystemTime(NOW);
        const w = new SeriesWorld();
        w.note('0 Inbox/A.md', { id: 1, day: '2026-12-09', open: ['Who pays'] });
        w.note('0 Inbox/B.md', { id: 2, day: '2026-12-16', props: `aio-same-meeting: ${uuid(1)}\naio-later: "2026-12-17"` });
        const settings = { ...DEFAULT_SETTINGS, featureFlags: { 'inbox-sweep': true }, sweepInboxFolders: ['0 Inbox'], noteFiling: true };
        const off = await readWaiting(w.make(settings) as never);
        expect(JSON.stringify(off)).not.toContain('lastTime');
        const on = await readWaiting(w.make({ ...settings, weeklyRhythm: true, noteFiling: false }) as never);
        expect(on.groups.flatMap((g) => g.items).filter((i) => i.lastTime !== undefined).map((i) => [i.group, i.lastTime])).toEqual([['backToday', '0 Inbox/B.md']]);
    });

    it('both off: no group, no set-aside line, no timer, a count of nothing', async () => {
        vi.useFakeTimers(); vi.setSystemTime(NOW);
        const r = await readWaiting(plugin({}) as never);
        expect(r.groups).toEqual([]);
        expect(r.setAside).toBeUndefined();
        expect(r.dueAt).toBeUndefined();
        const snap = buildSnapshot(1, r.groups, r);
        expect(snap.count).toBe(0);
        expect(snap.setAside).toEqual([]);
        expect(snap.dueAt).toBeNull();
    });

    it('the switch on without any inbox feature does nothing either', async () => {
        vi.useFakeTimers(); vi.setSystemTime(NOW);
        const r = await readWaiting(plugin({ weeklyRhythm: true, featureFlags: {} }) as never);
        expect(r.groups).toEqual([]);
    });
});

describe('the menu and the picker', () => {
    it('the new action is search-only: the tasks menu group has no more items than before, and the limit is not raised', () => {
        const entry = ACTION_BY_ID.get('bring-back-on')!;
        expect(entry.menu).toBe('search-only');
        expect(entry.icon).toBe('clock');
        expect(entry.synonyms).toEqual(expect.arrayContaining(['tickler', 'remind', 'snooze']));
        const tasks = ACTIONS.filter((a) => typeof a.menu === 'object' && a.menu.group === 'tasks').map((a) => a.id);
        expect(tasks).not.toContain('bring-back-on');
        expect(tasks.length).toBeLessThanOrEqual(9);
    });
});

describe('the commands and the saved settings', () => {
    const run = (settings: typeof DEFAULT_SETTINGS) => {
        const added: string[] = [];
        const p = { settings, t: { commands: {} }, app: { workspace: { on: () => ({}) }, vault: { on: () => ({}) } }, addCommand: (c: { id: string }) => { added.push(c.id); }, registerEvent: () => undefined, register: () => undefined };
        try { registerCommands(p as never); } catch { /* an unrelated registrar needing more of the plugin */ }
        return added;
    };
    it('Bring back on… is registered only while the switch and an inbox feature are on', () => {
        const flags = { 'inbox-sweep': true, provider: true };
        expect(run({ ...DEFAULT_SETTINGS, featureFlags: flags })).not.toContain('bring-back-on');
        expect(run({ ...DEFAULT_SETTINGS, noteFiling: true, featureFlags: flags })).not.toContain('bring-back-on');
        expect(run({ ...DEFAULT_SETTINGS, weeklyRhythm: true, featureFlags: {} })).not.toContain('bring-back-on');
        expect(run({ ...DEFAULT_SETTINGS, weeklyRhythm: true, featureFlags: flags })).toContain('bring-back-on');
    });

    it('Link earlier meetings follows the same switch: no command with it off, and it is search-only in the menu', () => {
        const flags = { 'inbox-sweep': true, provider: true };
        expect(run({ ...DEFAULT_SETTINGS, featureFlags: flags })).not.toContain('link-earlier-meetings');
        expect(run({ ...DEFAULT_SETTINGS, weeklyRhythm: true, featureFlags: flags })).toContain('link-earlier-meetings');
        expect(ACTION_BY_ID.get('link-earlier-meetings')!.menu).toBe('search-only');
    });

    it('Same meeting as… follows the same switch, and is search-only in the menu', () => {
        const flags = { 'inbox-sweep': true, provider: true };
        expect(run({ ...DEFAULT_SETTINGS, noteFiling: true, featureFlags: flags })).not.toContain('same-meeting-as');
        expect(run({ ...DEFAULT_SETTINGS, weeklyRhythm: true, featureFlags: flags })).toContain('same-meeting-as');
        expect(ACTION_BY_ID.get('same-meeting-as')!.menu).toBe('search-only');
    });

    it('Start weekly review follows the same switch: no command with it off, and it is search-only in the menu', () => {
        const flags = { 'inbox-sweep': true, provider: true };
        expect(run({ ...DEFAULT_SETTINGS, featureFlags: flags })).not.toContain('weekly-review');
        expect(run({ ...DEFAULT_SETTINGS, noteFiling: true, featureFlags: flags })).not.toContain('weekly-review');
        expect(run({ ...DEFAULT_SETTINGS, weeklyRhythm: true, featureFlags: flags })).toContain('weekly-review');
        expect(ACTION_BY_ID.get('weekly-review')!.menu).toBe('search-only');
    });

    it('the settings gain one key, off, and the folder for the notes about people, empty', () => {
        expect(Object.keys(DEFAULT_SETTINGS).filter((k) => /rhythm/i.test(k))).toEqual(['weeklyRhythm']);
        expect(DEFAULT_SETTINGS.weeklyRhythm).toBe(false);
        expect(Object.keys(DEFAULT_SETTINGS).filter((k) => /^people/i.test(k))).toEqual(['peopleNotesFolder']);
        expect(DEFAULT_SETTINGS.peopleNotesFolder).toBe('');
    });

    it('a waiting item is written as it always was while the switch is off, whatever the name', () => {
        expect(sweepLineText({ kind: 'waiting_for', text: 'the offer', waitingOn: 'Anna' }, false)).toBe('Waiting: the offer (Anna)');
        expect(sweepLineText({ kind: 'waiting_for', text: 'the offer' }, false)).toBe('Waiting: the offer');
        expect(sweepLineText({ kind: 'next_action', text: 'Call' }, true)).toBe('Call');
    });
});

describe('filing a note with a return date', () => {
    function world(settings: Record<string, unknown>, text: string) {
        const disk = new Map<string, string>([['0 Inbox/a.md', text]]);
        const files = new Map<string, unknown>([['0 Inbox/a.md', createTFile('0 Inbox/a.md')], ['0 Inbox', createTFolder('0 Inbox')], ['2 Areas/Health', createTFolder('2 Areas/Health')]]);
        const rename = vi.fn(async (f: { path: string }, to: string) => { const t = disk.get(f.path) ?? ''; disk.delete(f.path); files.delete(f.path); f.path = to; disk.set(to, t); files.set(to, f); });
        const p = {
            t: getTranslations('en'),
            settings: { ...DEFAULT_SETTINGS, featureFlags: { 'inbox-sweep': true }, noteFiling: true, sweepInboxFolders: ['0 Inbox'], ...settings },
            saveSettings: async () => undefined,
            app: {
                vault: {
                    getAbstractFileByPath: (path: string) => files.get(path) ?? null,
                    read: async (f: { path: string }) => disk.get(f.path) ?? '', cachedRead: async (f: { path: string }) => disk.get(f.path) ?? '',
                    process: async (f: { path: string }, fn: (d: string) => string) => { const next = fn(disk.get(f.path) ?? ''); disk.set(f.path, next); return next; },
                    createFolder: async () => undefined,
                },
                workspace: { getLeavesOfType: () => [] },
                fileManager: { renameFile: rename, trashFile: async () => undefined },
                metadataCache: { resolvedLinks: {}, getFileCache: () => null },
            },
        };
        return { p, disk };
    }
    const note = (day: string) => `---\naio-later: "${day}"\ntags:\n  - x\n---\nBody\n`;
    const req = { path: '0 Inbox/a.md', to: { type: 'move' as const, folder: '2 Areas/Health' } };

    it('switch off: the date is taken off, as before', async () => {
        vi.useFakeTimers(); vi.setSystemTime(NOW);
        const w = world({}, note('2026-12-30'));
        const r = await fileNote(w.p as never, req, filingDeps(w.p as never));
        expect(r.ok && r.value.kind).toBe('moved');
        expect(w.disk.get('2 Areas/Health/a.md')).not.toContain('aio-later');
    });

    it('switch on: a date still ahead is kept, one that has come is taken off, and Undo has nothing to put back', async () => {
        vi.useFakeTimers(); vi.setSystemTime(NOW);
        const ahead = world({ weeklyRhythm: true }, note('2026-12-30'));
        const r = await fileNote(ahead.p as never, req, filingDeps(ahead.p as never));
        expect(ahead.disk.get('2 Areas/Health/a.md')).toContain('aio-later: "2026-12-30"');
        expect(r.ok && r.value.kind === 'moved' && r.value.receipt.later).toBeNull();
        const past = world({ weeklyRhythm: true }, note('2026-12-10'));
        await fileNote(past.p as never, req, filingDeps(past.p as never));
        expect(past.disk.get('2 Areas/Health/a.md')).not.toContain('aio-later');
    });
});
