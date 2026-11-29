/**
 * Presentation mode: hand edits to a saved storyline note survive, a failed whole-deck
 * polish is reported as a failure, and a quality scan only writes to the deck it read.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const notices = vi.hoisted(() => [] as string[]);
vi.mock('obsidian', async () => {
    const actual = await vi.importActual<typeof import('./mocks/obsidian')>('./mocks/obsidian');
    return { ...actual, Notice: class { constructor(message: string) { notices.push(message); } } };
});
vi.mock('../src/services/chat/consultantStoryboardPipeline', async (orig) => ({
    ...(await (orig() as Promise<Record<string, unknown>>)),
    reviseStoryboard: vi.fn(),
}));
vi.mock('../src/services/chat/presentationHtmlService', async (orig) => ({
    ...(await (orig() as Promise<Record<string, unknown>>)),
    refineDeckIr: vi.fn(),
}));
vi.mock('../src/services/chat/presentationQualityService', async (orig) => ({
    ...(await (orig() as Promise<Record<string, unknown>>)),
    runFastScan: vi.fn(),
}));

import { PresentationModeHandler } from '../src/ui/chat/PresentationModeHandler';
import { reviseStoryboard } from '../src/services/chat/consultantStoryboardPipeline';
import { refineDeckIr } from '../src/services/chat/presentationHtmlService';
import { runFastScan } from '../src/services/chat/presentationQualityService';
import { App, TFile } from './mocks/obsidian';
import { coffeeDeckIr } from './fixtures/coffeeDeckIr';
import { en } from '../src/i18n/en';
import { ok, err } from '../src/core/result';

const reviseMock = reviseStoryboard as unknown as ReturnType<typeof vi.fn>;
const refineMock = refineDeckIr as unknown as ReturnType<typeof vi.fn>;
const scanMock = runFastScan as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
    notices.length = 0;
    reviseMock.mockReset();
    refineMock.mockReset();
    scanMock.mockReset();
});

// ── Saved storyline note ────────────────────────────────────────────────────

function memoryVault() {
    const files = new Map<string, { file: TFile; text: string }>();
    const vault = {
        getAbstractFileByPath: (p: string) => (p === 'AI-Organiser/Presentations' ? {} : files.get(p)?.file ?? null),
        createFolder: vi.fn(async () => {}),
        create: vi.fn(async (p: string, text: string) => {
            const file = new TFile();
            file.path = p;
            files.set(p, { file, text });
            return file;
        }),
        read: async (f: TFile) => files.get(f.path)!.text,
        modify: vi.fn(async (f: TFile, text: string) => { files.get(f.path)!.text = text; }),
        process: vi.fn(async (f: TFile, fn: (t: string) => string) => {
            const entry = files.get(f.path)!;
            entry.text = fn(entry.text);
            return entry.text;
        }),
    };
    return { vault, files };
}

const FIRST = '# Deck\n\n## First title';
const SECOND = '# Deck\n\n## Revised title';
const NOTE = 'AI-Organiser/Presentations/My Deck — storyline.md';

async function savedStoryline() {
    const { vault, files } = memoryVault();
    const handler = new PresentationModeHandler() as any;
    const settings = { pluginFolder: 'AI-Organiser', presentationOutputFolder: 'Presentations', summaryLanguage: 'en' };
    const ctx = { app: { vault }, plugin: { t: en, settings }, fullPlugin: { app: { vault, workspace: { getLeavesOfType: () => [] } }, t: en, settings } } as any;
    handler.pendingStoryline = { catalog: [], storyboard: {}, storylineMarkdown: FIRST, deckName: 'My Deck' };
    await handler.saveStorylineNote(ctx, handler.pendingStoryline);
    vi.spyOn(handler, 'resolveRoleRun').mockResolvedValue({ context: {}, modelOverride: '' });
    vi.spyOn(handler, 'buildCritic').mockResolvedValue(undefined);
    vi.spyOn(handler, 'resolveStoryboardModel').mockReturnValue('');
    reviseMock.mockResolvedValue(ok({ storyboard: {}, storylineMarkdown: SECOND }));
    const revise = () => handler.handlePendingStoryline({
        ctx, originalQuery: 'make the title sharper', abort: new AbortController(), llmCtx: {},
    });
    return { handler, ctx, files, revise };
}

describe('revising a saved storyline', () => {
    it('updates the note in place when nobody edited it', async () => {
        const { files, revise } = await savedStoryline();
        await revise();
        expect([...files.keys()]).toEqual([NOTE]);
        expect(files.get(NOTE)!.text).toBe(SECOND);
    });

    it('keeps hand edits and writes the revision to a new note', async () => {
        const { handler, files, revise } = await savedStoryline();
        files.get(NOTE)!.text = `${FIRST}\n- my own point`;
        await revise();
        expect(files.get(NOTE)!.text).toBe(`${FIRST}\n- my own point`);
        const other = handler.pendingStoryline.savedNotePath;
        expect(other).not.toBe(NOTE);
        expect(files.get(other)!.text).toBe(SECOND);
        expect(notices.join(' ')).toContain('My Deck — storyline.md');
    });

    it('keeps hand edits on a second Save', async () => {
        const { handler, ctx, files } = await savedStoryline();
        files.get(NOTE)!.text = 'rewritten by hand';
        await handler.saveStorylineNote(ctx, handler.pendingStoryline);
        expect(files.get(NOTE)!.text).toBe('rewritten by hand');
    });

    it('ignores a line-ending difference', async () => {
        const { files, revise } = await savedStoryline();
        files.get(NOTE)!.text = FIRST.replace(/\n/g, '\r\n');
        await revise();
        expect([...files.keys()]).toEqual([NOTE]);
    });

    it('remembers what it wrote across a restored session', async () => {
        const { handler } = await savedStoryline();
        const snapshot = handler.getSerializableState();
        expect(snapshot.pendingStoryline.savedNoteMarkdown).toBe(FIRST);
    });
});

// ── Whole-deck polish + quality scan ────────────────────────────────────────

function deckHandler() {
    const handler = new PresentationModeHandler() as any;
    Object.assign(handler.deck, { html: '<deck>', deckIr: coffeeDeckIr, qualityResult: null, phase: 'preview-ready' });
    handler.brandTheme = { css: '', auditChecklist: [], promptRules: '' };
    handler.themeResolver = { resolve: async () => ({}) };
    return handler;
}
const settings = { summaryLanguage: 'en', serviceType: 'cloud', cloudServiceType: 'claude' };
const polishCtx = () => ({
    app: new App(), plugin: { t: en, settings }, options: {},
    fullPlugin: { t: en, settings, llmService: {}, withForeground: (fn: () => unknown) => fn() },
}) as any;

describe('whole-deck polish when the refine fails', () => {
    it('reports the failure and leaves the deck as it was', async () => {
        refineMock.mockResolvedValue(err('malformed-json'));
        const handler = deckHandler();
        const callbacks = { notify: vi.fn(), showThinking: vi.fn(), hideThinking: vi.fn(), rerenderActions: vi.fn() };
        await handler.runWholeDeckPolish(polishCtx(), callbacks);
        expect(callbacks.notify.mock.calls).toEqual([[expect.stringContaining(en.guidance['polish-failed'].message)]]);
        expect(handler.deck.deckIr).toBe(coffeeDeckIr);
        expect(handler.deck.phase).toBe('preview-ready');
        expect(handler.run.isLocked()).toBe(false);
    });

    it('does not report success for a deck with nothing to refine', async () => {
        const handler = deckHandler();
        handler.deck.deckIr = null; // a restored HTML-only session
        const callbacks = { notify: vi.fn(), showThinking: vi.fn(), hideThinking: vi.fn(), rerenderActions: vi.fn() };
        await handler.runWholeDeckPolish(polishCtx(), callbacks);
        expect(callbacks.notify.mock.calls).toEqual([[expect.stringContaining(en.guidance['polish-unavailable'].message)]]);
    });

    it('returns an error to the polish window', async () => {
        refineMock.mockResolvedValue(err('malformed-json'));
        const handler = deckHandler();
        const res = await handler.runPolishSubmit(polishCtx(), {}, { kind: 'all' }, new AbortController().signal);
        expect(res).toEqual({ ok: false, error: expect.stringContaining(en.guidance['polish-failed'].message) });
    });
});

describe('background quality scan', () => {
    const finding = { slideIndex: 0, issue: 'crowded', suggestion: 'split', severity: 'HIGH' };
    const quality = { structureScore: 5, auditScore: 5, totalScore: 50, findings: [] };

    async function scanWhile(change: (handler: any) => void) {
        const handler = deckHandler();
        handler.deck.qualityResult = { ...quality };
        let finish!: (v: unknown) => void;
        scanMock.mockReturnValue(new Promise((r) => { finish = r; }));
        const run = handler.runBackgroundQualityScan({}, new AbortController().signal);
        change(handler);
        finish(ok({ findings: [finding] }));
        await run;
        return handler.deck.qualityResult.findings;
    }

    it('merges findings into the deck it scanned', async () => {
        expect(await scanWhile(() => {})).toHaveLength(1);
    });

    it('drops findings when another deck replaced it', async () => {
        const findings = await scanWhile((h) => Object.assign(h.deck, { html: '<other>', deckIr: { ...coffeeDeckIr } }));
        expect(findings).toEqual([]);
    });
});
