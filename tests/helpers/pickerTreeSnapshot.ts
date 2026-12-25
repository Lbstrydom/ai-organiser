/** The actions of the window as plain data, one row for each, to compare with an earlier state. Callbacks are dropped. */
import { ACTION_BY_ID } from '../../src/core/actionRegistry';
import type { WindowModel } from '../../src/ui/fullWindow/windowModel';
import { listedActions } from './windowFixtures';

export interface LeafRow {
    category: string;
    group: string | null;
    id: string;
    name: string;
    feature: string | null;
    stage: string | null;
    requires: string;
    platform: string;
    anyOfFeatures: string[] | null;
    alsoRequiresFeatures: string[] | null;
}

export const snapshotActions = (m: WindowModel): LeafRow[] => listedActions(m).map((c) => ({
    category: ACTION_BY_ID.get(c.id)!.kind === 'daily' ? 'all' : 'setup',
    group: null,
    id: c.id,
    name: c.name,
    feature: c.feature ?? null,
    stage: c.stage ?? null,
    requires: c.requires ?? 'none',
    platform: c.platform ?? 'all',
    anyOfFeatures: c.anyOfFeatures ? [...c.anyOfFeatures] : null,
    alsoRequiresFeatures: c.alsoRequiresFeatures ? [...c.alsoRequiresFeatures] : null,
}));
