/**
 * Presentation feature policy (slide-designer-framework plan §2.1): ONE resolved
 * object, computed once per generation from settings, that every stage reads
 * (prompt building, normalisation, the designer pass, the checks, the renderers).
 *
 * The master switch `presentationDesignerFramework` (default false) is the only
 * user-facing gate. While it is false every member resolves off and the presentation
 * paths are byte-identical to before this plan (P0). When it is true the storyline
 * path gets the defaults of §2.1 "What on means" and the Straight-to-slides path the
 * reduced set of §2.5; each member can still be overridden in settings, and a member
 * whose prerequisite is not met is DISABLED WITH A STATED REASON, never rejected.
 *
 * Pure module: no Obsidian imports.
 */

export const FEATURE_POLICY_VERSION = 2;

export type SlideChecksMode = 'off' | 'shadow' | 'shown';
export type AutoRepairMode = 'off' | 'storyline' | 'deck' | 'both';
export type JudgementVisualsMode = 'always' | 'grounded-only' | 'off';
export type OverflowPolicy = 'legacy' | 'reflow';
export type TrackerMode = 'off' | 'on' | 'auto';
export type PlanMode = 'storyline' | 'direct';

export interface PresentationFeaturePolicy {
    readonly version: number;
    // v1 members (§2.1)
    readonly capabilityGuide: boolean;
    readonly computedVisuals: boolean;
    readonly judgementVisuals: JudgementVisualsMode;
    readonly overflowPolicy: OverflowPolicy;
    readonly bindings: boolean;
    readonly patterns: boolean;
    readonly tracker: TrackerMode;
    readonly renderChecks: boolean;
    readonly renderChecksScored: boolean;
    readonly titleRules: boolean;
    readonly numberFormat: boolean;
    readonly statusColours: boolean;
    readonly timeline: boolean;
    readonly tree: boolean;
    // v2 members (§2.1 "v2 policy members")
    readonly designerPass: boolean;
    readonly slideChecks: SlideChecksMode;
    readonly criticChecklist: boolean;
    readonly execSummaryCheck: boolean;
    readonly keepIfBetter: boolean;
    readonly autoRepair: AutoRepairMode;
    /** Reviewer family rule (O9): 'other' = both reviewer roles prefer the other model family. */
    readonly reviewerFamily: 'main' | 'other';
}

export type PolicyMember = Exclude<keyof PresentationFeaturePolicy, 'version'>;

/** Every member off: the pre-plan behaviour. `judgementVisuals: 'always'` IS today's
 *  behaviour (O5's grounded-only applies only once the framework is on; debt C3). */
export const POLICY_ALL_OFF: PresentationFeaturePolicy = Object.freeze({
    version: FEATURE_POLICY_VERSION,
    capabilityGuide: false,
    computedVisuals: false,
    judgementVisuals: 'always',
    overflowPolicy: 'legacy',
    bindings: false,
    patterns: false,
    tracker: 'off',
    renderChecks: false,
    renderChecksScored: false,
    titleRules: false,
    numberFormat: false,
    statusColours: false,
    timeline: false,
    tree: false,
    designerPass: false,
    slideChecks: 'off',
    criticChecklist: false,
    execSummaryCheck: false,
    keepIfBetter: false,
    autoRepair: 'off',
    reviewerFamily: 'main',
});

/** §2.1 "What on means" — the storyline-first defaults when the master switch is on. */
const STORYLINE_ON_DEFAULTS: Partial<Record<PolicyMember, unknown>> = {
    capabilityGuide: true,
    computedVisuals: true,
    judgementVisuals: 'grounded-only',
    designerPass: true,
    patterns: true,
    slideChecks: 'shadow',
    execSummaryCheck: true,
    criticChecklist: true,
    keepIfBetter: true,
    autoRepair: 'both',
    reviewerFamily: 'other',
};

/** §2.5 — Straight to slides: the patterns (IR vocabulary) and the code checks, nothing else. */
const DIRECT_ON_DEFAULTS: Partial<Record<PolicyMember, unknown>> = {
    judgementVisuals: 'grounded-only',
    patterns: true,
    slideChecks: 'shadow',
};

/** Members that never apply on the direct path, whatever the settings say (§2.5 item 3). */
const DIRECT_FORCED_OFF: readonly PolicyMember[] = [
    'designerPass', 'autoRepair', 'execSummaryCheck', 'keepIfBetter', 'criticChecklist', 'capabilityGuide', 'computedVisuals',
];

/** Allowed values per member, so a stored or overridden value is validated, never trusted. */
const MEMBER_DOMAIN: Record<PolicyMember, readonly unknown[]> = {
    capabilityGuide: [true, false],
    computedVisuals: [true, false],
    judgementVisuals: ['always', 'grounded-only', 'off'],
    overflowPolicy: ['legacy', 'reflow'],
    bindings: [true, false],
    patterns: [true, false],
    tracker: ['off', 'on', 'auto'],
    renderChecks: [true, false],
    renderChecksScored: [true, false],
    titleRules: [true, false],
    numberFormat: [true, false],
    statusColours: [true, false],
    timeline: [true, false],
    tree: [true, false],
    designerPass: [true, false],
    slideChecks: ['off', 'shadow', 'shown'],
    criticChecklist: [true, false],
    execSummaryCheck: [true, false],
    keepIfBetter: [true, false],
    autoRepair: ['off', 'storyline', 'deck', 'both'],
    reviewerFamily: ['main', 'other'],
};

export const POLICY_MEMBERS: readonly PolicyMember[] = Object.keys(MEMBER_DOMAIN) as PolicyMember[];

/** Members that exist in this build; the others are accepted in storage but resolve off with a reason. */
// Grows with each PR of the plan (§9); a member resolves on only once its code ships.
export const BUILT_MEMBERS: ReadonlySet<PolicyMember> = new Set<PolicyMember>([
    'capabilityGuide', 'computedVisuals', 'judgementVisuals', 'designerPass', 'slideChecks', 'execSummaryCheck', 'patterns',
    'criticChecklist', 'keepIfBetter', 'autoRepair', 'reviewerFamily',
    // Cluster C (PR 4): built, but off unless overridden, even with the framework on (§2.1 defaults).
    'bindings', 'renderChecks', 'renderChecksScored', 'titleRules', 'numberFormat', 'statusColours', 'overflowPolicy',
    // Cluster D (PR 6): built, but off unless overridden, even with the framework on (§2.1 defaults).
    'timeline', 'tree', 'tracker',
]);

export type DisableReason =
    | 'needs-render-checks'
    | 'needs-capability-guide'
    | 'needs-storyline'
    | 'needs-designer'
    | 'needs-slide-checks'
    | 'needs-keep-if-better'
    | 'not-on-this-path'
    | 'not-built'
    | 'unknown-member'
    | 'invalid-value';

export interface DisabledMember {
    readonly member: string;
    readonly reason: DisableReason;
}

export interface PolicySettings {
    /** The master switch (`presentationDesignerFramework`). */
    readonly framework: boolean;
    /** Per-member overrides from settings (`presentationDesignerOverrides`); unknown keys are reported. */
    readonly overrides?: Readonly<Record<string, unknown>>;
}

export interface PolicyContext {
    readonly planMode: PlanMode;
}

export interface ResolvedPolicy {
    readonly policy: PresentationFeaturePolicy;
    readonly disabled: readonly DisabledMember[];
}

function offValue(member: PolicyMember): unknown {
    return POLICY_ALL_OFF[member];
}

function isOff(policy: Record<PolicyMember, unknown>, member: PolicyMember): boolean {
    return policy[member] === offValue(member);
}

/**
 * The ONLY producer of a policy (§2.1 "Effective-policy resolver"). Master switch off →
 * all off (overrides ignored). On → path defaults, then valid overrides, then the
 * prerequisite graph, then members not built yet. Never throws.
 */
/** Own keys only: `toString` or `__proto__` from parsed JSON are unknown members, never prototype lookups. */
function isPolicyMember(key: string): key is PolicyMember {
    return Object.prototype.hasOwnProperty.call(MEMBER_DOMAIN, key);
}

export function resolvePolicy(settings: PolicySettings, ctx: PolicyContext): ResolvedPolicy {
    if (!settings.framework) return { policy: POLICY_ALL_OFF, disabled: [] };
    const disabled: DisabledMember[] = [];
    const out: Record<PolicyMember, unknown> = { ...POLICY_ALL_OFF } as unknown as Record<PolicyMember, unknown>;
    const defaults = ctx.planMode === 'storyline' ? STORYLINE_ON_DEFAULTS : DIRECT_ON_DEFAULTS;
    for (const [k, v] of Object.entries(defaults)) out[k as PolicyMember] = v;

    for (const [key, value] of Object.entries(settings.overrides ?? {})) {
        if (!isPolicyMember(key)) { disabled.push({ member: key, reason: 'unknown-member' }); continue; }
        const member = key;
        if (!MEMBER_DOMAIN[member].includes(value)) { disabled.push({ member, reason: 'invalid-value' }); continue; }
        out[member] = value;
    }

    applyPathAndPrerequisites(out, ctx, disabled);
    return { policy: Object.freeze({ ...out, version: FEATURE_POLICY_VERSION }) as unknown as PresentationFeaturePolicy, disabled };
}

function disable(out: Record<PolicyMember, unknown>, member: PolicyMember, reason: DisableReason, disabled: DisabledMember[]): void {
    if (isOff(out, member)) return;
    out[member] = offValue(member);
    disabled.push({ member, reason });
}

/** The prerequisite graph (§2.1). Order matters: a member disabled early can disable its dependants. */
function applyPathAndPrerequisites(out: Record<PolicyMember, unknown>, ctx: PolicyContext, disabled: DisabledMember[]): void {
    if (ctx.planMode === 'direct') {
        for (const m of DIRECT_FORCED_OFF) disable(out, m, 'not-on-this-path', disabled);
    }
    for (const m of POLICY_MEMBERS) {
        if (!BUILT_MEMBERS.has(m)) disable(out, m, 'not-built', disabled);
    }
    if (out.designerPass && !out.capabilityGuide) disable(out, 'designerPass', 'needs-capability-guide', disabled);
    if (out.designerPass && ctx.planMode !== 'storyline') disable(out, 'designerPass', 'needs-storyline', disabled);
    // Patterns on the storyline path are chosen only by the designer; on the direct path they join
    // the IR vocabulary (§2.5), so there they need nothing.
    if (out.patterns && ctx.planMode === 'storyline' && !out.designerPass) disable(out, 'patterns', 'needs-designer', disabled);
    if (out.renderChecksScored && !out.renderChecks) disable(out, 'renderChecksScored', 'needs-render-checks', disabled);
    if (out.overflowPolicy === 'reflow' && !out.renderChecks) disable(out, 'overflowPolicy', 'needs-render-checks', disabled);
    if (out.autoRepair !== 'off' && out.slideChecks === 'off') disable(out, 'autoRepair', 'needs-slide-checks', disabled);
    if (out.autoRepair !== 'off' && !out.keepIfBetter) disable(out, 'autoRepair', 'needs-keep-if-better', disabled);
}

/**
 * C2 (stored policy vs settings): content-shaping members come from the policy stored
 * with the deck (so a deck renders as it was built); behaviour members are on only when
 * BOTH the stored and the current policy have them on — turning one off always wins.
 * An unknown stored member is dropped and reported, never honoured.
 */
const CONTENT_MEMBERS: ReadonlySet<PolicyMember> = new Set<PolicyMember>([
    'patterns', 'judgementVisuals', 'tracker', 'numberFormat', 'statusColours', 'timeline', 'tree', 'overflowPolicy',
]);

export function reconcileStoredPolicy(stored: unknown, current: PresentationFeaturePolicy): ResolvedPolicy {
    if (!stored || typeof stored !== 'object') return { policy: current, disabled: [] };
    const disabled: DisabledMember[] = [];
    const out: Record<PolicyMember, unknown> = { ...current } as unknown as Record<PolicyMember, unknown>;
    for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
        if (key === 'version') continue;
        if (!isPolicyMember(key)) { disabled.push({ member: key, reason: 'unknown-member' }); continue; }
        const member = key;
        if (!MEMBER_DOMAIN[member].includes(value)) { disabled.push({ member, reason: 'invalid-value' }); continue; }
        if (CONTENT_MEMBERS.has(member)) out[member] = value;
        else if (value === offValue(member)) out[member] = value; // stored off wins
    }
    return { policy: Object.freeze({ ...out, version: FEATURE_POLICY_VERSION }) as unknown as PresentationFeaturePolicy, disabled };
}

/** True when the policy is the all-off policy (the byte-identical path). */
export function isAllOff(policy: PresentationFeaturePolicy): boolean {
    return POLICY_MEMBERS.every((m) => policy[m] === POLICY_ALL_OFF[m]);
}

/** Primitive kinds that need a member, for `isEligible`. */
export type PrimitiveGate = 'pattern' | 'timeline' | 'tree' | 'judgement' | 'none';

/** One eligibility predicate (§2.1): filters the guide, `chartKindFor` and pattern selection. */
export function isEligible(gate: PrimitiveGate, policy: PresentationFeaturePolicy): boolean {
    switch (gate) {
        case 'pattern': return policy.patterns;
        case 'timeline': return policy.timeline;
        case 'tree': return policy.tree;
        case 'judgement': return policy.judgementVisuals !== 'off';
        default: return true;
    }
}

/** Run the automatic storyline round? */
export function repairsStoryline(policy: PresentationFeaturePolicy): boolean {
    return policy.autoRepair === 'storyline' || policy.autoRepair === 'both';
}

/** Run the automatic deck rounds? */
export function repairsDeck(policy: PresentationFeaturePolicy): boolean {
    return policy.autoRepair === 'deck' || policy.autoRepair === 'both';
}
