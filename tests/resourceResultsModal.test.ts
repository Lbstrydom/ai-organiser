// @vitest-environment happy-dom
/** Find resources window: choosing results, adding them to the note, and what a copy carries. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async () => {
    const m = await import('./mocks/obsidian');
    class DomModal {
        contentEl: HTMLElement = document.createElement('div');
        constructor(public app: unknown) {}
        open(): void { (this as unknown as { onOpen(): void }).onOpen(); }
        close(): void { this.closed = true; (this as unknown as { onClose(): void }).onClose(); }
        closed = false;
    }
    class Notice { constructor(public text: unknown) { notices.push(text); } hide(): void { /* no-op */ } }
    return { ...m, Modal: DomModal, Notice, TFile: m.TFile };
});
const notices: unknown[] = [];
vi.mock('../src/utils/reviewEditsHelper', () => ({
    showReviewOrApply: vi.fn(async (_p: unknown, _o: string, _n: string, apply: () => Promise<void>) => { await apply(); return 'accept'; }),
}));

import { createTFile } from './mocks/obsidian';
import { ResourceResultsModal } from '../src/ui/modals/ResourceResultsModal';
import { getTranslations } from '../src/i18n';
import { flush } from './helpers/testUtils';
import { addResourcesToContent, formatResourceMarkdown, newResourceLinks } from '../src/utils/resourceLinks';
import type { ResourceSearchResult } from '../src/services/resourceSearchService';

type Opts = { text?: string; cls?: string; attr?: Record<string, string>; type?: string };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}) { const e = document.createElement(tag); if (o.text) e.textContent = o.text; if (o.cls) e.className = o.cls; if (o.type) (e as HTMLInputElement).type = o.type; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.appendChild(e); return e; };
proto.addClass = function (this: HTMLElement, c: string) { this.classList.add(c); };
proto.toggleClass = function (this: HTMLElement, c: string, on: boolean) { this.classList.toggle(c, on); };
proto.empty = function (this: HTMLElement) { this.replaceChildren(); };
(globalThis as unknown as { activeDocument: Document }).activeDocument = document;

const RESULTS: ResourceSearchResult[] = [
    { title: 'Intro to tides', url: 'https://www.youtube.com/watch?v=abc123', description: 'd', source: 'youtube', thumbnail: 'https://img.example/t.jpg' },
    { title: 'Tide tables [2026]', url: 'https://example.org/tides', description: 'd', source: 'web' },
    { title: 'Harbour guide', url: 'https://example.org/harbour', description: 'd', source: 'web' },
];

const modify = vi.fn(async (_f: unknown, text: string) => { noteText = text; });
let noteText = '# Tides\n\nBody.\n';
const ORIGINAL = '# Tides\n\nBody.\n';
let protectedFolders: string[] = [];

function open(path = '0 Inbox/TestRun/Tides.md') {
    const file = createTFile(path);
    const plugin = {
        t: getTranslations('en'),
        settings: { protectedFolders, enableReviewedEdits: false, autoEnsureNoteStructure: false },
        app: {
            vault: { getAbstractFileByPath: (p: string) => (p === file.path ? file : null), read: async () => noteText, modify },
            workspace: { getLeavesOfType: () => [] },
        },
    };
    const modal = new ResourceResultsModal(plugin as never, RESULTS, path);
    modal.open();
    return { modal, el: (modal as unknown as { contentEl: HTMLElement }).contentEl, file };
}
const boxes = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLInputElement>('input[type=checkbox]'));
const addBtn = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('button.mod-cta')!;

beforeEach(() => { notices.length = 0; noteText = '# Tides\n\nBody.\n'; protectedFolders = []; modify.mockClear(); });

describe('selection', () => {
    it('starts with nothing chosen and the add button disabled', () => {
        const { el } = open();
        expect(boxes(el)).toHaveLength(3);
        expect(addBtn(el).disabled).toBe(true);
        expect(addBtn(el).textContent).toBe('Add to note');
    });
    it('toggles on a row click and counts the choices', () => {
        const { el } = open();
        const rows = el.querySelectorAll<HTMLElement>('.ai-organiser-resource-results-item');
        rows[0].click(); rows[2].click();
        expect(boxes(el).map(b => b.checked)).toEqual([true, false, true]);
        expect(addBtn(el).textContent).toBe('Add 2 to note');
        expect(addBtn(el).disabled).toBe(false);
        rows[0].click();
        expect(addBtn(el).textContent).toBe('Add 1 to note');
    });
    it('does not toggle when the title link is clicked', () => {
        const { el } = open();
        el.querySelector<HTMLElement>('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(boxes(el).every(b => !b.checked)).toBe(true);
    });
});

describe('thumbnail and copy', () => {
    it('makes the thumbnail non-draggable', () => {
        const { el } = open();
        const img = el.querySelector<HTMLImageElement>('.ai-organiser-resource-results-thumb img')!;
        expect(img.getAttribute('draggable')).toBe('false');
        const ev = new Event('dragstart', { cancelable: true });
        img.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
    });
    it('tells the user when the copy fails', async () => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => { throw new Error('denied'); }) }, configurable: true });
        const { modal } = open();
        await modal.copyLink(RESULTS[1]);
        expect(notices.some(n => String(n).startsWith('Could not copy'))).toBe(true);
    });
    it('copies [title](url) as text', async () => {
        const writeText = vi.fn(async () => undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        const { modal } = open();
        await modal.copyLink(RESULTS[1]);
        expect(writeText).toHaveBeenCalledWith('[Tide tables 2026](https://example.org/tides)');
    });
});

describe('adding to the note', () => {
    it('creates a Resources section with links and closes', async () => {
        const { el, modal } = open();
        const rows = el.querySelectorAll<HTMLElement>('.ai-organiser-resource-results-item');
        rows[0].click(); rows[1].click();
        await modal.addSelectedToNote(); await flush();
        expect(noteText).toContain('## Resources');
        expect(noteText).toContain('- Intro to tides: https://www.youtube.com/watch?v=abc123');
        expect(noteText).toContain('- [Tide tables 2026](https://example.org/tides)');
        expect((modal as unknown as { closed: boolean }).closed).toBe(true);
        expect(notices).toContain('Added 2 to Resources.');
    });
    it('reports a failed read and keeps the window open', async () => {
        const { el, modal } = open();
        (modal as unknown as { plugin: { app: { vault: { read: () => Promise<string> } } } }).plugin.app.vault.read = async () => { throw new Error('gone'); };
        el.querySelector<HTMLElement>('.ai-organiser-resource-results-item')!.click();
        await modal.addSelectedToNote(); await flush();
        expect(notices).toEqual([getTranslations('en').messages.couldNotWriteNote]);
        expect(modify).not.toHaveBeenCalled();
        expect(noteText).toBe(ORIGINAL);
        expect((modal as unknown as { closed: boolean }).closed).toBe(false);
        expect(addBtn(el).disabled).toBe(false);
    });
    it('refuses a note in a protected folder', async () => {
        protectedFolders = ['0 Inbox/TestRun'];
        const { el, modal } = open();
        el.querySelector<HTMLElement>('.ai-organiser-resource-results-item')!.click();
        await modal.addSelectedToNote(); await flush();
        expect(noteText).toBe(ORIGINAL);
        expect(modify).not.toHaveBeenCalled();
        expect((modal as unknown as { closed: boolean }).closed).toBe(false);
    });
    it('says so when every chosen link is already there', async () => {
        noteText = '# Tides\n\n## Resources\n\n- [Harbour guide](https://example.org/harbour)\n';
        const before = noteText;
        const { el, modal } = open();
        el.querySelectorAll<HTMLElement>('.ai-organiser-resource-results-item')[2].click();
        await modal.addSelectedToNote(); await flush();
        expect(noteText).toBe(before);
        expect(modify).not.toHaveBeenCalled();
        expect(notices).toContain('Those links are already in your Resources section.');
    });
});

describe('addResourcesToContent', () => {
    const link = (title: string, url: string, source: 'web' | 'youtube' = 'web') => ({ title, url, source });
    it('appends to an existing section and keeps the text after it', () => {
        const before = '# N\n\n## Resources\n\n- [A](https://a.example/x)\n\n## Notes\n\nText\n';
        const r = addResourcesToContent(before, [link('B', 'https://b.example/y')]);
        expect(r.ok && r.value.content).toBe('# N\n\n## Resources\n\n- [A](https://a.example/x)\n- [B](https://b.example/y)\n\n## Notes\n\nText\n');
    });
    it('adds above the closing rule when the section ends in one', () => {
        const before = '# N\n\n---\n\n## Resources\n\n- [A](https://a.example/x)\n\n---\n\n## References\n';
        const r = addResourcesToContent(before, [link('B', 'https://b.example/y')]);
        expect(r.ok && r.value.content).toBe('# N\n\n---\n\n## Resources\n\n- [A](https://a.example/x)\n- [B](https://b.example/y)\n\n---\n\n## References\n');
    });
    it('skips duplicates, ignoring the case of the host', () => {
        const before = '## Resources\n\n- [A](https://a.example/x)\n';
        expect(newResourceLinks(before, [link('A', 'https://A.example/x'), link('B', 'https://b.example/y'), link('B2', 'https://b.example/y')]).map(l => l.title)).toEqual(['B']);
    });
    it('leaves the note unchanged when nothing is new', () => {
        const before = '## Resources\n\n- [A](https://a.example/x)\n';
        const r = addResourcesToContent(before, [link('A', 'https://a.example/x')]);
        expect(r.ok && r.value.content).toBe(before);
    });
    it('formats markdown safely and matches the same address again', () => {
        const md = formatResourceMarkdown(link('A [b]', 'https://x.example/a(1)'));
        expect(md).toBe('[A b](https://x.example/a%281%29)');
        expect(newResourceLinks(`## Resources\n\n- ${md}\n`, [link('A', 'https://x.example/a(1)')])).toEqual([]);
    });
    it('does not treat a longer address, a title or a case change as the same resource', () => {
        const before = '## Resources\n\n- [tides-extra page](https://example.org/tides-extra) mentions https://example.org/other\n';
        expect(newResourceLinks(before, [link('T', 'https://example.org/tides'), link('O', 'https://example.org/Other')]).map(l => l.title)).toEqual(['T', 'O']);
    });
    it('ignores a Resources heading inside a code fence', () => {
        const before = '# N\n\n```md\n## Resources\n```\n\nEnd\n';
        const r = addResourcesToContent(before, [link('B', 'https://b.example/y')]);
        const out = r.ok ? r.value.content : '';
        expect(out.indexOf('- [B]')).toBeGreaterThan(out.indexOf('```\n\nEnd'));
    });
    it('treats a longer outer fence as still open after a shorter inner one', () => {
        const before = '# N\n\n````md\n```\n## Resources\n# Example\n```\n````\n\nEnd\n';
        const r = addResourcesToContent(before, [link('B', 'https://b.example/y')]);
        const out = r.ok ? r.value.content : '';
        expect(out.indexOf('- [B]')).toBeGreaterThan(out.indexOf('````\n\nEnd'));
    });
    it('keeps fragments, slashes and trailing punctuation distinct', () => {
        const before = '## Resources\n\n- [G](https://example.org/guide#installation)\n- [R](https://example.org/release!)\n- [S](https://example.org/s/)\n';
        expect(newResourceLinks(before, [link('1', 'https://example.org/guide#configuration'), link('2', 'https://example.org/release'), link('3', 'https://example.org/s'), link('4', 'https://example.org/guide#installation')]).map(l => l.title)).toEqual(['1', '2', '3']);
    });
    it('writes titles without entities or tags', () => {
        const r = addResourcesToContent('# N\n', [link('What are tides? - NOAA&#x27;s <b>Ocean</b> &amp; Co', 'https://b.example/y')]);
        expect(r.ok && r.value.content).toContain("- [What are tides? - NOAA's Ocean & Co](https://b.example/y)");
    });
    it('keeps a section open across a fenced heading', () => {
        const before = '## Resources\n\n```\n## Not a heading\n```\n- [A](https://a.example/x)\n\n## Next\n';
        expect(newResourceLinks(before, [link('A', 'https://a.example/x')])).toEqual([]);
    });
});

describe('decodeHtmlEntities', () => {
    it('decodes named, decimal and hex entities and leaves unknown ones', async () => {
        const { decodeHtmlEntities } = await import('../src/utils/smallHelpers');
        expect(decodeHtmlEntities('A &amp; B &#39;c&#39; &#x27;d&#x27; &bogus; &lt;')).toBe("A & B 'c' 'd' &bogus; <");
    });
});
