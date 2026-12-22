// @vitest-environment happy-dom
/**
 * The buttons that act on an outline (Save outline, Create slides, the switch) in the real chat window, while the outline is being changed:
 * what the person sees is what is saved, and a finished revision is never lost to an older one. The order is forced by hand, never by time.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async (orig) => {
    const real = (await import('./helpers/domObsidian')).domObsidian(await orig()) as Record<string, unknown>;
    const Base = real.Modal as new (app: unknown) => object;
    class Modal extends Base { titleEl = document.createElement('div'); }
    const Btn = real.ButtonComponent as { prototype: Record<string, unknown> };
    Btn.prototype.setTooltip = function (this: { buttonEl: HTMLElement }, s: string) { this.buttonEl.title = s; return this; };
    Btn.prototype.setIcon = function () { return this; };
    class TextAreaComponent {
        inputEl = document.createElement('textarea');
        constructor(p: HTMLElement) { p.append(this.inputEl); }
        setPlaceholder() { return this; }
        getValue() { return this.inputEl.value; }
        setValue(v: string) { this.inputEl.value = v; return this; }
        setDisabled(d: boolean) { this.inputEl.disabled = d; return this; }
    }
    class Component { load() { /* drawn text only */ } unload() { /* drawn text only */ } }
    return { ...real, Modal, TextAreaComponent, Component, MarkdownRenderer: { render: async (_a: unknown, md: string, el: HTMLElement) => { el.textContent = md; } } };
});
import { installObsidianDomShims } from './helpers/obsidianDom';
import { createTFile, type TFile } from './mocks/obsidian';
import { UnifiedChatModal } from '../src/ui/modals/UnifiedChatModal';
import { PresentationModeHandler } from '../src/ui/chat/PresentationModeHandler';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { validateStoryboard } from '../src/services/presentationIr/consultantStoryboard';
import { storyboardToMarkdown } from '../src/services/presentationIr/dotDashSerializer';

vi.stubGlobal('window', globalThis);
const t = en.modals.unifiedChat;
const slide = (id: string, title: string, line: string) => ({ id, role: 'insight', action_title: title, core_message: line, evidence_span_ids: ['e1'], suggested_visual: 'none', visual_data: { type: 'none' } });
const board = (word: string) => ({ schemaVersion: 1, thesis: `${word} thesis`, slides: [slide('s1', `The ${word} roof plan is told here`, `${word} line`), slide('s2', 'The second slide adds the rest', 'More')] });
const deferred = <T>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
/** Lets everything that can run now run, until `done`; no waiting on time. */
const until = async (done: () => boolean): Promise<void> => { for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => setImmediate(r)); expect(done()).toBe(true); };
const settle = async (): Promise<void> => { for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)); };

interface Pending { storyboard: { thesis: string }; storylineMarkdown: string; savedNotePath?: string; kind?: string }
interface Win {
    handlers: Map<string, unknown>; ctx: unknown; activeMode: string; actionsEl: HTMLElement; component: unknown; persistenceService: unknown;
    renderShell(): void; renderAll(): void; ensureIntroMessage(m: string): void; handleSend(text?: string): Promise<void>; handleAction(id: string): Promise<void>; onClose(): void;
    presentationHandler: unknown; getActiveHistory(): Array<{ role: string; content: string }>;
}

function open() {
    const files = new Map<string, { file: TFile; text: string }>();
    const gates: { create?: Promise<unknown>; read?: Promise<unknown> } = {};
    const vault = {
        getAbstractFileByPath: (p: string) => (p.endsWith('.md') ? files.get(p)?.file ?? null : { path: p }),
        read: async (f: TFile) => { const { text } = files.get(f.path)!; await gates.read; return text; },
        create: async (p: string, text: string) => { await gates.create; const file = createTFile(p); files.set(p, { file, text }); return file; },
        createFolder: async () => undefined,
        process: async (f: TFile, fn: (s: string) => string) => { const x = files.get(f.path)!; x.text = fn(x.text); return x.text; },
        modify: async (f: TFile, text: string) => { files.get(f.path)!.text = text; },
    };
    const app = { vault, workspace: { activeEditor: null, getActiveFile: () => null, getLeavesOfType: () => [], on: () => ({}), offref: () => undefined }, secretStorage: { getSecret: () => null }, metadataCache: { getFileCache: () => null } };
    const settings = { ...structuredClone(DEFAULT_SETTINGS), serviceType: 'cloud', cloudServiceType: 'claude', cloudModel: 'latest-sonnet', cloudApiKey: 'x', enableChatPersistence: false };
    const calls: Array<{ prompt: string; answer: ReturnType<typeof deferred<{ success: boolean; content?: string; error?: string }>> }> = [];
    const llmService = { summarizeText: vi.fn((prompt: string) => {
        if (prompt.includes('INDEPENDENT')) return Promise.resolve({ success: true, content: '[]' });
        const answer = deferred<{ success: boolean; content?: string; error?: string }>();
        calls.push({ prompt, answer });
        return answer.promise;
    }) };
    const plugin = { app, settings, t: en, llmService, withForeground: async (fn: () => Promise<void>) => fn(), onProfileChange: () => () => undefined, secretStorageService: { isAvailable: () => false, getSecret: async () => null, getProviderKey: async () => null } };
    const win = new UnifiedChatModal(app as never, plugin as never, {} as never) as unknown as Win;
    const handler = new PresentationModeHandler({ send: (text) => (win as unknown as { sendForPerson(x: string): void }).sendForPerson?.(text) ?? void win.handleSend(text) });
    const sb = validateStoryboard(board('OLD'));
    if (!sb.ok) throw new Error(sb.error);
    const inner = handler as unknown as { pendingStoryline: Pending | null };
    inner.pendingStoryline = {
        catalog: [{ id: 'e1', text: 'The roof leaks', source_ref: 'active note' }], storyboard: sb.value, storylineMarkdown: storyboardToMarkdown(sb.value, { intro: t.outlineNoteIntro }),
        deckName: 'Roof', kind: 'persuade', draft: { brief: 'Make slides', length: 6 },
    } as never;
    win.handlers = new Map([['presentation', handler]]);
    win.presentationHandler = handler;
    win.ctx = { app, plugin, fullPlugin: plugin, options: {} };
    win.activeMode = 'presentation';
    win.component = { load: vi.fn(), unload: vi.fn() };
    win.ensureIntroMessage('presentation');
    win.renderShell();
    win.renderAll();
    const button = (label: string): HTMLButtonElement | undefined => Array.from(win.actionsEl.querySelectorAll('button')).find((b) => b.textContent === label);
    const notes = () => [...files.values()].map((f) => f.text);
    return { win, handler, inner, files, calls, button, notes, gates };
}
const revised = { success: true, content: JSON.stringify(board('NEW')) };
beforeEach(() => { document.body.innerHTML = ''; installObsidianDomShims(); });

describe('the outline buttons while the outline is being changed', () => {
    it('a click on Save during a revision never leaves the older outline in the note', async () => {
        const w = open();
        const save = w.button(t.actionSaveOutline)!;
        const create = deferred<void>();
        w.gates.create = create.promise;
        const sending = w.win.handleSend('Make it newer');
        await until(() => w.calls.length === 1);
        save.click();                                   // the button as it was drawn before the revision
        void w.win.handleAction('save-storyline-note'); // and the action itself
        await settle();
        w.calls[0].answer.resolve(revised);
        await sending;
        create.resolve();
        await settle();
        expect(w.inner.pendingStoryline!.storyboard.thesis).toBe('NEW thesis');
        for (const n of w.notes()) expect(n).not.toContain('OLD');
        w.button(t.actionSaveOutline)!.click();
        await until(() => w.notes().length === 1);
        expect(w.notes()[0]).toContain('NEW thesis');
    });

    it.each([['a finished revision', revised], ['an error', { success: false, error: 'down' }]])('they wait, say why, and work again after %s', async (_n, answer) => {
        const w = open();
        const labels = [t.actionSaveOutline, t.actionCreateSlides, t.actionOutlineSummarise];
        expect(labels.map((l) => w.button(l)?.disabled)).toEqual([false, false, false]);
        const sending = w.win.handleSend('Make it newer');
        await until(() => w.calls.length === 1);
        expect(labels.map((l) => w.button(l)?.disabled)).toEqual([true, true, true]);
        expect(w.win.actionsEl.textContent).toContain(t.outlineBusy);
        w.calls[0].answer.resolve(answer);
        for (let i = 1; i < 4; i++) { await settle(); w.calls[i]?.answer.resolve(answer); }
        await sending;
        expect(labels.map((l) => w.button(l)?.disabled)).toEqual([false, false, false]);
        expect(w.win.actionsEl.textContent).not.toContain(t.outlineBusy);
    });

    it('they work again after Cancel, on the outline as it was', async () => {
        const w = open();
        const sending = w.win.handleSend('Make it newer');
        await until(() => w.calls.length === 1);
        (w.handler as unknown as { cancelActiveOperation(): void }).cancelActiveOperation();
        w.calls[0].answer.resolve(revised);
        await sending;
        expect(w.button(t.actionSaveOutline)?.disabled).toBe(false);
        expect(w.inner.pendingStoryline!.storyboard.thesis).toBe('OLD thesis');
        expect(w.win.getActiveHistory().at(-1)?.content).toBe(t.generationCancelled);
    });

    it('the switch really drafts the other kind', async () => {
        const w = open();
        w.button(t.actionOutlineSummarise)!.click();
        await until(() => w.calls.length === 1);
        expect(w.button(t.actionSaveOutline)?.disabled).toBe(true);
        w.calls[0].answer.resolve(revised);
        await until(() => w.inner.pendingStoryline!.kind === 'summarise');
        await until(() => w.button(t.actionSaveOutline)?.disabled === false);
        expect(w.button(t.actionOutlinePersuade)).toBeTruthy();
    });

    it.each(['create-deck-from-storyline', 'switch-outline-kind'])('%s during a revision changes nothing', async (id) => {
        const w = open();
        const sending = w.win.handleSend('Make it newer');
        await until(() => w.calls.length === 1);
        await w.win.handleAction(id);
        await settle();
        expect(w.calls).toHaveLength(1);
        expect(w.win.actionsEl.textContent).toContain(t.outlineBusy);
        w.calls[0].answer.resolve(revised);
        await sending;
        expect(w.inner.pendingStoryline!.storyboard.thesis).toBe('NEW thesis');
    });

    it('closing the window stops the revision: the outline stays as shown and the kept chat says it was cancelled', async () => {
        const w = open();
        const sending = w.win.handleSend('Make it newer');
        await until(() => w.calls.length === 1);
        const history = w.win.getActiveHistory();
        w.win.onClose();
        expect(history.at(-1)).toMatchObject({ role: 'assistant', content: t.generationCancelled });
        w.calls[0].answer.resolve(revised);
        await sending;
        expect(w.inner.pendingStoryline!.storyboard.thesis).toBe('OLD thesis');
    });

    it('closing while the finished revision goes into its note keeps the revision, in the chat too', async () => {
        const w = open();
        w.button(t.actionSaveOutline)!.click();
        await until(() => w.notes().length === 1);
        const gate = deferred<void>();
        const inner = w.handler as unknown as { syncOutlineNote: (...a: unknown[]) => Promise<string> };
        const sync = inner.syncOutlineNote.bind(w.handler);
        let syncing = false;
        inner.syncOutlineNote = async (...a) => { syncing = true; await gate.promise; return sync(...a); };
        const sending = w.win.handleSend('Make it newer');
        await until(() => w.calls.length === 1);
        w.calls[0].answer.resolve(revised);
        await until(() => syncing);
        const history = w.win.getActiveHistory();
        w.win.onClose();
        expect(history.at(-1)?.content).toContain('NEW thesis');
        gate.resolve();
        await sending;
        expect(w.inner.pendingStoryline!.storyboard.thesis).toBe('NEW thesis');
        expect(w.notes()[0]).toContain('NEW thesis');
    });

    it('a stop while the saved note is read changes nothing, not even with the other outline at hand', async () => {
        const w = open();
        w.button(t.actionSaveOutline)!.click();
        await until(() => w.notes().length === 1);
        const other = validateStoryboard(board('NEW'));
        if (!other.ok) throw new Error(other.error);
        Object.assign(w.inner.pendingStoryline!, { other: { storyboard: other.value, chat: 'NEW' } });
        const gate = deferred<void>();
        w.gates.read = gate.promise;
        const sending = w.win.handleSend(t.actionOutlineSummarise);
        await settle();
        w.win.onClose();
        gate.resolve();
        await sending;
        expect(w.inner.pendingStoryline!.storyboard.thesis).toBe('OLD thesis');
        expect(w.notes()[0]).toContain('OLD thesis');
    });

    it('Create slides keeps everything else out from the moment it reads the note', async () => {
        const w = open();
        w.button(t.actionSaveOutline)!.click();
        await until(() => w.notes().length === 1);
        const gate = deferred<void>();
        w.gates.read = gate.promise;
        const building = w.win.handleAction('create-deck-from-storyline');
        await settle();
        const reply = await w.handler.buildPrompt('Make it newer', '', w.win.ctx as never);
        expect(reply.directResponse).toBe(t.presentationBusy);
        w.handler.onClear();                                                        // cleared, and a new outline made, meanwhile
        const next = { ...w.inner.pendingStoryline } as never;
        w.inner.pendingStoryline = next;
        gate.resolve();
        await building;
        expect(w.inner.pendingStoryline).toBe(next);
    });

    it('edits made by hand in the saved note during a revision stay; the revision goes into a note of its own', async () => {
        const w = open();
        w.button(t.actionSaveOutline)!.click();
        await until(() => w.notes().length === 1);
        const sending = w.win.handleSend('Make it newer');
        await until(() => w.calls.length === 1);
        const first = [...w.files.values()][0];
        first.text += '\nMy own line';
        w.calls[0].answer.resolve(revised);
        await sending;
        expect(first.text).toContain('My own line');
        expect(first.text).toContain('OLD thesis');
        expect(w.notes()).toHaveLength(2);
        expect(w.notes()[1]).toContain('NEW thesis');
    });
});
