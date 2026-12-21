/**
 * Chart kind computed, not chosen (slide-designer-framework plan §4.2). The storyboard
 * states an insight and the data; code computes a `DataShape` and `chartKindFor` picks
 * the primitive (or refuses with a reason). The tree itself is data
 * (`data/charting-tree.json`); every row carries a concrete witness shape that a test
 * proves lands on that very row.
 *
 * Thresholds: > 8 periods → line; > 5 compared series → line; a composition that adds and
 * subtracts → waterfall; a single comparison → bar; exact lookups → table. Kinds the IR
 * does not have (grouped or stacked columns, stacked area, scatter, bubble) are refusals
 * with a reason that fall back to a table. Rank, status, sequence, cycle and decide are
 * never charts: `not-a-chart`, the caller uses a pattern.
 *
 * Pure module: no Obsidian imports.
 */
import treeJson from './data/charting-tree.json';
import type { VisualData } from './consultantStoryboard';
import { isEligible, type PresentationFeaturePolicy } from './featurePolicy';
import { capabilityFor, INSIGHTS, type Insight } from './visualCapabilities';

export interface DataShape {
    /** The category axis is time. */
    overTime: boolean;
    /** Value series / measures compared (columns of values). */
    variables: number;
    /** Items on the category axis (bars, parts, rows, periods). */
    items: number;
    /** Periods on a time axis (0 when not over time). */
    periods: number;
    /** The parts add AND subtract (mixed-sign deltas). */
    addsAndSubtracts: boolean;
    /** The reader needs to look values up exactly (a table was asked for). */
    exactLookup?: boolean;
}

export type ChartKindResult =
    | { kind: string }
    | { refusal: string; fallback: string | null };

/** The non-null `kind`/`refusal` outcome of one tree row, plus the constraints that select it. */
export interface ChartingRow {
    readonly id: string;
    readonly insight: Insight;
    readonly when: {
        readonly overTime?: boolean; readonly addsAndSubtracts?: boolean; readonly exactLookup?: boolean;
        readonly periodsGt?: number; readonly periodsLte?: number;
        readonly variablesGt?: number; readonly variablesLte?: number;
        readonly itemsGt?: number; readonly itemsLte?: number; readonly itemsGte?: number;
    };
    readonly kind?: string;
    readonly refusal?: string;
    readonly fallback?: string | null;
    readonly witness: DataShape;
}

export const CHARTING_ROWS: readonly ChartingRow[] = (treeJson as { rows: ChartingRow[] }).rows;

function matches(when: ChartingRow['when'], s: DataShape): boolean {
    if (when.overTime !== undefined && when.overTime !== s.overTime) return false;
    if (when.addsAndSubtracts !== undefined && when.addsAndSubtracts !== s.addsAndSubtracts) return false;
    if (when.exactLookup !== undefined && when.exactLookup !== (s.exactLookup === true)) return false;
    if (when.periodsGt !== undefined && !(s.periods > when.periodsGt)) return false;
    if (when.periodsLte !== undefined && !(s.periods <= when.periodsLte)) return false;
    if (when.variablesGt !== undefined && !(s.variables > when.variablesGt)) return false;
    if (when.variablesLte !== undefined && !(s.variables <= when.variablesLte)) return false;
    if (when.itemsGt !== undefined && !(s.items > when.itemsGt)) return false;
    if (when.itemsLte !== undefined && !(s.items <= when.itemsLte)) return false;
    if (when.itemsGte !== undefined && !(s.items >= when.itemsGte)) return false;
    return true;
}

/** The first tree row for an insight whose constraints the shape satisfies. */
export function chartingRowFor(insight: Insight, shape: DataShape): ChartingRow | undefined {
    return CHARTING_ROWS.find((row) => row.insight === insight && matches(row.when, shape));
}

/**
 * The pure chooser. With `policy`, a kind whose primitive the policy does not allow is
 * refused (`primitive-not-enabled`, fall back to a table) rather than chosen.
 */
export function chartKindFor(insight: Insight, shape: DataShape, policy?: PresentationFeaturePolicy): ChartKindResult {
    if (!INSIGHTS.includes(insight)) return { refusal: 'unknown-insight', fallback: 'table' };
    const row = chartingRowFor(insight, shape);
    if (!row) return { refusal: 'no-matching-rule', fallback: 'table' };
    if (row.refusal !== undefined) return { refusal: row.refusal, fallback: row.fallback ?? null };
    const kind = row.kind as string;
    if (policy) {
        const cap = capabilityFor(kind);
        if (cap && !isEligible(cap.gate, policy)) return { refusal: 'primitive-not-enabled', fallback: 'table' };
    }
    return { kind };
}

/**
 * The shape of a storyboard visual's data (§4.2): categories (`items`), value series
 * (`variables`), a time axis (`overTime`/`periods`), and whether the parts add and
 * subtract (a waterfall with deltas of both signs). A table is an exact lookup.
 */
export function dataShapeOf(visual: VisualData): DataShape {
    const none: DataShape = { overTime: false, variables: 0, items: 0, periods: 0, addsAndSubtracts: false };
    switch (visual.type) {
        case 'line': {
            const periods = Math.max(0, ...visual.series.map((s) => s.points.length));
            return { overTime: true, variables: visual.series.length, items: periods, periods, addsAndSubtracts: false };
        }
        case 'waterfall': {
            const signs = new Set(visual.deltas.map((d) => Math.sign(d.value)).filter((n) => n !== 0));
            return { overTime: false, variables: 1, items: visual.deltas.length + 1, periods: 0, addsAndSubtracts: signs.has(1) && signs.has(-1) };
        }
        case 'bar':
            return { overTime: false, variables: 1, items: visual.items.length, periods: 0, addsAndSubtracts: false };
        case 'table':
            return {
                overTime: false, variables: Math.max(1, visual.columns.length - 1), items: visual.rows.length,
                periods: 0, addsAndSubtracts: false, exactLookup: true,
            };
        case 'harvey':
            return { overTime: false, variables: visual.columns.length, items: visual.rows.length, periods: 0, addsAndSubtracts: false };
        case '2x2':
            return { overTime: false, variables: 2, items: visual.items.length, periods: 0, addsAndSubtracts: false };
        case 'pyramid':
            return { overTime: false, variables: 1, items: visual.levels.length, periods: 0, addsAndSubtracts: false };
        default:
            return none;
    }
}
