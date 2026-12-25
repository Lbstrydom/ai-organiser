/**
 * The people files in the vault: reads every computer's, writes only this computer's own. Works with any sync service or none, because it
 * uses nothing but the files that are there.
 *
 * Rules that keep names from being lost:
 *  - the file id is only in this computer's local storage; a file that is seen never becomes one's own;
 *  - a file that is empty, cut off, garbled, not downloaded or gone is unknown, never "no people", and is never written over;
 *  - the last 50 changes are in local storage too. When the own file is not what this computer wrote last, a new file is started with what
 *    is in memory and those changes, and the old one is left alone.
 */
import type AIOrganiserPlugin from '../../../main';
import { TFile, TFolder, type App, type TAbstractFile } from 'obsidian';
import { Result, err, ok } from '../../../core/result';
import { assertWritable, normalisePath, type ProtectedSource } from '../../../core/protectedPaths';
import { getConfigFolderFullPath } from '../../../core/settings';
import { getOs } from '../../../utils/desktopRequire';
import { logger } from '../../../utils/logger';
import { sha256Hex } from '../../attachmentDuplicateService';
import {
    MAX_READ_BYTES, MAX_WRITE_CHARS, canonical, decodePeopleFile, emptyPeopleFile, encodePeopleFile, peopleFileId, type PeopleFile, type Sha256,
} from './peopleFile';
import { applyPatch, combinePeople, withoutRemoved, type CombinedPeople, type PeoplePatch } from './meetingPeople';

const LOCAL_KEY = 'ai-organiser-people';
const RECENT = 50;
const READ_AT_ONCE = 4;
const BURST_MS = 500;
/** From here the settings suggest deleting conflict copies. */
export const MANY_FILES = 60;
export const MANY_BYTES = 20_000_000;

export interface PeopleFileInfo { path: string; mtime: number; size: number }

/** The vault, local storage and the clock, as the store needs them. */
export interface PeopleStorePorts {
    list(): PeopleFileInfo[];
    read(path: string): Promise<string>;
    /** `meeting-people-protected` for a protected path; any other failure is `meeting-people-not-saved` */
    create(path: string, text: string): Promise<Result<void>>;
    /** Replaces `was` by `text`, or fails without a change when the file no longer reads `was` */
    replace(path: string, was: string, text: string): Promise<Result<void>>;
    folder(): string;
    /** Not in a protected folder */
    writable(path: string): boolean;
    loadLocal(): unknown;
    saveLocal(value: unknown): void;
    /** A hash of this computer's name, so a copied profile is noticed */
    computer(): Promise<string>;
    newFileId(): string;
    sha256: Sha256;
}

interface LocalRecord {
    v: 1;
    id: string;
    computer: string;
    /** sha256 of the decoded data the own file may hold: the last one written, and during a write the next one as well */
    wrote: string[];
    /** Files of this computer that are full */
    older: string[];
    recent: PeoplePatch[];
    /** File ids read before: one that is gone counts as unreadable */
    seen: string[];
}

interface Loaded { key: string; text: string | null; file: PeopleFile | null; lastGood: PeopleFile | null }

export interface PeopleHealth {
    /** Files (or whole computers) whose people cannot be read right now */
    unreadable: number;
    /** File ids that were read before and are gone */
    missing: string[];
    files: number;
    many: boolean;
    /** The folder is protected: nothing can be saved */
    readOnly: boolean;
}

const isPatch = (v: unknown): v is PeoplePatch => typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export class MeetingPeopleStore {
    private readonly loaded = new Map<string, Loaded>();
    private combined: CombinedPeople = combinePeople([]);
    /** Local storage as this session knows it; the only copy when local storage cannot be used */
    private local: LocalRecord | null = null;
    private chain: Promise<unknown> = Promise.resolve();
    private readonly listeners = new Set<() => void>();
    private timer: number | null = null;
    /** What the own file held when it was last known to be this computer's own work */
    private own: PeopleFile | null = null;
    private state: Omit<PeopleHealth, 'readOnly'> = { unreadable: 0, missing: [], files: 0, many: false };
    /** How often the files were combined (the proof that a burst is one) */
    combinations = 0;

    /** The state the listeners know */
    private told: string;

    constructor(private readonly p: PeopleStorePorts) { this.told = canonical([...this.summary(), this.state]); }

    get(): CombinedPeople { return this.combined; }
    health(): PeopleHealth {
        const id = this.local?.id ?? '000000000000';
        return { ...this.state, readOnly: !this.p.writable(this.ownPath(id) ?? this.pathOf(id)) };
    }
    hasFiles(): boolean { return this.p.list().length > 0; }

    subscribe(fn: () => void): () => void {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    /** Read what changed since the last time. Waits for a write that is under way. */
    refresh(): Promise<void> {
        return this.serial(() => this.readAll());
    }

    /** A people file changed: one look for all the changes of half a second. */
    changed(): void {
        if (this.timer !== null) return;
        this.timer = window.setTimeout(() => { this.timer = null; void this.refresh(); }, BURST_MS);
    }
    stop(): void {
        if (this.timer !== null) window.clearTimeout(this.timer);
        this.timer = null;
    }

    /** The person says that files which are gone will not come back. */
    ignoreMissing(): Promise<void> {
        return this.serial(async () => {
            const local = await this.localRecord();
            const gone = new Set(this.state.missing);
            this.keepLocal({ ...local, seen: local.seen.filter((id) => !gone.has(id)) });
            await this.readAll();
        });
    }

    /**
     * One change. `make` sees everything that is known at that moment and returns the records to put into this computer's file (null: nothing
     * to do). Changes run one at a time; the promise resolves when the change is safely stored.
     */
    update(make: (c: CombinedPeople) => Promise<PeoplePatch | null> | PeoplePatch | null): Promise<Result<void>> {
        return this.serial(async () => {
            try {
                await this.readAll();
                const patch = await make(this.combined);
                if (patch === null) return ok(undefined);
                const done = await this.store(patch);
                await this.readAll();
                return done;
            } catch (e) {
                logger.warn('MeetingPipeline', `A change to the people could not be saved (${e instanceof Error ? e.message : 'unknown'})`);
                return err('meeting-people-not-saved');
            }
        });
    }

    private serial<T>(work: () => Promise<T>): Promise<T> {
        const run = this.chain.then(work, work);
        this.chain = run.catch(() => undefined);
        return run;
    }

    // ---- reading ----------------------------------------------------------------------------------------------------------------

    private async readAll(): Promise<void> {
        const files = this.p.list();
        const paths = new Set(files.map((f) => f.path));
        for (const path of [...this.loaded.keys()]) if (!paths.has(path)) this.loaded.delete(path);
        // A file that could not be read is tried again every time: nothing announces that it has been downloaded.
        const todo = files.filter((f) => { const l = this.loaded.get(f.path); return !l || l.file === null || l.key !== `${f.mtime}:${f.size}`; });
        const same = new Map<string, Promise<PeopleFile | null>>();
        const next = async (): Promise<void> => {
            for (let f = todo.shift(); f; f = todo.shift()) await this.readOne(f, same);
        };
        await Promise.all(Array.from({ length: READ_AT_ONCE }, next));
        await this.recombine(files);
        if (await this.heal()) await this.recombine(this.p.list());
        await this.forgetRemoved();
    }

    /**
     * The own file holds something this computer did not write: another computer uses the same id (a copied disk), or an old version was put
     * back. What this computer knows goes into a file of its own at once. An unreadable or missing file waits for the next change.
     */
    private async heal(): Promise<boolean> {
        const local = await this.localRecord();
        const path = this.ownPath(local.id);
        const file = path === null ? null : this.loaded.get(path)?.file ?? null;
        if (file === null) return false;
        if (local.wrote.includes(await this.p.sha256(canonical(file)))) { this.own = file; return false; }
        const moved = await this.startNew(local, local.recent, {});
        if (!moved.ok) { logger.debug('MeetingPipeline', `This computer could not start a people file of its own yet (${moved.error})`); return false; }
        const made = this.ownPath(this.local!.id);
        const info = this.p.list().find((f) => f.path === made);
        if (info) await this.readOne(info, new Map());
        return true;
    }

    private async readOne(f: PeopleFileInfo, same: Map<string, Promise<PeopleFile | null>>): Promise<void> {
        const before = this.loaded.get(f.path);
        let text: string | null = null;
        let file: PeopleFile | null = null;
        try {
            if (f.size <= MAX_READ_BYTES) {
                const got = await this.p.read(f.path);
                text = got;
                // An untouched conflict copy has the same bytes: decoded once.
                let decoding = same.get(got);
                if (!decoding) { decoding = decodePeopleFile(got, this.p.sha256).then((r) => (r.ok ? r.value : null)); same.set(got, decoding); }
                file = await decoding;
                // The name and the content must agree, or one computer's records would count as another's.
                if (file && file.file !== peopleFileId(f.path)) file = null;
            }
        } catch {
            file = null;
        }
        this.loaded.set(f.path, { key: `${f.mtime}:${f.size}`, text, file, lastGood: file ?? before?.lastGood ?? null });
    }

    private async recombine(files: readonly PeopleFileInfo[]): Promise<void> {
        const local = await this.localRecord();
        const here = new Set(files.map((f) => peopleFileId(f.path)).filter((id): id is string => id !== null));
        const read = [...this.loaded.values()];
        const ids = new Set(read.filter((l) => l.file !== null).map((l) => l.file!.file));
        const seen = [...new Set([...local.seen, ...ids])];
        if (seen.length !== local.seen.length) this.keepLocal({ ...local, seen });
        this.combined = combinePeople(read.map((l) => l.file ?? l.lastGood).filter((f): f is PeopleFile => f !== null));
        this.combinations++;
        this.state = {
            unreadable: read.filter((l) => l.file === null).length, missing: seen.filter((id) => !here.has(id)), files: files.length,
            many: files.length >= MANY_FILES || files.reduce((n, f) => n + f.size, 0) >= MANY_BYTES,
        };
        // Compared with what listeners were told last, not with a state the reading has already changed.
        const now = canonical([...this.summary(), this.state]);
        if (now === this.told) return;
        this.told = now;
        this.emit();
    }

    /** What a listener can notice: cheap enough to compare after every look. */
    private summary(): unknown[] {
        const c = this.combined;
        return [c.maxN, c.people.size, c.live.size, c.waiting.size, c.written.size, [...c.live.values()].reduce((n, l) => n + l.length, 0), [...this.loaded.values()].map((l) => l.key)];
    }
    private emit(): void {
        for (const fn of this.listeners) { try { fn(); } catch (e) { logger.warn('MeetingPipeline', 'A listener of the people files failed', e); } }
    }

    // ---- this computer's record -----------------------------------------------------------------------------------------------------

    private async localRecord(): Promise<LocalRecord> {
        if (this.local) return this.local;
        const computer = await this.p.computer();
        let raw: unknown = null;
        try { raw = this.p.loadLocal(); } catch { raw = null; }
        const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<LocalRecord>;
        const valid = r.v === 1 && typeof r.id === 'string' && /^[0-9a-f]{12}$/.test(r.id);
        // A copied disk or profile: the changes are kept, but this computer writes to a file of its own.
        const mine = valid && r.computer === computer;
        this.local = {
            v: 1, computer, id: mine ? r.id! : this.p.newFileId(), wrote: mine ? strings(r.wrote) : [], older: mine ? strings(r.older) : [],
            recent: valid && Array.isArray(r.recent) ? r.recent.filter(isPatch).slice(-RECENT) : [], seen: valid ? strings(r.seen) : [],
        };
        return this.local;
    }

    private keepLocal(next: LocalRecord): void {
        this.local = next;
        // Without local storage this session keeps its own file id and writes a new file; the old ones are still read.
        try { this.p.saveLocal(next); } catch (e) { logger.debug('MeetingPipeline', `Local storage is not available (${e instanceof Error ? e.message : 'unknown'})`); }
    }

    // ---- writing ----------------------------------------------------------------------------------------------------------------

    private pathOf(id: string): string { return `${this.p.folder()}/aio-people-${id}.md`; }

    /** The own file wherever the person moved it. A conflict copy has the same id in its name but is not it. */
    private ownPath(id: string): string | null {
        const name = `aio-people-${id}.md`;
        return this.p.list().find((f) => f.path.slice(f.path.lastIndexOf('/') + 1).toLowerCase() === name)?.path ?? null;
    }

    private async store(patch: PeoplePatch): Promise<Result<void>> {
        let local = await this.localRecord();
        const recent = [...local.recent, patch].slice(-RECENT);
        const path = this.ownPath(local.id);
        const now = path === null ? null : this.loaded.get(path) ?? null;
        const intact = now?.file != null && now.text !== null && local.wrote.includes(await this.p.sha256(canonical(now.file)));
        if (intact && path !== null) {
            const base = withoutRemoved(now.file!, (id) => this.combined.finalId(id) === null);
            const next = applyPatch(base, patch);
            const text = await encodePeopleFile(next, this.p.sha256);
            if (text.length <= MAX_WRITE_CHARS) {
                // Noted first, so a stop between the two leaves a file that is still recognised as this computer's.
                local = { ...local, wrote: [await this.p.sha256(canonical(now.file)), await this.p.sha256(canonical(next))] };
                this.keepLocal(local);
                const done = await this.p.replace(path, now.text!, text);
                if (done.ok) {
                    this.own = next;
                    // Read again in any case, also when the time and the size did not change
                    this.loaded.set(path, { ...now, key: '' });
                    this.keepLocal({ ...local, recent: this.scrubbed(recent, patch), wrote: local.wrote.slice(1) });
                    return this.scrubOlder(patch, local.older);
                }
                // Another program changed it since it was read: it is no longer the file this computer wrote.
                return done.error === 'changed' ? this.startNew(local, recent, patch) : err(done.error);
            }
            // Full: the next file starts empty and holds only later changes, because all files are read together.
            const full = await this.create(local, applyPatch(emptyPeopleFile(this.p.newFileId()), patch), { older: [...local.older, local.id], recent: this.scrubbed(recent, patch) });
            return full.ok ? this.scrubOlder(patch, this.local!.older) : full;
        }
        // Never written, gone, unreadable, or written by something else.
        return this.startNew(local, recent, patch);
    }

    /** A new file with everything this computer knows to be its own. The old file is left as it is. */
    private async startNew(local: LocalRecord, recent: readonly PeoplePatch[], patch: PeoplePatch): Promise<Result<void>> {
        const untouched = local.wrote.length === 0 && this.ownPath(local.id) === null;
        const id = untouched ? local.id : this.p.newFileId();
        let next: PeopleFile = { ...(this.own ?? emptyPeopleFile(id)), file: id };
        for (const r of recent) next = applyPatch(next, r);
        next = withoutRemoved(next, (x) => this.combined.finalId(x) === null);
        const fits = (await encodePeopleFile(next, this.p.sha256)).length <= MAX_WRITE_CHARS;
        if (!fits) {
            // Too much for one file. What the old one held may be gone from it, so that goes into a file of its own, and the changes into the next.
            if (this.own) {
                const kept = await this.create(local, withoutRemoved({ ...this.own, file: id }, (x) => this.combined.finalId(x) === null), { older: [...local.older, id] });
                if (!kept.ok) return kept;
                local = this.local!;
            }
            next = recent.reduce<PeopleFile>((f, r) => applyPatch(f, r), emptyPeopleFile(this.own ? this.p.newFileId() : id));
        }
        const done = await this.create(local, next, { recent: this.scrubbed(recent, patch) });
        return done.ok ? this.scrubOlder(patch, local.older) : done;
    }

    private async create(local: LocalRecord, file: PeopleFile, over: Partial<LocalRecord>): Promise<Result<void>> {
        const text = await encodePeopleFile(file, this.p.sha256);
        if (text.length > MAX_WRITE_CHARS) return err('meeting-people-not-saved');
        const path = this.pathOf(file.file);
        const made = await this.p.create(path, text);
        if (!made.ok) return err(made.error);
        // Read back before it becomes this computer's file. A stop before that leaves a copy nobody writes to, which does no harm.
        const back = await decodePeopleFile(await this.p.read(path), this.p.sha256);
        if (!back.ok || canonical(back.value) !== canonical(file)) return err('meeting-people-not-saved');
        this.keepLocal({ ...local, ...over, id: file.file, wrote: [await this.p.sha256(canonical(file))], seen: [...new Set([...local.seen, file.file])] });
        this.own = file;
        return ok(undefined);
    }

    /** A removed person's name leaves the changes kept in local storage as well. */
    private scrubbed(recent: readonly PeoplePatch[], patch: PeoplePatch): PeoplePatch[] {
        const gone = patch.removed;
        const isGone = (id: string): boolean => (gone !== undefined && Object.hasOwn(gone, id)) || this.combined.finalId(id) === null;
        return recent.map((r) => (r.people ? { ...r, people: Object.fromEntries(Object.entries(r.people).filter(([id]) => !isGone(id))) } : r));
    }

    /** This computer's full files are written again only to delete the name of a removed person. */
    private async scrubOlder(patch: PeoplePatch, older: readonly string[]): Promise<Result<void>> {
        if (!patch.removed) return ok(undefined);
        const removed = patch.removed;
        for (const id of older) await this.scrubFile(id, (x) => Object.hasOwn(removed, x));
        return ok(undefined);
    }

    private async scrubFile(id: string, gone: (person: string) => boolean): Promise<void> {
        const path = this.ownPath(id);
        const l = path === null ? undefined : this.loaded.get(path);
        if (path === null || !l?.file || l.text === null) return;
        const next = withoutRemoved(l.file, gone);
        if (next === l.file) return;
        const local = await this.localRecord();
        const own = id === local.id;
        const nextHash = await this.p.sha256(canonical(next));
        if (own) {
            if (!local.wrote.includes(await this.p.sha256(canonical(l.file)))) return;
            this.keepLocal({ ...local, wrote: [await this.p.sha256(canonical(l.file)), nextHash] });
        }
        const done = await this.p.replace(path, l.text, await encodePeopleFile(next, this.p.sha256));
        if (done.ok && own) this.keepLocal({ ...this.local!, wrote: [nextHash] });
        if (!done.ok) logger.debug('MeetingPipeline', `A removed name could not be deleted from this computer's file yet (${done.error})`);
    }

    /** People removed on another computer: their names leave this computer's files and local storage too. */
    private async forgetRemoved(): Promise<void> {
        const local = await this.localRecord();
        const gone = (id: string): boolean => this.combined.finalId(id) === null;
        const files = [local.id, ...local.older].filter((id) => { const path = this.ownPath(id); const f = path === null ? null : this.loaded.get(path)?.file; return f ? Object.keys(f.people).some(gone) : false; });
        for (const id of files) await this.scrubFile(id, gone);
        if (local.recent.some((r) => r.people && Object.keys(r.people).some(gone))) this.keepLocal({ ...this.local!, recent: this.scrubbed(this.local!.recent, {}) });
    }
}

// ---- the vault ----------------------------------------------------------------------------------------------------------------------

class Changed extends Error {}

export type DataNotePorts = Pick<PeopleStorePorts, 'list' | 'read' | 'create' | 'replace' | 'writable'>;
/** Which files these are, and the codes for a protected folder and for any other failure */
export interface DataNoteKind { is: (path: string) => boolean; what: string; protectedCode: string; failedCode: string }
const PEOPLE_NOTES: DataNoteKind = { is: (path) => peopleFileId(path) !== null, what: 'people', protectedCode: 'meeting-people-protected', failedCode: 'meeting-people-not-saved' };

/** The plugin's own data notes of one kind in this vault. Every write asks the protected folders for that exact path first. */
export function peopleVaultPorts(app: App, settings: ProtectedSource, kind: DataNoteKind = PEOPLE_NOTES): DataNotePorts {
    const fileAt = (path: string): TFile => {
        const f = app.vault.getAbstractFileByPath(path);
        if (!(f instanceof TFile)) throw new Error('not there');
        return f;
    };
    return {
        list: () => app.vault.getMarkdownFiles().filter((f) => kind.is(f.path)).map((f) => ({ path: f.path, mtime: f.stat.mtime, size: f.stat.size })),
        writable: (path) => assertWritable(settings, 'modify', path).ok,
        read: (path) => app.vault.read(fileAt(path)),
        create: async (path, text) => {
            const parts = path.split('/').slice(0, -1);
            if (!assertWritable(settings, 'create', path).ok) return err(kind.protectedCode);
            try {
                for (let i = 1; i <= parts.length; i++) {
                    const folder = parts.slice(0, i).join('/');
                    if (app.vault.getAbstractFileByPath(folder) === null) await app.vault.createFolder(folder);
                }
                await app.vault.create(path, text);
                return ok(undefined);
            } catch (e) {
                logger.warn('MeetingPipeline', `The ${kind.what} file could not be created (${e instanceof Error ? e.message : 'unknown'})`);
                return err(kind.failedCode);
            }
        },
        replace: async (path, was, text) => {
            if (!assertWritable(settings, 'modify', path).ok) return err(kind.protectedCode);
            try {
                await app.vault.process(fileAt(path), (current) => {
                    if (current !== was) throw new Changed('changed');
                    return text;
                });
                return ok(undefined);
            } catch (e) {
                if (e instanceof Changed) return err('changed');
                logger.warn('MeetingPipeline', `The ${kind.what} file could not be saved (${e instanceof Error ? e.message : 'unknown'})`);
                return err(kind.failedCode);
            }
        },
    };
}

/** Calls `fn` when a people file appears, changes, is renamed or goes. Returns how to stop. */
export function watchPeopleFiles(app: App, fn: () => void): () => void {
    const hit = (f: TAbstractFile, old?: string): void => { if (f instanceof TFolder || PEOPLE_NOTES.is(f.path) || (old !== undefined && PEOPLE_NOTES.is(old))) fn(); };
    const refs = [app.vault.on('create', (f) => hit(f)), app.vault.on('modify', (f) => hit(f)), app.vault.on('delete', (f) => hit(f)), app.vault.on('rename', (f, old) => hit(f, old))];
    return () => { for (const r of refs) app.vault.offref(r); };
}

export const PEOPLE_SUBFOLDER = 'People';

export function createMeetingPeopleStore(plugin: AIOrganiserPlugin, hostname: () => string = () => getOs()?.hostname() ?? ''): MeetingPeopleStore {
    const { app } = plugin;
    const sha256 = (text: string): Promise<string> => sha256Hex(new TextEncoder().encode(text).buffer);
    return new MeetingPeopleStore({
        ...peopleVaultPorts(app, plugin.settings),
        folder: () => normalisePath(`${getConfigFolderFullPath(plugin.settings)}/${PEOPLE_SUBFOLDER}`),
        loadLocal: () => app.loadLocalStorage(LOCAL_KEY) as unknown,
        saveLocal: (value) => app.saveLocalStorage(LOCAL_KEY, value),
        computer: () => sha256(`ai-organiser-people:${hostname()}`),
        newFileId: () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join(''),
        sha256,
    });
}
