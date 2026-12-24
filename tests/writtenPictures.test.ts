// @vitest-environment happy-dom
/** A picture the person wrote on: how it is opened, how it is read, and that it stands for its original in the meeting. Invented names. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const pad = vi.hoisted(() => ({ opened: [] as string[] }));
vi.mock('../src/services/sketch/sketchExport', () => ({ sketchPages: () => ({ open: async (f: { path: string }, note: string | null) => { pad.opened.push(`${f.path} in ${note}`); return { ok: true, value: {} }; }, finishLeft: async () => [], wrotePaths: () => [], wrote: () => false }) }));
vi.mock('../src/ui/modals/SketchPadModal', () => ({ SketchPadModal: class { open(): void { /* shown */ } } }));

import { MarkdownView, TFile } from 'obsidian';
import { ok } from '../src/core/result';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { registerSketchCommands } from '../src/commands/sketchCommands';
import { collectContributions, fileTarget, menuProviders } from '../src/ui/pluginMenu';
import { buildScreenshotPrompt } from '../src/services/prompts/meetingDocumentPrompts';
import { screenshot } from './helpers/longMeeting';
import { NOTE, signal, world } from './helpers/meetingDocWorld';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { flush } from './helpers/testUtils';

const file = (path: string): TFile => Object.assign(new TFile(), { path, extension: path.split('.').pop() });
const PIC = 'Files/Pasted image 20261222101500.png';
const COPY = `${PIC} written-${new Date(2026, 11, 22, 19, 0).getTime()}.png`;

describe('a press on a picture', () => {
    let stop: Array<() => void> = [];
    beforeEach(() => { installObsidianDomShims(); vi.stubGlobal('activeDocument', document); stop.forEach((f) => f()); stop = []; document.body.replaceChildren(); pad.opened.length = 0; });
    function note(src: string, sketch = true): { embed: HTMLElement; reached: ReturnType<typeof vi.fn> } {
        const container = document.body.appendChild(document.createElement('div'));
        const embed = container.appendChild(document.createElement('span'));
        embed.className = 'image-embed';
        embed.setAttribute('src', src);
        embed.getBoundingClientRect = () => ({ left: 100, top: 200, width: 600, height: 300 }) as DOMRect;
        const reached = vi.fn();
        embed.addEventListener('click', reached);
        const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, { file: file('Inbox/n.md'), containerEl: container, editor: {} });
        const plugin = {
            t: en, settings: { ...DEFAULT_SETTINGS, featureFlags: { sketch } }, addCommand: vi.fn(), registerEvent: vi.fn(), register: vi.fn(),
            registerDomEvent: (el: Document, type: string, f: EventListener, o: object) => { el.addEventListener(type, f, o); stop.push(() => el.removeEventListener(type, f, o)); },
            app: { workspace: { on: vi.fn(), getLeavesOfType: () => [{ view }], getActiveViewOfType: () => view, onLayoutReady: (f: () => void) => f() }, vault: { on: vi.fn(), getFiles: () => [] }, metadataCache: { getFirstLinkpathDest: file } },
        };
        registerSketchCommands(plugin as never);
        return { embed, reached };
    }
    const press = async (embed: HTMLElement, x: number, y: number, pointerType: string): Promise<void> => {
        embed.dispatchEvent(Object.assign(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }), { pointerType }));
        await flush();
    };
    it.each(['touch', 'pen', 'mouse'])('in the corner opens it for writing, with a %s', async (by) => {
        const n = note(PIC);
        await press(n.embed, 120, 220, by);
        expect(pad.opened).toEqual([`${PIC} in Inbox/n.md`]);
        expect(n.reached).not.toHaveBeenCalled();
    });
    it('elsewhere does what it always did', async () => {
        const n = note(PIC);
        await press(n.embed, 400, 300, 'touch');
        expect(pad.opened).toEqual([]);
        expect(n.reached).toHaveBeenCalled();
    });
    it('on a page of the pad opens it anywhere by finger or pen, by mouse only in the corner', async () => {
        const n = note('S/sketch-1798060399040.png');
        await press(n.embed, 400, 300, 'mouse');
        expect(pad.opened).toEqual([]);
        await press(n.embed, 400, 300, 'pen');
        expect(pad.opened).toHaveLength(1);
    });
    it('does nothing new while the pad is off, or for a moving picture', async () => {
        await press(note(PIC, false).embed, 120, 220, 'touch');
        await press(note('a.gif').embed, 120, 220, 'touch');
        expect(pad.opened).toEqual([]);
    });
});

describe('Write on this picture, from the menu', () => {
    const [ONE, TWO] = ['Inbox/one.md', 'Inbox/two.md'];
    function menu(open: string, showIn: string[], listen: (type: string, f: (e: unknown) => void) => void = () => {}) {
        installObsidianDomShims();
        vi.stubGlobal('activeDocument', document);
        pad.opened.length = 0;
        const box = document.createElement('div');
        const picture = file(PIC);
        const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, { file: file(open), containerEl: box, editor: {} });
        const plugin = {
            t: en, settings: { ...DEFAULT_SETTINGS, featureFlags: { sketch: true } }, addCommand: vi.fn(), registerEvent: vi.fn(), register: vi.fn(), registerDomEvent: (_d: Document, type: string, f: (e: unknown) => void) => listen(type, f),
            app: { workspace: { on: vi.fn(), getLeavesOfType: () => [{ view }], getActiveViewOfType: () => view, onLayoutReady: (f: () => void) => f() }, vault: { on: vi.fn(), getFiles: () => [] }, metadataCache: { getFirstLinkpathDest: (l: string) => (l === 'two' ? file(TWO) : picture), resolvedLinks: Object.fromEntries(showIn.map((n) => [n, { [PIC]: 1 }])) } },
        };
        registerSketchCommands(plugin as never);
        const item = (source: string) => collectContributions(menuProviders(plugin), fileTarget(picture, source)!, (e) => { throw e; }).find((c) => c.id === 'open-sketch-page')!;
        return { item, box, go: (path: string) => { view.file = file(path); } };
    }
    it('from the list of files changes no note, also when the open note shows that picture', async () => {
        await menu(ONE, [ONE]).item('file-explorer-context-menu').run();
        expect(pad.opened).toEqual([`${PIC} in null`]);
    });
    it('on the picture in a note is about the note of the click, whatever is open when it is chosen', async () => {
        const m = menu(ONE, [ONE, TWO]);
        const item = m.item('link-context-menu');
        m.go(TWO);
        await item.run();
        expect(pad.opened).toEqual([`${PIC} in ${ONE}`]);
    });
    it('in a note shown inside the open one is about the inner note, also when the open one shows the same picture', async () => {
        const listeners: Record<string, (e: unknown) => void> = {};
        const m = menu(ONE, [ONE, TWO], (type, f) => { listeners[type] = f; });
        m.box.innerHTML = '<div class="markdown-embed" src="two"><p><span class="image-embed" id="in"></span></p></div><span class="image-embed" id="out"></span>';
        for (const id of ['in', 'out']) {
            const el = m.box.querySelector(`#${id}`)!;
            el.setAttribute('src', PIC);
            listeners.contextmenu({ target: el, clientX: 0, clientY: 0 });
            await m.item('link-context-menu').run();
        }
        expect(pad.opened).toEqual([`${PIC} in ${TWO}`, `${PIC} in ${ONE}`]);
        // The same picture in the list of files afterwards: no note
        listeners.contextmenu({ target: document.body, clientX: 0, clientY: 0 });
        await m.item('file-explorer-context-menu').run();
        expect(pad.opened[2]).toBe(`${PIC} in null`);
    });
    it('in a note shown inside the open one changes no note: the open one does not hold the picture', async () => {
        await menu(ONE, []).item('link-context-menu').run();
        expect(pad.opened).toEqual([`${PIC} in null`]);
    });
});

describe('in a meeting', () => {
    it('the request for a plain screenshot is as it was; one that was written on asks for the handwriting apart', () => {
        const plain = buildScreenshotPrompt('P1', 1, 500);
        expect(plain).not.toContain('by hand');
        const written = buildScreenshotPrompt('P1', 1, 500, true);
        expect(written).toContain('"Written by hand: "');
        expect(written.split('\n').filter((l) => !plain.split('\n').includes(l))).toHaveLength(1);
    });

    async function room() {
        const asked: string[] = [];
        let text = 'Budget 2027 plan';
        const w = await world({
            functions: () => true,
            askPictures: async (parts: Array<{ type: string; text?: string }>) => { asked.push(parts.find((p) => p.type === 'text')?.text ?? ''); return { success: true, content: JSON.stringify({ pictures: [{ p: 'P1', text, complete: true }] }) }; },
            sources: { fromVault: async (p: string) => { const bytes = new Uint8Array(60); bytes.set(screenshot()); bytes.set([...p].map((c) => c.charCodeAt(0)).slice(-15), 41); return ok({ name: p.split('/').pop()!, vaultPath: p, bytes }); } } as never,
        } as never);
        const use = async (path: string, says: string): Promise<void> => {
            text = says;
            expect((await w.service.open(NOTE)).ok).toBe(true);
            const picked = await w.service.read({ vaultPath: path }, { notes: false, hidden: false });
            if (!picked.ok) throw new Error(picked.error);
            const run = w.service.confirm([{ picked: picked.value, pictures: true, readOnly: true }]);
            if (!run.ok) throw new Error(run.error);
            expect((await w.service.readPictures(run.value, signal(), () => {})).ok).toBe(true);
            const found = await w.service.find(run.value, signal(), () => {});
            if (!found.ok) throw new Error(found.error);
            const done = await w.service.add(run.value, []);
            if (!done.ok) throw new Error(done.error);
        };
        const note = (): string => w.state.files.get(NOTE) ?? '';
        return { use, note, asked, files: w.state.files, parts: () => (note().match(/<!-- aio:meeting-doc /g) ?? []).length };
    }
    it('the copy takes the place of its original, which is dealt with', async () => {
        const r = await room();
        await r.use(PIC, 'Budget 2027 plan');
        expect(r.parts()).toBe(1);
        const before = r.note();
        await r.use(COPY, 'Budget 2027 plan\nWritten by hand: too high?');
        expect(r.asked[1]).toContain('Written by hand');
        expect(r.parts()).toBe(1);
        expect(/^aio-documents: (.*)$/m.exec(r.note())![1].split('[[')).toHaveLength(2);
        expect(r.note()).not.toBe(before);
        expect(/^aio-other-files: (.*)$/m.exec(r.note())![1]).toContain('Pasted image 20261222101500.png]]');
        // Written on again: once more in the same place
        await r.use(COPY, 'Budget 2027 plan\nWritten by hand: agreed');
        expect(r.parts()).toBe(1);
    });
    it('two copies of one picture are two', async () => {
        const r = await room();
        await r.use(COPY, 'Budget 2027 plan\nWritten by hand: too high?');
        await r.use(COPY.replace(/written-\d+/, 'written-1798060399040'), 'Budget 2027 plan\nWritten by hand: ask Robin');
        expect(r.parts()).toBe(2);
    });
});
