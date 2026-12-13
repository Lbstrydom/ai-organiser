import { describe, it, expect, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { createPlaudVaultPort } from '../src/services/plaudImport/plaudWriter';
import { DEFAULT_SETTINGS } from '../src/core/settings';

const port = (onDisk: () => Promise<boolean>) => createPlaudVaultPort({
    settings: { ...DEFAULT_SETTINGS },
    app: { vault: { getAbstractFileByPath: () => null, adapter: { exists: onDisk } } },
} as never);

describe('trashing a transcript file the index does not know', () => {
    it('succeeds only when the disk says it is gone', async () => {
        expect(await port(async () => false).trashFile('0 Inbox/t.md')).toEqual({ ok: true, value: undefined });
        expect(await port(async () => true).trashFile('0 Inbox/t.md')).toEqual({ ok: false, error: 'plaud-import-failed' });
        expect(await port(async () => { throw new Error('io'); }).trashFile('0 Inbox/t.md')).toEqual({ ok: false, error: 'plaud-import-failed' });
    });
});
