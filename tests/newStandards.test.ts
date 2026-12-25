/** A new install starts with the better standards; a file that is there keeps what it had, also where it holds no value. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';

const load = (stored: Record<string, unknown>): Record<string, unknown> => ({ ...DEFAULT_SETTINGS, ...migrateOldSettings(structuredClone(stored)) });

describe('standards that changed', () => {
    it.each([
        ['autoEnsureNoteStructure', false, true],
        ['maxAttachmentCharsPerNote', 1_000_000, 50_000],
    ] as const)('%s: %s for a new install, %s for a file without it', (field, fresh, before) => {
        expect(DEFAULT_SETTINGS[field]).toBe(fresh);
        expect(load({ cloudServiceType: 'claude' })[field]).toBe(before);
        // The second load of a new install is a file with everything in it.
        expect(load({ ...DEFAULT_SETTINGS })[field]).toBe(fresh);
    });

    it('a chosen value stays', () => {
        expect(load({ autoEnsureNoteStructure: false, maxAttachmentCharsPerNote: 7000 })).toMatchObject({ autoEnsureNoteStructure: false, maxAttachmentCharsPerNote: 7000 });
    });
});
