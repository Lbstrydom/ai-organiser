/**
 * Errors: `changed` (another note is open by then, or the clicked one is gone), `open-failed`, `run-failed`.
 *
 * Show the clicked note, then run something on it. For actions that write in the text, stand beside the note or take their context from
 * it. What runs reads the open note, so it runs only while the clicked note IS the open one: that is checked after every wait, and the
 * run follows the last check at once. When something else is open by then, nothing runs.
 */
import { MarkdownView, type App, type TFile, type WorkspaceLeaf } from 'obsidian';
import { err, ok, type Result } from '../core/result';
import { logger } from '../utils/logger';
import { uncoverWorkspace } from './utils/uncoverWorkspace';

export interface OpenNeeds {
    /** The command only works while the note is being edited, not in reading view. */
    readonly editing: boolean;
    /** The command can run now. */
    readonly ready: () => boolean;
}

/** The leaf that already has this note, also one Obsidian has not loaded yet; the one used last goes first. */
function leafOf(app: App, file: TFile): WorkspaceLeaf | null {
    const has = (leaf: WorkspaceLeaf): boolean => leaf.getViewState().state?.file === file.path;
    const recent = app.workspace.getMostRecentLeaf();
    if (recent && has(recent)) return recent;
    return app.workspace.getLeavesOfType('markdown').find(has) ?? null;
}

const viewOf = (leaf: WorkspaceLeaf, file: TFile): MarkdownView | null => (leaf.view instanceof MarkdownView && leaf.view.file === file ? leaf.view : null);

/** A note that was not open has its cursor before the first character: an insert there would stand above the properties. */
function cursorToEnd(view: MarkdownView): void {
    const { editor } = view;
    const at = editor.getCursor();
    if (at.line !== 0 || at.ch !== 0) return;
    const line = Math.max(0, editor.lineCount() - 1);
    editor.setCursor({ line, ch: editor.getLine(line).length });
    // The person sees the start of the note, as when they open it themselves
    editor.scrollTo(null, 0);
}

export async function openThenRun(app: App, file: TFile, needs: OpenNeeds, run: () => void): Promise<Result<void>> {
    const { workspace, vault } = app;
    const same = (): boolean => vault.getAbstractFileByPath(file.path) === file;
    const before = workspace.getActiveFile();
    try {
        if (!same()) return err('changed');
        let leaf = leafOf(app, file);
        // Nobody has put a cursor in a note that is loaded only now, or that was open for reading
        let fresh = !leaf || leaf.isDeferred;
        if (leaf) await leaf.loadIfDeferred();
        else {
            const target = workspace.getLeaf(false);
            await target.openFile(file, { active: true });
            leaf = target;
        }
        // Somebody may have closed the tab, or gone to another note, which is then left alone
        const now = workspace.getActiveFile();
        if (!same() || !viewOf(leaf, file) || (now !== before && now !== file)) return err('changed');
        workspace.setActiveLeaf(leaf, { focus: true });
        if (needs.editing && viewOf(leaf, file)?.getMode() !== 'source') {
            fresh = true;
            const state = leaf.getViewState();
            await leaf.setViewState({ ...state, state: { ...state.state, mode: 'source' } }, { focus: true });
        }
        if (!same() || !viewOf(leaf, file) || workspace.getActiveFile() !== file || !needs.ready()) return err('changed');
        const view = viewOf(leaf, file);
        if (fresh && view) cursorToEnd(view);
        uncoverWorkspace(app);
    } catch (e) {
        logger.error('Menu', 'A note could not be opened for its action', e);
        return err('open-failed');
    }
    try {
        run();
        return ok(undefined);
    } catch (e) {
        logger.error('Menu', 'An action failed on the note it opened', e);
        return err('run-failed');
    }
}
