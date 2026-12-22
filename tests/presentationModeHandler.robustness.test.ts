/**
 * Presentation mode: hand edits to a saved storyline note survive, a failed whole-deck
 * polish is reported as a failure, and a quality scan only writes to the deck it read.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const notices = vi.hoisted(() => [] as string[]);
vi.mock('obsidian', async () => {
    const actual = await vi.importActual<typeof import('./mocks/obsidian')>('./mocks/obsidian');
    return { ...actual, Notice: class { constructor(message: string) { notices.push(message); } } };
});
vi.mock('../src/services/chat/consultantStoryboardPipeline', async (orig) => ({
    ...(await (orig() as Promise<Record<string, unknown>>)),
    reviseStoryboard: vi.fn(),
}));
const htmlOverride = vi.hoisted(() => ({ fn: null as null | ((...a: unknown[]) => unknown) }));
vi.mock('../src/services/chat/presentationHtmlService', async (orig) => {
    const actual = await (orig() as Promise<Record<string, (...a: unknown[]) => unknown>>);
    return {
        ...actual,
        refineDeckIr: vi.fn(),
        buildHtmlFromDeckIr: (...a: unknown[]) => (htmlOverride.fn ?? actual.buildHtmlFromDeckIr)(...a),
    };
});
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
import { sb } from './helpers/storyboardFixtures';
import { storyboardToMarkdown } from '../src/services/presentationIr/dotDashSerializer';
import { clearOutlineCatalogues, outlineCatalogueFor } from '../src/services/chat/outlineCatalogStore';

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

const board = (title: string) => sb({
    schemaVersion: 1,
    thesis: 'Growth was regionally concentrated',
    slides: [{
        id: 's1', role: 'insight', action_title: title, core_message: 'EMEA led every region',
        evidence_span_ids: ['e1'], suggested_visual: 'bar',
        visual_data: { type: 'bar', unit: '%', items: [{ label: 'EMEA', value: 60, evidence_span_id: 'e1' }] },
    }],
});
const FIRST = storyboardToMarkdown(board('First title'));
const SECOND = storyboardToMarkdown(board('Revised title'));
const CATALOG = [{ id: 'e1', source_ref: 'Notes/Regional sales.md', text: 'EMEA grew 60% in Q3.' }];
const NOTE = 'AI-Organiser/Presentations/My deck — outline.md';

async function savedStoryline() {
    const { vault, files } = memoryVault();
    const handler = new PresentationModeHandler() as any;
    const settings = { pluginFolder: 'AI-Organiser', presentationOutputFolder: 'Presentations', summaryLanguage: 'en' };
    const ctx = { app: { vault }, plugin: { t: en, settings }, fullPlugin: { app: { vault, workspace: { getLeavesOfType: () => [] } }, t: en, settings } } as any;
    handler.pendingStoryline = { catalog: CATALOG, storyboard: board('First title'), storylineMarkdown: FIRST, deckName: 'My deck' };
    await handler.saveStorylineNote(ctx, handler.pendingStoryline);
    vi.spyOn(handler, 'resolveRoleRun').mockResolvedValue({ context: {}, modelOverride: '' });
    vi.spyOn(handler, 'buildCritic').mockResolvedValue(undefined);
    vi.spyOn(handler, 'resolveStoryboardModel').mockReturnValue('');
    reviseMock.mockResolvedValue(ok({ storyboard: board('Revised title'), storylineMarkdown: SECOND, audit: { bySlide: new Map() } }));
    const send = (originalQuery: string) => handler.handlePendingStoryline({
        ctx, originalQuery, abort: new AbortController(), llmCtx: {}, streamCb: {},
    });
    return { handler, ctx, files, send, revise: () => send('make the title sharper') };
}

describe('a saved outline note is the source of truth', () => {
    beforeEach(() => clearOutlineCatalogues());

    it('updates the note in place when nobody edited it', async () => {
        const { files, revise } = await savedStoryline();
        await revise();
        expect([...files.keys()]).toEqual([NOTE]);
        expect(files.get(NOTE)!.text).toBe(SECOND);
    });

    it('names the note by a short title, not the raw request', async () => {
        const { vault, files } = memoryVault();
        const handler = new PresentationModeHandler() as any;
        const settings = { pluginFolder: 'AI-Organiser', presentationOutputFolder: 'Presentations' };
        const ctx = { app: { vault }, plugin: { t: en, settings } } as any;
        handler.pendingStoryline = { catalog: [], storyboard: board('First title'), storylineMarkdown: FIRST,
            deckName: 'Create a presentation about regional growth for the board, focusing on the three biggest markets and what to do next' };
        await handler.saveStorylineNote(ctx, handler.pendingStoryline);
        expect([...files.keys()]).toEqual(['AI-Organiser/Presentations/Regional growth for the board, focusing on the — outline.md']);
    });

    it('takes edits made in the note into the revision, then updates the note in place', async () => {
        const { handler, files, revise } = await savedStoryline();
        files.get(NOTE)!.text = FIRST.replace('## First title', '## Hand-written title');
        const reply = await revise();
        expect(reviseMock.mock.calls[0][1].slides[0].action_title).toBe('Hand-written title');
        expect([...files.keys()]).toEqual([NOTE]);
        expect(files.get(NOTE)!.text).toBe(SECOND);
        expect(handler.pendingStoryline.savedNotePath).toBe(NOTE);
        expect(reply.early).toContain('Used your edits from "My deck — outline"');
    });

    it('builds from the note with its edits and the kept catalogue (no second note)', async () => {
        const { handler, files, send } = await savedStoryline();
        files.get(NOTE)!.text = FIRST.replace('## First title', '## Hand-written title');
        const built = await send('build');
        expect(built.ok).toBe(true);
        expect(JSON.stringify(built.value)).toContain('Hand-written title');
        // The catalogue gives the figure slide its source.
        expect(JSON.stringify(built.value)).toContain('Regional sales');
        expect([...files.keys()]).toEqual([NOTE]);
        expect(files.get(NOTE)!.text).toBe(FIRST.replace('## First title', '## Hand-written title'));
        // The outline stays in review until the slides are committed (a cancel or failed render keeps it).
        expect(handler.pendingStoryline).not.toBeNull();
        expect(reviseMock).not.toHaveBeenCalled();
    });

    describe('the whole chat build', () => {
        async function chatBuild(abortFirst: boolean, render: 'ok' | 'fail' = 'ok') {
            htmlOverride.fn = () => (render === 'ok' ? ok('<div class="deck"></div>') : err('render broke'));
            vi.stubGlobal('window', { clearInterval: () => {}, setInterval: () => 0, setTimeout: () => 0, clearTimeout: () => {} });
            const { handler, ctx } = await savedStoryline();
            vi.spyOn(handler, 'createProgressController').mockReturnValue({ dispose: () => {} });
            for (const m of ['renderProgress', 'runQualityCheck']) vi.spyOn(handler, m).mockReturnValue(undefined);
            vi.spyOn(handler, 'startElapsedTicker').mockReturnValue(0);
            vi.spyOn(handler, 'runBackgroundQualityScan').mockResolvedValue(undefined);
            vi.spyOn(handler.themeResolver, 'resolve').mockResolvedValue({});
            const abort = new AbortController();
            if (abortFirst) abort.abort();
            const outline = handler.pendingStoryline;
            await handler.generateIr({
                ctx, originalQuery: 'build', effectiveQuery: 'build', abort, llmCtx: {}, history: [], noteContent: '',
                theme: { css: '', auditChecklist: [], promptRules: '' }, streamCb: { updateMessage: vi.fn(), onChunk: vi.fn() },
            });
            return { handler, outline };
        }
        it('leaves review once the slides are committed', async () => {
            const { handler } = await chatBuild(false);
            expect(handler.deck.html).toBeTruthy();
            expect(handler.pendingStoryline).toBeNull();
        });
        it('keeps the outline in review when the build is cancelled before the slides exist', async () => {
            const { handler, outline } = await chatBuild(true);
            expect(handler.deck.html).toBeFalsy();
            expect(handler.pendingStoryline).toBe(outline);
        });
        it('keeps the outline in review when the slides fail to render', async () => {
            const { handler, outline } = await chatBuild(false, 'fail');
            expect(handler.deck.html).toBeFalsy();
            expect(handler.deck.lastError).toBe('render broke');
            expect(handler.pendingStoryline).toBe(outline);
        });
        afterEach(() => { htmlOverride.fn = null; vi.unstubAllGlobals(); });
    });

    it('Create slides does nothing when the chat was cleared while the note was being read', async () => {
        const { handler, ctx } = await savedStoryline();
        const read = ctx.app.vault.read;
        ctx.app.vault.read = async (f: TFile) => { handler.pendingStoryline = null; return read(f); };
        const commit = vi.spyOn(handler, 'commitBuiltDeck');
        await handler.buildPendingStoryboard(ctx, { notify: vi.fn(), rerenderActions: vi.fn() });
        expect(commit).not.toHaveBeenCalled();
    });

    it('says so in the chat when the note could not be updated after a revision', async () => {
        const { ctx, files, revise } = await savedStoryline();
        ctx.app.vault.process.mockRejectedValue(new Error('disk full'));
        ctx.app.vault.modify.mockRejectedValue(new Error('disk full'));
        const reply = await revise();
        expect(reply.early).toContain('The outline note could not be updated (');
        expect(reply.early).toContain('the next save writes this one');
        expect(files.get(NOTE)!.text).toBe(FIRST);
    });

    it('an approval word revises instead of building', async () => {
        const { handler, send } = await savedStoryline();
        await send('looks good');
        expect(reviseMock).toHaveBeenCalledOnce();
        expect(handler.pendingStoryline).not.toBeNull();
    });

    it('stops on a note it cannot read, leaving the note and the outline as they are', async () => {
        const { handler, files, revise } = await savedStoryline();
        files.get(NOTE)!.text = 'rewritten by hand, no outline left';
        const reply = await revise();
        expect(reply.early).toContain('could not be read');
        expect(reviseMock).not.toHaveBeenCalled();
        expect(files.get(NOTE)!.text).toBe('rewritten by hand, no outline left');
        expect(handler.pendingStoryline.storyboard.slides[0].action_title).toBe('First title');
    });

    it('Save takes edits in first and never overwrites them', async () => {
        const { handler, ctx, files } = await savedStoryline();
        const edited = FIRST.replace('## First title', '## Hand-written title');
        files.get(NOTE)!.text = edited;
        await handler.handleSaveStorylineNote(ctx, { notify: (m: string) => notices.push(m), rerenderActions: () => {} });
        expect(files.get(NOTE)!.text).toBe(edited);
        expect(handler.pendingStoryline.storyboard.slides[0].action_title).toBe('Hand-written title');
        expect(notices.join(' ')).toContain('Open note');
    });

    it('ignores a line-ending difference', async () => {
        const { files, revise } = await savedStoryline();
        files.get(NOTE)!.text = FIRST.replace(/\n/g, '\r\n');
        await revise();
        expect([...files.keys()]).toEqual([NOTE]);
        expect(reviseMock.mock.calls[0][1].slides[0].action_title).toBe('First title');
    });

    it('keeps the catalogue for the note, so a later build from the note keeps its sources', async () => {
        await savedStoryline();
        expect(outlineCatalogueFor(NOTE)).toEqual(CATALOG);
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
