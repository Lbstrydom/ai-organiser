import { describe, it, expect, vi, afterEach } from 'vitest';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { weeklyRhythmOn, laterOn, countDatedNotes } from '../src/services/rhythm/rhythmGate';
import { backTodayItems } from '../src/services/rhythm/backToday';
import { scanInbox, type ScanFile } from '../src/services/filing/inboxScan';
import { buildSnapshot } from '../src/services/process/waitingModel';
import { PROCESS_GROUPS } from '../src/services/process/processProjection';
import { readWaiting } from '../src/services/process/waitingSources';
import { getTranslations } from '../src/i18n';
import { WaitingStore } from '../src/services/process/waitingStore';

const NOW = new Date('2026-12-17T12:00:00').getTime();
const sets = (flags: Record<string, boolean>, over: Record<string, unknown> = {}) => ({ ...DEFAULT_SETTINGS, featureFlags: flags, ...over }) as never;
const file = (path: string, fm: Record<string, unknown> | undefined = {}, over: Partial<ScanFile> = {}): ScanFile => ({
    path, basename: path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, ''), ctime: NOW - 86400000, mtime: NOW - 86400000, frontmatter: fm, hasHandoff: false, ...over,
});
const opts = (over = {}) => ({ inboxFolders: ['0 Inbox'], now: NOW, filingOn: false, rhythmOn: true, claimed: new Set<string>(), excluded: () => false, isProtected: () => false, ...over });

afterEach(() => { vi.useRealTimers(); });

describe('the gate', () => {
    it('the switch is off by default and a stored value that is not a boolean is off', () => {
        expect(DEFAULT_SETTINGS.weeklyRhythm).toBe(false);
        expect((migrateOldSettings({ weeklyRhythm: true }) as { weeklyRhythm: boolean }).weeklyRhythm).toBe(true);
        expect((migrateOldSettings({ weeklyRhythm: 'yes' }) as { weeklyRhythm: boolean }).weeklyRhythm).toBe(false);
    });

    it('needs the switch and an inbox feature: the same second condition as filing', () => {
        for (const id of ['capture-inbox', 'inbox-sweep', 'plaud-import']) {
            expect(weeklyRhythmOn(sets({ [id]: true }, { weeklyRhythm: true })), id).toBe(true);
            expect(weeklyRhythmOn(sets({ [id]: true })), `${id} without the switch`).toBe(false);
        }
        expect(weeklyRhythmOn(sets({}, { weeklyRhythm: true }))).toBe(false);
    });

    it('dates count when filing is on or the rhythm is on, and in neither case otherwise', () => {
        expect(laterOn(sets({ 'inbox-sweep': true }, { noteFiling: true }))).toBe(true);
        expect(laterOn(sets({ 'inbox-sweep': true }, { weeklyRhythm: true }))).toBe(true);
        expect(laterOn(sets({ 'inbox-sweep': true }))).toBe(false);
        expect(laterOn(sets({}, { weeklyRhythm: true, noteFiling: true }))).toBe(false);
    });
});

describe('the scan with the rhythm on', () => {
    it('lists a due note anywhere in the vault, not a future one, not a people file, and sets future ones aside', () => {
        const out = scanInbox([
            file('Projects/a.md', { 'aio-later': '2026-12-10' }),
            file('Projects/b.md', { 'aio-later': '2026-12-17' }),
            file('Projects/c.md', { 'aio-later': '2026-12-20' }),
            file('Projects/aio-people-0123456789ab.md', { 'aio-later': '2026-12-10' }),
            file('Projects/d.md', { 'aio-later': 'soon' }),
            file('Projects/e.md', {}),
            file('Projects/f.md', { 'aio-later': null }),
        ], opts());
        expect(out.due.map((d) => [d.path, d.day, d.protected])).toEqual([['Projects/a.md', '2026-12-10', false], ['Projects/b.md', '2026-12-17', false], ['Projects/d.md', '', false]]);
        expect(out.setAside.map((s) => s.path)).toEqual(['Projects/c.md']);
        expect(out.toFile).toEqual([]);
        expect(out.dueAt).toBe(new Date('2026-12-20T00:00:00').getTime());
    });

    it('a due note in a protected folder is listed as protected; a future one there is ignored; a left-out folder is ignored', () => {
        const out = scanInbox([
            file('Locked/a.md', { 'aio-later': '2026-12-10' }),
            file('Locked/b.md', { 'aio-later': '2026-12-30' }),
            file('Left/c.md', { 'aio-later': '2026-12-10' }),
        ], opts({ excluded: (p: string) => p.startsWith('Locked/') || p.startsWith('Left/'), isProtected: (p: string) => p.startsWith('Locked/') }));
        expect(out.due.map((d) => [d.path, d.protected])).toEqual([['Locked/a.md', true]]);
        expect(out.setAside).toEqual([]);
        // The protected note's day is still on the timer, so it appears the moment it comes; a left-out folder never is
        expect(out.dueAt).toBe(new Date('2026-12-30T00:00:00').getTime());
        const onlyLeftOut = scanInbox([file('Left/c.md', { 'aio-later': '2026-12-30' })], opts({ excluded: (p: string) => p.startsWith('Left/') }));
        expect(onlyLeftOut.dueAt).toBeNull();
    });

    it('with filing on as well, inbox notes are still listed to file, exactly as before', () => {
        const on = scanInbox([file('0 Inbox/a.md', { 'aio-later': '2026-12-10' })], opts({ filingOn: true }));
        expect(on.toFile.map((r) => r.path)).toEqual(['0 Inbox/a.md']);
        expect(on.due.map((d) => d.path)).toEqual(['0 Inbox/a.md']);
    });

    it('with the rhythm off the scan lists no due notes whatever filing does', () => {
        const out = scanInbox([file('Projects/a.md', { 'aio-later': '2026-12-10' })], opts({ filingOn: true, rhythmOn: false }));
        expect(out.due).toEqual([]);
        expect(out.toFile).toEqual([]);
    });
});

describe('Back today rows', () => {
    const due = [
        { path: 'P/a.md', title: 'a', day: '2026-12-10', protected: false },
        { path: 'P/b.md', title: 'b', day: '2026-12-17', protected: false },
        { path: 'L/c.md', title: 'c', day: '2026-12-11', protected: true },
        { path: 'P/m.md', title: 'm', day: '2026-12-12', protected: false },
    ];

    it('Open, Later and Done; "since" only when later than the day itself; a note another group lists is left out', () => {
        const rows = backTodayItems(due, new Set(['P/m.md']), NOW);
        expect(rows.map((r) => r.sourceId)).toEqual(['later:P/a.md', 'later:L/c.md', 'later:P/b.md']);
        expect(rows[0]).toMatchObject({ group: 'backToday', title: 'a', detail: '2026-12-10', actions: ['open', 'later', 'done'], path: 'P/a.md' });
        expect(rows[2].detail).toBeUndefined();
    });

    it('a protected note has Open only, says why and is not counted', () => {
        const row = backTodayItems(due, new Set(), NOW).find((r) => r.path === 'L/c.md')!;
        expect(row).toMatchObject({ actions: ['open'], heldReason: 'later-protected', uncounted: true });
        const snap = buildSnapshot(1, [{ group: 'backToday', items: backTodayItems(due, new Set(), NOW) }], { newRecordings: 0, processing: 0, reading: 0, signedOut: false });
        expect(snap.parts.backToday).toBe(3);
        expect(snap.count).toBe(3);
    });

    it('Back today is the last group', () => {
        expect(PROCESS_GROUPS[PROCESS_GROUPS.length - 1]).toBe('backToday');
    });
});

describe('counting dated notes when the switch goes off', () => {
    it('counts notes outside the inbox (filing still on) or every dated note (filing off); people files and empty values do not count', () => {
        const files = [file('Projects/a.md', { 'aio-later': '2026-12-10' }), file('Projects/b.md', { 'aio-later': '2027-01-10' }), file('0 Inbox/c.md', { 'aio-later': '2026-12-10' }), file('Projects/d.md', { 'aio-later': 'soon' }), file('Projects/aio-people-0123456789ab.md', { 'aio-later': '2026-12-10' })];
        expect(countDatedNotes(files, ['0 Inbox'], true)).toBe(3);
        expect(countDatedNotes(files, ['0 Inbox'], false)).toBe(4);
    });
    it('a note in a left-out folder never came back, so it is not counted; one the page lists is', () => {
        const files = [file('Projects/a.md', { 'aio-later': '2026-12-10' }), file('Left out/b.md', { 'aio-later': '2026-12-10' }), file('Safe/c.md', { 'aio-later': '2026-12-10' })];
        const listed = (p: string): boolean => !p.startsWith('Left out/');
        expect(countDatedNotes(files, ['0 Inbox'], false, listed)).toBe(2);
        expect(countDatedNotes(files, ['0 Inbox'], true, listed)).toBe(2);
    });
});

/** A plugin the page reads: only the metadata cache, never a file. */
function plugin(settings: Record<string, unknown>, notes: Array<[string, Record<string, unknown>]>) {
    const forbidden = (name: string) => () => { throw new Error(`the page must not call ${name}`); };
    const files = notes.map(([path]) => ({ path, basename: path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, ''), stat: { ctime: NOW - 86400000, mtime: NOW - 86400000 } }));
    return {
        t: getTranslations('en'),
        settings: { ...DEFAULT_SETTINGS, featureFlags: { 'inbox-sweep': true }, sweepInboxFolders: ['0 Inbox'], ...settings },
        app: {
            vault: { getMarkdownFiles: () => files, read: forbidden('vault.read'), cachedRead: forbidden('vault.cachedRead'), getAbstractFileByPath: () => null },
            metadataCache: { getFileCache: (f: { path: string }) => ({ frontmatter: notes.find(([p]) => p === f.path)![1] }) },
        },
    };
}
const listed = async (p: ReturnType<typeof plugin>) => (await readWaiting(p as never)).groups.find((g) => g.group === 'backToday');

describe('a filed note comes back', () => {
    it('not on the page the day before, on it after midnight with no vault event, and Done takes it off', async () => {
        const notes: Array<[string, Record<string, unknown>]> = [['Projects/x.md', { 'aio-later': '2026-12-18' }]];
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-17T12:00:00'));
        const p = plugin({ weeklyRhythm: true }, notes);
        expect((await listed(p))?.items ?? []).toEqual([]);
        const first = await readWaiting(p as never);
        expect(first.dueAt).toBe(new Date('2026-12-18T00:00:00').getTime());
        vi.setSystemTime(new Date('2026-12-18T00:00:05'));
        const after = await listed(p);
        expect(after?.items.map((i) => i.title)).toEqual(['x']);
        expect(after?.items[0].actions).toEqual(['open', 'later', 'done']);
        notes[0][1] = {};
        expect((await listed(p))?.items ?? []).toEqual([]);
    });

    it('the store wakes at the day, so the page needs no vault event', async () => {
        const timers: Array<{ fn: () => void; ms: number }> = [];
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-17T12:00:00'));
        const notes: Array<[string, Record<string, unknown>]> = [['Projects/x.md', { 'aio-later': '2026-12-18' }]];
        const p = plugin({ weeklyRhythm: true }, notes);
        const store = new WaitingStore({ read: () => readWaiting(p as never), timers: { set: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clear: () => undefined }, now: () => Date.now() });
        store.request({ immediate: true });
        await vi.advanceTimersByTimeAsync(10);
        const day = timers.find((t) => t.ms > 1000 * 60 * 60);
        expect(day).toBeDefined();
        expect(store.snapshot()?.parts.backToday).toBe(0);
        vi.setSystemTime(new Date('2026-12-18T00:00:05'));
        day!.fn();
        await vi.advanceTimersByTimeAsync(10);
        expect(store.snapshot()?.parts.backToday).toBe(1);
    });

    it('a note another group lists once is not listed again; once decided it moves to Back today', async () => {
        const id = '3f2b8a4e-1c6d-4e5f-9a7b-0c1d2e3f4a5b';
        const meeting = { 'aio-meeting-id': id, 'aio-note-type': 'meeting', 'aio-actions': 'pending', 'aio-later': '2026-12-10' };
        const settings = { weeklyRhythm: true, featureFlags: { 'plaud-import': true }, plaudAutoCheck: true };
        const withRuntime = (notes: Array<[string, Record<string, unknown>]>) => ({ ...plugin(settings, notes), plaudImport: { checkStatus: () => ({ at: 1, newCount: 0, code: null, state: 'idle' }), subscribe: () => () => undefined, names: { isStarted: () => true, list: () => [] }, processing: { entries: () => [] } } });
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        const undecided = await readWaiting(withRuntime([['Meetings/m.md', meeting]]) as never);
        expect(undecided.groups.find((g) => g.group === 'meetings')?.items).toHaveLength(1);
        expect(undecided.groups.find((g) => g.group === 'backToday')?.items).toEqual([]);
        const decided = await readWaiting(withRuntime([['Meetings/m.md', { ...meeting, 'aio-actions': 'done' }]]) as never);
        expect(decided.groups.find((g) => g.group === 'meetings')?.items).toEqual([]);
        expect(decided.groups.find((g) => g.group === 'backToday')?.items).toHaveLength(1);
    });

    it('a protected note is listed with Open only and is never counted', async () => {
        const p = plugin({ weeklyRhythm: true, protectedFolders: ['Locked'] }, [['Locked/x.md', { 'aio-later': '2026-12-10' }], ['Projects/y.md', { 'aio-later': '2026-12-10' }]]);
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        const r = await readWaiting(p as never);
        const g = r.groups.find((x) => x.group === 'backToday')!;
        expect(g.items.map((i) => [i.title, i.actions])).toEqual([['x', ['open']], ['y', ['open', 'later', 'done']]]);
        expect(buildSnapshot(1, r.groups, r).count).toBe(1);
    });
});

describe('the notice when the switch goes off', () => {
    it('says how many notes will not come back, in the singular and the plural', async () => {
        const { plural } = await import('../src/utils/plural');
        const t = getTranslations('en').rhythm;
        expect(plural(t.switchedOff, 1)).toBe('1 note has a return date. It will not come back while this is off.');
        expect(plural(t.switchedOff, 3)).toBe('3 notes have a return date. They will not come back while this is off.');
    });
});

describe('review findings', () => {
    it('a capture listed in Captures is not listed again in Back today, with filing off', async () => {
        vi.useFakeTimers(); vi.setSystemTime(NOW);
        const base = plugin({ weeklyRhythm: true, featureFlags: { 'capture-inbox': true } }, [['0 Inbox/c.md', { 'aio-later': '2026-12-10' }]]);
        const { captureEntry } = await import('./helpers/captureFixtures');
        const { upsertEntry } = await import('../src/services/captureInbox/captureJournal');
        const { emptyJournal } = await import('../src/services/captureInbox/captureTypes');
        const journal = upsertEntry(emptyJournal(), captureEntry('0 Inbox/c.md', 'failed', { failedStage: 'transcribe', errorText: 'HTTP 503', retriable: true }));
        const ctl = { store: { get: () => journal }, stabilityMs: () => 0 };
        vi.doMock('../src/commands/captureInboxCommands', () => ({ getCaptureController: () => ctl }));
        vi.resetModules();
        const { readWaiting: read } = await import('../src/services/process/waitingSources');
        const r = await read(base as never);
        const captures = r.groups.find((g) => g.group === 'captures')?.items ?? [];
        const back = r.groups.find((g) => g.group === 'backToday')?.items ?? [];
        expect(captures.length).toBeGreaterThan(0);
        for (const c of captures) expect(back.map((b) => b.path)).not.toContain(c.sourceId);
        vi.doUnmock('../src/commands/captureInboxCommands');
    });
});
