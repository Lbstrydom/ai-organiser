/**
 * The importer's only contact with the source folder outside the vault. READ ONLY (the originals in Drive are never
 * touched): the reading itself is `localFolder/sourceFolder.ts`; this adds what the importer looks at and how it refuses.
 */
import type { Result } from '../../core/result';
import type { NodeDeps } from '../offload/fingerprint';
import { listFolder, type Listing } from '../localFolder/sourceFolder';
import { isImportableName, isTextCandidate, MAX_ENTRIES } from './importPolicy';

export { readBounded, outstandingReads, READ_DEADLINE_MS, MAX_STALLED_READS, type ListedFile, type Listing, type ReadOutcome } from '../localFolder/sourceFolder';

/** The text files at the top level of the (already resolved) folder. */
export function listSource(deps: NodeDeps, root: string): Promise<Result<Listing>> {
    return listFolder(deps, root, {
        match: isTextCandidate, usable: isImportableName, maxEntries: MAX_ENTRIES,
        errors: { missing: 'claude-import-source-missing', tooBig: 'claude-import-folder-too-big' },
    });
}
