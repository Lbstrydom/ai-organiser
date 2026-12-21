/**
 * The one finding record (slide-designer-framework plan §2.2 "Hand-off format"),
 * the one place that decides what a finding may do (`actionsFor`), and the
 * arbitration between code verdicts and reviewer opinions.
 *
 * Code findings come from deterministic checks (slideDefects, execSummaryCheck,
 * grounding); reviewer findings from the independent critic. A `shadow` finding is
 * telemetry only: it is never displayed, scored, repaired or allowed to veto.
 *
 * Pure module: no Obsidian imports.
 */
import contradictions from './data/contradictions.json';
import type { PlanMode, PresentationFeaturePolicy } from './featurePolicy';
import type { StructuralFinding } from './structuralAuditTypes';
import { ARGUMENT_FAULT_KINDS } from './structuralAuditTypes';

export type FindingSource = 'code' | 'reviewer';
export type FindingStatus = 'shadow' | 'enforced';
export type FindingSeverity = 'blocker' | 'major' | 'minor';
/** Which rule family a finding belongs to; each family keeps its own controlling members (§2.2, audit r3 H2). */
export type FindingFamily = 'slide-defect' | 'exec-summary' | 'title-rule' | 'render' | 'grounding' | 'reviewer' | 'designer';
export type FindingCoverage = 'failed' | 'skipped' | 'unmeasurable';

export interface FindingSubject {
    readonly slideId?: string;
    /** IR or storyboard field path, e.g. `blocks.1.cards.0.value`. */
    readonly path?: string;
    /** A number occurrence id (§4.1), or a quantity key string for cross-slide checks. */
    readonly occurrence?: string;
    /** A render role region (§5.1). */
    readonly region?: string;
    /** Other slides the finding names (e.g. the second slide of an X-VALUE pair). */
    readonly relatedSlideIds?: readonly string[];
}

export interface FindingEvidence {
    readonly kind: 'measured' | 'grounding' | 'opinion' | 'ir-text' | 'storyboard';
    /** ≤ 200 chars. */
    readonly detail: string;
}

export interface Finding {
    readonly id: string;
    readonly source: FindingSource;
    readonly family: FindingFamily;
    /** A closed id: a defect code (§4.5), an exec-summary code (§4.7), a rule id, or a reviewer kind. */
    readonly ruleId: string;
    readonly status: FindingStatus;
    readonly subject: FindingSubject;
    /** The code check id that evaluated it (code findings), used by arbitration and repair verification. */
    readonly predicate?: string;
    readonly coverage?: FindingCoverage;
    readonly severity: FindingSeverity;
    readonly evidence: FindingEvidence;
    /** A closed fix-transform id (§4.5) the repair prompt names. */
    readonly fixHint?: string;
    /** Which build path produced it; direct-path hits are counted apart for O8 calibration (§2.5). */
    readonly path?: PlanMode;
}

/** A code check that ran and PASSED on a subject — kept in memory for arbitration, never shown. */
export interface PassVerdict {
    readonly predicate: string;
    readonly subject: FindingSubject;
}

export interface FindingActions {
    readonly display: boolean;
    readonly score: boolean;
    readonly triggerRepair: boolean;
    readonly vetoAcceptance: boolean;
}

const NONE: FindingActions = Object.freeze({ display: false, score: false, triggerRepair: false, vetoAcceptance: false });

const MAX_DETAIL = 200;

/** Bound untrusted / generated detail text. */
export function boundDetail(text: string): string {
    const t = text.replace(/\s+/g, ' ').trim();
    return t.length > MAX_DETAIL ? `${t.slice(0, MAX_DETAIL - 1)}…` : t;
}

/** Reviewer kinds that a code predicate decides (data/contradictions.json). */
const CONTRADICTION_TABLE: Readonly<Record<string, string>> = (contradictions as { table: Record<string, string> }).table;

/** The code predicate that decides the same proposition as a reviewer kind, if any. */
export function verifyingPredicateFor(ruleId: string): string | undefined {
    return Object.prototype.hasOwnProperty.call(CONTRADICTION_TABLE, ruleId) ? CONTRADICTION_TABLE[ruleId] : undefined;
}

function isSerious(f: Finding): boolean {
    return f.severity === 'major' || f.severity === 'blocker';
}

/** Does a finding have a deterministic verification predicate (audit r1 M2)? */
export function isVerifiable(f: Finding): boolean {
    if (f.source === 'code') return !!f.predicate && f.coverage !== 'skipped' && f.coverage !== 'unmeasurable';
    return verifyingPredicateFor(f.ruleId) !== undefined;
}

/**
 * The ONLY place that decides what a finding may do (§2.2, audit r1 M3 / r3 H2).
 * Shadow → nothing. Enforced → per family, each family keeping its own members.
 * The direct path never triggers repair or vetoes (no storyboard to verify against, §2.5).
 */
export function actionsFor(f: Finding, policy: PresentationFeaturePolicy, planMode: PlanMode = 'storyline'): FindingActions {
    if (f.status === 'shadow') return NONE;
    const repairCapable = planMode === 'storyline' && policy.autoRepair !== 'off';
    const vetoCapable = planMode === 'storyline' && policy.keepIfBetter;
    const serious = isSerious(f);
    switch (f.family) {
        case 'slide-defect':
        case 'designer':
            return {
                display: policy.slideChecks === 'shown',
                score: false,
                triggerRepair: repairCapable && serious && isVerifiable(f),
                vetoAcceptance: vetoCapable && serious,
            };
        case 'exec-summary':
            return {
                display: policy.execSummaryCheck && policy.slideChecks === 'shown',
                score: false,
                triggerRepair: repairCapable && serious && isVerifiable(f),
                vetoAcceptance: vetoCapable && serious,
            };
        case 'title-rule':
            return {
                display: policy.titleRules,
                score: policy.titleRules,
                triggerRepair: repairCapable && serious && isVerifiable(f),
                vetoAcceptance: vetoCapable && serious,
            };
        case 'render': {
            const measured = f.coverage !== 'skipped' && f.coverage !== 'unmeasurable';
            return {
                display: policy.renderChecks,
                score: policy.renderChecks && policy.renderChecksScored,
                triggerRepair: repairCapable && serious && measured && isVerifiable(f),
                vetoAcceptance: vetoCapable && serious && measured,
            };
        }
        case 'grounding':
            return {
                display: true,
                score: false,
                triggerRepair: repairCapable && serious && isVerifiable(f),
                vetoAcceptance: vetoCapable && serious,
            };
        case 'reviewer':
            return {
                display: true,
                score: false,
                triggerRepair: repairCapable && serious && isVerifiable(f),
                vetoAcceptance: false,
            };
        default:
            return NONE;
    }
}

/**
 * A pass contradicts a finding only on the SAME subject: same slide, field path, occurrence and
 * region. A missing scope matches only a missing scope, so a pass on one part of a slide never
 * dismisses a finding about another part (audit A-r1 H3).
 */
function sameSubject(a: FindingSubject, b: FindingSubject): boolean {
    return (a.slideId ?? '') === (b.slideId ?? '')
        && (a.path ?? '') === (b.path ?? '')
        && (a.occurrence ?? '') === (b.occurrence ?? '')
        && (a.region ?? '') === (b.region ?? '')
        && relatedKey(a) === relatedKey(b);
}

/** The other slides of a cross-slide subject, order-free (audit A-r2 H2). */
function relatedKey(s: FindingSubject): string {
    return [...(s.relatedSlideIds ?? [])].sort().join(',');
}

export interface ArbitrationResult {
    readonly kept: readonly Finding[];
    /** Reviewer findings dropped because a code predicate passed on the same proposition and subject. */
    readonly dropped: readonly Finding[];
}

/**
 * Arbitration (§2.2): (1) a reviewer finding is dropped only when the contradiction table
 * names a code predicate for its kind AND that predicate PASSED on the same subject; a code
 * blocker is never dropped. (3) Duplicates by `(slideId, ruleId)` are merged, the code
 * finding winning. Everything else keeps both findings with their scopes.
 */
export function arbitrate(findings: readonly Finding[], passes: readonly PassVerdict[]): ArbitrationResult {
    const kept: Finding[] = [];
    const dropped: Finding[] = [];
    for (const f of findings) {
        if (f.source === 'reviewer') {
            const predicate = verifyingPredicateFor(f.ruleId);
            if (predicate && passes.some((p) => p.predicate === predicate && sameSubject(f.subject, p.subject))) {
                dropped.push(f);
                continue;
            }
        }
        kept.push(f);
    }
    return { kept: dedupe(kept), dropped };
}

const SEVERITY_RANK: Record<FindingSeverity, number> = { blocker: 3, major: 2, minor: 1 };

/** Which of two findings on the same proposition and subject carries the stronger signal. */
function stronger(a: Finding, b: Finding): Finding {
    if (a.source !== b.source) {
        if (a.source === 'code') return a;
        if (b.source === 'code') return b;
    }
    if (a.status !== b.status) return a.status === 'enforced' ? a : b;
    return SEVERITY_RANK[b.severity] > SEVERITY_RANK[a.severity] ? b : a;
}

/**
 * Merge findings that name the same proposition on the same subject (slide, path, occurrence,
 * region). The kept finding is the strongest, independent of arrival order: code over reviewer,
 * enforced over shadow, then the higher severity (audit A-r1 H6).
 */
export function dedupe(findings: readonly Finding[]): Finding[] {
    const byKey = new Map<string, number>();
    const out: Finding[] = [];
    for (const f of findings) {
        const ruleKey = f.source === 'reviewer' ? (verifyingPredicateFor(f.ruleId) ?? f.ruleId) : (f.predicate ?? f.ruleId);
        const s = f.subject;
        const key = [s.slideId ?? '', s.path ?? '', s.occurrence ?? '', s.region ?? '', relatedKey(s), ruleKey].join('\u0000');
        const at = byKey.get(key);
        if (at === undefined) { byKey.set(key, out.length); out.push(f); continue; }
        out[at] = stronger(out[at], f);
    }
    return out;
}

/** Calibration counters for shadow findings (telemetry only, §4.5): ruleId → { storyline, direct }. */
export function countByRule(findings: readonly Finding[]): Record<string, { storyline: number; direct: number }> {
    const out: Record<string, { storyline: number; direct: number }> = {};
    for (const f of findings) {
        const c = out[f.ruleId] ?? (out[f.ruleId] = { storyline: 0, direct: 0 });
        if (f.path === 'direct') c.direct++;
        else c.storyline++;
    }
    return out;
}

/**
 * A critic finding of one of the closed argument-fault kinds (§4.6) as the one `Finding` record, so
 * arbitration against `data/contradictions.json` works (`figure-conflict` → `X-VALUE`,
 * `ranking-contradicts-values` → `X-RANK`). Any other dimension returns null: those keep today's path.
 * `index` keeps ids unique when one run yields several findings of one kind.
 */
export function reviewerFindingToFinding(f: StructuralFinding, index = 0): Finding | null {
    if (!(ARGUMENT_FAULT_KINDS as readonly string[]).includes(f.dimension)) return null;
    const related = f.relatedSlideIds?.filter((id) => id && id !== f.slideId);
    return {
        id: `reviewer:${f.dimension}:${f.slideId ?? 'deck'}:${index}`,
        source: 'reviewer',
        family: 'reviewer',
        ruleId: f.dimension,
        status: 'enforced',
        subject: {
            ...(f.slideId ? { slideId: f.slideId } : {}),
            // X-RANK passes are recorded on the title, so a ranking finding names the same place.
            ...(f.dimension === 'ranking-contradicts-values' && f.slideId ? { path: 'title' } : {}),
            ...(related && related.length > 0 ? { relatedSlideIds: related } : {}),
        },
        severity: f.severity,
        evidence: { kind: 'opinion', detail: boundDetail(f.message) },
    };
}
