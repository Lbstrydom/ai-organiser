/**
 * Who sees the first-run windows. Decided from the RAW stored data, before defaults are merged: a new install (no data) sees them; any install that
 * already had settings does not. A stored value is kept. Pure, and idempotent on a second load.
 */
export function markWelcomeForExistingInstall(raw: unknown, migrated: Record<string, unknown> | null | undefined): void {
    if (!migrated || typeof migrated !== 'object' || raw === null || raw === undefined) return;
    for (const seen of ['welcomeSeen', 'wantListSeen']) if (typeof migrated[seen] !== 'boolean') migrated[seen] = true;
}
