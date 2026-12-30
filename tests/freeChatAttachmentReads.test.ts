/**
 * Chat attachments: a file that could not be read is reported as a failure. It is never
 * treated as an empty note, and a parse failure never attaches the file's raw bytes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const notices = vi.hoisted(() => [] as string[]);
const extractText = vi.hoisted(() => vi.fn());
const parseOffice = vi.hoisted(() => vi.fn());
const readFile = vi.hoisted(() => vi.fn());

vi.mock('obsidian', async () => {
    const actual = await vi.importActual<typeof import('./mocks/obsidian')>('./mocks/obsidian');
    return { ...actual, Notice: class { constructor(message: string) { notices.push(message); } } };
});
vi.mock('../src/services/documentExtractionService', () => ({
    DocumentExtractionService: class { extractText = extractText; },
}));
vi.mock('../src/utils/desktopRequire', async (orig) => ({
    ...(await (orig() as Promise<Record<string, unknown>>)),
    getFs: () => ({ promises: { readFile } }),
}));
vi.mock('officeparser', () => ({ parseOffice }));

import { FreeChatModeHandler } from '../src/ui/chat/FreeChatModeHandler';
import { createTFile } from './mocks/obsidian';
import { en } from '../src/i18n/en';

function setup(files: Record<string, ReturnType<typeof createTFile>> = {}, picked: string[] = []) {
    const kept: Record<string, unknown> = { 'ai-organiser-picked-files': picked };
    const app = {
        loadLocalStorage: (k: string) => kept[k] ?? null,
        saveLocalStorage: (k: string, v: unknown) => { kept[k] = v; },
        vault: {
            getAbstractFileByPath: (p: string) => files[p] ?? null,
            read: vi.fn(async () => ''),
        },
    } as any;
    const handler = new FreeChatModeHandler(app) as any;
    const settings = { serviceType: 'cloud', cloudServiceType: 'claude', cloudModel: 'latest-sonnet' };
    const ctx = { app, plugin: { t: en, settings }, fullPlugin: { t: en, settings }, options: {} } as any;
    return { app, handler, ctx };
}

const restore = (handler: any, path: string) => handler.restoreState({
    selectedModel: '',
    attachments: [{ path, name: path.split('/').pop(), mtime: 0, included: true }],
});

const readFailed = (name: string) => `${name}: ${en.guidance['attachment-read-failed'].message}`;

beforeEach(() => {
    notices.length = 0;
    extractText.mockReset();
    parseOffice.mockReset();
    readFile.mockReset();
});

describe('re-reading an attachment before a send', () => {
    it('reports a failed extraction', async () => {
        const { handler, ctx } = setup({ 'Docs/a.pdf': createTFile('Docs/a.pdf') });
        extractText.mockResolvedValue({ success: false, error: 'corrupt' });
        restore(handler, 'Docs/a.pdf');
        await handler.buildPrompt('q', '', ctx);
        expect(notices).toEqual([expect.stringContaining(readFailed('a.pdf'))]);
    });

    it('reports a file that is no longer there', async () => {
        const { handler, ctx } = setup();
        restore(handler, 'Docs/gone.md');
        await handler.buildPrompt('q', '', ctx);
        expect(notices).toEqual([expect.stringContaining(readFailed('gone.md'))]);
    });

    it('reports a thrown read', async () => {
        const { app, handler, ctx } = setup({ 'Docs/a.md': createTFile('Docs/a.md') });
        app.vault.read.mockRejectedValue(new Error('locked'));
        restore(handler, 'Docs/a.md');
        await handler.buildPrompt('q', '', ctx);
        expect(notices).toEqual([expect.stringContaining(readFailed('a.md'))]);
    });

    it('says nothing about a note that is really empty', async () => {
        const { handler, ctx } = setup({ 'Docs/empty.md': createTFile('Docs/empty.md') });
        restore(handler, 'Docs/empty.md');
        await handler.buildPrompt('q', '', ctx);
        expect(notices).toEqual([]);
    });

    it('never opens a file outside the vault because a saved chat names it', async () => {
        for (const path of ['C:/Users/x/.ssh/id_rsa', '//files.example.test/share/x.txt', '/etc/passwd', '\\\\files.example.test\\share\\x.txt']) {
            const { handler, ctx } = setup();
            readFile.mockResolvedValue(Buffer.from('private words'));
            restore(handler, path);
            const sent = await handler.buildPrompt('q', '', ctx);
            expect(readFile).not.toHaveBeenCalled();
            expect(`${sent.stablePrefix ?? ''}${sent.prompt}`).not.toContain('private words');
        }
        expect(notices).toHaveLength(4);
    });

    it('reads a file again that was attached on this computer', async () => {
        const { handler, ctx } = setup();
        readFile.mockResolvedValue(Buffer.from('my own words'));
        await handler.addExternalAttachment('/outside/a.txt', ctx, { notify: vi.fn() });
        restore(handler, '/outside/a.txt');
        const sent = await handler.buildPrompt('q', '', ctx);
        expect(`${sent.stablePrefix ?? ''}${sent.prompt}`).toContain('my own words');
    });

    it('does not send the raw bytes of an external file that cannot be parsed', async () => {
        const { handler, ctx } = setup({}, ['/outside/a.docx']);
        readFile.mockResolvedValue(Buffer.from('PK-binary-bytes'));
        parseOffice.mockRejectedValue(new Error('bad zip'));
        restore(handler, '/outside/a.docx');
        const sent = await handler.buildPrompt('q', '', ctx);
        expect(`${sent.stablePrefix ?? ''}${sent.prompt}`).not.toContain('PK-binary-bytes');
        expect(notices).toEqual([expect.stringContaining(readFailed('a.docx'))]);
    });
});

describe('attaching an external file', () => {
    const add = async (handler: any, ctx: any, path: string) => {
        const notify = vi.fn();
        await handler.addExternalAttachment(path, ctx, { notify });
        return notify;
    };

    it('refuses a file that cannot be parsed and says it could not be read', async () => {
        const { handler, ctx } = setup();
        readFile.mockResolvedValue(Buffer.from('PK-binary-bytes'));
        parseOffice.mockRejectedValue(new Error('bad zip'));
        const notify = await add(handler, ctx, '/outside/a.docx');
        expect(handler.getAttachments()).toHaveLength(0);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining(readFailed('a.docx')));
    });

    it('says an empty file has no text, not that it failed', async () => {
        const { handler, ctx } = setup();
        readFile.mockResolvedValue(Buffer.from('  '));
        const notify = await add(handler, ctx, '/outside/a.txt');
        expect(handler.getAttachments()).toHaveLength(0);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining(en.guidance['attachment-empty'].message));
    });
});

describe('a chat opened to ask about a file', () => {
    const pdf = () => createTFile('Docs/a.pdf');
    it('a question asked while the file is still being read waits for it', async () => {
        const { handler, ctx } = setup();
        vi.stubGlobal('document', { querySelector: () => null });
        let read: (r: unknown) => void = () => undefined;
        extractText.mockReturnValue(new Promise((r) => { read = r; }));
        void handler.attachVaultFile(pdf(), ctx, { notify: vi.fn() });
        const sent = handler.buildPrompt('What does it say?', '', ctx);
        read({ success: true, text: 'WORDS OF THE PDF' });
        const { stablePrefix, prompt } = await sent;
        expect(`${stablePrefix ?? ''}${prompt}`).toContain('WORDS OF THE PDF');
        vi.unstubAllGlobals();
    });
    it('says it when the file cannot be read, and the chat goes on without it', async () => {
        const { handler, ctx } = setup();
        extractText.mockResolvedValue({ success: false, error: 'scan' });
        const notify = vi.fn();
        await handler.attachVaultFile(pdf(), ctx, { notify });
        expect(handler.getAttachments()).toHaveLength(0);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining(readFailed('a.pdf')));
        // The AI knows that it does not have the file, and no longer once it was read after all
        expect((await handler.buildPrompt('q', '', ctx)).prompt).toMatch(/could not be read: .*a\.pdf/);
        handler.onClear();
        expect((await handler.buildPrompt('q', '', ctx)).prompt).not.toContain('could not be read');
        await handler.attachVaultFile(pdf(), ctx, { notify });
        extractText.mockResolvedValue({ success: true, text: 'WORDS' });
        await handler.attachVaultFile(pdf(), ctx, { notify });
        expect((await handler.buildPrompt('q', '', ctx)).prompt).not.toContain('could not be read');
    });
    it('the same file asked for twice at once is attached once', async () => {
        const { handler, ctx } = setup();
        extractText.mockResolvedValue({ success: true, text: 'WORDS' });
        handler.rerenderContext = vi.fn();
        await Promise.all([1, 2].map(() => handler.attachVaultFile(pdf(), ctx, { notify: vi.fn() })));
        expect(handler.getAttachments()).toHaveLength(1);
    });
    it('closed while the file is read: nothing opens or shows afterwards', async () => {
        const { handler, ctx } = setup();
        const notify = vi.fn();
        extractText.mockResolvedValue({ success: true, text: 'x'.repeat(10_000_000) });
        const reading = handler.attachVaultFile(pdf(), ctx, { notify });
        handler.dispose();
        await reading;
        expect(handler.getAttachments()).toHaveLength(0);
        expect(notify).not.toHaveBeenCalled();
    });
});
