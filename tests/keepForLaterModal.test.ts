// @vitest-environment happy-dom
/** "Keep for later": one window, one text, one note. What is written, where, and that a text is never lost. Invented notes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ notices: [] as string[], pickFile: null as null | ((f: { path: string; extension: string }) => void), pickers: [] as { onChooseItem(f: unknown): void; getItems(): unknown[] }[] }));
vi.mock('obsidian', async () => {
    const real = await import('./mocks/obsidian');
    const { domObsidian, DomSetting } = await import('./helpers/domObsidian');
    return { ...domObsidian(real), Setting: DomSetting, Notice: class { constructor(t: string) { seen.notices.push(t); } }, FuzzySuggestModal: class { constructor(public app: unknown) { seen.pickers.push(this as never); } setPlaceholder() { return this; } open() { /* the test chooses */ } } };
});
vi.mock('../src/ui/utils/filePickers', () => ({ openVaultFilePicker: (_a: unknown, o: { onChoose: never }) => { seen.pickFile = o.onChoose; } }));

import { Platform } from 'obsidian';
import { keepForLater, registerIntegrationCommands } from '../src/commands/integrationCommands';
import { REPLACED_IDS } from '../src/core/actionRegistry';
import { favouriteIds } from '../src/core/favourites';
import { en } from '../src/i18n/en';
import { entriesOf, nextStepOf } from '../src/utils/keptSection';
import { cacheHoldsKept, keepTargets } from '../src/ui/modals/KeepTargetPicker';
import { createTFile } from './mocks/obsidian';
import { openWindows } from './helpers/domObsidian';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { oneTab } from './helpers/oneTab';

installObsidianDomShims();
const opened = openWindows as unknown as { close(): void }[];
const t = en.modals.keepForLater;
const leave = en.meetingPipeline;
const NOTE = '---\ntags: [boats]\n---\n# Boats\n\nI think wood is best.\n';
const settle = () => new Promise((r) => setTimeout(r, 5));
const field = () => document.querySelector('textarea')!;
const tick = () => document.querySelector<HTMLInputElement>('input[type=checkbox]')!;
const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label)!;
const text = () => document.body.textContent ?? '';
const problem = () => document.querySelector('[role=alert]')!.textContent;
const type = (s: string) => { field().value = s; field().dispatchEvent(new Event('input', { bubbles: true })); };
const setStep = async (on = true) => { tick().checked = on; tick().dispatchEvent(new Event('change')); await settle(); };
const keep = async () => { button(t.keep).click(); await settle(); };

function desk(note = NOTE, other = '# Sails\n\nThree of them.\n') {
    const d = oneTab(note, other, async () => ({ success: true }));
    const open = (view?: never) => keepForLater(d.plugin, view ?? d.view);
    return { ...d, open, note: () => d.disk.get('asked.md')!, otherNote: () => d.disk.get('other.md')! };
}

beforeEach(() => { document.body.replaceChildren(); seen.notices.length = 0; seen.pickers.length = 0; seen.pickFile = null; });
afterEach(() => { vi.restoreAllMocks(); });

describe('keep for later', () => {
    it('says where it goes, and keeps the typed text under one heading at the end; the note above keeps its bytes', async () => {
        const d = desk();
        d.open();
        expect(document.activeElement).toBe(field());
        expect(text()).toContain('Goes to: asked, under Kept for later');
        type('Somebody says steel lasts longer.');
        await keep();
        expect(d.note().startsWith(NOTE)).toBe(true);
        expect(d.note().match(/^## /gm)).toEqual(['## ']);
        expect(entriesOf(d.note())).toMatchObject([{ text: 'Somebody says steel lasts longer.' }]);
        expect(document.querySelector('textarea')).toBeNull();
        expect(seen.notices).toEqual(['Kept for later in asked']);
    });
    it('the marked text is filled in, and stays in the note', async () => {
        const d = desk();
        d.select('wood is best');
        d.open();
        expect(field().value).toBe('wood is best');
        await keep();
        expect(d.note().startsWith(NOTE)).toBe(true);
        expect(entriesOf(d.note())[0].text).toBe('wood is best');
    });
    it.each([
        ['https://boats.example/steel-hulls', { title: 'Steel Hulls — boats.example', link: 'https://boats.example/steel-hulls', text: '' }],
        ['[Hulls (part 1)](https://boats.example/a_(b))', { title: 'Hulls (part 1)', link: 'https://boats.example/a_(b)', text: '' }],
        ['[[Boats/plan.pdf]]', { title: 'Boats/plan.pdf', link: 'Boats/plan.pdf', text: '' }],
        ['See https://boats.example and think', { link: null, text: 'See https://boats.example and think' }],
    ])('%s', async (typed, entry) => {
        const d = desk();
        d.open();
        type(typed);
        await keep();
        expect(entriesOf(d.note())).toMatchObject([entry]);
    });
    it('a chosen file is a link in the field', async () => {
        const d = desk();
        d.open();
        type('Look: ');
        field().setSelectionRange(6, 6);
        button(t.chooseFile).click();
        seen.pickFile!({ path: 'Boats/plan.pdf', extension: 'pdf' });
        expect(field().value).toBe('Look: [[Boats/plan.pdf]]');
    });
    it('goes on using the heading an older version made', async () => {
        const d = desk(`${NOTE}\n---\n\n## Pending Integration\n\n### Source: Old (2026-01-01)\n\nOld words.\n`);
        d.open();
        type('New words.');
        await keep();
        expect(d.note()).not.toContain('Kept for later');
        expect(entriesOf(d.note()).map((e) => e.text)).toEqual(['New words.', 'Old words.']);
    });
    it('nothing typed: says so and writes nothing', async () => {
        const d = desk();
        d.open();
        type('  \n ');
        await keep();
        expect(problem()).toBe(t.empty);
        expect(d.note()).toBe(NOTE);
    });
    it('Ctrl+Enter keeps, and two clicks keep once', async () => {
        const d = desk();
        d.open();
        type('Once.');
        field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
        button(t.keep)?.click();
        await settle();
        expect(entriesOf(d.note())).toHaveLength(1);
    });
    it('the tab shows another note by then: it still goes to the note the window named', async () => {
        const d = desk();
        d.open();
        type('For boats.');
        d.turn();
        await keep();
        expect(entriesOf(d.note())).toHaveLength(1);
        expect(d.otherNote()).toBe('# Sails\n\nThree of them.\n');
    });
    it.each([false, true])('a protected note stays as it is, and the window stays with the text (next step: %s)', async (asStep) => {
        const d = desk();
        d.plugin.settings.protectedFolders = ['/'];
        d.files.asked.path = 'Safe/asked.md';
        d.plugin.settings.protectedFolders = ['Safe'];
        d.disk.set('Safe/asked.md', NOTE);
        d.open();
        if (asStep) await setStep();
        type('Not here.');
        await keep();
        expect(field().value).toBe('Not here.');
        expect(problem()).toBe(t.notSaved);
        expect(d.disk.get('Safe/asked.md')).toBe(NOTE);
        expect(button(t.keep).disabled).toBe(false);
    });
});

/** What the X, Escape and a click beside a window do in Obsidian. */
const strayClick = async () => { opened.at(-1)!.close(); await settle(); };
describe('a stray click', () => {
    it('with something typed it asks first; Stay keeps the text, Leave closes without writing', async () => {
        const d = desk();
        d.open();
        type('Half a thought');
        await strayClick();
        await strayClick(); // on the question itself: that is Stay
        expect(text()).not.toContain(t.leaveText);
        expect(field().value).toBe('Half a thought');
        await strayClick();
        expect(text()).toContain(t.leaveText);
        button(leave.choiceLeaveNo).click(); await settle();
        expect(field().value).toBe('Half a thought');
        await strayClick();
        button(leave.choiceLeaveYes).click(); await settle();
        expect(document.querySelector('textarea')).toBeNull();
        expect(d.note()).toBe(NOTE);
    });
    it('with nothing typed, or only the marked words, it closes', async () => {
        const d = desk();
        d.open();
        await strayClick();
        expect(document.querySelector('textarea')).toBeNull();
        d.select('wood is best');
        d.open();
        await strayClick();
        expect(document.querySelector('textarea')).toBeNull();
    });
    it('Cancel closes at once', () => {
        desk().open();
        type('Never mind');
        button(en.modals.cancel).click();
        expect(document.querySelector('textarea')).toBeNull();
        expect(text()).not.toContain(t.leaveText);
    });
});

describe('the buttons', () => {
    afterEach(() => { Object.assign(Platform, { isPhone: false }); });
    it.each([[false, [en.modals.cancel, t.keep]], [true, [t.keep, en.modals.cancel]]])('phone %s', (isPhone, order) => {
        Object.assign(Platform, { isPhone });
        desk().open();
        expect(Array.from(button(t.keep).parentElement!.querySelectorAll('button')).map((b) => b.textContent)).toEqual(order);
    });
});

describe('another note', () => {
    it('is chosen in the window; the text goes there, also when that note was changed meanwhile, and the open one is untouched', async () => {
        const d = desk();
        d.open();
        type('For sails.');
        button(t.anotherNote).click();
        seen.pickers[0].onChooseItem(d.files.other);
        await settle();
        expect(text()).toContain('Goes to: other, under Kept for later');
        d.disk.set('other.md', '# Sails\r\n\r\nFour of them.\r\n');
        await keep();
        expect(d.note()).toBe(NOTE);
        expect(d.otherNote().startsWith('# Sails\r\n\r\nFour of them.\r\n')).toBe(true);
        expect(d.otherNote()).not.toMatch(/[^\r]\n/);
        expect(entriesOf(d.otherNote())[0].text).toBe('For sails.');
        expect(seen.notices).toEqual(['Kept for later in other']);
    });
    it('without an open note one has to be chosen first', async () => {
        const d = desk();
        d.plugin.app.workspace.getActiveFile = () => null;
        keepForLater(d.plugin, null);
        type('Where?');
        await keep();
        expect(problem()).toBe(t.chooseFirst);
        seen.pickers.length = 0;
        button(t.anotherNote).click();
        seen.pickers[0].onChooseItem(d.files.other);
        await keep();
        expect(entriesOf(d.otherNote())).toHaveLength(1);
    });
    it('notes that hold kept things come first, then the last changed; protected, left-out and people files are not offered', () => {
        const at = (path: string, mtime: number) => Object.assign(createTFile(path), { stat: { mtime } });
        const pos = (offset: number) => ({ position: { start: { offset }, end: { offset } } });
        const heading = (words: string, offset: number, level = 2) => ({ heading: words, level, ...pos(offset) });
        const caches: Record<string, object> = {
            'old.md': { headings: [heading('Pending integration', 10), heading('Source: x', 40, 3)], sections: [{ type: 'heading', ...pos(10) }, { type: 'heading', ...pos(40) }] },
            // What the old switch left behind: a heading with nothing under it
            'empty.md': { headings: [heading('Pending Integration', 10)], sections: [{ type: 'heading', ...pos(10) }] },
        };
        const files = [at('new.md', 9), at('empty.md', 5), at('old.md', 1), at('Safe/a.md', 8), at('Private/b.md', 8), at('Tax/c.md', 8)];
        const plugin = { app: { vault: { getMarkdownFiles: () => files }, metadataCache: { getFileCache: (f: { path: string }) => caches[f.path] ?? null } }, settings: { protectedFolders: ['Safe'], excludedFolders: ['Private'], sweepExcludedFolders: ['Tax'] } };
        expect(keepTargets(plugin as never).map((f) => f.path)).toEqual(['old.md', 'new.md', 'empty.md']);
        expect(cacheHoldsKept({ headings: [heading('Kept for later', 0), heading('Next', 20)], sections: [{ type: 'heading', ...pos(0) }, { type: 'heading', ...pos(20) }] } as never)).toBe(false);
    });
});

it('while it is written nothing more can be typed or chosen, and a note that cannot be read is said to be so', async () => {
    const d = desk();
    let go = () => { /* set below */ };
    d.plugin.app.vault.process.mockImplementation(() => new Promise((_r, no) => { go = () => no(new Error('disk')); }));
    d.open();
    button(t.anotherNote).click();
    seen.pickers[0].onChooseItem(d.files.other);
    expect(document.activeElement).toBe(field()); // back in the text after the choice
    type('Slow.');
    button(t.keep).click();
    await settle();
    const content = document.querySelector('textarea')!.parentElement!;
    expect(content.hasAttribute('inert')).toBe(true);
    button(en.modals.cancel).click(); // the window waits for the answer
    expect(document.querySelector('textarea')).not.toBeNull();
    go();
    await settle();
    expect(content.hasAttribute('inert')).toBe(false);
    expect(field().value).toBe('Slow.');
    d.plugin.app.vault.read = async () => { throw new Error('gone'); };
    await setStep();
    expect(problem()).toBe(en.messages.noteUnreadable);
});

describe('this is my next step', () => {
    it('writes one line under the title, and nothing else', async () => {
        const d = desk();
        d.open();
        type('Call the yard');
        await setStep();
        expect(text()).toContain('Goes to: asked, at the top');
        await keep();
        expect(d.note()).toBe(NOTE.replace('# Boats\n\n', '# Boats\n\nNext: Call the yard\n\n'));
        expect(seen.notices).toEqual(['Your next step is at the top of asked']);
    });
    it('shows the old one before it is replaced', async () => {
        const d = desk(NOTE.replace('# Boats\n\n', '# Boats\n\nNext: Buy paint\n\n'));
        d.open();
        expect(text()).not.toContain('Buy paint');
        await setStep();
        expect(text()).toContain('Buy paint');
        type('Call the yard');
        await keep();
        expect(nextStepOf(d.note())).toBe('Call the yard');
        expect(d.note()).not.toContain('Buy paint');
    });
    it('another one stands there by then: it is shown first, and the second click replaces it', async () => {
        const d = desk();
        d.open();
        button(t.anotherNote).click();
        seen.pickers[0].onChooseItem(d.files.other);
        type('Call the yard');
        await setStep();
        const changed = '# Sails\n\nNext: Written on the phone\n\nThree of them.\n';
        d.disk.set('other.md', changed);
        await keep();
        expect(d.otherNote()).toBe(changed);
        expect(problem()).toBe(t.stepChanged);
        expect(text()).toContain('Written on the phone');
        expect(field().value).toBe('Call the yard');
        await keep();
        expect(d.otherNote()).toBe(changed.replace('Written on the phone', 'Call the yard'));
    });
    it('more than one line is refused, not shortened', async () => {
        const d = desk();
        d.open();
        type('Call\nthe yard');
        await setStep();
        await keep();
        expect(problem()).toBe(t.oneLine);
        expect(d.note()).toBe(NOTE);
    });
});

describe('the former commands', () => {
    it.each(Object.entries(REPLACED_IDS))('%s is there for a hotkey, opens the window of %s, and is not offered beside it', async (id, now) => {
        const d = desk(`${NOTE}\n---\n\n## Kept for later\n\nA thing.\n`);
        Object.assign(d.plugin.configService, { getPersonas: async () => [], getDefaultPersona: async () => ({ id: 'p', name: 'P' }) });
        registerIntegrationCommands(d.plugin);
        const c = d.commands.get(id);
        expect(c.checkCallback(true)).toBe(false);
        expect(document.body.children).toHaveLength(0);
        c.checkCallback(false);
        await settle();
        expect(document.querySelector('[data-title]')!.getAttribute('data-title')).toBe(now === 'integrate-pending-content' ? en.modals.workIn.title : t.title);
    });
    it('a favourite of one is a favourite of the one that took its place, once', () => {
        expect(favouriteIds({ pickerPinnedCommandIds: ['quick-add-url-pending', 'smart-tag', 'quick-add-text-pending', 'resolve-pending-embeds'] })).toEqual(['add-to-pending-integration', 'smart-tag', 'integrate-pending-content']);
    });
});
