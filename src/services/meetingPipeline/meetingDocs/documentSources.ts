/**
 * Which files may be read, and reading them. A file in a protected or kept-out folder is refused before a byte is read, however
 * it was reached (another letter case, a link or a junction). Files outside the vault come from the system dialog only and are
 * read, never written, moved or copied. A Google link is only turned into the address the person's browser opens.
 */
import { CAPTURE_MAX_ATTACHMENT_MB_CEILING } from '../../captureInbox/captureConfig';
import { err, ok, type Result } from '../../../core/result';
import { resolveProtectedFolders } from '../../../core/protectedPaths';
import { desktopRequire } from '../../../utils/desktopRequire';
import { pathExclusion } from '../../captureInbox/capturePolicy';
import type { SweepPolicy } from '../../inboxSweep/sweepGuard';

export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;
/** A pasted or dropped picture: the same ceiling as a capture-inbox attachment (25 MB). A bigger one is turned away before it is read. */
export const MAX_PASTED_PICTURE_BYTES = CAPTURE_MAX_ATTACHMENT_MB_CEILING * 1024 * 1024;
export const PICTURE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];
/** Suggested when they lie near a recording: a text or Markdown file there is a note, so those are never suggested. */
export const DOCUMENT_EXTENSIONS = ['pptx', 'docx', 'pdf', 'xlsx', ...PICTURE_EXTENSIONS];
export const POINTER_EXTENSIONS = ['gslides', 'gdoc'];
/** Obsidian shares four file-reading slots with everything else, so at most this many reads may be left hanging. */
export const MAX_HUNG_READS = 2;
const PORTION = 1024 * 1024;

const extensionOf = (name: string): string => name.split('.').pop()?.toLowerCase() ?? '';

// ---- Google -----------------------------------------------------------------------------------------------------------------

export interface GoogleDocument {
    kind: 'slides' | 'docs';
    id: string;
    downloadUrl: string;
}

const googleDocument = (kind: 'slides' | 'docs', id: string): GoogleDocument => ({
    kind,
    id,
    downloadUrl: kind === 'slides'
        ? `https://docs.google.com/presentation/d/${id}/export/pptx`
        : `https://docs.google.com/document/d/${id}/export?format=docx`,
});

const GOOGLE_ID = /^[A-Za-z0-9_-]{10,200}$/;

/** A link to Google Slides or Docs; anything else is null. */
export function parseGoogleLink(input: string): GoogleDocument | null {
    let url: URL;
    try { url = new URL(input.trim()); } catch { return null; }
    if (url.protocol !== 'https:' || url.hostname !== 'docs.google.com' || url.port !== '' || url.username !== '') return null;
    const m = /^\/(?:u\/\d+\/)?(presentation|document)\/(?:u\/\d+\/)?d\/([^/]+)(?:\/|$)/.exec(url.pathname);
    if (!m || !GOOGLE_ID.test(m[2])) return null;
    return googleDocument(m[1] === 'presentation' ? 'slides' : 'docs', m[2]);
}

/** The pointer file Drive for desktop keeps in place of a Google document. */
export function parsePointer(name: string, content: string): GoogleDocument | null {
    const ext = extensionOf(name);
    if (!POINTER_EXTENSIONS.includes(ext)) return null;
    let data: unknown;
    try { data = JSON.parse(content); } catch { return null; }
    const { doc_id: id, url } = (data ?? {}) as { doc_id?: unknown; url?: unknown };
    if (typeof id === 'string' && GOOGLE_ID.test(id)) return googleDocument(ext === 'gslides' ? 'slides' : 'docs', id);
    return typeof url === 'string' ? parseGoogleLink(url) : null;
}

// ---- suggestions ------------------------------------------------------------------------------------------------------------

export interface SuggestionCandidate { path: string; name: string; mtime: number }

export const SUGGESTION_DAYS = 2;
export const MAX_SUGGESTIONS = 10;

/** Documents lying near a recording: names and dates only, newest first. A file claimed as a transcript is not one. */
export function suggestDocuments(files: readonly SuggestionCandidate[], recordedMs: number, claimed: ReadonlySet<string>): SuggestionCandidate[] {
    const span = SUGGESTION_DAYS * 86_400_000;
    return files
        .filter((f) => [...DOCUMENT_EXTENSIONS, ...POINTER_EXTENSIONS].includes(extensionOf(f.name)) && !claimed.has(f.path) && Math.abs(f.mtime - recordedMs) <= span)
        .sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))
        .slice(0, MAX_SUGGESTIONS);
}

// ---- reading ----------------------------------------------------------------------------------------------------------------

/** The disk, desktop only. */
export interface DiskPort {
    realpath(path: string): Promise<string>;
    size(path: string): Promise<number>;
    /** Last modified, ms since the epoch */
    mtime?(path: string): Promise<number>;
    /** The whole file, read in portions; `stop` is asked before each one. */
    read(path: string, stop: () => boolean): Promise<Uint8Array>;
    relative(from: string, to: string): string;
    isAbsolute(path: string): boolean;
    join(a: string, b: string): string;
    sep: string;
}

export function nodeDisk(): DiskPort | null {
    const fs = desktopRequire<typeof import('fs')>('fs');
    const path = desktopRequire<typeof import('path')>('path');
    if (!fs || !path) return null;
    return {
        realpath: (p) => new Promise((resolve, reject) => fs.realpath.native(p, (e, r) => (e ? reject(e) : resolve(r)))),
        size: async (p) => (await fs.promises.stat(p)).size,
        mtime: async (p) => (await fs.promises.stat(p)).mtimeMs,
        read: async (p, stop) => {
            const handle = await fs.promises.open(p, 'r');
            try {
                const chunks: Uint8Array[] = [];
                let total = 0;
                for (;;) {
                    if (stop()) throw new Error('stopped');
                    const chunk = new Uint8Array(PORTION);
                    const { bytesRead } = await handle.read(chunk, 0, PORTION, total);
                    if (bytesRead === 0) break;
                    total += bytesRead;
                    if (total > MAX_DOCUMENT_BYTES) throw new Error('too-large');
                    chunks.push(chunk.subarray(0, bytesRead));
                }
                const out = new Uint8Array(total);
                let at = 0;
                for (const c of chunks) { out.set(c, at); at += c.length; }
                return out;
            } finally {
                await handle.close();
            }
        },
        relative: (from, to) => path.relative(from, to),
        isAbsolute: (p) => path.isAbsolute(p),
        join: (a, b) => path.join(a, b),
        sep: path.sep,
    };
}

export interface VaultPort {
    /** The vault's folder on disk; null when it has none. */
    basePath(): string | null;
    size(path: string): number | null;
    read(path: string): Promise<ArrayBuffer>;
}

export interface SourceFile {
    name: string;
    /** Set when the file is in the vault. */
    vaultPath?: string;
    /** For a file outside the vault, when the disk can say */
    mtime?: number;
    bytes: Uint8Array;
}

export class DocumentSources {
    /** Reads started and not yet ended, a cancelled one that hangs included; vault and outside counted apart. */
    private readonly reading = { vault: 0, disk: 0 };

    constructor(private readonly vault: VaultPort, private readonly disk: () => DiskPort | null, private readonly policy: () => SweepPolicy, private readonly maxBytes = MAX_DOCUMENT_BYTES) {}

    async fromVault(path: string, signal: AbortSignal = new AbortController().signal): Promise<Result<SourceFile>> {
        return this.bounded('vault', signal, () => this.readVault(path, signal));
    }

    /** A read that hangs in the system cannot be stopped, so its place is given back only when it really ends. */
    private async bounded(where: 'vault' | 'disk', signal: AbortSignal, read: () => Promise<Result<SourceFile>>): Promise<Result<SourceFile>> {
        // Already cancelled: nothing is started, so nothing can be left hanging.
        if (signal.aborted) return err('meeting-docs-cancelled');
        if (this.reading[where] >= MAX_HUNG_READS) return err('meeting-docs-folder-stuck');
        this.reading[where]++;
        const work = read()
            .catch((): Result<SourceFile> => err('meeting-docs-unreadable'))
            .finally(() => { this.reading[where]--; });
        let stopped: (() => void) | undefined;
        const aborted = new Promise<null>((resolve) => {
            const listener = (): void => resolve(null);
            stopped = () => signal.removeEventListener('abort', listener);
            // The read may have cancelled itself before the listener is on.
            if (signal.aborted) resolve(null); else signal.addEventListener('abort', listener, { once: true });
        });
        const got = await Promise.race([work, aborted]);
        stopped?.();
        // A cancelled read is left behind and its result ignored.
        return got ?? err('meeting-docs-cancelled');
    }

    private async readVault(path: string, signal: AbortSignal): Promise<Result<SourceFile>> {
        if (pathExclusion(path, this.policy()) !== null) return err('meeting-docs-kept-out');
        const disk = this.disk();
        const base = this.vault.basePath();
        if (disk && base !== null) {
            try {
                const real = await disk.realpath(disk.join(base, path));
                if (await this.realPathKeptOut(disk, base, real)) return err('meeting-docs-kept-out');
            } catch {
                return err('meeting-docs-unreadable');
            }
        }
        const size = this.vault.size(path);
        if (size === null) return err('meeting-docs-unreadable');
        const name = path.split('/').pop() ?? path;
        if (POINTER_EXTENSIONS.includes(extensionOf(name))) return err('meeting-docs-pointer-file');
        if (size > this.maxBytes) return err('meeting-docs-too-large');
        try {
            // Cancelled while the checks ran: the read, which could hang, is not started.
            if (signal.aborted) return err('meeting-docs-cancelled');
            const bytes = new Uint8Array(await this.vault.read(path));
            // The listed size can be behind what is on disk (a file still syncing), so what was read is checked too.
            if (bytes.length > this.maxBytes) return err('meeting-docs-too-large');
            if (bytes.length === 0) return err('meeting-docs-unreadable');
            return ok({ name, vaultPath: path, bytes });
        } catch {
            return err(signal.aborted ? 'meeting-docs-cancelled' : 'meeting-docs-unreadable');
        }
    }

    /** A pasted or dropped file, held in memory. */
    fromBytes(name: string, bytes: Uint8Array): Result<SourceFile> {
        if (bytes.length > this.maxBytes) return err('meeting-docs-too-large');
        const picture = PICTURE_EXTENSIONS.includes(extensionOf(name));
        if (picture && bytes.length > MAX_PASTED_PICTURE_BYTES) return err('meeting-docs-picture-too-large');
        if (bytes.length === 0) return err(picture ? 'meeting-docs-picture-unreadable' : 'meeting-docs-unreadable');
        if (POINTER_EXTENSIONS.includes(extensionOf(name))) return err('meeting-docs-pointer-file');
        return ok({ name, bytes });
    }

    /** A file the system dialog returned. */
    async fromDisk(path: string, signal: AbortSignal): Promise<Result<SourceFile>> {
        const disk = this.disk();
        if (!disk) return err('meeting-docs-unreadable');
        const name = path.split(/[\\/]/).pop() ?? path;
        if (POINTER_EXTENSIONS.includes(extensionOf(name))) return err('meeting-docs-pointer-file');
        return this.bounded('disk', signal, () => this.readOutside(disk, path, name, signal));
    }

    private async readOutside(disk: DiskPort, path: string, name: string, signal: AbortSignal): Promise<Result<SourceFile>> {
        try {
            const real = await disk.realpath(path);
            const base = this.vault.basePath();
            if (base !== null) {
                if (await this.realPathKeptOut(disk, base, real)) return err('meeting-docs-kept-out');
                const inVault = inside(disk, base, path) ?? inside(disk, await disk.realpath(base), real);
                if (inVault !== null) return await this.bounded('vault', signal, () => this.readVault(inVault, signal));
            }
            if (await disk.size(real) > this.maxBytes) return err('meeting-docs-too-large');
            const bytes = await disk.read(real, () => signal.aborted);
            // It can have grown since its size was asked.
            if (bytes && bytes.length > this.maxBytes) return err('meeting-docs-too-large');
            if (bytes.length === 0) return err('meeting-docs-unreadable');
            const mtime = await disk.mtime?.(real).catch(() => undefined); // its date is a bonus: without it the file still counts
            return ok({ name, bytes, ...(mtime === undefined ? {} : { mtime }) });
        } catch {
            return err(signal.aborted ? 'meeting-docs-cancelled' : 'meeting-docs-unreadable');
        }
    }

    /** Where the file really is: inside a kept-out folder of the vault, also one that is itself a link to somewhere else. */
    private async realPathKeptOut(disk: DiskPort, base: string, real: string): Promise<boolean> {
        const policy = this.policy();
        const own = inside(disk, await disk.realpath(base), real);
        if (own !== null && pathExclusion(own, policy) !== null) return true;
        const folders = [...resolveProtectedFolders(policy.protectedFolders), ...policy.excludedFolders];
        for (const folder of folders.filter((f) => f.trim() !== '')) {
            let resolved: string;
            try { resolved = await disk.realpath(disk.join(base, folder)); } catch (e) {
                if ((e as { code?: string }).code === 'ENOENT') continue;
                throw e;
            }
            if (inside(disk, resolved, real) !== null) return true;
        }
        return false;
    }
}

/** The vault-style path of `file` below `folder`, or null when it is not below it. */
function inside(disk: DiskPort, folder: string, file: string): string | null {
    const rel = disk.relative(folder, file);
    if (rel === '' || rel === '..' || rel.startsWith(`..${disk.sep}`) || disk.isAbsolute(rel)) return null;
    return rel.split(disk.sep).join('/');
}
