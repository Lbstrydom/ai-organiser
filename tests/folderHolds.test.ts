/** Releasable holds: what releases, what never does, and what a stale action is allowed to change. */
import { describe, it, expect, vi } from 'vitest';
import {
    daysUnreviewed, holdKey, isCalendarDate, isDueForReview, newHold, normaliseFolderHolds, pruneHolds, readableDate, releaseReason, renameHolds, type FolderHold,
} from '../src/core/folderHolds';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { evaluateHolds, foldersDueForReview, holdEndText, keepHold, protectWithHold, releaseReviewed } from '../src/services/protection/holdReleaseService';
import { applyProtectedFolders, reconcileProtection } from '../src/commands/protectedFolderCommands';
import { en } from '../src/i18n/en';

const NOW = new Date(2026, 11, 13, 12);
const hold = (extra: Partial<FolderHold> = {}): FolderHold => ({ revision: 'r1', createdAt: '2026-01-01T00:00:00.000Z', ...extra });
const noProject = () => undefined;

describe('when a hold is over', () => {
    it.each([
        ['the day after its end date', '2026-12-12', 'date'],
        ['on its end date', '2026-12-13', null],
        ['before its end date', '2027-01-01', null],
        ['with an unparsable date', 'soon', null],
        ['with an impossible date', '2026-02-30', null],
    ])('%s', (_n, until, expected) => {
        expect(releaseReason(hold({ until }), NOW, noProject)).toBe(expected);
    });

    it.each([['done', 'project'], ['Completed', 'project'], ['archived', 'project'], ['active', null], ['', null], [undefined, null]])(
        'project status %s', (status, expected) => {
            expect(releaseReason(hold({ projectId: 'p' }), NOW, () => status)).toBe(expected);
        });

    it('a hold with no end is never over, and is raised for review only after 30 days', () => {
        expect(releaseReason(hold(), NOW, () => 'done')).toBeNull();
        expect(isDueForReview(hold(), NOW)).toBe(true);
        expect(isDueForReview(hold({ reviewedAt: '2026-12-01T00:00:00.000Z' }), NOW)).toBe(false);
        expect(isDueForReview(hold({ until: '2027-01-01' }), NOW)).toBe(false);
    });
});

describe('hold metadata', () => {
    it('drops broken entries and is stable when normalised twice', () => {
        const once = normaliseFolderHolds({ 'A/B': hold({ until: '2027-01-01' }), bad: { revision: 1 }, worse: null });
        expect(Object.keys(once)).toEqual(['a/b']);
        expect(normaliseFolderHolds(once)).toEqual(once);
        expect(normaliseFolderHolds([1])).toEqual({});
    });

    it('follows a rename and leaves with its folder', () => {
        expect(Object.keys(renameHolds({ 'work/a': hold() }, 'Work', 'Old/Work'))).toEqual(['old/work/a']);
        expect(pruneHolds(['B'], { a: hold(), b: hold() })).toEqual({ b: hold() });
    });

    it('validates calendar dates', () => {
        expect(isCalendarDate('2028-02-29')).toBe(true);
        expect(isCalendarDate('2027-02-29')).toBe(false);
        expect(holdKey('A//B/')).toBe('a/b');
        expect(newHold(NOW).revision).not.toBe(newHold(NOW).revision);
    });
});

function fakePlugin(over: Record<string, unknown> = {}) {
    let stored: unknown = null;
    const settings = { ...structuredClone(DEFAULT_SETTINGS), featureFlags: { 'folder-holds': true }, ...over };
    const plugin = {
        settings,
        t: en,
        app: { vault: { getAllLoadedFiles: () => [], getMarkdownFiles: () => [] }, workspace: { getLeavesOfType: () => [] } },
        saveSettings: vi.fn(async () => { stored = structuredClone(plugin.settings); }),
        loadData: vi.fn(async () => structuredClone(stored ?? plugin.settings)),
    };
    return plugin;
}

describe('acting on holds', () => {
    it('releases a folder whose date has passed, with its metadata, and keeps the rest', async () => {
        const p = fakePlugin({ protectedFolders: ['Old', 'Kept'], folderHolds: { old: hold({ until: '2026-12-01' }), kept: hold() } });
        const released = await evaluateHolds(p as never, NOW);
        expect(released).toEqual([{ folder: 'Old', reason: 'date' }]);
        expect(p.settings.protectedFolders).toEqual(['Kept']);
        expect(Object.keys(p.settings.folderHolds)).toEqual(['kept']);
    });

    it('does nothing with the feature off or the list unreadable', async () => {
        for (const over of [{ featureFlags: {} }, { protectedListUnreadable: true }]) {
            const p = fakePlugin({ protectedFolders: ['Old'], folderHolds: { old: hold({ until: '2026-12-01' }) }, ...over });
            expect(await evaluateHolds(p as never, NOW)).toEqual([]);
            expect(p.settings.protectedFolders).toEqual(['Old']);
            expect(p.saveSettings).not.toHaveBeenCalled();
        }
    });

    it('keeps a hold that another device has changed in storage', async () => {
        const p = fakePlugin({ protectedFolders: ['Old'], folderHolds: { old: hold({ until: '2026-12-01' }) } });
        p.loadData.mockResolvedValue({ folderHolds: { old: hold({ revision: 'r2', until: '2027-12-01' }) } });
        expect(await evaluateHolds(p as never, NOW)).toEqual([]);
        expect(p.settings.protectedFolders).toEqual(['Old']);
    });

    it('starts the review clock for a folder with no metadata instead of raising it at once', async () => {
        const p = fakePlugin({ protectedFolders: ['Plain'] });
        await evaluateHolds(p as never, NOW);
        expect(p.settings.folderHolds.plain?.createdAt).toBe(NOW.toISOString());
        expect(foldersDueForReview(p as never, NOW)).toEqual([]);
    });

    it('a stale Keep or Release changes nothing', async () => {
        const p = fakePlugin({ protectedFolders: ['A'], folderHolds: { a: hold() } });
        await protectWithHold(p as never, 'A', { until: '2027-01-01' }, NOW);
        expect(await releaseReviewed(p as never, 'A', 'r1')).toEqual({ ok: true, value: false });
        expect(await keepHold(p as never, 'A', 'r1', NOW)).toEqual({ ok: true, value: false });
        expect(p.settings.protectedFolders).toEqual(['A']);
        expect(p.settings.folderHolds.a.until).toBe('2027-01-01');
    });

    it('a current Keep restarts the clock and a current Release removes the folder', async () => {
        const p = fakePlugin({ protectedFolders: ['A', 'B'], folderHolds: { a: hold(), b: hold() } });
        await keepHold(p as never, 'A', 'r1', NOW);
        await releaseReviewed(p as never, 'B', 'r1');
        expect(p.settings.folderHolds.a.reviewedAt).toBe(NOW.toISOString());
        expect(p.settings.protectedFolders).toEqual(['A']);
    });

    it('only the recovery write clears the pause, and a failed save keeps it', async () => {
        const p = fakePlugin({ protectedListUnreadable: true, protectedListRejected: {} });
        await applyProtectedFolders(p as never, ['A']);
        expect(p.settings.protectedListUnreadable).toBe(true);
        p.saveSettings.mockRejectedValueOnce(new Error('disk'));
        expect((await reconcileProtection(p as never, [])).ok).toBe(false);
        expect(p.settings.protectedListUnreadable).toBe(true);
        await reconcileProtection(p as never, []);
        expect(p.settings.protectedListUnreadable).toBe(false);
        expect(p.settings.protectedListRejected).toBeNull();
    });
});

describe('saying and changing when a hold ends', () => {
    it('shows a readable date, "until you release it" for none, and says which of two comes first', () => {
        const p = fakePlugin();
        expect(readableDate('2026-12-27', 'en-GB')).toBe('27 Dec 2026');
        expect(readableDate('soon')).toBe('soon');
        expect(holdEndText(p as never, null, 'never')).toBe('never');
        const both = holdEndText(fakePlugin({ featureFlags: {} }) as never, { until: '2026-12-27', projectId: 'gone' }, 'never');
        expect(both).toContain(`until ${readableDate('2026-12-27')} or until ${en.protectedFolders.unknownProject} is done`);
        expect(both).toContain('whichever comes first');
    });

    it('changing a hold keeps the folder protected and its start day, and counts as a review', async () => {
        const p = fakePlugin({ protectedFolders: ['Kept'], folderHolds: { kept: hold({ until: '2027-01-01', projectId: 'p' }) } });
        const res = await protectWithHold(p as never, 'Kept', { until: '2027-03-01' }, NOW);
        expect(res.ok).toBe(true);
        expect(p.settings.protectedFolders).toEqual(['Kept']);
        const changed = p.settings.folderHolds.kept;
        expect(changed).toMatchObject({ until: '2027-03-01', createdAt: '2026-01-01T00:00:00.000Z', reviewedAt: NOW.toISOString() });
        expect(changed.projectId).toBeUndefined();
        expect(changed.revision).not.toBe('r1');
        expect(daysUnreviewed(changed, NOW)).toBe(0);
    });
});

describe('stale changes and stored recovery state', () => {
    it('refuses a change to a hold that has moved on, and does not re-protect a released folder', async () => {
        const p = fakePlugin({ protectedFolders: ['Kept'], folderHolds: { kept: hold({ until: '2027-06-01' }) } });
        const stale = await protectWithHold(p as never, 'Kept', { until: '2027-01-01' }, NOW, 'older');
        expect(stale.ok).toBe(false);
        expect(p.settings.folderHolds.kept.until).toBe('2027-06-01');
        const gone = await protectWithHold(p as never, 'Released', { until: '2027-01-01' }, NOW, '');
        expect(gone.ok).toBe(false);
        expect(p.settings.protectedFolders).toEqual(['Kept']);
    });

    it('releases nothing when the stored list is marked unreadable and memory is not', async () => {
        const p = fakePlugin({ protectedFolders: ['Old'], folderHolds: { old: hold({ until: '2026-12-01' }) } });
        p.loadData.mockResolvedValue({ ...structuredClone(p.settings), protectedListUnreadable: true });
        expect(await evaluateHolds(p as never, NOW)).toEqual([]);
        expect(p.settings.protectedFolders).toEqual(['Old']);
    });
});
