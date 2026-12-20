import { Notice, TFile, type App } from 'obsidian';
import { logger } from '../../utils/logger';

/**
 * Open a note that should already be there; `missing` is said when it is not, or cannot be opened. `openLinkText` CREATES an empty note when
 * the path is gone (a meeting note is renamed once its summary is written), so a remembered path must never be opened that way.
 */
export async function openExistingNote(app: App, path: string, missing: string, heading?: string): Promise<boolean> {
    const file = app.vault.getAbstractFileByPath(path);
    try {
        if (file instanceof TFile) { await app.workspace.getLeaf(false).openFile(file, heading ? { eState: { subpath: `#${heading}` } } : undefined); return true; }
    } catch (e) {
        logger.warn('PlaudImport', 'A note could not be opened', e);
    }
    new Notice(missing, 6000);
    return false;
}

/** Open the note a link text points to (as a report line names it), never creating it: a link that resolves to nothing says `missing`. */
export function openLinkedNote(app: App, link: string, from: string, missing: string): Promise<boolean> {
    const path = app.metadataCache.getFirstLinkpathDest(link, from)?.path;
    if (!path) { new Notice(missing, 6000); return Promise.resolve(false); }
    return openExistingNote(app, path, missing);
}
