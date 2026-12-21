import { describe, it, expect, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { MarkdownView, TFile } from 'obsidian';
import { createPlaudVaultPort } from '../src/services/plaudImport/plaudWriter';
import { DEFAULT_SETTINGS } from '../src/core/settings';

/**
 * A remake right after the agenda was named with the meeting: the name went into the open editor, and the file on disk is saved about two
 * seconds later. The meeting pipeline reads the note through this port, so it must read what the editor shows, not the file.
 */
describe('reading a meeting note that is open in an editor', () => {
    const file = Object.assign(new TFile(), { path: 'Meetings/garden.md' });
    const onDisk = '---\naio-meeting-id: x\n---\n# Garden\n';
    const inEditor = '---\naio-meeting-id: x\naio-agenda: "[[Agendas/garden.md]]"\n---\n# Garden\n';
    const port = (open: boolean) => {
        const view = Object.assign(new MarkdownView({} as never), { file, editor: { getValue: () => inEditor } });
        return createPlaudVaultPort({
            settings: { ...DEFAULT_SETTINGS },
            app: {
                vault: { getAbstractFileByPath: (p: string) => (p === file.path ? file : null), read: async () => onDisk },
                workspace: { getLeavesOfType: () => (open ? [{ view }] : []) },
            },
        } as never);
    };
    it('gets the editor text, and the file when the note is not open', async () => {
        expect(await port(true).readText(file.path)).toEqual({ ok: true, value: inEditor });
        expect(await port(false).readText(file.path)).toEqual({ ok: true, value: onDisk });
    });
});
