import { vi } from 'vitest';
import { MarkdownView } from 'obsidian';
import { createTFile } from '../mocks/obsidian';
import { en } from '../../src/i18n/en';

/** One tab on a vault of two notes; `turn` opens another note in that tab, as Obsidian does: same view, same editor. */
export function oneTab(asked: string, other: string, answer: () => Promise<unknown>) {
    const files = { asked: createTFile('asked.md'), other: createTFile('other.md'), pdf: createTFile('a.pdf'), doc: createTFile('a.docx') };
    const disk = new Map<string, string>([['asked.md', asked], ['other.md', other]]);
    let text = asked;
    let sel: [number, number] = [0, 0];
    const editor = {
        getValue: () => text, getCursor: (w?: string) => (w === 'from' ? sel[0] : sel[1]), posToOffset: (o: number) => o, offsetToPos: (o: number) => o,
        getSelection: () => text.slice(...sel), somethingSelected: () => sel[0] !== sel[1],
        replaceRange: (s: string, a: number, b: number) => { text = text.slice(0, a) + s + text.slice(b); disk.set(view.file.path, text); },
        replaceSelection: (s: string) => editor.replaceRange(s, ...sel),
        getLine: () => '',
    };
    const view = Object.assign(new (MarkdownView as any)(), { file: files.asked, editor });
    const process = vi.fn(async (f: { path: string }, fn: (s: string) => string) => { disk.set(f.path, fn(disk.get(f.path)!)); });
    const all = Object.values(files);
    const app = {
        workspace: { getLeavesOfType: () => [{ view }], getActiveViewOfType: () => view, getActiveFile: () => view.file, get activeEditor() { return view; } },
        vault: { process, create: vi.fn(async (path: string, t: string) => { disk.set(path, t); return createTFile(path); }), read: async (f: { path: string }) => disk.get(f.path), getAbstractFileByPath: (p: string) => all.find((f) => f.path === p) ?? null },
        metadataCache: { getFirstLinkpathDest: (p: string) => all.find((f) => f.path === p) ?? null, getFileCache: () => null },
    };
    const commands = new Map<string, any>();
    const plugin = {
        app, t: en, addCommand: (c: { id: string }) => commands.set(c.id, c), withForeground: (f: () => unknown) => f(),
        llmService: { sendMultimodal: answer, summarizeText: answer },
        configService: { getSummaryPersonaPrompt: async () => 'P' },
        settings: { serviceType: 'cloud', cloudServiceType: 'claude', summaryLength: 'brief', summaryLanguage: 'en', saveTranscripts: 'none', enableStructuredMetadata: false, defaultSummaryPersona: 'p', summarizeTimeoutSeconds: 1, featureFlags: {} },
    } as any;
    return {
        plugin, editor: editor as any, view, files, disk, commands, process,
        turn: () => { view.file = files.other; text = disk.get('other.md')!; sel = [2, 7]; },
        select: (s: string, i = text.indexOf(s)) => { sel = [i, i + s.length]; },
        type: (s: string) => { text += s; disk.set(view.file.path, text); },
    };
}
