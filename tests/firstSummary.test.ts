// @vitest-environment happy-dom
/** Summarising one note from the set-up window: the real summary path, with only the AI and the result window replaced. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFile } from 'obsidian';
import { summarizeNote } from '../src/commands/summarizeCommands';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import type { SummarizeOptions, SummarizeResult } from '../src/services/types';
import { makeFullSettings } from './helpers/fullSettingsFixtures';
import { asPlugin } from './helpers/pluginFixtures';
import { clearMockNotices, createTFile, mockNotices } from './mocks/obsidian';

const shown = vi.hoisted(() => [] as Array<{ content: string; label?: string }>);
const press = vi.hoisted(() => ({ action: 'cursor', next: [] as string[] }));
vi.mock('../src/ui/modals/SummaryResultModal', () => ({
    SummaryResultModal: class {
        constructor(_app: unknown, _plugin: unknown, private readonly content: string, private readonly done: (action: string) => void, _title?: string, private readonly label?: string) {}
        open(): void { shown.push({ content: this.content, label: this.label }); this.done(press.next.shift() ?? press.action); }
    },
}));
vi.mock('../src/services/privacyNotice', async (orig) => ({ ...await orig() as object, ensurePrivacyConsent: async () => true }));

const LONG = Array.from({ length: 1800 }, (_, i) => `Sentence number ${i} of a long note.`).join(' ');

function world(text: string, answer: (prompt: string, options?: SummarizeOptions) => Promise<SummarizeResult>) {
    const note = createTFile('Trip.md');
    let content = text;
    const summarizeText = vi.fn(answer);
    const plugin = asPlugin({
        app: {
            vault: {
                read: async () => content,
                getAbstractFileByPath: (path: string) => (path === note.path ? note : null),
                process: async (_file: unknown, change: (c: string) => string) => (content = change(content)),
            },
            workspace: { getLeavesOfType: () => [], getActiveViewOfType: () => null },
        },
        // A long note is split only where it cannot be read whole; these cases are about the split
        settings: makeFullSettings({ cloudServiceType: text === LONG ? 'openrouter' : 'claude', includeSummaryMetadata: false }),
        t: en,
        llmService: { summarizeText },
        configService: { getSummaryPersonaPrompt: async () => 'Be short.' },
        withForeground: (run: () => unknown) => run(),
        busyStatusBarEl: null,
    });
    return { note: note as unknown as TFile, plugin, summarizeText, content: () => content };
}

beforeEach(() => { shown.length = 0; press.action = 'cursor'; press.next = []; vi.unstubAllGlobals(); clearMockNotices(); });

describe('summarizeNote', () => {
    it('sends the note, shows the result, and writes it at the end of that note', async () => {
        const w = world('---\ntags: [a]\n---\nWords of the trip.', async () => ({ success: true, content: 'A short summary.' }));
        const onInserted = vi.fn();
        expect(await summarizeNote(w.plugin, w.note, { insertLabel: 'Put it in', onInserted })).toBe('cursor');
        expect(w.summarizeText.mock.calls[0][0]).toContain('Words of the trip.');
        expect(shown).toEqual([{ content: 'A short summary.', label: 'Put it in' }]);
        expect(w.content()).toMatch(/^---\ntags: \[a\]\n---\nWords of the trip\.[\s\S]*A short summary\.\s*$/);
        expect(onInserted).toHaveBeenCalledTimes(1);
        // A button with a name of its own does not silence what is said after the write
        expect(mockNotices).toEqual([en.messages.summaryInserted]);
    });
    it('a new install: headed "Summary", and no empty sections below it', async () => {
        const w = world('Words.', async () => ({ success: true, content: 'A short summary.' }));
        const { includeSummaryMetadata } = DEFAULT_SETTINGS;
        Object.assign(w.plugin.settings, { includeSummaryMetadata });
        await summarizeNote(w.plugin, w.note, {});
        expect(w.content().match(/^#+ .*$/gm)).toEqual(['## Summary']);
    });
    it('a note that is gone by then: the summary is copied, and does not count as written', async () => {
        const w = world('Words.', async () => ({ success: true, content: 'A short summary.' }));
        w.plugin.app.vault.getAbstractFileByPath = () => null;
        const writeText = vi.fn(async () => undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        const onInserted = vi.fn();
        expect(await summarizeNote(w.plugin, w.note, { onInserted })).toBe('copy');
        expect(writeText.mock.calls).toEqual([['A short summary.']]);
        expect([onInserted.mock.calls.length, w.content()]).toEqual([0, 'Words.']);
    });
    it('neither written nor copied: the summary stays in its window, with the same button', async () => {
        const w = world('Words.', async () => ({ success: true, content: 'A short summary.' }));
        w.plugin.app.vault.getAbstractFileByPath = () => null;
        vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new Error('refused'); } } });
        press.next = ['cursor', 'discard'];
        expect(await summarizeNote(w.plugin, w.note, { insertLabel: 'Put it in' })).toBe('discard');
        expect(shown).toEqual([1, 2].map(() => ({ content: 'A short summary.', label: 'Put it in' })));
    });
    it('a failure is told once, with what to do, and nothing is shown or written', async () => {
        const w = world('Words.', async () => ({ success: false, error: 'HTTP error 402: secret detail', failure: 'no-credit' }));
        const onFailure = vi.fn();
        expect(await summarizeNote(w.plugin, w.note, { onFailure })).toBeUndefined();
        expect(onFailure.mock.calls).toEqual([[`${en.guidance['ai-no-credit'].message} ${en.guidance['ai-no-credit'].nextStep}`]]);
        expect([shown, mockNotices, w.content()]).toEqual([[], [], 'Words.']);
    });
    it('an answer of only blanks is a failure, not an empty summary', async () => {
        const w = world('Words.', async () => ({ success: true, content: ' \n ' }));
        const onFailure = vi.fn();
        await summarizeNote(w.plugin, w.note, { onFailure });
        expect([shown.length, onFailure.mock.calls.length]).toEqual([0, 1]);
    });
    it('a thrown error is told as guidance, never as its own text', async () => {
        const w = world('Words.', async () => { throw new Error('secret detail'); });
        const onFailure = vi.fn();
        await summarizeNote(w.plugin, w.note, { onFailure });
        expect(onFailure.mock.calls).toEqual([[`${en.guidance['ai-no-answer'].message} ${en.guidance['ai-no-answer'].nextStep}`]]);
    });
    it('without a window of its own the same text is a notice', async () => {
        const w = world('Words.', async () => ({ success: false, error: 'x', failure: 'busy' }));
        await summarizeNote(w.plugin, w.note, {});
        expect(mockNotices.join()).toContain(en.guidance['ai-busy'].message);
    });
    it('stopped: no window, no message, no change', async () => {
        const stop = new AbortController();
        const w = world('Words.', async (_p, options) => { expect(options?.signal).toBe(stop.signal); stop.abort(); return { success: true, content: 'late' }; });
        const onFailure = vi.fn();
        expect(await summarizeNote(w.plugin, w.note, { signal: stop.signal, onFailure })).toBeUndefined();
        expect([shown, mockNotices, onFailure.mock.calls.length, w.content()]).toEqual([[], [], 0, 'Words.']);
    });
    it('a long note, every part refused: the reason of the first part, and no empty window', async () => {
        const w = world(LONG, async () => ({ success: false, error: 'x', failure: 'key-refused' }));
        const onFailure = vi.fn();
        expect(await summarizeNote(w.plugin, w.note, { onFailure })).toBeUndefined();
        expect(w.summarizeText.mock.calls.length).toBeGreaterThan(1);
        expect(onFailure).toHaveBeenCalledTimes(1);
        expect(onFailure.mock.calls[0][0]).toContain(en.guidance['ai-key-refused'].message);
        expect(shown).toEqual([]);
    });
    it('a long note whose last step fails: that reason', async () => {
        const w = world(LONG, async (prompt) => (/Sentence number/.test(prompt) ? { success: true, content: 'part' } : { success: false, error: 'x', failure: 'no-credit' }));
        const onFailure = vi.fn();
        await summarizeNote(w.plugin, w.note, { onFailure });
        expect(onFailure.mock.calls.map(([text]) => text)).toEqual([expect.stringContaining(en.guidance['ai-no-credit'].message)]);
    });
    it('a long note, stopped halfway: every part knows, and nothing is shown', async () => {
        const stop = new AbortController();
        const w = world(LONG, async (_p, options) => {
            if (options?.signal?.aborted) return { success: false, error: 'cancelled' };
            stop.abort();
            return { success: true, content: 'part' };
        });
        const onFailure = vi.fn();
        await summarizeNote(w.plugin, w.note, { signal: stop.signal, onFailure });
        expect(w.summarizeText.mock.calls.every(([, options]) => options?.signal === stop.signal)).toBe(true);
        expect([shown, onFailure.mock.calls.length]).toEqual([[], 0]);
    });
});
