/**
 * Neutral structural-audit types (audit M16 — layering). The dot-dash serializer
 * (presentationIr layer) renders audit findings but must NOT import from the
 * higher chat/audit-service layer. These shared types live here so both the
 * serializer and `consultantAuditService` import DOWNWARD into one neutral module.
 */
/** The closed argument-fault kinds of the sharper reviewer checklist (plan §4.6); asked for only with `criticChecklist` on. */
export const ARGUMENT_FAULT_KINDS = [
    'missing-what-has-to-be-true', 'title-overclaims-evidence', 'alternative-missing', 'figure-conflict', 'ranking-contradicts-values',
] as const;
export type ArgumentFaultKind = typeof ARGUMENT_FAULT_KINDS[number];

/** What a reviewer judges in an outline that summarises (`outlineKind.ts`), in place of the argument kinds. */
export const SUMMARY_FAULT_KINDS = ['coverage', 'balance', 'duplicate', 'title-content'] as const;
export type SummaryFaultKind = typeof SUMMARY_FAULT_KINDS[number];

export type StructuralDimension =
    | 'grounding' | 'action-title' | 'one-message' | 'chart-appropriateness' | 'mece' | 'laddering'
    | ArgumentFaultKind | SummaryFaultKind;
export type Severity = 'blocker' | 'major' | 'minor';

export interface StructuralFinding {
    readonly slideId?: string; // absent → deck-level
    readonly dimension: StructuralDimension;
    readonly severity: Severity;
    readonly message: string;
    /** Other slides the finding names (a `figure-conflict` names both slides). */
    readonly relatedSlideIds?: readonly string[];
    /** Set on an independent-critic finding: whether the critic ran on a model different from the generator's (llm-option-fidelity D3). */
    /** Counted by code, not a guess: shown beside the reviewer's points too, unless one of them on the same slide says one of these words. */
    readonly certain?: readonly string[];
    readonly criticIndependence?: 'same' | 'different' | 'unknown';
}

export interface StructuralAuditResult {
    readonly findings: readonly StructuralFinding[];
    /** slideId → findings; deck-level findings live under `DECK_LEVEL_KEY`. */
    readonly bySlide: ReadonlyMap<string, readonly StructuralFinding[]>;
}

/**
 * The map key for deck-level (non-slide) findings (audit M8/M21/M22 — was a bare
 * magic `''`). Exported so the serializer + audit agree on one documented sentinel.
 */
export const DECK_LEVEL_KEY = '';
