/**
 * Digitise on a picture right-clicked in a note. Obsidian reports such a click on the image file first, so the item must come from the
 * file target, work on the clicked picture, and only be there while the note can be written to.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { digitise } = vi.hoisted(() => ({ digitise: vi.fn() }));
vi.mock('../src/services/visionService', () => ({ VisionService: class { canDigitise() { return { supported: true }; } digitiseWithImage = digitise; findNearestImage() { return null; } } }));
vi.mock('../src/services/privacyNotice', () => ({ ensurePrivacyConsent: async () => true }));
vi.mock('../src/services/progress', () => ({ get withStoppableProgress(): unknown { return (this as { withProgress?: unknown }).withProgress; }, withProgress: async (_o: unknown, run: (r: unknown) => Promise<unknown>) => { await run({ signal: new AbortController().signal, setCancellable: () => undefined, setPhase: () => undefined }); return { ok: false }; } }));

import { MarkdownView } from 'obsidian';
import { createTFile } from './mocks/obsidian';
import { en } from '../src/i18n/en';
import { registerContextMenu } from '../src/ui/contextMenu';
import { collectContributions, fileTarget, menuProviders } from '../src/ui/pluginMenu';

const ONE = createTFile('img/one.png');
const TWO = createTFile('img/two.png');
const OTHER = createTFile('img/other.png');
const NOTE = createTFile('note.md');

function setup({ mode = 'source', focused = true, on = true, cursor = 0 } = {}) {
    const lines = ['Text', '![[img/one.png]]', 'More', 'And more', '![[img/two.png]]', 'End'];
    const at = { line: cursor, ch: 0 };
    const editor = { getValue: () => lines.join('\n'), getLine: (n: number) => lines[n], getCursor: () => ({ ...at }), getSelection: () => '', posToOffset: (p: { line: number; ch: number }) => lines.slice(0, p.line).join('\n').length + (p.line ? 1 : 0) + p.ch, setCursor: vi.fn((p: { line: number; ch: number }) => Object.assign(at, p)) };
    const view = Object.assign(new (MarkdownView as any)(), { file: NOTE, editor, getMode: () => mode });
    const files = [ONE, TWO, OTHER];
    const app = {
        workspace: { getActiveViewOfType: () => (focused ? view : null) },
        metadataCache: { getFirstLinkpathDest: (l: string) => files.find((f) => f.path === l) ?? null },
        vault: { getAbstractFileByPath: (p: string) => files.find((f) => f.path === p) ?? null, getFiles: () => files },
    };
    const plugin = { app, t: en, settings: { featureFlags: { digitisation: on }, serviceType: 'cloud', cloudServiceType: 'openai' } } as any;
    registerContextMenu(plugin);
    const offered = (file: unknown, source = 'link-context-menu') => collectContributions(menuProviders(plugin), fileTarget(file as never, source)!, (e) => { throw e; });
    return { offered, at, editor };
}

beforeEach(() => digitise.mockClear());

describe('Digitise on a right-clicked picture', () => {
    it('is offered first for a picture in the open note, and digitises that one', async () => {
        const s = setup();
        const [item] = s.offered(TWO);
        expect(item).toMatchObject({ id: 'digitise-image' });
        await item.run();
        expect(digitise.mock.calls).toEqual([[TWO, expect.anything()]]);
        // The result goes to the cursor: after the picture that was clicked.
        expect(s.at).toEqual({ line: 4, ch: '![[img/two.png]]'.length });
    });
    it('goes to the end of the line too when the cursor is already on it', async () => {
        const s = setup({ cursor: 1 });
        await s.offered(ONE)[0].run();
        expect(s.at).toEqual({ line: 1, ch: '![[img/one.png]]'.length });
    });
    it('is not offered from the file list, also while the note with the picture is being edited', () => {
        expect(setup().offered(ONE, 'file-explorer-context-menu')).toEqual([]);
    });
    it.each([
        ['in Reading view', { mode: 'preview' }, ONE],
        ['while no note is open', { focused: false }, ONE],
        ['while the feature is off', { on: false }, ONE],
        ['for a picture the note does not show', {}, OTHER],
        ['for a note', {}, NOTE],
    ])('is not offered %s', (_name, options, file) => {
        expect(setup(options).offered(file)).toEqual([]);
    });
});
