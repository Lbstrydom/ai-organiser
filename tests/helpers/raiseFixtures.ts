/** One row, one person and one inbox file, as the review window, the person picker and the waiting page get them. */
import type { ReviewRow } from '../../src/services/meetingPipeline/reviewModel';
import type { PersonEntry } from '../../src/services/rhythm/personNotes';
import type { ScanFile } from '../../src/services/filing/inboxScan';

const DAY_BEFORE = new Date('2026-12-17T12:00:00').getTime() - 86400000;

export const reviewRow = (key: string, text: string, state: string, ownerKind: string, heading = 'Louis'): ReviewRow => ({ key, line: { text, heading, blockId: key } as never, fingerprint: key, state: state as never, ownerKind: ownerKind as never, selectable: state === 'open' });
export const personEntry = (path: string, aliases: string[] = []): PersonEntry => ({ path, name: path.split('/').pop()!.replace(/\.md$/, ''), aliases, folder: path.slice(0, path.lastIndexOf('/')) });
export const scanFile = (path: string, fm: Record<string, unknown> | undefined = {}, over: Partial<ScanFile> = {}): ScanFile => ({
    path, basename: path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, ''), ctime: DAY_BEFORE, mtime: DAY_BEFORE, frontmatter: fm, hasHandoff: false, ...over,
});
