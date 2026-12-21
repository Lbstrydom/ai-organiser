/**
 * "New folder" in the filing window: the pure rules that turn what the person typed into the path of a folder that does not exist yet.
 * Nothing here touches the vault. The path must lie inside one of the PARA roots (so a typo never makes a folder at the top of the vault),
 * must not be, or sit inside, a protected, inbox, Later or Feeds folder, and must not exist already. A refusal carries a stable code
 * that is also a guidance code (`GUIDANCE_CODES`), so the window can say what to do next.
 */
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';

export type NewFolderRefusal =
    | 'new-folder-empty'
    | 'new-folder-invalid'
    | 'new-folder-no-roots'
    | 'new-folder-outside-roots'
    | 'new-folder-off-limits'
    | 'new-folder-exists';

export interface NewFolderRules {
    /** The PARA root folders (a root that does not exist in the vault is ignored) */
    roots: readonly string[];
    protectedFolders: readonly string[];
    inbox: readonly string[];
    later: string;
    /** The Feeds root and its destinations */
    feeds: readonly string[];
    /** What exists at a path (found without regard to case): the vault's own spelling and whether it is a folder (else a file), or null */
    resolve(path: string): { path: string; folder: boolean } | null;
}

export interface NewFolderPlan {
    /** The cleaned full path of the folder to make */
    path: string;
    /** The part of the path that exists already (the root, or a folder under it) */
    existing: string;
    /** The part that does not exist yet, as typed after `existing` (no leading slash) */
    fresh: string;
    /** Each level to create, shallowest first */
    missing: string[];
}

/** The most the typed path may hold: a vault is not a place for a path that long, and a long one is a typo or an attack on the file system */
export const MAX_SEGMENTS = 12;
export const MAX_PATH_CHARS = 400;
export const MAX_SEGMENT_CHARS = 120;

export type NewFolderResult = { ok: true; plan: NewFolderPlan } | { ok: false; reason: NewFolderRefusal };

/** Characters Obsidian cannot hold in a folder name (and the backslash, which is a separator here) */
const FORBIDDEN = /[\\:*?"<>|#^[\]]/g;

/** One segment, cleaned: forbidden characters removed, spaces and dots trimmed from both ends */
function cleanSegment(raw: string): string {
    return raw.replace(FORBIDDEN, '').replace(/^[\s.]+|[\s.]+$/g, '');
}

/** What was typed, as a clean path of segments, or null when it climbs out of the vault or names a drive or the root */
export function cleanTypedPath(typed: string): string | null {
    const text = typed.trim().replaceAll('\\', '/');
    if (text.startsWith('/') || /^[a-zA-Z]:/.test(text)) return null;
    const raw = text.split('/');
    if (raw.some((s) => s.trim() === '..')) return null;
    return raw.map(cleanSegment).filter((s) => s !== '').join('/');
}

export function planNewFolder(typed: string, rules: NewFolderRules): NewFolderResult {
    if (typed.trim() === '') return { ok: false, reason: 'new-folder-empty' };
    if (typed.trim().length > MAX_PATH_CHARS) return { ok: false, reason: 'new-folder-invalid' };
    const path = cleanTypedPath(typed);
    if (path === null) return { ok: false, reason: 'new-folder-invalid' };
    if (path === '') return { ok: false, reason: 'new-folder-empty' };
    const typedSegments = path.split('/');
    if (typedSegments.length > MAX_SEGMENTS || path.length > MAX_PATH_CHARS || typedSegments.some((s) => s.length > MAX_SEGMENT_CHARS)) return { ok: false, reason: 'new-folder-invalid' };
    const roots = rules.roots.map(normalisePath).filter((r) => r !== '' && rules.resolve(r)?.folder === true);
    if (roots.length === 0) return { ok: false, reason: 'new-folder-no-roots' };
    if (!roots.some((r) => isInsideOrEqual(path, r))) return { ok: false, reason: 'new-folder-outside-roots' };
    const limits = [...rules.protectedFolders, ...rules.inbox, rules.later, ...rules.feeds].map(normalisePath).filter((p) => p !== '');
    // Inside one of them, or holding one of them: a folder made here would contain or become a place the plugin guards.
    if (limits.some((l) => isInsideOrEqual(path, l) || isInsideOrEqual(l, path))) return { ok: false, reason: 'new-folder-off-limits' };
    const here = rules.resolve(path);
    if (here !== null) return { ok: false, reason: here.folder ? 'new-folder-exists' : 'new-folder-invalid' };
    // Each level that exists takes the vault's own spelling; the levels after the first missing one are new, as typed.
    const missing: string[] = [];
    let existing = '';
    let current = '';
    for (const seg of path.split('/')) {
        const next = current ? `${current}/${seg}` : seg;
        const real = missing.length === 0 ? rules.resolve(next) : null;
        // A file where a folder level should be cannot be a parent
        if (real !== null && !real.folder) return { ok: false, reason: 'new-folder-invalid' };
        if (real !== null) { existing = real.path; current = real.path; } else { missing.push(next); current = next; }
    }
    const full = current;
    return { ok: true, plan: { path: full, existing, fresh: missing.length > 0 ? full.slice(existing === '' ? 0 : existing.length + 1) : '', missing } };
}
