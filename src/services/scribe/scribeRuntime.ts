/**
 * The Scribe import while Obsidian runs. Looking at the folder reads and compares files and sends nothing; a note is only
 * written by `run`, which the person starts. Only the computer that owns the folder looks and tidies; a file chosen by
 * hand works on every computer, phone and tablet.
 */
import { FileSystemAdapter } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import { checkMountFolderWithin, isSafeFileName } from '../offload/localMount';
import { nodeDeps, type NodeDeps } from '../offload/fingerprint';
import { listFolder, readBounded, type ListedFile } from '../localFolder/sourceFolder';
import { deviceId } from '../operations/operationIndex';
import { FIXED } from '../../core/fixedValues';
import { createScribeAi, type ReadAgain, type ScribeAi } from './scribeAi';
import { moveToBin, removable, sortCopies, systemTrash, type FolderFile, type KeptCopy } from './scribeCleanup';
import { MAX_SCRIBE_BYTES, type ScribePictures } from './scribeDocument';
import { scribeActive } from './scribeGate';
import { noteOf, onlyBlocks, planSource, runSource, titleOf, type ImportEnv, type PlanEnv, type ImportFile, type ImportReport, type NotePort, type SourcePlan } from './scribeImport';
import { parseScribeDocument, type Parsed } from './scribeParse';
import { openScribePdf, sha256Hex } from './scribePdf';
import { baseName, identify, isImportable } from './scribePlan';
import { ScribeRecordStore, type ScribeRecord } from './scribeRecord';
import { createScribeNotes } from './scribeVault';

const PARSE_PER_LOOK = 20;
const FILES_PER_LOOK = 200;

export interface WaitingSource {
    sourceId: string;
    kind: 'book' | 'notebook';
    title: string;
    /** Newest first. */
    files: ImportFile[];
    /** Items or pages not yet in the note. */
    fresh: number;
    /** In the note without a reading. */
    unread: number;
    pictures: number;
    alreadyRead: number;
    hasNote: boolean;
    incomplete: boolean;
    /** A notebook of the same name that shares no page: the person says whether it is that one. */
    ask?: { otherId: string };
}

export interface ScribeState {
    sources: WaitingSource[];
    tidy: FolderFile[];
    /** Older copies that stay, and why. */
    kept: KeptCopy[];
    /** When the folder was last looked at. */
    lookedAt: number | null;
    /** A stable code when the folder or the record cannot be used. */
    problem: string | null;
    /** PDFs in the folder that are not a Scribe export, or could not be read. */
    skipped: number;
    /** More new files wait than one look reads. */
    more: boolean;
}

const emptyState = (): ScribeState => ({ sources: [], tidy: [], kept: [], lookedAt: null, problem: null, skipped: 0, more: false });

interface Known { sha: string; parsed: Parsed | null }

const isPdf = (name: string): boolean => /\.pdf$/i.test(name) && !name.startsWith('.') && !name.startsWith('~$');
const hashText = (text: string): Promise<string> => sha256Hex(new TextEncoder().encode(text));

export class ScribeRuntime {
    readonly record: ScribeRecordStore;
    readonly ai: ScribeAi;
    private readonly notes: NotePort;
    private state: ScribeState = emptyState();
    private readonly listeners = new Set<() => void>();
    /** By name, size and time: a file is read once, not at every look. */
    private readonly cache = new Map<string, Known>();
    /** When a file that is too new to read was first seen. */
    private readonly seen = new Map<string, number>();
    private readonly listed = new Map<string, ListedFile>();
    private readonly chosen = new Map<string, { bytes: Uint8Array; file: ImportFile }>();
    /** The person's answers to "same notebook or new", by file hash. */
    private readonly answers = new Map<string, string>();
    private folder: FolderFile[] = [];
    private root: string | null = null;
    private queue: Promise<unknown> = Promise.resolve();
    private looking: Promise<void> | null = null;
    private timer: number | null = null;
    private again: number | null = null;
    private stopped = false;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly deps: NodeDeps | null) {
        this.record = new ScribeRecordStore(plugin);
        this.notes = createScribeNotes(plugin);
        this.ai = createScribeAi(plugin);
    }

    current(): ScribeState {
        return this.state;
    }

    subscribe(fn: () => void): () => void {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    ownership(): 'this' | 'other' | 'none' {
        const owner = this.plugin.settings.kindleScribeDeviceId;
        if (owner === '') return 'none';
        return owner === deviceId(this.plugin) ? 'this' : 'other';
    }

    async claim(): Promise<void> {
        this.plugin.settings.kindleScribeDeviceId = deviceId(this.plugin);
        await this.plugin.saveSettings();
    }

    /** The folder is looked at here: a desktop computer with a folder set that no other computer owns. */
    watches(): boolean {
        return !this.stopped && this.deps !== null && scribeActive(this.plugin.settings)
            && this.plugin.settings.kindleScribeFolder.trim() !== '' && this.ownership() !== 'other';
    }

    start(): void {
        this.stop();
        this.stopped = false;
        if (!this.watches()) return;
        // The same pace as Import from Claude, so there is one rhythm of looking at Drive.
        const minutes = this.plugin.settings.claudeImportAutoMinutes || 10;
        this.timer = window.setInterval(() => { void this.look(); }, minutes * 60_000);
        void this.look();
    }

    stop(): void {
        this.stopped = true;
        if (this.timer !== null) window.clearInterval(this.timer);
        if (this.again !== null) window.clearTimeout(this.again);
        this.timer = null;
        this.again = null;
    }

    private publish(state: ScribeState): void {
        const print = (s: ScribeState): string => JSON.stringify([s.sources.map((x) => [x.sourceId, x.fresh, x.unread, x.pictures, x.alreadyRead, x.ask ? 1 : 0, x.files.map((f) => f.sha)]), s.tidy.map((f) => f.sha), s.kept.map((k) => [k.name, k.why]), s.problem, s.skipped]);
        const changed = print(state) !== print(this.state);
        this.state = state;
        if (!changed) return;
        for (const fn of this.listeners) {
            try { fn(); } catch (e) { logger.warn('Scribe', 'A listener failed', e); }
        }
    }

    private problem: string | null = null;

    private exclusive<T>(fn: () => Promise<T>): Promise<T> {
        const next = this.queue.then(fn, fn);
        this.queue = next.then(() => undefined, () => undefined);
        return next;
    }

    /** One look at the folder and at the files chosen by hand. One at a time. */
    look(): Promise<void> {
        // A look that has not started yet will see this change; one already running will not.
        if (!this.looking) {
            this.looking = this.exclusive(() => { this.looking = null; return this.lookNow(); })
                .catch((e: unknown) => { this.looking = null; logger.error('Scribe', 'The Kindle folder could not be looked at', e); });
        }
        return this.looking;
    }

    private async readFolder(state: ScribeState): Promise<ImportFile[]> {
        this.folder = [];
        this.listed.clear();
        this.root = null;
        const deps = this.deps;
        if (!deps || !this.watches()) return [];
        const adapter = this.plugin.app.vault.adapter;
        const root = await checkMountFolderWithin(deps, this.plugin.settings.kindleScribeFolder, adapter instanceof FileSystemAdapter ? adapter.getBasePath() : undefined);
        if (!root.ok) { state.problem = 'scribe-folder-missing'; return []; }
        const listing = await listFolder(deps, root.value, { match: isPdf, usable: isSafeFileName, maxEntries: 5000, errors: { missing: 'scribe-folder-missing', tooBig: 'scribe-folder-too-big' } });
        if (!listing.ok) { state.problem = listing.error; return []; }
        this.root = root.value;

        const files: ImportFile[] = [];
        let parses = 0;
        const stable = FIXED.importStabilitySeconds * 1000;
        const newest = [...listing.value.candidates].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, FILES_PER_LOOK);
        if (listing.value.candidates.length > FILES_PER_LOOK) state.more = true;
        for (const file of newest) {
            const key = `${file.name}|${file.size}|${file.mtimeMs}`;
            let known = this.cache.get(key);
            if (!known) {
                // A file still arriving waits: it is read once its time or its size has stood still for a while.
                const first = this.seen.get(key) ?? Date.now();
                this.seen.set(key, first);
                if (file.size === 0 || (Date.now() - file.mtimeMs < stable && Date.now() - first < stable)) { this.lookAgain(stable); continue; }
                if (parses >= PARSE_PER_LOOK) { state.more = true; continue; }
                const read = await readBounded(deps, root.value, file, MAX_SCRIBE_BYTES);
                if (read.kind === 'changed' || read.kind === 'timeout') { this.lookAgain(stable); continue; }
                // A file that is locked or not there just now is tried again at the next look.
                if (read.kind === 'failed') { state.skipped++; continue; }
                if (read.kind !== 'read') { this.cache.set(key, { sha: '', parsed: null }); state.skipped++; continue; }
                parses++;
                const parsed = await this.parse(read.bytes);
                known = { sha: read.sha256, parsed };
                this.cache.set(key, known);
            }
            if (!known.parsed || !isImportable(known.parsed)) { state.skipped++; continue; }
            this.listed.set(known.sha, file);
            this.folder.push({ ...file, sha: known.sha });
            files.push({ name: file.name, sha: known.sha, mtime: file.mtimeMs, parsed: known.parsed });
        }
        return files;
    }

    private lookAgain(after: number): void {
        if (this.again !== null || this.stopped) return;
        this.again = window.setTimeout(() => { this.again = null; void this.look(); }, after + 1000);
    }

    private async parse(bytes: Uint8Array): Promise<Parsed | null> {
        const opened = await openScribePdf(bytes);
        if (!opened.ok) return null;
        opened.value.pictures.close();
        return parseScribeDocument(opened.value.doc);
    }

    private async lookNow(): Promise<void> {
        const state = emptyState();
        const folder = await this.readFolder(state);
        const loaded = await this.record.load();
        if (!loaded.ok) { this.publish({ ...state, problem: loaded.error }); return; }
        this.problem = null;
        state.sources = await this.group(folder, loaded.value);
        state.problem ??= this.problem;
        const after = await this.record.load();
        if (after.ok) {
            const copies = await sortCopies(after.value, this.folder, this.noteContent, hashText, this.notes.resolve);
            state.tidy = copies.offer;
            state.kept = copies.kept;
        }
        state.lookedAt = Date.now();
        this.publish(state);
    }

    /** Which book or notebook each file is, and what of it is not in a note yet. */
    private async group(folder: readonly ImportFile[], record: ScribeRecord): Promise<WaitingSource[]> {
        const all = [...folder, ...[...this.chosen.values()].map((c) => c.file)];
        const unique = [...new Map(all.map((f) => [f.sha, f])).values()].sort((a, b) => b.mtime - a.mtime);
        const working = JSON.parse(JSON.stringify(record)) as ScribeRecord;
        const groups = new Map<string, { files: ImportFile[]; ask?: { otherId: string } }>();
        for (const file of unique) {
            if (!isImportable(file.parsed)) continue;
            const entry = working.files[file.sha];
            const identity = entry ? { kind: 'known' as const, sourceId: entry.sourceId }
                : this.answers.has(file.sha) ? { kind: 'known' as const, sourceId: this.answers.get(file.sha)! }
                    : await identify(file.parsed, file.name, working, hashText);
            const { sourceId } = identity;
            if (!working.sources[sourceId]) {
                const pages = file.parsed.kind === 'notebook' ? file.parsed.pages.filter((p) => !p.blank) : [];
                working.sources[sourceId] = {
                    kind: file.parsed.kind, title: titleOf(file), base: baseName(file.name), notePath: '', newestMtime: 0,
                    blocks: await Promise.all(pages.map(async (p) => { const fp = (await hashText(`page|${p.key}`)).slice(0, 16); return { id: fp, fp, kind: 'page' as const }; })),
                };
            }
            const group = groups.get(sourceId) ?? { files: [] };
            if (identity.kind === 'ask') group.ask = { otherId: identity.otherId };
            group.files.push(file);
            groups.set(sourceId, group);
        }

        const out: WaitingSource[] = [];
        for (const [sourceId, group] of groups) {
            const source = record.sources[sourceId];
            const unimported = group.files.filter((f) => !record.files[f.sha]);
            const hasUnread = source?.blocks.some((b) => b.unread) ?? false;
            const gone = source !== undefined && (await noteOf(this.notes, source, sourceId, source.kind)) === null;
            // A note that was deleted is offered again only for a file the person picks or a new copy.
            const picked = group.files.some((f) => this.chosen.has(f.sha));
            if (unimported.length === 0 && !(hasUnread && !gone) && !(gone && picked)) continue;
            const files = unimported.length > 0 ? unimported : group.files;
            const plan = await planSource(this.planEnv(), sourceId, files);
            if (!plan.ok) continue;
            if (plan.value.fresh === 0 && plan.value.unread === 0 && plan.value.notePath !== null && !group.ask) {
                // Nothing new in it (the same export shared again): noted, nothing written to the note.
                const noted = await runSource({ ...this.env(() => Promise.resolve(err<string>('scribe-unread'))), looking: true }, plan.value);
                if (!noted.ok) { this.problem = noted.error; continue; }
                for (const f of files) this.chosen.delete(f.sha);
                continue;
            }
            out.push({
                sourceId, kind: plan.value.kind, title: plan.value.title, files, fresh: plan.value.fresh, unread: plan.value.unread,
                pictures: plan.value.pictures, alreadyRead: plan.value.alreadyRead, hasNote: plan.value.notePath !== null, incomplete: plan.value.incomplete, ...(group.ask ? { ask: group.ask } : {}),
            });
        }
        return out.sort((a, b) => a.title.localeCompare(b.title));
    }

    /** A file the person picked: read through the same reader, on every platform. */
    async addFile(name: string, bytes: Uint8Array, mtime: number): Promise<Result<string>> {
        if (bytes.length > MAX_SCRIBE_BYTES) return err('scribe-file-too-large');
        const sha = await sha256Hex(bytes);
        const opened = await openScribePdf(bytes);
        if (!opened.ok) return err(opened.error);
        opened.value.pictures.close();
        const parsed = parseScribeDocument(opened.value.doc);
        if (!isImportable(parsed)) return err('scribe-not-an-export');
        this.chosen.set(sha, { bytes, file: { name, sha, mtime, parsed } });
        await this.look();
        const source = this.state.sources.find((s) => s.files.some((f) => f.sha === sha));
        return ok(source?.sourceId ?? '');
    }

    /** The answer to "same notebook or a new one". */
    async answerSame(source: WaitingSource, same: boolean): Promise<void> {
        for (const file of source.files) this.answers.set(file.sha, same && source.ask ? source.ask.otherId : source.sourceId);
        await this.look();
    }

    private async bytesOf(sha: string): Promise<Result<Uint8Array>> {
        const picked = this.chosen.get(sha);
        if (picked) return ok(picked.bytes);
        const file = this.listed.get(sha);
        if (!file || !this.deps || !this.root) return err('scribe-file-changed');
        const read = await readBounded(this.deps, this.root, file, MAX_SCRIBE_BYTES);
        return read.kind === 'read' && read.sha256 === sha ? ok(read.bytes) : err('scribe-file-changed');
    }

    /** The words the import itself writes into a note. */
    private noteText(): ImportEnv['text'] {
        const t = this.plugin.t.scribe;
        return { unread: t.unreadPage, declined: t.declinedPage, newReading: t.newReading, picture: t.pagePicture, openFull: t.openFull, aiRead: t.aiRead };
    }

    private env(read: ImportEnv['read'], open: Map<string, ScribePictures> = new Map()): ImportEnv {
        return {
            record: this.record, notes: this.notes, hash: hashText, read,
            pictures: async (sha) => {
                const known = open.get(sha);
                if (known) return ok(known);
                const bytes = await this.bytesOf(sha);
                if (!bytes.ok) return bytes;
                const opened = await openScribePdf(bytes.value);
                if (!opened.ok) return err(opened.error);
                open.set(sha, opened.value.pictures);
                return ok(opened.value.pictures);
            },
            style: this.plugin.settings.kindleHighlightStyle, cover: this.plugin.settings.kindleIncludeCoverImage,
            now: () => Date.now(), text: this.noteText(),
        };
    }

    private planEnv(): PlanEnv {
        return { record: this.record, notes: this.notes, hash: hashText, text: this.noteText() };
    }

    /** The note's text, also after the person has moved it. */
    private readonly noteContent = async (path: string, sourceId: string, kind: 'book' | 'notebook', blocks: ReadonlyArray<{ id: string }>): Promise<{ path: string; content: string } | null> => {
        const at = await noteOf(this.notes, { notePath: path, blocks }, sourceId, kind);
        return at === null ? null : { path: at, content: await this.notes.read(at) };
    };

    plan(source: WaitingSource, into?: string): Promise<Result<SourcePlan>> {
        return planSource(this.planEnv(), source.sourceId, source.files, into);
    }

    /** Notes of this book from another importer, asked about before a first note is made. */
    others(source: WaitingSource): Promise<string[]> {
        return source.kind === 'book' && !source.hasNote ? this.notes.others(source.sourceId.slice('book-'.length)) : Promise.resolve([]);
    }

    /** Import one book or notebook. The person started this. `again`: only these blocks, with another AI. */
    async run(source: WaitingSource, signal?: AbortSignal, onProgress?: (done: number, total: number) => void, into?: string, again?: ReadAgain): Promise<Result<ImportReport>> {
        if (this.ownership() === 'none' && this.watches()) await this.claim();
        const result = await this.exclusive(async (): Promise<Result<ImportReport>> => {
            const open = new Map<string, ScribePictures>();
            try {
                const plan = await this.plan(source, into);
                if (!plan.ok) return err(plan.error);
                const read: ImportEnv['read'] = again?.ai.read ?? ((picture, kind, s) => this.ai.read(picture, kind, s));
                const wanted = again ? onlyBlocks(plan.value, new Set(again.blocks), again.pictures) : plan.value;
                return await runSource(this.env(read, open), wanted, signal, onProgress);
            } catch (e) {
                logger.error('Scribe', 'The import failed', e);
                return err('scribe-write-failed');
            } finally {
                for (const pictures of open.values()) pictures.close();
            }
        });
        if (result.ok && result.value.unread === 0 && result.value.declined.length === 0 && !again?.unreadElsewhere) for (const file of source.files) this.chosen.delete(file.sha);
        await this.look();
        return result;
    }

    /** Move the offered copies to the bin. Returns the names that could not be moved. */
    async tidy(listed: readonly string[]): Promise<Result<{ moved: number; left: string[] }>> {
        const trash = systemTrash();
        const deps = this.deps;
        if (!trash || !deps) return err('scribe-trash-failed');
        const result = await this.exclusive(async () => {
            // Another computer may own the folder by now, or another folder be set.
            await this.readFolder(emptyState());
            const loaded = await this.record.load();
            if (!loaded.ok) return err<{ moved: number; left: string[] }>(loaded.error);
            const offered = await removable(loaded.value, this.folder, this.noteContent, hashText, this.notes.resolve);
            let moved = 0;
            const left: string[] = [];
            // Only the copies the person was shown.
            for (const file of offered.filter((f) => listed.includes(f.sha))) {
                const done = this.root ? await moveToBin(deps, this.root, file, trash) : err('scribe-file-changed');
                if (done.ok) moved++; else left.push(file.name);
            }
            return ok({ moved, left });
        });
        await this.look();
        return result;
    }
}

export function createScribeRuntime(plugin: AIOrganiserPlugin): ScribeRuntime | null {
    return scribeActive(plugin.settings) ? new ScribeRuntime(plugin, nodeDeps()) : null;
}
