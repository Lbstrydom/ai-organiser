/** Flashcards from text ask the privacy question first, for the AI that is really used; "no" sends nothing. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ confirm: null as null | ((result: unknown) => Promise<void>), consent: vi.fn() }));
vi.mock('obsidian', async () => await import('./mocks/obsidian'));
vi.mock('../src/ui/modals/FlashcardExportModal', () => ({
    FlashcardExportModal: class {
        constructor(_app: unknown, _t: unknown, _vision: unknown, confirm: (result: unknown) => Promise<void>) { seen.confirm = confirm; }
        open(): void { /* the test confirms */ }
    },
}));
vi.mock('../src/services/progress', () => ({
    get withStoppableProgress(): unknown { return (this as { withProgress?: unknown }).withProgress; }, withProgress: async (_options: unknown, run: (reporter: unknown) => Promise<unknown>) =>
        run({ signal: new AbortController().signal, setCancellable: () => undefined, setPhase: () => undefined }).then(() => ({ ok: false }), () => ({ ok: false })),
}));
vi.mock('../src/services/privacyNotice', () => ({ ensurePrivacyConsent: seen.consent }));

import { exportFlashcards } from '../src/commands/flashcardCommands';
import { en } from '../src/i18n/en';
import { createTFile } from './mocks/obsidian';

const note = createTFile('notes/a.md');
const summarizeText = vi.fn().mockResolvedValue({ success: false, error: 'far enough' });

async function confirm(source: 'current-note' | 'multiple-notes'): Promise<void> {
    const plugin = {
        app: {
            workspace: { getActiveFile: () => note, getActiveViewOfType: () => null },
            vault: { read: async () => 'Water boils at 100 degrees.' },
            metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => null },
        },
        settings: { serviceType: 'cloud', cloudServiceType: 'openai' },
        secretStorageService: { isAvailable: () => false },
        llmService: { summarizeText },
        saveSettings: async () => undefined,
        t: en,
    } as never;
    exportFlashcards(plugin);
    await seen.confirm!({ source, format: { id: 'anki' }, context: '', style: 'basic', selectedNotes: [note] });
}

describe.each(['current-note', 'multiple-notes'] as const)('flashcards from text: %s', (source) => {
    beforeEach(() => { seen.consent.mockReset(); summarizeText.mockClear(); });

    it('sends nothing when the answer is no', async () => {
        seen.consent.mockResolvedValue(false);
        await confirm(source);
        expect(seen.consent).toHaveBeenCalledWith(expect.anything(), 'openai');
        expect(summarizeText).not.toHaveBeenCalled();
    });

    it('sends after a yes', async () => {
        seen.consent.mockResolvedValue(true);
        await confirm(source);
        expect(summarizeText).toHaveBeenCalledTimes(1);
    });
});
