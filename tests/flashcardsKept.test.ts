/** Flashcards ask about what the person wrote, not about what they only kept for later. */
import { expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ confirm: null as null | ((result: unknown) => Promise<void>) }));
vi.mock('obsidian', async () => await import('./mocks/obsidian'));
vi.mock('../src/ui/modals/FlashcardExportModal', () => ({
    FlashcardExportModal: class {
        constructor(_app: unknown, _t: unknown, _vision: unknown, confirm: (result: unknown) => Promise<void>) { seen.confirm = confirm; }
        open(): void { /* the test confirms */ }
    },
}));
vi.mock('../src/services/progress', () => ({
    get withStoppableProgress(): unknown { return (this as { withProgress?: unknown }).withProgress; }, withProgress: async (_options: unknown, run: (reporter: unknown) => Promise<unknown>) => run({ signal: new AbortController().signal, setCancellable: () => undefined, setPhase: () => undefined }).then(() => ({ ok: false }), () => ({ ok: false })),
}));
vi.mock('../src/services/privacyNotice', () => ({ ensurePrivacyConsent: async () => true }));

import { exportFlashcards } from '../src/commands/flashcardCommands';
import { en } from '../src/i18n/en';
import { createTFile } from './mocks/obsidian';

it.each(['current-note', 'multiple-notes'])('%s', async (source) => {
    const note = createTFile('notes/a.md');
    const summarizeText = vi.fn().mockResolvedValue({ success: false, error: 'far enough' });
    exportFlashcards({
        app: {
            workspace: { getActiveFile: () => note, getActiveViewOfType: () => null },
            vault: { read: async () => 'Water boils at 100 degrees.\n\n---\n\n## Kept for later\n\n### Source: A page (2026-01-01)\n\nIt boils at 90 degrees.\n' },
            metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => null },
        },
        settings: { serviceType: 'cloud', cloudServiceType: 'openai' }, secretStorageService: { isAvailable: () => false }, llmService: { summarizeText }, t: en, saveSettings: async () => undefined,
    } as never);
    await seen.confirm!({ source, format: { id: 'anki' }, context: '', style: 'basic', selectedNotes: [note] });
    expect(summarizeText).toHaveBeenCalledTimes(1);
    const prompt = summarizeText.mock.calls[0][0];
    expect(prompt).toContain('Water boils at 100 degrees.');
    expect(prompt).not.toContain('90 degrees');
});
