/**
 * The visual capability registry (slide-designer-framework plan §3, v2 schema): one
 * language-neutral data file (`data/visual-capabilities.json`) describing every visual
 * primitive, loaded and validated here. It feeds the generated guide
 * (`visualSelection.ts`), `chartKindFor`, the slot budgets and, later, the designer menu.
 *
 * Validation is hand-written and DEGRADES: a malformed entry is dropped with a logged
 * warning, never thrown, so one bad row cannot disable the others.
 *
 * Pure module: no Obsidian imports.
 */
import registryJson from './data/visual-capabilities.json';
import insightMapJson from './data/insight-relationships.json';
import { isEligible, type PresentationFeaturePolicy, type PrimitiveGate } from './featurePolicy';
import { logger } from '../../utils/logger';
import { isJudgementPattern } from './patternBlocks';

/** What the slide's message is (drives the menu and R9). */
export type Relationship =
    | 'component' | 'item-comparison' | 'time-series' | 'distribution' | 'correlation' | 'bridge'
    | 'ranking' | 'structure' | 'sequence' | 'rating' | 'kpi' | 'text';

/** What chart question is asked (drives `chartKindFor`). */
export type Insight =
    | 'comparison' | 'composition' | 'distribution' | 'relationship' | 'trend'
    | 'rank' | 'status' | 'sequence' | 'cycle' | 'decide';

export const RELATIONSHIPS: readonly Relationship[] = [
    'component', 'item-comparison', 'time-series', 'distribution', 'correlation', 'bridge',
    'ranking', 'structure', 'sequence', 'rating', 'kpi', 'text',
];
export const INSIGHTS: readonly Insight[] = [
    'comparison', 'composition', 'distribution', 'relationship', 'trend', 'rank', 'status', 'sequence', 'cycle', 'decide',
];
const GATES: readonly PrimitiveGate[] = ['pattern', 'timeline', 'tree', 'judgement', 'none'];

/** The total insight → relationship map (§3). Built from data; validated at load. */
export const INSIGHT_RELATIONSHIP: Readonly<Record<Insight, Relationship>> = (() => {
    const raw = (insightMapJson as { map: Record<string, string> }).map;
    const out = {} as Record<Insight, Relationship>;
    for (const insight of INSIGHTS) {
        const rel = raw[insight];
        if (!RELATIONSHIPS.includes(rel as Relationship)) {
            logger.warn('VisualCapabilities', `insight "${insight}" has no valid relationship in the map; using "text"`);
            out[insight] = 'text';
        } else {
            out[insight] = rel as Relationship;
        }
    }
    return Object.freeze(out);
})();

export interface Capacity {
    readonly minItems: number;
    readonly maxItems: number;
    readonly maxLabelChars: number;
    readonly maxSeries?: number;
}

export interface VisualCapability {
    readonly id: string;
    /** The storyboard `visual_data.type` this primitive is chosen as. */
    readonly phase1Type?: string;
    /** The IR block kind, or `'pattern'` for a pattern-library entry. */
    readonly irKind: string;
    /** A table style when the IR kind is shared (`matrix-2x2`, `rating`). */
    readonly irStyle?: string;
    readonly patternId?: string;
    readonly gate: PrimitiveGate;
    readonly intendedUse: string;
    readonly relationships: readonly Relationship[];
    readonly insights: readonly Insight[];
    readonly requiredInputs: readonly string[];
    readonly forbiddenInterpretations: readonly string[];
    readonly capacity: Capacity;
    /** The IR kind to fall back to; null only for terminal primitives. */
    readonly fallback: string | null;
    readonly archetypes: readonly string[];
    readonly pickWhen: string;
    readonly neverReadAs: string;
    readonly ifItDoesNotFit: string;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');
const isPosInt = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min;

/** Returns the entry when valid, or the reason it is not. */
function validateEntry(raw: unknown): VisualCapability | string {
    if (!raw || typeof raw !== 'object') return 'not an object';
    const o = raw as Record<string, unknown>;
    if (!isStr(o.id)) return 'missing id';
    if (!isStr(o.irKind)) return 'missing irKind';
    if (o.phase1Type !== undefined && !isStr(o.phase1Type)) return 'bad phase1Type';
    if (o.irStyle !== undefined && !isStr(o.irStyle)) return 'bad irStyle';
    if (o.patternId !== undefined && !isStr(o.patternId)) return 'bad patternId';
    if (!GATES.includes(o.gate as PrimitiveGate)) return 'bad gate';
    for (const key of ['intendedUse', 'pickWhen', 'neverReadAs', 'ifItDoesNotFit'] as const) {
        if (!isStr(o[key])) return `missing ${key}`;
    }
    if (!Array.isArray(o.relationships) || o.relationships.length === 0
        || !o.relationships.every((r) => RELATIONSHIPS.includes(r as Relationship))) return 'bad relationships';
    if (!Array.isArray(o.insights) || !o.insights.every((i) => INSIGHTS.includes(i as Insight))) return 'bad insights';
    // Every insight must map into the entry's own relationships (§3).
    for (const insight of o.insights as Insight[]) {
        if (!(o.relationships as Relationship[]).includes(INSIGHT_RELATIONSHIP[insight])) {
            return `insight "${insight}" maps outside the entry's relationships`;
        }
    }
    if (!isStrArray(o.requiredInputs)) return 'bad requiredInputs';
    if (!isStrArray(o.forbiddenInterpretations)) return 'bad forbiddenInterpretations';
    if (!isStrArray(o.archetypes)) return 'bad archetypes';
    if (o.fallback !== null && !isStr(o.fallback)) return 'bad fallback';
    const c = o.capacity as Record<string, unknown> | undefined;
    if (!c || typeof c !== 'object') return 'missing capacity';
    if (!isPosInt(c.minItems, 0) || !isPosInt(c.maxItems, 1) || !isPosInt(c.maxLabelChars, 1)) return 'bad capacity';
    if (c.maxItems < c.minItems) return 'capacity maxItems below minItems';
    if (c.maxSeries !== undefined && !isPosInt(c.maxSeries, 1)) return 'bad capacity.maxSeries';
    return {
        id: o.id,
        phase1Type: o.phase1Type,
        irKind: o.irKind,
        irStyle: o.irStyle,
        patternId: o.patternId,
        gate: o.gate as PrimitiveGate,
        intendedUse: o.intendedUse as string,
        relationships: [...(o.relationships as Relationship[])],
        insights: [...(o.insights as Insight[])],
        requiredInputs: [...(o.requiredInputs)],
        forbiddenInterpretations: [...(o.forbiddenInterpretations)],
        capacity: {
            minItems: c.minItems, maxItems: c.maxItems, maxLabelChars: c.maxLabelChars,
            ...(c.maxSeries !== undefined ? { maxSeries: c.maxSeries } : {}),
        },
        fallback: o.fallback,
        archetypes: [...(o.archetypes)],
        pickWhen: o.pickWhen as string,
        neverReadAs: o.neverReadAs as string,
        ifItDoesNotFit: o.ifItDoesNotFit as string,
    };
}

/**
 * Validate a raw entries array: keeps the valid entries (first wins on a duplicate id) and
 * reports the dropped ones. Exported so a test can feed it a malformed entry.
 */
export function validateCapabilityEntries(raw: unknown): { entries: VisualCapability[]; dropped: { id: string; reason: string }[] } {
    const entries: VisualCapability[] = [];
    const dropped: { id: string; reason: string }[] = [];
    if (!Array.isArray(raw)) return { entries, dropped: [{ id: '(registry)', reason: 'entries is not an array' }] };
    const seen = new Set<string>();
    for (const item of raw) {
        const result = validateEntry(item);
        const id = typeof (item as { id?: unknown } | null)?.id === 'string' ? (item as { id: string }).id : '(unknown)';
        if (typeof result === 'string') { dropped.push({ id, reason: result }); continue; }
        if (seen.has(result.id)) { dropped.push({ id: result.id, reason: 'duplicate id' }); continue; }
        seen.add(result.id);
        entries.push(result);
    }
    return { entries, dropped };
}

const loaded = validateCapabilityEntries((registryJson as { entries: unknown }).entries);
for (const d of loaded.dropped) {
    logger.warn('VisualCapabilities', `dropped registry entry "${d.id}": ${d.reason}`);
}

/** Every valid registry entry, in file order (the order the guide renders). */
export const VISUAL_CAPABILITIES: readonly VisualCapability[] = Object.freeze(loaded.entries);

const BY_ID: ReadonlyMap<string, VisualCapability> = new Map(VISUAL_CAPABILITIES.map((c) => [c.id, c]));

export function capabilityFor(id: string): VisualCapability | undefined {
    return BY_ID.get(id);
}

const BY_PHASE1: ReadonlyMap<string, VisualCapability> = new Map(
    VISUAL_CAPABILITIES.filter((c) => c.phase1Type !== undefined).map((c) => [c.phase1Type as string, c]),
);

/** The registry entry for an outline (storyboard) visual type, e.g. `bar` -> `bar-chart`. */
export function capabilityForPhase1(type: string): VisualCapability | undefined {
    return BY_PHASE1.get(type);
}

/** The entries a policy allows (one eligibility predicate, §2.1). */
export function eligibleCapabilities(policy: PresentationFeaturePolicy): VisualCapability[] {
    return VISUAL_CAPABILITIES.filter((c) => capabilityEligible(c, policy));
}

/** One capability under a policy: its own gate, and a judgement pattern also needs `judgementVisuals` not off (§4.3). */
export function capabilityEligible(cap: VisualCapability, policy: PresentationFeaturePolicy): boolean {
    if (!isEligible(cap.gate, policy)) return false;
    // A pattern built on the timeline or tree block needs BOTH its block's member and `patterns`.
    if (cap.patternId && !policy.patterns) return false;
    return !(cap.patternId && isJudgementPattern(cap.patternId) && !isEligible('judgement', policy));
}

/** The eligible entries whose relationships include `rel` (registry order). */
export function capabilitiesForRelationship(rel: Relationship, policy: PresentationFeaturePolicy): VisualCapability[] {
    return eligibleCapabilities(policy).filter((c) => c.relationships.includes(rel));
}
