/**
 * The evidence catalogue behind each outline note saved in this session, kept in memory
 * so "Create slides from this outline" can still give the slides their sources after the
 * chat that drafted the outline was closed. Never written to disk: the catalogue holds the
 * text of the sources. A note saved in an earlier session builds without one, as before.
 */
import type { EvidenceSpan } from '../presentationIr/consultantStoryboard';

const MAX_OUTLINES = 8;
const catalogues = new Map<string, readonly EvidenceSpan[]>();

/** Remember the catalogue for the outline note at `path` (the newest few are kept). */
export function rememberOutlineCatalogue(path: string, catalogue: readonly EvidenceSpan[]): void {
    if (!path) return;
    // Every save replaces what was kept for the path; an outline saved without
    // evidence must not build with an older outline's sources.
    catalogues.delete(path);
    if (!catalogue?.length) return;
    catalogues.set(path, catalogue);
    while (catalogues.size > MAX_OUTLINES) {
        const oldest = catalogues.keys().next().value;
        if (oldest === undefined) break;
        catalogues.delete(oldest);
    }
}

/** The catalogue kept for the outline note at `path`, or an empty list. */
export function outlineCatalogueFor(path: string): readonly EvidenceSpan[] {
    return catalogues.get(path) ?? [];
}

/** Test seam: forget every kept catalogue. */
export function clearOutlineCatalogues(): void {
    catalogues.clear();
}
