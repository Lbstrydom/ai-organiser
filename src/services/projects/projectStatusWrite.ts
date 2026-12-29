/**
 * The one write behind the project status button: the note's `status`, nothing else. A one-line value is replaced in
 * place (or added at the end of the properties), so nothing else the person wrote is re-written. A status written as a
 * list or left empty goes through Obsidian's own property writer instead. Protected folders are never written.
 */
import { App, TFile } from 'obsidian';
import { err, ok, type Result } from '../../core/result';
import { assertWritableActive, PROTECTED_PATH_ERROR } from '../../core/protectedPaths';
import { insertFrontmatterKeys, readFrontmatterRecord, replaceFrontmatterScalar, yamlScalar } from '../../utils/frontmatterKeys';
import { saveOpenViews, untilViewsShow } from '../../utils/frontmatterUtils';
import { logger } from '../../utils/logger';

/** The text with `status` set, or null when a line edit cannot do it. */
export function withStatus(text: string, status: string): string | null {
    const replaced = replaceFrontmatterScalar(text, 'status', () => true, status);
    if (replaced.ok) return replaced.value;
    const inserted = insertFrontmatterKeys(text, [['status', status]]);
    return inserted.ok ? inserted.value.text : overEmptyOrList(text, status);
}

/** An empty or list `status`: its own lines give way to one line. Null unless every other property reads as before. */
function overEmptyOrList(text: string, status: string): string | null {
    const before = readFrontmatterRecord(text);
    const lines = text.split('\n');
    const close = lines.findIndex((l, i) => i > 0 && /^(?:---|\.\.\.)[ \t]*\r?$/.test(l));
    const at = lines.findIndex((l, i) => i > 0 && i < close && /^status[ \t]*:/.test(l));
    if (!before || at === -1) return null;
    let end = at + 1;
    // A blank line inside the list belongs to it; one after it does not
    for (let i = end; i < close && /^(?:[ \t]|-(?:\s|$)|\r?$)/.test(lines[i]); i++) if (lines[i].trim() !== '') end = i + 1;
    lines.splice(at, end - at, `status: ${yamlScalar(status)}${lines[at].endsWith('\r') ? '\r' : ''}`);
    const out = lines.join('\n');
    const after = readFrontmatterRecord(out);
    const others = (record: Record<string, unknown>): string => JSON.stringify({ ...record, status: undefined });
    return after?.status === status && others(after) === others(before) ? out : null;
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
