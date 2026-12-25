/**
 * On a phone or tablet the list of files lies over the notes. A menu row that was chosen in it, and that shows a note or a page, puts it
 * away, as Obsidian does when a file is tapped there. A list that the person pinned stands beside the notes and stays.
 */
import { Platform, type App } from 'obsidian';

export function uncoverWorkspace(app: App): void {
    if (!Platform.isMobile) return;
    const list = app.workspace.leftSplit as { collapsed?: boolean; isPinned?: boolean; collapse?: () => void } | null | undefined;
    if (list && !list.collapsed && !list.isPinned) list.collapse?.();
}
