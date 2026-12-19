/** After a note is filed from the page: the next row that can be filed, following the page's own order across every group. */
import { PROCESS_GROUPS, type ProcessGroupResult } from '../process/processProjection';

export function nextToFile(groups: readonly ProcessGroupResult[], currentPath: string): string | null {
    const paths: string[] = [];
    for (const group of PROCESS_GROUPS) {
        const found = groups.find((g) => g.group === group);
        for (const item of found?.items ?? []) if (item.actions.includes('file') && item.path) paths.push(item.path);
    }
    const at = paths.indexOf(currentPath);
    return at === -1 ? (paths[0] ?? null) : (paths[at + 1] ?? null);
}
