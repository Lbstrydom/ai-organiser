/** A vault with one meeting, one project and Google Tasks set up, around the real actions service. Invented names. */
import { parse as parseYaml } from 'yaml';
import { DEFAULT_SETTINGS } from '../../src/core/settings';
import { MeetingActionsService } from '../../src/services/meetingPipeline/meetingActionsService';
import { createTFolder } from '../mocks/obsidian';
import { World } from './raiseWorld';

export const MEETING_ID = '11111111-2222-4333-8444-555555555555';
export const PROJECT_ID = '22222222-3333-4444-8555-666666666666';
export const DEVICE = 'aaaa0000-0000';
export const MEETING_PATH = '0 Inbox/Pilot review.md';
export const PROJECT_PATH = '1 Projects/Pilot programme/Pilot programme.md';

export const meetingText = (): string => [
    '---', `aio-meeting-id: ${MEETING_ID}`, 'aio-note-type: meeting', '---', '# Pilot review', '', '## Actions', '', '### Louis',
    '- [ ] Run an analysis across the three pilots ^aio-aaaaaa',
    '- [ ] Book the room [due:: 2027-02-01] ^aio-bbbbbb',
    '', '### Anna', '- [ ] Send the deck ^aio-cccccc', '',
].join('\n');

export const projectText = (): string => ['---', `aio-id: ${PROJECT_ID}`, 'aio-role: project', 'status: active', '---', '# Pilot programme', '', 'Notes.', ''].join('\n');

const frontmatterOf = (text: string): Record<string, unknown> | undefined => {
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    return m ? (parseYaml(m[1]) as Record<string, unknown>) : undefined;
};

export class ChoiceWorld extends World {
    data: Record<string, unknown> = {};
    settings!: typeof DEFAULT_SETTINGS;
    /** What this device keeps for itself */
    readonly local = new Map<string, unknown>([['ai-organiser-device', DEVICE]]);

    folder(path: string): void {
        let at = '';
        for (const part of path.split('/')) {
            at = at === '' ? part : `${at}/${part}`;
            if (!this.files.has(at)) { const f = createTFolder(at); this.files.set(at, f); this.adopt(at, f); }
        }
    }

    private adopt(path: string, child: unknown): void {
        const parent = this.files.get(path.slice(0, path.lastIndexOf('/'))) as { children: unknown[] } | undefined;
        if (parent && path.includes('/')) parent.children.push(child);
    }

    add(path: string, text: string) {
        const f = super.add(path, text);
        this.adopt(path, f);
        return f;
    }

    build(over: Record<string, unknown> = {}) {
        this.folder('0 Inbox');
        this.folder('1 Projects/Pilot programme');
        this.add(MEETING_PATH, meetingText());
        this.add(PROJECT_PATH, projectText());
        this.settings = {
            ...structuredClone(DEFAULT_SETTINGS),
            featureFlags: { 'google-tasks-export': true, 'inbox-sweep': true },
            sweepInboxFolders: ['0 Inbox'], sweepNothingToExclude: true,
            meetingMyNames: ['Louis'], meetingActionsDeviceId: DEVICE,
            tasksListId: 'LA', tasksLists: [{ id: 'LA', title: 'Inbox', needsDate: false }, { id: 'LB', title: 'Some day', needsDate: false }],
            tasksRoutingRules: [{ kind: 'someday_maybe', destination: { type: 'list', listId: 'LB' } }],
            paraRoots: [{ kind: 'projects', path: '1 Projects' }],
            ...over,
        } as typeof DEFAULT_SETTINGS;
        const base = this.plugin({}) as { app: Record<string, Record<string, unknown>>; t: unknown };
        const w = this;
        base.app.fileManager.generateMarkdownLink = (f: { path: string }, _from: string, subpath = '', alias = '') => `[[${f.path.replace(/\.md$/, '')}${subpath}${alias ? `|${alias}` : ''}]]`;
        base.app.vault.adapter = { exists: async () => false, read: async () => '', append: async () => undefined, write: async () => undefined, mkdir: async () => undefined };
        base.app.vault.createFolder = async (p: string) => { w.folder(p); };
        base.app.vault.on = () => ({});
        base.app.vault.modify = async (f: { path: string }, text: string) => { w.disk.set(f.path, text); };
        base.app.metadataCache = {
            getFileCache: (f: { path: string }) => ({ frontmatter: frontmatterOf(w.disk.get(f.path) ?? '') }),
            getFirstLinkpathDest: (target: string) => {
                const wanted = `${target.replace(/\.md$/, '')}.md`;
                const paths = [...w.files.keys()].filter((p) => p === wanted || p.endsWith(`/${wanted}`));
                return paths.length === 1 ? { path: paths[0] } : null;
            },
            on: () => ({}),
        } as never;
        (base.app as Record<string, unknown>).loadLocalStorage = (k: string) => w.local.get(k) ?? null;
        (base.app as Record<string, unknown>).saveLocalStorage = (k: string, v: unknown) => { w.local.set(k, v); };
        const plugin = {
            ...base, settings: this.settings, manifest: { dir: 'plugin' },
            loadData: async () => structuredClone(w.data),
            saveData: async (d: Record<string, unknown>) => { w.data = structuredClone(d); },
            saveSettings: async () => undefined,
            registerEvent: () => undefined, register: () => undefined,
            secretStorageService: { getSecret: async () => 'S', setSecret: async () => undefined },
        };
        const service = new MeetingActionsService(plugin as never);
        return { plugin: plugin as never, service };
    }
}
