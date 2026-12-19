/** After a note is filed from the page: the next row that can be filed, in the order the window was opened with. */
import { PROCESS_GROUPS, type ProcessGroupResult } from '../process/processProjection';

/** The paths of every row that can be filed, in the page's own order across every group. */
export function filingOrder(groups: readonly ProcessGroupResult[]): string[] {
    const paths: string[] = [];
    for (const group of PROCESS_GROUPS) {
        const found = groups.find((g) => g.group === group);
        for (const item of found?.items ?? []) if (item.actions.includes('file') && item.path) paths.push(item.path);
    }
    return paths;
}

/**
 * The first row after `current` in `order` (taken when the window opened) that the page still lists as fileable, or null. The page is
 * read again after every filing and no longer lists the note just filed, so the position comes from the old order, never from the new page.
 */
export function nextToFile(order: readonly string[], current: string, groups: readonly ProcessGroupResult[]): string | null {
    const still = new Set(filingOrder(groups));
    const at = order.indexOf(current);
    for (const path of at === -1 ? order : order.slice(at + 1)) if (path !== current && still.has(path)) return path;
    return null;
}
