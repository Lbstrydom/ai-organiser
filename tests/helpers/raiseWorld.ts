import { createTFile, createTFolder } from '../mocks/obsidian';
import { getTranslations } from '../../src/i18n';

export class World {
    disk = new Map<string, string>();
    files = new Map<string, unknown>();
    created: string[] = [];
    failProcess = false;
    gate: Promise<void> | null = null;
    add(path: string, text: string) { const f = createTFile(path); f.parent = this.files.get(path.slice(0, path.lastIndexOf('/'))) as never; this.files.set(path, f); this.disk.set(path, text); return f; }
    plugin(over: Record<string, unknown> = {}) {
        const w = this;
        return {
            t: getTranslations('en'),
            settings: { protectedFolders: [], paraRoots: [], sweepInboxFolders: ['0 Inbox'], outputRoot: 'AI-Organiser', pluginFolder: 'AI-Organiser', sweepApprovals: [], peopleNotesFolder: '5 People', weeklyRhythm: true, featureFlags: { 'inbox-sweep': true }, ...over },
            saveSettings: async () => undefined,
            app: {
                vault: {
                    getAbstractFileByPath: (p: string) => w.files.get(p) ?? null,
                    getMarkdownFiles: () => [...w.files.values()].filter((f) => f instanceof Object && 'basename' in (f as object)),
                    read: async (f: { path: string }) => w.disk.get(f.path) ?? '',
                    cachedRead: async (f: { path: string }) => w.disk.get(f.path) ?? '',
                    process: async (f: { path: string }, fn: (d: string) => string) => {
                        if (w.gate) await w.gate;
                        if (w.failProcess) throw new Error('disk full');
                        const next = fn(w.disk.get(f.path) ?? ''); w.disk.set(f.path, next); return next;
                    },
                    create: async (path: string, content: string) => { w.created.push(path); w.add(path, content); },
                    getName: () => 'V',
                },
                workspace: { getLeavesOfType: () => [] },
                fileManager: { generateMarkdownLink: (f: { path: string }) => `[[${f.path.replace(/\.md$/, '')}]]` },
                metadataCache: { getFileCache: () => null },
            },
        };
    }
}

