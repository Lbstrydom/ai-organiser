/**
 * Apply a user-selected title and folder suggestion to a note.
 *
 * The decision (`planSuggestionApply`) is a pure function; the checks and writes
 * (`applySuggestionPlan`) run over an injected port so a refusal can be proven to cause
 * zero writes. Every check runs BEFORE the first write: a refused title can no longer
 * leave the note already moved into a new folder.
 */
import { Result, ok, err } from '../core/result';
import { logger } from '../utils/logger';

export interface SuggestionInput {
    applyFolder?: boolean;
    folder?: string;
    applyTitle?: boolean;
    title?: string;
}

export interface SuggestionSource {
    path: string;
    name: string;
    parentPath: string;
}

export type SuggestionPlan =
    | { kind: 'noop' }
    | { kind: 'move'; finalFolder: string; finalPath: string };

export interface SuggestionApplyPort {
    /** True when something other than `source` already sits at `path`. */
    occupied(path: string, source: SuggestionSource): boolean;
    folderExists(path: string): boolean;
    /** Protected-folder check over the whole footprint of the move. */
    writable(paths: ReadonlyArray<string | { path: string; folder: boolean }>): boolean;
    referrersProtected(path: string): boolean;
    /** Re-checks protection at its own seam: 'protected' means nothing was created. */
    createFolder(path: string): Promise<'created' | 'protected'>;
    /** Re-checks the source and protection immediately before renaming: 'protected' means no rename. */
    renameFile(source: SuggestionSource, newPath: string): Promise<'renamed' | 'protected'>;
}

const join = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);
const sanitizeTitle = (title: string): string => title.replace(/[\\/:*?"<>|]/g, '-');

/** Obsidian reports the vault root as '/'; paths here use '' for it. */
const rootless = (folder: string): string => (folder === '/' ? '' : folder);

export function planSuggestionApply(rawSource: SuggestionSource, s: SuggestionInput): SuggestionPlan {
    const source: SuggestionSource = { ...rawSource, parentPath: rootless(rawSource.parentPath) };
    const folder = s.applyFolder && s.folder ? s.folder : undefined;
    const title = s.applyTitle && s.title ? s.title : undefined;
    if (folder === undefined && title === undefined) return { kind: 'noop' };

    const finalFolder = folder === undefined ? source.parentPath : rootless(folder);
    const finalName = title === undefined ? source.name : `${sanitizeTitle(title)}.md`;
    const finalPath = join(finalFolder, finalName);
    if (finalPath === source.path) return { kind: 'noop' };
    return { kind: 'move', finalFolder, finalPath };
}

export type SuggestionApplyError =
    | 'suggestion-collision'
    | 'suggestion-protected'
    | 'suggestion-folder-failed'
    | 'suggestion-rename-failed';

/** Check everything, then write: at most one folder creation and exactly one rename. */
export async function applySuggestionPlan(
    port: SuggestionApplyPort,
    source: SuggestionSource,
    suggestions: SuggestionInput,
): Promise<Result<'moved' | 'noop'>> {
    const plan = planSuggestionApply(source, suggestions);
    if (plan.kind === 'noop') return ok('noop');

    let needsFolder: boolean;
    try {
        if (port.occupied(plan.finalPath, source)) return err('suggestion-collision');
        // '' is the vault root: it always exists and is never created.
        needsFolder = plan.finalFolder !== '' && plan.finalFolder !== rootless(source.parentPath) && !port.folderExists(plan.finalFolder);
        // A file sits where the folder should go: refuse before any write.
        if (needsFolder && port.occupied(plan.finalFolder, source)) return err('suggestion-collision');
        const footprint: Array<string | { path: string; folder: boolean }> = [source.path, plan.finalPath];
        if (needsFolder) footprint.push({ path: plan.finalFolder, folder: false });
        if (!port.writable(footprint) || port.referrersProtected(source.path)) return err('suggestion-protected');
    } catch (e) {
        logger.warn('Core', 'Suggestion preflight failed', e);
        return err('suggestion-rename-failed');
    }

    if (needsFolder) {
        try {
            if ((await port.createFolder(plan.finalFolder)) === 'protected') return err('suggestion-protected');
        } catch (e) {
            logger.warn('Core', 'Suggestion folder could not be created', e);
            return err('suggestion-folder-failed');
        }
    }
    try {
        // A folder created above stays if this fails: it is empty, and the previous code left it too.
        if ((await port.renameFile(source, plan.finalPath)) === 'protected') return err('suggestion-protected');
    } catch (e) {
        logger.warn('Core', 'Suggestion rename failed', e);
        return err('suggestion-rename-failed');
    }
    return ok('moved');
}
