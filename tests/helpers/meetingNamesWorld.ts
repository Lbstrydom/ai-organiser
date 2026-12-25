/**
 * One or more simulated computers for the meeting names tests: each has its own vault copy, settings file and local storage, and the real
 * Plaud and processing runtimes run over them. Only the model calls are fakes, and every one is recorded. `sync` copies one file the way a
 * sync service would. All names are invented.
 */
import yaml from 'js-yaml';
import { vi } from 'vitest';
import { ok, type Result } from '../../src/core/result';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../../src/core/settings';
import type AIOrganiserPlugin from '../../src/main';
import { getTranslations } from '../../src/i18n';
import type { JournalEntry, ProcessingJournal } from '../../src/services/meetingPipeline/processingJournal';
import { renderTranscriptFile, type TranscriptLine } from '../../src/services/meetingPipeline/transcriptFile';
import { sha256Hex } from '../../src/services/attachmentDuplicateService';
import type { PlaudRuntime } from '../../src/services/plaudImport/plaudRuntime';
import { createTFile, TFolder, type Scope, type TFile } from '../mocks/obsidian';
import { idOf } from './testUtils';

export const WHO = { provider: 'p', host: 'h', deployment: 'd' };
export const CONSENT = { at: '2026-12-01T00:00:00Z', recipients: { transcription: WHO, diarization: null, llm: WHO } };
export const T0 = Date.parse('2026-12-15T10:00:00Z');
export const TWO_SPEAKERS: TranscriptLine[] = [
    { at: 0, speaker: 'Speaker 1', text: 'Good morning, shall we begin with the budget for next year?' },
    { at: 8, speaker: 'Speaker 2', text: 'Yes, I will send the new figures to everybody by Friday.' },
    { at: 90, speaker: 'Speaker 1', text: 'Thank you Anna, then I will book the room for the workshop.' },
    { at: 100, speaker: 'Speaker 2', text: 'Good, that settles the open points from last week.' },
];

/** Every model call made, in order. */
export interface Calls { prompts: string[]; suggestHints: string[][]; minutes: Array<{ participants: string; transcript: string }> }
export interface Model {
    calls: Calls;
    /** What the naming call answers */
    suggest: (hints: string[], signal?: AbortSignal) => Promise<Result<Array<{ label: string; name: string; basis: string; quote: string; atMs: number }>>>;
    /** Awaited before a summary or minutes call is recorded, with the text sent: a test can fix the order recordings are read in */
    turn: (sent: string) => Promise<void>;
    /** Runs while the summary is being made */
    duringSummary: () => Promise<void>;
    /** What the minutes list, by the owner found at a time in the transcript; null: the two usual ones */
    actions: ((owner: (clock: string) => string) => Array<{ text: string; owner: string; due_date?: string }>) | null;
}
export const model: Model = { calls: { prompts: [], suggestHints: [], minutes: [] }, suggest: async () => ok([]), turn: async () => undefined, duringSummary: async () => undefined, actions: null };
export function resetModel(): void {
    model.calls = { prompts: [], suggestHints: [], minutes: [] };
    model.suggest = async () => ok([]);
    model.turn = async () => undefined;
    model.duringSummary = async () => undefined;
    model.actions = null;
}

// What the test files put in place of the model modules (vi.mock factories import these).
export const llmFacadeMock = {
    pluginContext: () => ({}),
    summarizeText: async (_c: unknown, prompt: string) => {
        await model.turn(prompt);
        model.calls.prompts.push(prompt);
        await model.duringSummary();
        return { success: true, content: JSON.stringify({ title: 'Budget and workshop', purpose: 'Agree the budget', core_issue: 'Figures are late', key_facts: [], options: [], next_steps: ['Book the room'] }) };
    },
};
export const suggesterMock = {
    suggestSpeakerNames: (_p: unknown, _l: unknown, hints: string[], signal?: AbortSignal) => { model.calls.suggestHints.push([...hints]); return model.suggest(hints, signal); },
};
/** Two actions, each owned by the label the transcript gives the speaker, as the real minutes do. */
export const minutesMock = {
    MinutesService: class {
        async generateMinutesContent(input: { participantsRaw: string; transcript: string }): Promise<unknown> {
            await model.turn(input.transcript);
            model.calls.minutes.push({ participants: input.participantsRaw, transcript: input.transcript });
            const owner = (clock: string): string => new RegExp(`^\\[${clock}\\] (.+?): `, 'm').exec(input.transcript)?.[1] ?? '';
            return {
                json: { actions: model.actions ? model.actions(owner).map((a) => ({ due_date: '', ...a, source_timecodes: [] })) : [{ text: 'Send the new figures', owner: owner('00:08'), due_date: '2026-12-18', source_timecodes: ['00:08'] }, { text: 'Book the workshop room', owner: owner('01:30'), due_date: '', source_timecodes: ['01:30'] }] },
                markdown: `# Minutes\n\nPresent: ${input.participantsRaw.split('\n').join(', ')}\n`,
            };
        }
    },
};

/** The edit review window: the person always accepts, unless a test says otherwise. */
export const review = { answer: 'accept' as 'accept' | 'reject' };
export const reviewMock = {
    ReviewEditsModal: class {
        constructor(_a: unknown, _p: unknown, _d: unknown, _s: unknown, _n: unknown, private readonly done: (a: string) => void) {}
        open(): void { this.done(review.answer); }
    },
};

export interface Computer {
    name: string;
    files: Map<string, string>;
    /** Files that are listed but cannot be read right now (an online-only placeholder) */
    unreadable: Set<string>;
    local: Map<string, unknown>;
    storage: { broken: boolean };
    data(): Record<string, unknown>;
    setData(d: Record<string, unknown>): void;
    settings: AIOrganiserSettings;
    plugin: AIOrganiserPlugin;
    journal(): Record<string, JournalEntry>;
    /** Every path written, in order */
    writes: string[];
    failWrites: { when: ((path: string) => boolean) | null };
    /** The plugin's own files, by path */
    hidden: Map<string, string>;
    /** Tell the vault listeners about a file that arrived or changed outside the plugin */
    fire(event: 'create' | 'modify' | 'delete' | 'rename', path: string, old?: string): void;
    tick(path: string): void;
}

const bytes = (t: string): Uint8Array => new TextEncoder().encode(t);

export function computer(name: string, over: Partial<AIOrganiserSettings> = {}, from?: { data?: Record<string, unknown> }): Computer {
    const files = new Map<string, string>();
    const mtimes = new Map<string, number>();
    const folders = new Set<string>();
    const unreadable = new Set<string>();
    const local = new Map<string, unknown>([['ai-organiser-device', `${Buffer.from(name.padEnd(8, 'x')).toString('hex').slice(0, 12)}`]]);
    const storage = { broken: false };
    const scopes: Scope[] = [];
    const writes: string[] = [];
    const failWrites: Computer['failWrites'] = { when: null };
    let clock = T0;
    const listeners = new Map<string, Set<(...a: unknown[]) => void>>();
    const on = (ev: string, fn: (...a: unknown[]) => void): unknown => { (listeners.get(ev) ?? listeners.set(ev, new Set()).get(ev)!).add(fn); return { ev, fn }; };
    const tick = (path: string): void => { clock += 1000; mtimes.set(path, clock); };
    const put = (p: string, t: string): void => {
        if (failWrites.when?.(p)) throw new Error('disk full');
        files.set(p, t);
        tick(p);
        writes.push(p);
    };
    const folderOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf('/')));
    const hasFolder = (p: string): boolean => folders.has(p) || [...files.keys()].some((f) => f.startsWith(`${p}/`));
    const made = new Map<string, TFile>();
    const fileAt = (p: string): TFile => {
        const f = made.get(p) ?? createTFile(p);
        made.set(p, f);
        f.stat = { mtime: mtimes.get(p) ?? T0, ctime: T0, size: bytes(files.get(p)!).byteLength };
        const parent = new TFolder();
        parent.path = folderOf(p);
        (f as unknown as { parent: TFolder }).parent = parent;
        return f;
    };
    const readable = (p: string): string => {
        if (unreadable.has(p)) throw new Error('not downloaded');
        const t = files.get(p);
        if (t === undefined) throw new Error('missing');
        return t;
    };
    const hidden = new Map<string, string>();
    const vault = {
        configDir: '.obsidian',
        getName: () => 'Test',
        on,
        offref: ({ ev, fn }: { ev: string; fn: (...a: unknown[]) => void }) => { listeners.get(ev)?.delete(fn); },
        getFiles: () => [...files.keys()].map(fileAt),
        getMarkdownFiles: () => [...files.keys()].filter((p) => p.endsWith('.md')).map(fileAt),
        getFileByPath: (p: string) => (files.has(p) ? fileAt(p) : null),
        getAbstractFileByPath: (p: string) => {
            if (files.has(p)) return fileAt(p);
            if (!hasFolder(p)) return null;
            const d = new TFolder();
            d.path = p;
            return d;
        },
        getResourcePath: (f: TFile) => `app://${f.path}`,
        adapter: {
            exists: (p: string) => Promise.resolve(files.has(p) || hasFolder(p) || hidden.has(p) || [...hidden.keys()].some((h) => h.startsWith(`${p}/`))),
            mkdir: () => Promise.resolve(),
            read: async (p: string) => { const t = hidden.get(p); if (t === undefined) throw new Error('missing'); return t; },
            write: async (p: string, t: string) => { if (failWrites.when?.(p)) throw new Error('disk full'); hidden.set(p, t); writes.push(p); },
            append: async (p: string, t: string) => { hidden.set(p, (hidden.get(p) ?? '') + t); },
            remove: async (p: string) => { hidden.delete(p); },
            rename: async (a: string, b: string) => { const t = hidden.get(a); if (t === undefined || hidden.has(b)) throw new Error('cannot rename'); hidden.delete(a); hidden.set(b, t); },
            list: async (d: string) => ({ files: [...hidden.keys()].filter((p) => folderOf(p) === d), folders: [] }),
        },
        createFolder: (p: string) => { folders.add(p); return Promise.resolve(); },
        create: async (p: string, t: string) => { if (files.has(p)) throw new Error('exists'); put(p, t); return fileAt(p); },
        read: async (f: TFile) => readable(f.path),
        cachedRead: async (f: TFile) => readable(f.path),
        modify: async (f: TFile, t: string) => { put(f.path, t); },
        process: async (f: TFile, fn: (t: string) => string) => { const t = fn(readable(f.path)); put(f.path, t); return t; },
        readBinary: async (f: TFile) => { const u = bytes(readable(f.path)); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength); },
    };
    const cacheOf = (p: string): { frontmatter?: Record<string, unknown> } | null => {
        const m = /^---\n([\s\S]*?)\n---/.exec(files.get(p) ?? '');
        if (!m) return files.has(p) ? {} : null;
        return { frontmatter: yaml.load(m[1], { schema: yaml.JSON_SCHEMA }) as Record<string, unknown> };
    };
    let data: Record<string, unknown> = structuredClone(from?.data ?? {});
    const settings = {
        ...structuredClone(DEFAULT_SETTINGS), featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true },
        plaudAutoCheck: false, plaudAutoProcess: true, plaudAutoProcessConsent: CONSENT, meetingMyNames: ['Louis'], ...over,
    } as AIOrganiserSettings;
    const plugin = {
        settings, registerInterval: vi.fn(), registerEvent: vi.fn(), registerDomEvent: vi.fn(), register: vi.fn(), manifest: { dir: '.obsidian/plugins/x' }, secretStorageService: { getSecret: async () => 'S', setSecret: async () => undefined }, foregroundGate: { isActive: () => false },
        computerNameForTests: name,
        app: {
            keymap: { scopes, pushScope: (s: Scope) => { scopes.push(s); }, popScope: (s: Scope) => { const i = scopes.indexOf(s); if (i >= 0) scopes.splice(i, 1); } },
            vault, workspace: { layoutReady: true, iterateAllLeaves: () => undefined, getLeavesOfType: () => [], getActiveViewOfType: () => null, getActiveFile: () => null, on: () => ({}), offref: () => undefined },
            fileManager: {
                renameFile: async (f: TFile, to: string) => { const t = files.get(f.path)!; files.delete(f.path); files.set(to, t); tick(to); writes.push(to); },
                trashFile: async (f: TFile) => { if (failWrites.when?.(f.path)) throw new Error('in use'); files.delete(f.path); },
            },
            metadataCache: { resolvedLinks: {}, on, offref: vault.offref, getFirstLinkpathDest: (l: string) => { const p = [...files.keys()].find((f) => f === l || f.endsWith(`/${l}`)); return p ? fileAt(p) : null; }, getCache: cacheOf, getFileCache: (f: TFile) => cacheOf(f.path) },
            loadLocalStorage: (k: string) => { if (storage.broken) throw new Error('no storage'); const v = local.get(k); return v === undefined ? null : structuredClone(v); },
            saveLocalStorage: (k: string, v: unknown) => { if (storage.broken) throw new Error('no storage'); local.set(k, structuredClone(v)); },
        },
        loadData: () => Promise.resolve(structuredClone(data)),
        saveData: (d: Record<string, unknown>) => { data = structuredClone(d); return Promise.resolve(); },
        saveSettings: () => Promise.resolve(),
        t: getTranslations('en'),
    } as unknown as AIOrganiserPlugin;
    return {
        name, files, unreadable, local, storage, settings, plugin, writes, failWrites, hidden, tick,
        data: () => data, setData: (d) => { data = structuredClone(d); },
        journal: () => (data['plaud-processing'] as ProcessingJournal | undefined)?.entries ?? {},
        fire: (event, path, old) => {
            if (event !== 'delete' && !files.has(path)) return;
            const f = event === 'delete' ? createTFile(path) : fileAt(path);
            for (const fn of [...(listeners.get(event) ?? [])]) fn(f, old);
        },
    };
}

/** An imported meeting whose transcript is on file and which is ready for the next step. */
export async function seedMeeting(c: Computer, n: number, lines: TranscriptLine[] = TWO_SPEAKERS, over: Partial<JournalEntry> = {}): Promise<JournalEntry> {
    const id = `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
    const day = `2026-12-${String(1 + (n % 14)).padStart(2, '0')}`;
    const notePath = `0 Inbox/${day} Meeting ${n}.md`;
    const transcriptPath = `AI-Organiser/Transcripts/Plaud/${day} Meeting ${n} (transcript).md`;
    c.files.set(notePath, `---\nsource: plaud\nplaud-id: rec${n}\nrecorded: ${day}\naio-meeting-id: ${id}\naio-note-type: meeting\n---\n\n# Meeting ${n}\n\n![[rec${n}.mp3]]\n`);
    const text = renderTranscriptFile(id, `op-${n}`, lines);
    c.files.set(transcriptPath, text);
    const entry: JournalEntry = {
        plaudId: `rec${n}`, meetingId: id, kind: 'meeting', kindSource: 'chosen', notePath, audioPath: `Audio/rec${n}.mp3`, audioSha256: 'a'.repeat(64), stage: 'transcribed', attempts: 0,
        at: `2026-12-15T09:${String(n % 60).padStart(2, '0')}:00.000Z`, transcriptPath, transcriptSha256: await sha256Hex(bytes(text).buffer as ArrayBuffer), ...over,
    };
    const data = structuredClone(c.data());
    const journal = (data['plaud-processing'] as ProcessingJournal | undefined) ?? { v: 1, entries: {} };
    journal.entries[entry.plaudId] = entry;
    data['plaud-processing'] = journal;
    c.setData(data);
    return entry;
}

/** Fixed clock, ids and random numbers, so two runs give the same bytes. */
export function freeze(at = T0): void {
    let uuid = 0;
    let seed = 7;
    vi.spyOn(Date, 'now').mockReturnValue(at);
    vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `${String(++uuid).padStart(8, '0')}-2222-4222-8222-222222222222`);
    vi.spyOn(Math, 'random').mockImplementation(() => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; });
}

/** `window` for the runtimes in a Node test: the real timers, and focus events a test can send. */
export function stubWindow(): { focus(): void } {
    const fns = new Set<() => void>();
    vi.stubGlobal('window', {
        setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms), clearTimeout: (id: never) => clearTimeout(id), setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms), clearInterval: (id: never) => clearInterval(id),
        addEventListener: (_e: string, fn: () => void) => { fns.add(fn); }, removeEventListener: (_e: string, fn: () => void) => { fns.delete(fn); },
    });
    return { focus: () => { for (const f of [...fns]) f(); } };
}

export const isPeople = (p: string): boolean => /aio-people-[0-9a-f]{12}/.test(p);
export const peopleOf = (c: Computer): string[] => [...c.files.keys()].filter(isPeople).sort();
/** This computer imports */
export function owner(c: Computer): Computer { c.settings.plaudImportDeviceId = c.local.get('ai-organiser-device') as string; return c; }

/** Everything that runs by itself has come to rest. */
export async function rest(...runtimes: PlaudRuntime[]): Promise<void> {
    for (let i = 0; i < 12; i++) {
        for (const r of runtimes) { await r.processing.whenIdle(); await r.names.sync(); }
        await new Promise((r) => setTimeout(r, 0));
    }
}
export async function launch(c: Computer): Promise<PlaudRuntime> {
    const { PlaudRuntime: Runtime } = await import('../../src/services/plaudImport/plaudRuntime');
    const r = new Runtime(c.plugin);
    r.start();
    for (let i = 0; i < 30; i++) await new Promise((res) => setTimeout(res, 0));
    await rest(r);
    return r;
}
/** Copy what changed, as a sync service does, and tell the other computer about it. `which` picks the files. */
export async function copy(from: Computer, to: Computer, reader: PlaudRuntime | null, which: (p: string) => boolean = isPeople): Promise<void> {
    for (const p of [...from.files.keys()].filter(which)) {
        if (to.files.get(p) === from.files.get(p)) continue;
        const had = to.files.has(p);
        to.files.set(p, from.files.get(p)!);
        to.tick(p);
        to.fire(had ? 'modify' : 'create', p);
        to.fire('changed' as never, p);
    }
    if (reader) { await reader.names.refresh(); await rest(reader); }
}

/** The computer that imports, with names asked for first. */
export const importer = (over: object = {}): Computer => owner(computer('alpha', { meetingNamesFirst: true, meetingNameSpeakers: false, ...over }));

/** Starts a computer and remembers it in `running`, so the test can stop it afterwards. */
export const launcher = (running: PlaudRuntime[]) => async (c: Computer): Promise<PlaudRuntime> => {
    const r = await launch(c);
    running.push(r);
    return r;
};

/** A meeting whose names are settled, so these people are kept. */
export async function know(r: PlaudRuntime, n: number, names: string[]): Promise<void> {
    const v = await r.names.open(idOf(n));
    if (!v.ok) throw new Error(v.error);
    const answered = await r.names.answer(idOf(n), 'named', { labels: [], present: names.map((name) => ({ name })) }, v.value.basis);
    if (!answered.ok) throw new Error(answered.error);
    await rest(r);
}
