/**
 * A PDF, a recording or a picture that was clicked: the action is about that file. The note that is open is not read, and nothing is
 * written in it; a result goes to a note of its own, at a click.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const at = vi.hoisted(() => ({ who: '',
    action: ['cursor'] as string[], label: undefined as string | undefined, shown: 0, provider: true, consent: true, answer: 'THE SUMMARY', chat: null as unknown,
    save: null as null | ((text: string) => Promise<boolean>), end: null as null | ((a: string) => void), looked: [] as unknown[],
}));
// A running summary shows a notice with a ticking time: not drawn here
vi.mock('../src/services/progress/progressReporter', () => ({ ProgressReporter: class { setPhase(): void { /* not drawn */ } succeed(): void { /* not drawn */ } } }));
vi.mock('../src/ui/modals/SummaryResultModal', () => ({ SummaryResultModal: class { constructor(_a: unknown, _p: unknown, _o: unknown, private readonly done: (a: string) => void, _title?: string, label?: string) { at.label = label; } open() { at.shown++; this.done(at.action.shift() ?? 'discard'); } } }));
vi.mock('../src/ui/modals/UnifiedChatModal', () => ({ UnifiedChatModal: class { constructor(_a: unknown, _p: unknown, options: unknown) { at.chat = options; } open() { /* not drawn */ } } }));
vi.mock('../src/services/privacyNotice', () => ({ ensurePrivacyConsent: async (_p: unknown, who: string) => { at.who = who; return at.consent; }, resetPrivacyNotice: () => undefined }));
vi.mock('../src/services/pdfTranslationService', () => ({ getPdfProviderConfig: async () => (at.provider ? { provider: 'claude' } : null), pdfUsesMainService: () => true }));
vi.mock('../src/services/pdfService', () => ({ isPdfPageLimitError: () => false, PdfService: class { readPdfAsBase64 = async (f: { path: string }) => { at.looked.push(f); return { success: true, content: { fileName: 'Report.pdf', filePath: f.path, base64Data: '' } }; }; readVaultPdfBytes = async (f: { path: string }) => { at.looked.push(f); return { ok: true, value: { fileName: 'Report.pdf', filePath: f.path, bytes: new ArrayBuffer(4) } }; }; toContent = (v: { fileName: string; filePath: string }) => ({ fileName: v.fileName, filePath: v.filePath, base64Data: '' }); } }));
vi.mock('../src/services/visionService', () => ({ VisionService: class { canDigitise = () => ({ supported: at.provider, reason: 'none' }); digitiseWithImage = async (f: unknown) => { at.looked.push(f); return { result: { extractedText: 'WORDS', rawResponse: '' }, processedImage: {} }; }; } }));
vi.mock('../src/ui/modals/VisionPreviewModal', async (real) => ({ ...(await real<object>()), VisionPreviewModal: class { constructor(_p: unknown, _r: unknown, _d: unknown, _into: unknown, done: (a: string) => void, save: (text: string) => Promise<boolean>) { at.end = done; at.save = save; } open() { /* the test answers */ } } }));

vi.mock('../src/services/progress', async (real) => ({ ...(await real<object>()), get withStoppableProgress(): unknown { return (this as { withProgress?: unknown }).withProgress; }, withProgress: async (_o: unknown, work: (r: object) => Promise<unknown>) => ({ ok: true, value: await work({ signal: new AbortController().signal, setCancellable: () => undefined, setPhase: () => undefined }) }) }));

import { TFolder } from 'obsidian';
import { clearMockNotices, createTFile, mockNotices } from './mocks/obsidian';
import { en } from '../src/i18n/en';
import { ACTION_TARGET_HANDLERS, acceptsTarget } from '../src/services/actionRunner';
import { VisionPreviewModal } from '../src/ui/modals/VisionPreviewModal';
import { buildSummaryPrompt } from '../src/services/prompts/summaryPrompts';
import { getLanguageNameForPrompt } from '../src/services/languages';

const FILES = { note: createTFile('Open.md'), pdf: createTFile('Files/Report.pdf'), sound: createTFile('Files/Talk.m4a'), picture: createTFile('Files/Board.PNG') };

function desk(protectedFolders: string[] = []) {
    const made = new Map<string, string>();
    const open = vi.fn(() => FILES.note);
    const read = vi.fn(async () => 'My own words.');
    const never = vi.fn();
    const parent = Object.assign(new TFolder(), { path: 'Files' });
    const all = Object.values(FILES);
    const vault = {
        create: vi.fn(async (path: string, text: string) => { made.set(path, text); return createTFile(path); }), read, cachedRead: read, modify: never, process: never,
        getAbstractFileByPath: (p: string) => all.find((f) => f.path === p) ?? (made.has(p) ? createTFile(p) : null), readBinary: async () => new ArrayBuffer(1), getResourcePath: () => 'x',
    };
    const plugin = {
        app: {
            vault, workspace: { getActiveFile: open, getActiveViewOfType: never, get activeEditor() { open(); return null; } },
            metadataCache: { getFirstLinkpathDest: (p: string) => all.find((f) => f.path === p) ?? null, getFileCache: () => null },
            fileManager: { getNewFileParent: () => parent, generateMarkdownLink: (f: { path: string }) => `[[${f.path}]]` },
        },
        t: en, withForeground: (f: () => unknown) => f(), llmService: { sendMultimodal: async () => (at.answer ? { success: true, content: at.answer } : { success: false, error: 'busy' }) },
        configService: { getSummaryPersonaPrompt: async () => 'P' },
        settings: { serviceType: 'cloud', cloudServiceType: 'claude', summaryLength: 'brief', summaryLanguage: 'en', defaultSummaryPersona: 'p', summarizeTimeoutSeconds: 1, featureFlags: {}, protectedFolders, offerMediaCompression: 'never' },
    } as any;
    const run = async (id: string, file: unknown) => { void ACTION_TARGET_HANDLERS[id].file!(plugin, file as never); for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
    const untouched = () => { expect(open).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled(); expect(never).not.toHaveBeenCalled(); };
    return { plugin, made, run, vault, untouched };
}

beforeEach(() => {
    clearMockNotices();
    Object.assign(at, { action: ['cursor'], label: undefined, shown: 0, provider: true, consent: true, answer: 'THE SUMMARY', chat: null, save: null, end: null, looked: [] });
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('FileReader', class { result = 'data:'; onload: (() => void) | null = null; onloadend: (() => void) | null = null; readAsDataURL() { this.onload?.(); this.onloadend?.(); } });
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => undefined) } });
});

describe('Summarize this PDF', () => {
    it('sends a short PDF whole, in one request, and writes the answer as it came', async () => {
        const d = desk();
        const answer = '## One\n- a (p. 1)\n\n## Two\n- b (p. 2)';
        const send = vi.fn(async () => ({ success: true, content: answer }));
        d.plugin.llmService.sendMultimodal = send;
        await d.run('smart-summarize', FILES.pdf);
        const prompt = buildSummaryPrompt({ length: 'brief', language: getLanguageNameForPrompt('en'), personaPrompt: 'P', userContext: undefined, ownRemarks: true });
        expect(send).toHaveBeenCalledTimes(1);
        expect((send.mock.calls[0] as unknown[])[0]).toEqual([{ type: 'document', data: '', mediaType: 'application/pdf' }, { type: 'text', text: prompt }]);
        expect([...d.made]).toEqual([['Files/Report (summary).md', `[[Files/Report.pdf]]\n\n${answer}\n`]]);
    });

    it('puts the summary in a new note with a link to the PDF, at the click that says so', async () => {
        const d = desk();
        await d.run('smart-summarize', FILES.pdf);
        expect(at.looked).toEqual([FILES.pdf]);
        expect(at.label).toBe(en.modals.summaryResult.saveAsNote);
        expect([...d.made]).toEqual([['Files/Report (summary).md', '[[Files/Report.pdf]]\n\nTHE SUMMARY\n']]);
        // The new note says its own name, and nothing says that a summary was put in the open note
        expect(mockNotices).not.toContain(en.messages.summaryInserted);
        expect(mockNotices.at(-1)).toBe(en.messages.savedAsNewNote.replace('{note}', 'Report (summary)'));
        d.untouched();
    });
    it('asks for consent for the company that reads the PDF, not for the main AI', async () => {
        const d = desk();
        Object.assign(d.plugin.settings, { serviceType: 'local' });
        await d.run('smart-summarize', FILES.pdf);
        expect(at.who).toBe('claude');
    });
    it('never writes over a note that is there', async () => {
        const d = desk();
        d.made.set('Files/Report (summary).md', 'EARLIER');
        await d.run('smart-summarize', FILES.pdf);
        expect(d.made.get('Files/Report (summary).md')).toBe('EARLIER');
        expect(d.made.get('Files/Report (summary) (2).md')).toContain('THE SUMMARY');
    });
    it.each([['discarded', () => { at.action = ['discard']; }], ['copied', () => { at.action = ['copy']; }], ['refused consent', () => { at.consent = false; }], ['without a company for PDFs', () => { at.provider = false; }], ['the AI failed', () => { at.answer = ''; }]])('%s: no note is made', async (_n, how) => {
        how();
        const d = desk();
        await d.run('smart-summarize', FILES.pdf);
        expect(d.vault.create).not.toHaveBeenCalled();
        d.untouched();
    });
    it('in a protected folder, or when the note cannot be made: nothing is written and the summary is on the clipboard', async () => {
        for (const d of [desk(['Files']), desk()]) {
            at.action = ['cursor'];
            vi.mocked(navigator.clipboard.writeText).mockClear();
            if (!d.plugin.settings.protectedFolders.length) d.vault.create.mockRejectedValue(new Error('disk'));
            await d.run('smart-summarize', FILES.pdf);
            expect(d.made.size).toBe(0);
            expect(navigator.clipboard.writeText).toHaveBeenCalledWith('THE SUMMARY');
        }
    });
    it('when it can be neither saved nor copied, the window opens again', async () => {
        const d = desk(['Files']);
        vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error('no'));
        await d.run('smart-summarize', FILES.pdf);
        expect(at.shown).toBe(2);
    });
});

describe('the other files', () => {
    it('Ask about this PDF: a chat with that file, and nothing of the open note', async () => {
        const d = desk();
        await d.run('chat-with-ai', FILES.pdf);
        expect(at.chat).toEqual({ initialMode: 'free', attachFile: FILES.pdf });
        d.untouched();
    });
    it('Digitise image: that picture, and the text goes to a new note', async () => {
        const d = desk();
        await d.run('digitise-image', FILES.picture);
        expect(at.looked).toEqual([FILES.picture]);
        expect(await at.save!('WORDS, corrected')).toBe(true);
        expect([...d.made]).toEqual([['Files/Board (text).md', '[[Files/Board.PNG]]\n\nWORDS, corrected\n']]);
        d.untouched();
        expect(await (async () => { at.save = null; const p = desk(['Files']); await p.run('digitise-image', FILES.picture); return at.save!('WORDS'); })()).toBe(false);
    });
    it('Digitise image: the window stays when the note could not be made, and a second click does not make two', async () => {
        const { VisionPreviewModal: Real } = await vi.importActual<{ VisionPreviewModal: typeof VisionPreviewModal }>('../src/ui/modals/VisionPreviewModal');
        const ended = vi.fn();
        const saves: ((ok: boolean) => void)[] = [];
        // Only the answer to the button: the window itself is not drawn here
        const w = Object.assign(Object.create(Real.prototype), { plugin: { t: en }, writing: false, actionFired: false, onActionCallback: ended, saveAsNote: () => new Promise((r) => saves.push(r)), close: vi.fn(), draftMarkdown: 'WORDS' });
        const first = w.handleSave(w.saveAsNote);
        void w.handleSave(w.saveAsNote);
        expect(saves).toHaveLength(1);
        saves[0](false);
        await first;
        expect(w.close).not.toHaveBeenCalled();
        const again = w.handleSave(w.saveAsNote);
        saves[1](true);
        await again;
        expect(ended.mock.calls).toEqual([['insert']]);
        expect(w.close).toHaveBeenCalledTimes(1);
    });
    it('each handler is for its own kind of file only: on a note the command itself runs', () => {
        const takes = (f: unknown) => ['smart-summarize', 'chat-with-ai', 'create-meeting-minutes', 'digitise-image'].filter((id) => acceptsTarget(id, 'file', f as never));
        expect(takes(FILES.note)).toEqual([]);
        expect(takes(FILES.pdf)).toEqual(['smart-summarize', 'chat-with-ai']);
        expect(takes(FILES.sound)).toEqual(['create-meeting-minutes']);
        expect(takes(FILES.picture)).toEqual(['digitise-image']);
        expect(takes(undefined)).toEqual([]);
    });
});
