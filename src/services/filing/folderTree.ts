/**
 * The folder browser in the filing window: the tree built from the folders the "Other folder" list already offers (`otherFolders`), so a
 * folder that list hides (protected, inbox, kept out) is not in the tree and can never be browsed to. Pure: nothing here reads the vault.
 * A folder's parent in the tree is its nearest *offered* ancestor, so a level skipped because it is not offered shows as a longer name.
 */
import { normalisePath } from '../../core/protectedPaths';

export interface FolderTree {
    /** Offered folders with no offered ancestor, naturally sorted */
    roots: string[];
    /** Folder -> its offered direct children (nearest offered descendant), naturally sorted; a folder with none is absent */
    children: Map<string, string[]>;
    /** Folder -> its parent in the tree (absent for a root) */
    parent: Map<string, string>;
}

export interface Crumb {
    path: string;
    /** What the crumb says: the folder's name below the previous crumb (the whole path for the first) */
    label: string;
}

/** Numbers compare as numbers ("2 Areas" before "10 Archive"), letters without regard to case */
export function naturalCompare(a: string, b: string): number {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
}

export function buildFolderTree(folders: readonly string[]): FolderTree {
    const offered = new Set(folders.map(normalisePath).filter((f) => f !== ''));
    const children = new Map<string, string[]>();
    const parent = new Map<string, string>();
    const roots: string[] = [];
    for (const folder of offered) {
        let up = folder;
        let found: string | null = null;
        while (up.includes('/')) {
            up = up.slice(0, up.lastIndexOf('/'));
            if (offered.has(up)) { found = up; break; }
        }
        if (found === null) { roots.push(folder); continue; }
        parent.set(folder, found);
        const list = children.get(found);
        if (list) list.push(folder); else children.set(found, [folder]);
    }
    roots.sort(naturalCompare);
    for (const list of children.values()) list.sort(naturalCompare);
    return { roots, children, parent };
}

/** The direct children of a level: the roots at the top (`null`) */
export function childrenOf(tree: FolderTree, level: string | null): string[] {
    return level === null ? tree.roots : (tree.children.get(level) ?? []);
}

/** A folder's name as shown inside its level: the path below the level (the whole path at the top) */
export function nameWithin(folder: string, level: string | null): string {
    return level !== null && folder.startsWith(`${level}/`) ? folder.slice(level.length + 1) : folder;
}

/** The crumbs from the top down to a folder, not counting "Top" (the caller draws that): one per offered folder on the way */
export function breadcrumbs(tree: FolderTree, level: string | null): Crumb[] {
    const chain: string[] = [];
    for (let at = level; at !== null && at !== undefined; at = tree.parent.get(at) ?? null) chain.unshift(at);
    return chain.map((path, i) => ({ path, label: nameWithin(path, i === 0 ? null : chain[i - 1]) }));
}

/** Where a level that is no longer offered falls back to: itself when still offered, else null (the top) */
export function validLevel(tree: FolderTree, level: string | null): string | null {
    return level !== null && (tree.parent.has(level) || tree.roots.includes(level)) ? level : null;
}
