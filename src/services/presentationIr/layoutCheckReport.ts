/**
 * Turns one off-screen layout measurement (`checkDeckLayout`) into what the slide quality surface
 * shows: quality findings for every slide, plus one plain status line that says what was checked.
 *
 * Never a silent pass: a measurement that did not run, or that could not measure some slides,
 * says so in the status line and as one deck-wide finding. Pure: no DOM, no Obsidian.
 */

import type { Result } from '../../core/result';
import type { QualityFinding, QualityFindingCategory } from '../chat/presentationTypes';
import type { RenderCheckResult, RenderFinding, RenderRule } from './renderChecks';

/** User-facing words: the `layoutCheck*` keys of `t.modals.unifiedChat` (passed as is). */
export interface LayoutCheckText {
    /** `{n}` = slides measured. */
    layoutCheckedClean: string;
    /** `{n}` = slides measured, `{count}` = problems found. */
    layoutCheckedFound: string;
    /** `{done}` = slides measured, `{n}` = all slides, `{count}` = problems found. */
    layoutCheckedPartial: string;
    layoutChecksOff: string;
    layoutChecksTimeout: string;
    layoutChecksFailed: string;
    layoutNotMeasuredIssue: string;
    layoutNotMeasuredSuggestion: string;
}

export interface LayoutCheckReport {
    findings: QualityFinding[];
    /** One sentence for the quality panel; never empty. */
    status: string;
}

const RENDER_CATEGORY: Record<RenderRule, QualityFindingCategory> = {
    'render-overflow': 'overflow', 'render-clipped': 'overflow', 'title-too-long': 'typography', 'source-hidden': 'structure',
    'font-below-minimum': 'typography', 'block-collision': 'spacing', 'reading-order': 'alignment',
};

/** Render findings as quality findings; with `titleRules` the two-row title rule is enforced (HIGH, §3 R4). */
export function toQualityFindings(findings: readonly RenderFinding[], titleRules: boolean): QualityFinding[] {
    return findings.map((f) => ({
        slideIndex: f.slideIndex,
        category: RENDER_CATEGORY[f.rule] ?? 'structure',
        issue: f.issue,
        suggestion: f.suggestion,
        severity: f.rule === 'title-too-long' && titleRules ? 'HIGH' : f.severity,
    }));
}

const fill = (s: string, v: Record<string, number>): string => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

export function layoutCheckReport(result: Result<RenderCheckResult>, text: LayoutCheckText, titleRules: boolean): LayoutCheckReport {
    const notMeasured: QualityFinding = { category: 'structure', severity: 'LOW', issue: text.layoutNotMeasuredIssue, suggestion: text.layoutNotMeasuredSuggestion };
    if (!result.ok) {
        return { findings: [notMeasured], status: result.error === 'layout-timeout' ? text.layoutChecksTimeout : text.layoutChecksFailed };
    }
    const r = result.value;
    if (r.outcome === 'unavailable') return { findings: [notMeasured], status: text.layoutChecksFailed };
    const findings = toQualityFindings(r.findings, titleRules);
    const n = r.slideCount ?? 0;
    const missed = r.unmeasured?.length ?? 0;
    if (r.outcome === 'partial' || missed > 0) {
        return { findings: [...findings, notMeasured], status: fill(text.layoutCheckedPartial, { done: Math.max(0, n - missed), n, count: findings.length }) };
    }
    return { findings, status: findings.length === 0 ? fill(text.layoutCheckedClean, { n }) : fill(text.layoutCheckedFound, { n, count: findings.length }) };
}
