import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/noteEdit/applyNoteEdit', () => ({
    applyNoteEdit: vi.fn(async (plugin: { __vault: Map<string, string> }, target: { filePath: string; recompute: (c: string) => { ok: boolean; value?: { content: string }; error?: string } }) => {
        const res = target.recompute(plugin.__vault.get(target.filePath) ?? '');
        if (!res.ok) return { ok: false, error: res.error };
        plugin.__vault.set(target.filePath, res.value!.content);
        return { ok: true, value: undefined };
    }),
}));
vi.mock('../src/services/aiJobFacts', () => ({ readAiFacts: async () => ({ ok: false, error: 'ai-facts-unreadable' }) }));

import { GUIDE_MARKERS, writeGuideNote } from '../src/services/guide/guideNote';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { TFile } from './mocks/obsidian';

const PATH = 'AI-Organiser/What AI Organiser can do.md';

function makePlugin(notes: Record<string, string> = {}, over: Record<string, unknown> = {}) {
    const vault = new Map<string, string>(Object.entries(notes));
    const folders: string[] = [];
    const plugin = {
        __vault: vault,
        t: en,
        settings: { ...structuredClone(DEFAULT_SETTINGS), pluginFolder: 'AI-Organiser', outputRootFolder: '', ...over },
        app: {
            vault: {
                getAllLoadedFiles: () => [],
                getAbstractFileByPath: (p: string) => { if (!vault.has(p)) return null; const f = new TFile(); f.path = p; return f; },
                read: async (f: { path: string }) => vault.get(f.path) ?? '',
                create: async (p: string, c: string) => { vault.set(p, c); },
                createFolder: async (p: string) => { folders.push(p); },
            },
        },
    };
    return { plugin: plugin as never, vault, folders };
}

const write = (plugin: never) => writeGuideNote(plugin, 'What AI Organiser can do');

describe('the guide note', () => {
    it('is created with one small diagram and a line per thing', async () => {
        const { plugin, vault, folders } = makePlugin();
        expect(await write(plugin)).toEqual({ ok: true, value: { path: PATH, write: 'created' } });
        const text = vault.get(PATH)!;
        expect(folders).toEqual(['AI-Organiser']);
        expect(text.match(/```mermaid/g)).toHaveLength(1);
        expect(text.match(/^ {4}s\d\["[^"]+"\]$/gm)).toEqual(['    s0["Capture"]', '    s1["Make notes"]', '    s2["Decide"]', '    s3["File"]', '    s4["Find again"]']);
        expect(text).toContain('## Find again');
        expect(text).toContain(`- **${en.features.summarize.label}**: `);
        expect(text.startsWith(GUIDE_MARKERS.start)).toBe(true);
    });

    it('writes nothing when nothing changed', async () => {
        const { plugin } = makePlugin();
        await write(plugin);
        expect(await write(plugin)).toEqual({ ok: true, value: { path: PATH, write: 'unchanged' } });
    });

    it('keeps what the person wrote above and below', async () => {
        const { plugin, vault } = makePlugin({ [PATH]: `Mine above\n\n${GUIDE_MARKERS.start}\nold\n${GUIDE_MARKERS.end}\n\nMine below\n` });
        expect(await write(plugin)).toMatchObject({ ok: true, value: { write: 'updated' } });
        const text = vault.get(PATH)!;
        expect(text.startsWith('Mine above\n\n<!-- aio:guide -->\n')).toBe(true);
        expect(text.endsWith('<!-- /aio:guide -->\n\nMine below\n')).toBe(true);
        expect(text).not.toContain('\nold\n');
    });

    it('adds the block to a note of that name that has none', async () => {
        const { plugin, vault } = makePlugin({ [PATH]: 'Only mine\n' });
        await write(plugin);
        expect(vault.get(PATH)!.startsWith(`Only mine\n\n${GUIDE_MARKERS.start}`)).toBe(true);
    });

    it('leaves a damaged note alone', async () => {
        const damaged = `${GUIDE_MARKERS.start}\nhalf\n`;
        const { plugin, vault } = makePlugin({ [PATH]: damaged });
        expect(await write(plugin)).toEqual({ ok: false, error: 'guide-block-conflict' });
        expect(vault.get(PATH)).toBe(damaged);
    });

    it('writes nothing into a protected folder', async () => {
        const { plugin, vault } = makePlugin({}, { protectedFolders: ['AI-Organiser'] });
        expect(await write(plugin)).toEqual({ ok: false, error: 'protected-path' });
        expect(vault.size).toBe(0);
    });

    it('writes nothing when the folder is protected while it is made', async () => {
        const { plugin, vault } = makePlugin();
        const p = plugin as unknown as { settings: { protectedFolders: string[] }; app: { vault: { createFolder: () => Promise<void> } } };
        p.app.vault.createFolder = async () => { p.settings.protectedFolders = ['AI-Organiser']; };
        expect(await write(plugin)).toEqual({ ok: false, error: 'protected-path' });
        expect(vault.size).toBe(0);
    });

    it('keeps an edit made between the reading and the writing', async () => {
        const { plugin, vault } = makePlugin({ [PATH]: 'Mine\n' });
        const p = plugin as unknown as { app: { vault: { read: (f: { path: string }) => Promise<string> } } };
        const read = p.app.vault.read;
        p.app.vault.read = async (f) => { const before = await read(f); vault.set(PATH, `${before}typed meanwhile\n`); return before; };
        expect(await write(plugin)).toMatchObject({ ok: true, value: { write: 'updated' } });
        expect(vault.get(PATH)!.startsWith('Mine\ntyped meanwhile\n')).toBe(true);
    });

    it('goes on with a note that appeared while it was being made', async () => {
        const { plugin, vault } = makePlugin();
        const p = plugin as unknown as { app: { vault: { create: () => Promise<void> } } };
        p.app.vault.create = async () => { vault.set(PATH, 'Theirs\n'); throw new Error('File already exists.'); };
        expect(await write(plugin)).toMatchObject({ ok: true, value: { write: 'updated' } });
        expect(vault.get(PATH)!.startsWith('Theirs\n')).toBe(true);
    });

    it('holds no key, address or folder setting', async () => {
        const secret = 'zz-secret-value-zz';
        const { plugin, vault } = makePlugin({}, { newsletterScriptUrl: `https://${secret}`, cloudApiKey: secret, sweepInboxFolders: [secret], claudeImportSourceFolder: secret });
        await write(plugin);
        expect(vault.get(PATH)).not.toContain(secret);
    });
});
