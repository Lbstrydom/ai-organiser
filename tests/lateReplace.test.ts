/**
 * What an AI wrote, or what a window gives back, is put in the note it was asked in, although the same tab shows another note by then. The
 * other note stays as it is, and a text that cannot be written is kept.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const at = vi.hoisted(() => ({ wait: () => { /* nothing happens meanwhile */ }, answer: 'BETTER WORDS', said: 'confirm' as string | string[], given: {} as Record<string, any>, shown: [] as string[], marked: [] as any[][] }));
const say = vi.hoisted(() => (kind: string) => { at.shown.push(kind); const s = at.said; return Array.isArray(s) ? s.shift()! : s; });
vi.mock('../src/ui/modals/ImproveNoteModal', () => ({ ImproveNoteModal: class { constructor(_a: unknown, _t: unknown, _p: unknown, _d: unknown, done: unknown) { at.given.improve = done; } open() { /* the test submits */ } } }));
vi.mock('../src/ui/modals/ImprovePreviewModal', () => ({ ImprovePreviewModal: class { constructor(_a: unknown, _p: unknown, _c: unknown, _w: unknown, private readonly done: (a: string) => void) {} open() { at.given.preview?.(); this.done(say('preview')); } } }));
vi.mock('../src/ui/modals/ReviewEditsModal', () => ({ ReviewEditsModal: class { constructor(_a: unknown, _p: unknown, _d: unknown, _s: unknown, _n: unknown, private readonly done: (a: string) => void) {} open() { at.given.review?.(); this.done(say('review')); } } }));
vi.mock('../src/ui/modals/SummaryResultModal', () => ({ SummaryResultModal: class { constructor(_a: unknown, _p: unknown, readonly text: string, private readonly done: (a: string) => void) {} open() { at.given.kept = this.text; this.done(say('kept')); } } }));
vi.mock('../src/ui/modals/MermaidDiagramModal', () => ({ MermaidDiagramModal: class { constructor(_a: unknown, _t: unknown, done: unknown) { at.given.diagram = done; } open() { /* the test submits */ } } }));
vi.mock('../src/services/llmFacade', async (real) => ({ ...(await real<object>()), pluginContext: (p: { settings: unknown }) => ({ settings: p.settings }), summarizeText: async () => { at.wait(); return { success: true, content: at.answer }; } }));
vi.mock('../src/services/progress', () => ({ withProgress: async (_o: unknown, work: (r: unknown) => unknown) => ({ ok: true, value: await work({ setPhase: () => undefined, dispose: () => undefined }) }) }));
vi.mock('../src/services/privacyNotice', () => ({ ensurePrivacyConsent: async () => true, resetPrivacyNotice: () => undefined }));
vi.mock('../src/services/metadataPostOp', () => ({ markNoteProcessed: async (...a: any[]) => { at.marked.push(a); return true; } }));
vi.mock('../src/services/documentExtractionService', () => ({ DocumentExtractionService: class { extractText = async () => { at.wait(); return { success: true, text: 'WORDS OF THE DOCUMENT' }; }; } }));

vi.mock('obsidian', async () => ({ ...(await import('./mocks/obsidian')), Component: class { load() { /* no children */ } } }));
vi.mock('../src/services/webContentService', () => ({ openInBrowser: vi.fn(), fetchArticle: async (url: string) => ({ success: true, content: { title: 'Page', url, content: 'Words.', textContent: 'Words.', links: [], fetchedAt: new Date(0) } }) }));

import { Modal, Notice } from 'obsidian';
import { oneTab } from './helpers/oneTab';
import { registerSmartNoteCommands, registerMermaidChatCommand } from '../src/commands/smartNoteCommands';
import { EnhanceNoteModal } from '../src/ui/modals/EnhanceNoteModal';
import { registerIntegrationCommands } from '../src/commands/integrationCommands';
import { holdNote } from '../src/services/noteEdit/applyNoteEdit';
import { showResultOrInsert } from '../src/ui/resultWindow';
import { frontmatterText, NoteMutation, quickPeekText } from '../src/services/noteEdit/noteMutation';
import { ResearchModeHandler } from '../src/ui/chat/ResearchModeHandler';
import { HighlightModeHandler } from '../src/ui/chat/HighlightModeHandler';
import { UnifiedChatModal } from '../src/ui/modals/UnifiedChatModal';
import { AudioRecorderModal } from '../src/ui/modals/AudioRecorderModal';
import { VisionPreviewModal } from '../src/ui/modals/VisionPreviewModal';
import { QuickPeekModal } from '../src/ui/modals/QuickPeekModal';
import { MermaidChatModal } from '../src/ui/modals/MermaidChatModal';

const LINK = 'https://example.org/page';
const HEAD = '---\ntags: [garden]\n---\n';
const PENDING = `### Source: Page (2026-01-15)\n> From: ${LINK}\n\nWhat the page says.`;
const TAIL = `\n---\n## References\n\n> **Web:** [Old](https://example.org/old)\n\n---\n## Pending Integration\n\n${PENDING}\n`;
const BODY = '# Asked\n\nMy own words.\n';
const ASKED = HEAD + BODY + TAIL;
const OTHER = '---\ntags: [other]\n---\n# Other\n\nNothing to do with it.\n\n## Pending Integration\n\nIts own source.\n';

type Desk = ReturnType<typeof desk>;
function desk(asked = ASKED) {
    const d = oneTab(asked, OTHER, async () => ({ success: true, content: at.answer }));
    const persona = { id: 'p', name: 'P', prompt: '' };
    Object.assign(d.plugin.configService, { getPersonas: async () => [persona], getDefaultPersona: async () => persona, getPersonaPrompt: async () => 'P' });
    Object.assign(d.plugin.settings, { enableReviewedEdits: false, protectedFolders: [] });
    d.plugin.analyzeAndTagNote = vi.fn(async () => undefined);
    d.plugin.showConfirmationDialog = async () => true;
    d.plugin.app.workspace.getLeaf = () => ({ openFile: async () => undefined });
    return d;
}
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const askedNote = (d: Desk) => d.disk.get('asked.md')!;
const untouched = (d: Desk) => { expect(d.disk.get('other.md')).toBe(OTHER); if (d.view.file === d.files.other) expect(d.editor.getValue()).toBe(OTHER); };

const write = vi.fn<(t: string) => Promise<void>>();
let opened: any[] = [];
beforeEach(() => {
    Object.assign(at, { wait: () => undefined, answer: 'BETTER WORDS', said: 'confirm', given: {}, shown: [], marked: [] });
    write.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText: write } });
    opened = [];
    vi.spyOn(Modal.prototype, 'open').mockImplementation(function (this: unknown) { opened.push(this); });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Improve note, up to the click that starts the AI. */
async function improve(d: Desk, placement: string, before = () => { /* submitted at once */ }) {
    registerSmartNoteCommands(d.plugin);
    d.commands.get('enhance-note').callback();
    const menu = opened.find((m) => m instanceof EnhanceNoteModal) as any;
    await menu.actions.find((a: { id: string }) => a.id === 'improve').onClick();
    before();
    await at.given.improve({ query: 'better', placement });
    await settle();
}

describe('improve note', () => {
    it('replaces the text and keeps the properties, the references and what is pending', async () => {
        const d = desk();
        await improve(d, 'replace');
        expect(askedNote(d)).toBe(`${HEAD}BETTER WORDS\n${TAIL}`);
        expect(d.editor.getValue()).toBe(askedNote(d));
    });
    it.each(['while the AI works', 'while the first window is open', 'while the answer is shown', 'while the change is reviewed'])('replaces only the note it was asked in when another note is opened %s', async (when) => {
        const d = desk();
        d.plugin.settings.enableReviewedEdits = when === 'while the change is reviewed';
        if (when === 'while the AI works') at.wait = d.turn;
        if (when === 'while the answer is shown') at.given.preview = d.turn;
        if (when === 'while the change is reviewed') { at.given.review = d.turn; at.said = 'accept'; }
        await improve(d, 'replace', when === 'while the first window is open' ? d.turn : undefined);
        untouched(d);
        expect(askedNote(d)).toContain('BETTER WORDS');
        expect(askedNote(d)).not.toContain('My own words.');
        expect(askedNote(d)).toContain('tags: [garden]');
    });
    it.each(['cursor', 'new-note'])('puts the answer in the right place (%s) when another note is open by then', async (placement) => {
        const d = desk();
        d.select('', ASKED.indexOf('My own'));
        at.wait = d.turn;
        await improve(d, placement);
        untouched(d);
        const where = placement === 'cursor' ? askedNote(d) : d.disk.get('asked (improved).md');
        expect(where).toContain('BETTER WORDS');
        if (placement === 'cursor') expect(where).toContain('# Asked\n\nBETTER WORDS\n\nMy own words.');
        else expect(askedNote(d)).toBe(ASKED);
    });
    it('does not throw away what was typed meanwhile: the note stays and the answer is copied', async () => {
        const d = desk(HEAD + BODY);
        at.wait = () => d.type('Typed while waiting.\n');
        await improve(d, 'replace');
        expect(askedNote(d)).toBe(`${HEAD}${BODY}Typed while waiting.\n`);
        expect(write.mock.calls).toEqual([['BETTER WORDS']]);
    });
    it('knows what was typed before its window was left for another note', async () => {
        const d = desk(HEAD + BODY);
        await improve(d, 'replace', () => { d.type('Typed first.\n'); d.turn(); });
        untouched(d);
        expect(askedNote(d)).toBe(`${HEAD}BETTER WORDS`);
    });
    it('keeps Pending and References when Pending stands first', async () => {
        const tail = '\n---\n## Pending Integration\n\nA source.\n\n---\n## References\n\nA reference.\n';
        const d = desk(HEAD + BODY + tail);
        await improve(d, 'replace');
        expect(askedNote(d)).toBe(`${HEAD}BETTER WORDS\n${tail}`);
    });
    it('keeps the answer in a window when it can be neither written nor copied', async () => {
        const d = desk();
        d.plugin.app.vault.getAbstractFileByPath = () => null;
        write.mockRejectedValueOnce(new Error('denied'));
        at.said = ['confirm', 'copy'];
        await improve(d, 'replace');
        expect(at.shown).toEqual(['preview', 'kept']);
        expect(at.given.kept).toBe('BETTER WORDS');
        expect(write).toHaveBeenCalledTimes(2);
    });
    it.each([[false, 'preview'], [true, 'review']])('shows its window again when the clipboard refuses the copy (review %s)', async (review, kind) => {
        const d = desk();
        d.plugin.settings.enableReviewedEdits = review;
        write.mockRejectedValueOnce(new Error('denied'));
        at.said = ['copy', 'copy'];
        await improve(d, 'replace');
        expect(at.shown).toEqual([kind, kind]);
        expect(askedNote(d)).toBe(ASKED);
    });
    it('makes the new note once, also when it cannot be shown', async () => {
        const d = desk();
        d.plugin.app.workspace.getLeaf = () => ({ openFile: async () => { throw new Error('no tab'); } });
        await improve(d, 'new-note');
        expect(d.plugin.app.vault.create).toHaveBeenCalledTimes(1);
        expect(write).not.toHaveBeenCalled();
    });
    it('keeps the answer when the new note cannot be made', async () => {
        const d = desk();
        d.plugin.app.vault.create.mockRejectedValue(new Error('disk full'));
        await improve(d, 'new-note');
        expect(write.mock.calls).toEqual([[`${HEAD}BETTER WORDS`]]);
    });
});

/** Integrate pending content, with the choices of its window. */
async function integrate(d: Desk, placement: string, before = () => { /* confirmed at once */ }) {
    registerIntegrationCommands(d.plugin);
    await d.commands.get('integrate-pending-content').editorCallback(d.editor, d.view);
    before();
    opened.at(-1).onConfirm({ id: 'p' }, placement, 'prose', 'full', true);
    await settle();
}
/** What is kept in the note; the heading goes with the last kept thing. */
const pendingOf = (t: string) => t.split('## Pending Integration')[1] ?? '';

describe('integrate pending content', () => {
    const PLACES = ['merge', 'callout', 'append', 'cursor'];
    it.each(PLACES)('%s: the answer goes in, its source to References, and Pending is empty', async (placement) => {
        const d = desk();
        d.select('', ASKED.indexOf('My own'));
        await integrate(d, placement);
        const note = askedNote(d);
        expect(note.split('## References')[0]).toContain('BETTER WORDS');
        expect(note.includes('My own words.')).toBe(placement === 'append' || placement === 'cursor');
        expect(note.split('## References')[1].split('## Pending')[0]).toContain(LINK);
        expect(pendingOf(note).trim()).toBe('');
        expect(at.marked.map((m) => [m[1], m[3].contentForWordCount])).toEqual([[d.files.asked, note]]);
        expect(d.plugin.analyzeAndTagNote).toHaveBeenCalledWith(d.files.asked, note);
    });
    it.each(PLACES.flatMap((p) => [[p, 'while the AI works'], [p, 'while its window is open']]))('%s: another note opened %s stays as it is, and the asked note gets the text and the tags', async (placement, when) => {
        const d = desk();
        if (when === 'while the AI works') at.wait = d.turn;
        await integrate(d, placement, when === 'while the AI works' ? undefined : d.turn);
        untouched(d);
        const note = askedNote(d);
        expect(note).toContain('BETTER WORDS');
        expect(pendingOf(note).trim()).toBe('');
        expect(at.marked[0][1]).toBe(d.files.asked);
        expect(d.plugin.analyzeAndTagNote).toHaveBeenCalledWith(d.files.asked, note);
    });
    it('merge: a note that was changed meanwhile stays, with its pending part, and the answer is copied', async () => {
        const d = desk();
        at.wait = () => d.editor.replaceRange('Typed. ', ASKED.indexOf('My own'), ASKED.indexOf('My own'));
        await integrate(d, 'merge');
        expect(askedNote(d)).toBe(ASKED.replace('My own', 'Typed. My own'));
        expect(write.mock.calls).toEqual([['BETTER WORDS']]);
        expect(at.marked).toEqual([]);
        expect(d.plugin.analyzeAndTagNote).not.toHaveBeenCalled();
    });
    it('append: what was added to Pending meanwhile stays there', async () => {
        const d = desk();
        at.wait = () => d.type('\nA new source.\n');
        await integrate(d, 'append');
        expect(pendingOf(askedNote(d)).trim()).toBe('A new source.');
    });
    it.each(['merge', 'callout'])('%s: the note keeps its properties when the AI left them out, and takes the ones it gives', async (placement) => {
        const d = desk();
        await integrate(d, placement);
        expect(askedNote(d).startsWith(`${HEAD}BETTER WORDS\n`)).toBe(true);
        const e = desk();
        at.answer = '---\ntags: [new]\n---\nBETTER WORDS';
        await integrate(e, placement);
        expect(askedNote(e).startsWith('---\ntags: [new]\n---\nBETTER WORDS\n')).toBe(true);
        expect(askedNote(e)).not.toContain('garden');
    });
    it.each(['', '\n'])('what was used leaves Pending, also at the very end of the note (%j)', async (end) => {
        const d = desk(ASKED.trimEnd() + end);
        await integrate(d, 'append');
        expect(pendingOf(askedNote(d)).trim()).toBe('');
    });
    it('a source that was put between two used ones stays, and the used ones leave', async () => {
        const two = `${ASKED}\n### Source: Second (2026-01-16)\n> From: https://example.org/second\n\nMore.\n`;
        const d = desk(two);
        at.wait = () => { const i = d.editor.getValue().indexOf('### Source: Second'); d.editor.replaceRange('### Source: New\n\nJust added.\n\n', i, i); };
        await integrate(d, 'append');
        expect(pendingOf(askedNote(d)).trim()).toBe('### Source: New\n\nJust added.');
    });
    it('a source is not taken for one with a longer address', async () => {
        const d = desk(ASKED.replace('https://example.org/old', `${LINK}/two`));
        await integrate(d, 'append');
        expect(askedNote(d).split('## References')[1].split('## Pending')[0]).toContain(`${LINK})`);
    });
    it('a rejected review changes nothing', async () => {
        const d = desk();
        d.plugin.settings.enableReviewedEdits = true;
        at.said = 'reject';
        await integrate(d, 'merge');
        expect(askedNote(d)).toBe(ASKED);
        expect(at.marked).toEqual([]);
    });
    it('resolve pending embeds: the text of the document goes into the note that was asked', async () => {
        const asked = `${BODY}\n## Pending Integration\n\n![[a.docx]]\n`;
        for (const turned of [false, true]) {
            const d = desk(asked);
            if (turned) at.wait = d.turn;
            registerIntegrationCommands(d.plugin);
            await d.commands.get('resolve-pending-embeds').editorCallback(d.editor, d.view);
            untouched(d);
            expect(pendingOf(askedNote(d))).toContain('WORDS OF THE DOCUMENT');
            expect(askedNote(d)).toContain('My own words.');
        }
    });
    const SOURCE = { type: 'web', title: 'New', date: '2026-01-01', content: 'New text', link: 'https://example.org/new' };
    it.each([['add-to-pending-integration', SOURCE, 'New text'], ['quick-add-text-pending', 'Typed text', 'Typed text'], ['quick-add-url-pending', 'https://example.org/new', 'https://example.org/new']])('%s adds to the note its window was opened in', (id, result, text) => {
        return (async () => {
            for (const turned of [false, true]) {
                const d = desk();
                registerIntegrationCommands(d.plugin);
                d.commands.get(id).editorCallback(d.editor, d.view);
                if (turned) d.turn();
                opened.at(-1).onSubmit(result);
                await settle();
                untouched(d);
                expect(pendingOf(askedNote(d))).toContain(text);
                expect(pendingOf(askedNote(d))).toContain('What the page says.');
                expect(askedNote(d).split('## References')[1].split('## Pending')[0].includes('https://example.org/new')).toBe(false);
            }
        })();
    });
});

/** Windows with an answer in them: run the button's own code on a window that belongs to the asked note. */
const make = (C: any, fields: object): any => Object.assign(Object.create(C.prototype), fields);
const WAYS: [name: string, text: string, run: (d: Desk, turn: () => void) => unknown][] = [
    ['research, at the cursor', 'THE SYNTHESIS', (d, turn) => { const cb = { getNote: ((n) => () => n)(holdNote(d.plugin.app, d.view)) }; turn(); return make(ResearchModeHandler, { lastSynthesis: 'THE SYNTHESIS', orchestrator: { clearSession: async () => undefined } }).actionInsertAtCursor({ plugin: d.plugin, fullPlugin: d.plugin }, cb); }],
    ['research, as a section', 'THE SYNTHESIS', (d, turn) => { const cb = { getNote: ((n) => () => n)(holdNote(d.plugin.app, d.view)) }; turn(); return make(ResearchModeHandler, { lastSynthesis: 'THE SYNTHESIS', orchestrator: { clearSession: async () => undefined } }).actionAddAsSection({ plugin: d.plugin, fullPlugin: d.plugin }, cb); }],
    ['the summary of highlights', 'BETTER WORDS', (d, turn) => {
        const heldNote = holdNote(d.plugin.app, d.view);
        turn();
        const handler = make(HighlightModeHandler, { getSelectedPassageTexts: () => ['a passage'] });
        const nothing = () => undefined;
        return make(UnifiedChatModal, { app: d.plugin.app, plugin: d.plugin, heldNote, options: {}, handlers: new Map([['highlight', handler]]), requestGeneration: 0, notify: nothing, updateInputState: nothing, showThinkingIndicator: nothing, hideThinkingIndicator: nothing, renderActionsBar: nothing, getActiveHistory: () => [] }).handleInsertSummary();
    }],
    ['a recorded transcript', 'THE TRANSCRIPT', (d, turn) => { const m = make(AudioRecorderModal, { app: d.plugin.app, plugin: d.plugin, options: { mode: 'standalone' }, into: holdNote(d.plugin.app, d.view), getSelectedOutput: () => 'cursor' }); turn(); return m.handleOutput(null, 'THE TRANSCRIPT', 1); }],
    ['the text of a picture', 'THE PICTURE', (d, turn) => { const m = make(VisionPreviewModal, { app: d.plugin.app, plugin: d.plugin, into: holdNote(d.plugin.app, d.view), draftMarkdown: 'THE PICTURE', fireAction: vi.fn(), close: vi.fn() }); turn(); return m.handleInsert(); }],
    ['all quick peeks', 'IN SHORT', (d, turn) => { const m = new QuickPeekModal(d.plugin, [], d.editor) as any; m.sources = [{ detected: { displayName: 'Page', url: LINK }, triageSummary: 'IN SHORT' }]; m.close = vi.fn(); turn(); return m.insertAllPeeks(); }],
    ['a new diagram from the chat', 'graph TD', (d, turn) => { d.plugin.settings.mermaidChatGenerateAltText = false; const m = new MermaidChatModal(d.plugin, d.editor, null) as any; m.currentDiagram = 'graph TD'; m.changeDetector = { captureSnapshot: vi.fn() }; turn(); return m.applyToNote(); }],
    ['a generated diagram', 'BETTER WORDS', async (d, turn) => { registerMermaidChatCommand(d.plugin); registerSmartNoteCommands(d.plugin); d.plugin.settings.featureFlags = { 'mermaid-chat': true }; d.commands.get('enhance-note').callback(); const menu = opened.find((m) => m instanceof EnhanceNoteModal) as any; await menu.actions.find((a: { id: string }) => a.id === 'diagram').onClick(); at.wait = turn; return at.given.diagram({ diagramType: 'flowchart', instruction: '' }); }],
];

describe('a result that comes from a window', () => {
    it('is kept in a window when it goes in without a preview and can be neither written nor copied', async () => {
        const d = desk();
        write.mockRejectedValueOnce(new Error('denied'));
        at.said = 'copy';
        await showResultOrInsert(d.plugin, 'THE TEXT', async () => false, false);
        expect(at.shown).toEqual(['kept']);
        expect(at.given.kept).toBe('THE TEXT');
        expect(write).toHaveBeenCalledTimes(2);
    });
    it.each(WAYS)('%s goes into its own note, also when another note is open by then', async (_n, text, run) => {
        for (const turned of [false, true]) {
            const d = desk();
            d.select('', ASKED.indexOf('My own'));
            opened = [];
            at.wait = () => undefined;
            await run(d, turned ? d.turn : () => undefined);
            await settle();
            untouched(d);
            expect(askedNote(d)).toContain(text);
            expect(askedNote(d)).toContain('My own words.');
        }
    });
    it('research takes the place of the text that was selected', async () => {
        for (const turned of [false, true]) {
            const d = desk();
            d.select('My own words.');
            await WAYS[0][2](d, turned ? d.turn : () => undefined);
            expect(askedNote(d)).toBe(ASKED.replace('My own words.', 'THE SYNTHESIS'));
        }
    });
    it('a digitised text that cannot be written stays in its window', async () => {
        const d = desk();
        const m = make(VisionPreviewModal, { app: d.plugin.app, plugin: d.plugin, into: holdNote(d.plugin.app, d.view), draftMarkdown: 'THE PICTURE', fireAction: vi.fn(), close: vi.fn() });
        d.plugin.app.vault.getAbstractFileByPath = () => null;
        await m.handleInsert();
        expect(m.close).not.toHaveBeenCalled();
        expect(m.fireAction).not.toHaveBeenCalled();
    });
    it('two pictures read for a note that is no longer in front come in their own order', async () => {
        const d = desk();
        d.select('', ASKED.indexOf('My own'));
        const into = holdNote(d.plugin.app, d.view);
        d.turn();
        for (const draftMarkdown of ['PAGE ONE', 'PAGE TWO']) await make(VisionPreviewModal, { app: d.plugin.app, plugin: d.plugin, into, draftMarkdown, fireAction: vi.fn(), close: vi.fn() }).handleInsert();
        expect(askedNote(d)).toContain('# Asked\n\nPAGE ONE\n\nPAGE TWO\n\nMy own words.');
    });
    it('a diagram that is put in the same closed note again takes the place of the first', async () => {
        const d = desk();
        d.plugin.settings.mermaidChatGenerateAltText = false;
        const m = new MermaidChatModal(d.plugin, d.editor, null) as any;
        d.turn();
        for (const code of ['graph TD\nA-->B', 'graph TD\nA-->C']) { m.currentDiagram = code; await m.applyToNote(); }
        untouched(d);
        expect(askedNote(d).split('```mermaid')).toHaveLength(2);
        expect(askedNote(d)).toContain('A-->C');
    });
    it('a diagram put in at once again after a visit to another note does not take lines that were counted before', async () => {
        const d = desk();
        d.plugin.settings.mermaidChatGenerateAltText = false;
        const m = new MermaidChatModal(d.plugin, d.editor, null) as any;
        Object.assign(m, { lastApplyMs: Date.now(), lastApplyFrom: { line: 0, ch: 0 }, lastApplyTo: { line: 9, ch: 0 }, currentDiagram: 'graph TD' });
        d.turn();
        await m.applyToNote();
        expect(m.lastApplyMs).toBe(0);
    });
    it('quick peeks without a note are copied, and the window stays when that fails', async () => {
        const d = desk();
        for (const [denied, closes] of [[false, 1], [true, 0]] as const) {
            const m = new QuickPeekModal(d.plugin, [], d.editor) as any;
            Object.assign(m, { into: null, sources: [{ detected: { displayName: 'Page', url: LINK }, triageSummary: 'IN SHORT' }], close: vi.fn() });
            if (denied) write.mockRejectedValueOnce(new Error('denied'));
            await m.insertAllPeeks();
            expect(m.close).toHaveBeenCalledTimes(closes);
        }
        expect(write.mock.calls[0][0]).toContain('IN SHORT');
    });
    it('a changed diagram takes the place of the old one in its own note', async () => {
        const asked = `${BODY}\n\`\`\`mermaid\ngraph TD\nA-->B\n\`\`\`\n\nAfter.\n`;
        const d = desk(asked);
        const m = new MermaidChatModal(d.plugin, d.editor, { code: 'graph TD\nA-->B', startLine: 4, endLine: 7 } as any) as any;
        m.currentDiagram = 'graph TD\nA-->C';
        d.turn();
        await m.applyToNote();
        untouched(d);
        expect(askedNote(d)).toBe(asked.replace('A-->B', 'A-->C'));
    });
    it('removing a source, and undoing that, reaches only its own note and never undoes later typing', async () => {
        const asked = `${BODY}\n${LINK}\n`;
        const run = async (d: Desk) => {
            const m = new QuickPeekModal(d.plugin, [], d.editor) as any;
            const source = { detected: { displayName: 'Page', url: LINK, isExternal: true } };
            m.sources = [source];
            return { m, remove: () => m.removeFromNote(source, { remove: vi.fn() }) };
        };
        const d = desk(asked);
        const { m, remove } = await run(d);
        d.turn();
        await remove();
        untouched(d);
        expect(askedNote(d)).not.toContain(LINK);
        expect(m.sources).toEqual([]);
        for (const typed of ['', 'Typed since.\n']) {
            const e = desk(asked);
            let undo = () => undefined as void;
            vi.spyOn(Object.getPrototypeOf(new Notice('').messageEl), 'addEventListener').mockImplementation(((_n: string, fn: () => void) => { undo = fn; }) as any);
            await (await run(e)).remove();
            if (typed) e.type(typed);
            e.turn();
            undo();
            await settle();
            untouched(e);
            expect(askedNote(e).includes(LINK)).toBe(typed === '');
        }
    });
});

it('takes out a used source, not a newer one that starts with the same words', () => {
    const note = '# N\n\n## Pending Integration\n\n### Plan\nCallback list\n\n### Plan\nCall\n';
    const out = new NoteMutation().settlePending(['### Plan\nCall'], []).build()(note);
    expect(out).toMatchObject({ ok: true, value: { content: '# N\n\n## Pending Integration\n\n### Plan\nCallback list\n\n' } });
});

it('leaves a chapter below Quick Peek alone, and starts a line below properties without a line end', () => {
    expect(quickPeekText('## Quick Peek\n\nOld\n# Mine\n\nWords', '## Quick Peek\n\nNew')).toBe('## Quick Peek\n\nNew\n# Mine\n\nWords');
    expect(new NoteMutation().replaceBody('', 'Text').build()('---\na: 1\n---')).toMatchObject({ ok: true, value: { content: '---\na: 1\n---\nText' } });
});

it('finds the properties of a note with Windows line ends too', () => {
    expect(frontmatterText('---\r\na: 1\r\n---\r\nText')).toBe('---\r\na: 1\r\n---\r\n');
    expect(frontmatterText('---\na: 1\n---')).toBe('---\na: 1\n---');
    expect(frontmatterText('---\na: 1\n---- not the end')).toBe('');
});
