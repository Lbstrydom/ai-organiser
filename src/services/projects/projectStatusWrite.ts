/**
 * The one write behind the project status button: the note's `status`, nothing else. A one-line value is replaced in
 * place (or added at the end of the properties), so nothing else the person wrote is re-written. A status written as a
 * list or left empty goes through Obsidian's own property writer instead. Protected folders are never written.
 */
import { App, TFile } from 'obsidian';
import { err, ok, type Result } from '../../core/result';
import { assertWritableActive, PROTECTED_PATH_ERROR } from '../../core/protectedPaths';
import { insertFrontmatterKeys, replaceFrontmatterScalar } from '../../utils/frontmatterKeys';
import { saveOpenViews, untilViewsShow } from '../../utils/frontmatterUtils';
import { logger } from '../../utils/logger';

/** The text with `status` set, or null when a line edit cannot do it. */
export function withStatus(text: string, status: string): string | null {
    const replaced = replaceFrontmatterScalar(text, 'status', () => true, status);
    if (replaced.ok) return replaced.value;
    const inserted = insertFrontmatterKeys(text, [['status', status]]);
    return inserted.ok ? inserted.value.text : null;
}

export async function setProjectStatus(app: App, file: TFile, status: string): Promise<Result<void>> {
    if (!assertWritableActive('modify', file.path).ok) return err(PROTECTED_PATH_ERROR);
    try {
        await saveOpenViews(app, file);
        let lineEdit = true;
        await app.vault.process(file, (current) => {
            // The note may have moved into a protected folder during the wait
            if (!assertWritableActive('modify', file.path).ok) return current;
            const next = withStatus(current, status);
            lineEdit = next !== null;
            return next ?? current;
        });
        if (!lineEdit) await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
            if (assertWritableActive('modify', file.path).ok) fm.status = status;
        });
        if (!assertWritableActive('modify', file.path).ok) return err(PROTECTED_PATH_ERROR);
        await untilViewsShow(app, file);
        return ok(undefined);
    } catch (e) {
        logger.error('Projects', `Status not saved for ${file.path}`, e);
        return err('project-status-not-saved');
    }
}
