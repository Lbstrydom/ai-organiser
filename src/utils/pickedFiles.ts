/**
 * The files outside the vault that the person chose on this computer. A path written in a note may come from somebody else, and only
 * opening `//server/file` already signs in to that server on Windows. So a path from a note is read again only when it is in this list,
 * which Obsidian keeps on the computer and never in the vault.
 */
import type { App } from 'obsidian';

const KEY = 'ai-organiser-picked-files';
const MAX_KEPT = 300;

function pickedFiles(app: App): string[] {
    const kept: unknown = app.loadLocalStorage(KEY);
    return Array.isArray(kept) ? kept.filter((p): p is string => typeof p === 'string') : [];
}

export function rememberPickedFile(app: App, path: string): void {
    app.saveLocalStorage(KEY, [path, ...pickedFiles(app).filter((p) => p !== path)].slice(0, MAX_KEPT));
}

export function wasPickedHere(app: App, path: string): boolean {
    return pickedFiles(app).includes(path);
}
