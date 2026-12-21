/**
 * Debt 97303abe: a stored protected list that cannot be read must not be taken as "nothing is protected".
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { hasRejectedEntries, isProtectionPaused } from '../src/core/protectedPaths';
import { sweepBlocker } from '../src/commands/inboxSweepCommands';
import { captureBlocker } from '../src/services/captureInbox/captureConfig';

const load = (protectedFolders: unknown, extra: Record<string, unknown> = {}) => {
    const stored: Record<string, unknown> = { protectedFolders, ...extra };
    migrateOldSettings(stored as never);
    return stored;
};

describe('protected list: reading the stored value', () => {
    it.each([
        ['a list', ['A', 'B/C'], ['A', 'B/C']],
        ['one string', 'A', ['A']],
        ['an empty list', [], []],
        ['a blank string', '  ', []],
        ['absent', undefined, []],
        ['blank entries', ['A', ''], ['A']],
    ])('healthy value (%s) reads as before and pauses nothing', (_n, stored, expected) => {
        const s = load(stored);
        expect(s.protectedFolders).toEqual(expected);
        expect(s.protectedListUnreadable).toBe(false);
        expect(s.protectedListRejected).toBeNull();
    });

    it.each([
        ['an object', {}],
        ['a number', 7],
        ['only broken members', [null, 3]],
    ])('%s pauses clean-up and keeps the original', (_n, stored) => {
        const s = load(stored);
        expect(s.protectedFolders).toEqual([]);
        expect(isProtectionPaused(s)).toBe(true);
        expect(s.protectedListRejected).toEqual(stored);
    });

    it('a partly readable list keeps what it can read, records the original and PAUSES (a lost restriction is never silent)', () => {
        const s = load(['Private', { folder: 'Confidential' }]);
        expect(s.protectedFolders).toEqual(['Private']);
        expect(s.protectedListUnreadable).toBe(true);
        expect(isProtectionPaused(s)).toBe(true);
        expect(s.protectedListRejected).toEqual(['Private', { folder: 'Confidential' }]);
        // the pause is sticky across later loads
        migrateOldSettings(s as never);
        expect(s.protectedListUnreadable).toBe(true);
        expect(s.protectedFolders).toEqual(['Private']);
    });

    it('a partly damaged list makes the sweep and capture inbox refuse until reconciled', async () => {
        const s = load(['Private', null], { sweepInboxFolders: ['Inbox'] });
        expect(sweepBlocker({ settings: { ...DEFAULT_SETTINGS, ...s } } as never)).toBe('protection-list-unreadable');
        const { reconcileProtection } = await import('../src/commands/protectedFolderCommands');
        const p = { settings: { ...DEFAULT_SETTINGS, ...s }, saveSettings: async () => {} };
        expect((await reconcileProtection(p as never, ['Private', 'Confidential'])).ok).toBe(true);
        expect(p.settings.protectedListUnreadable).toBe(false);
        expect(p.settings.protectedListRejected).toBeNull();
    });

    it('a partly readable list stays flagged for the person across every later load, until they reconcile', () => {
        const first = load(['A', { folder: 'B' }]);
        const second = load(first.protectedFolders as never);
        Object.assign(second, { protectedListRejected: first.protectedListRejected });
        migrateOldSettings(second as never);
        migrateOldSettings(second as never);
        expect(second.protectedFolders).toEqual(['A']);
        expect(hasRejectedEntries(second)).toBe(true);
    });

    it('stays paused across later loads, until the user reconciles', () => {
        const first = load({});
        migrateOldSettings(first as never);
        expect(first.protectedListUnreadable).toBe(true);
        expect(first.protectedListRejected).toEqual({});
    });
});

describe('protected list: what pauses', () => {
    const paused = { ...DEFAULT_SETTINGS, protectedListUnreadable: true };

    it('the inbox sweep and the capture inbox refuse with the guidance code', () => {
        expect(sweepBlocker({ settings: paused } as never)).toBe('protection-list-unreadable');
        expect(captureBlocker(paused, true)).toBe('protection-list-unreadable');
    });

    it('and are not blocked for that reason when the list is readable', () => {
        expect(sweepBlocker({ settings: DEFAULT_SETTINGS } as never)).toBe('sweep-no-folders');
        expect(captureBlocker(DEFAULT_SETTINGS, true)).toBe('capture-no-folders');
    });
});
