/** A new install starts with the better standards; a file that is there keeps what it had, also where it holds no value. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';

const load = (stored: Record<string, unknown>): Record<string, unknown> => ({ ...DEFAULT_SETTINGS, ...migrateOldSettings(structuredClone(stored)) });

describe('standards that changed', () => {
    it.each([
        ['maxAttachmentCharsPerNote', 1_000_000, 50_000],
    ] as const)('%s: %s for a new install, %s for a file without it', (field, fresh, before) => {
        expect(DEFAULT_SETTINGS[field]).toBe(fresh);
        expect(load({ cloudServiceType: 'claude' })[field]).toBe(before);
        // The second load of a new install is a file with everything in it.
        expect(load({ ...DEFAULT_SETTINGS })[field]).toBe(fresh);
    });

    it('the switch for empty headings leaves the settings, whatever it was', () => {
        for (const autoEnsureNoteStructure of [true, false]) expect(load({ autoEnsureNoteStructure })).not.toHaveProperty('autoEnsureNoteStructure');
        expect(load({})).not.toHaveProperty('autoEnsureNoteStructure');
    });

    it('a chosen value stays', () => {
        expect(load({ maxAttachmentCharsPerNote: 7000 })).toMatchObject({ maxAttachmentCharsPerNote: 7000 });
    });
});
