/**
 * The consulting rules catalogue (slide-designer-framework plan §4 R1–R15, §4.5 defect
 * codes, §4.7 executive-summary codes): language-neutral data in
 * `data/consulting-rules.json`, loaded and validated here. Prompt text for a phase is
 * generated from the catalogue: advice and AI rules become prompt lines, code rules a
 * short hint. Malformed entries are dropped with a warning (schemas degrade).
 *
 * Pure module: no Obsidian imports.
 */
import rulesJson from './data/consulting-rules.json';
import { logger } from '../../utils/logger';

export type RulePhase = 'storyboard' | 'designer' | 'render';
export type RuleEnforcement = 'code' | 'ai' | 'advice';
export type RuleSeverity = 'blocker' | 'major' | 'minor';
export type RuleStatus = 'enforced' | 'shadow';

export interface ConsultingRule {
    readonly id: string;
    readonly title: string;
    readonly phase: readonly RulePhase[];
    readonly enforcement: RuleEnforcement;
    /** A stable id resolved to a TypeScript check elsewhere. */
    readonly check?: string;
    /** advice/ai rules: the prompt line; code rules: a short hint. */
    readonly promptText?: string;
    readonly severity: RuleSeverity;
    readonly status: RuleStatus;
    /** A closed fix-transform id the repair prompt names (§4.5). */
    readonly fixTransform?: string;
}

const PHASES: readonly RulePhase[] = ['storyboard', 'designer', 'render'];
const ENFORCEMENTS: readonly RuleEnforcement[] = ['code', 'ai', 'advice'];
const SEVERITIES: readonly RuleSeverity[] = ['blocker', 'major', 'minor'];
const STATUSES: readonly RuleStatus[] = ['enforced', 'shadow'];

function validateRule(raw: unknown): ConsultingRule | string {
    if (!raw || typeof raw !== 'object') return 'not an object';
    const o = raw as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id) return 'missing id';
    if (typeof o.title !== 'string' || !o.title) return 'missing title';
    if (!Array.isArray(o.phase) || o.phase.length === 0 || !o.phase.every((p) => PHASES.includes(p as RulePhase))) return 'bad phase';
    if (!ENFORCEMENTS.includes(o.enforcement as RuleEnforcement)) return 'bad enforcement';
    if (!SEVERITIES.includes(o.severity as RuleSeverity)) return 'bad severity';
    if (!STATUSES.includes(o.status as RuleStatus)) return 'bad status';
    for (const key of ['check', 'promptText', 'fixTransform'] as const) {
        if (o[key] !== undefined && typeof o[key] !== 'string') return `bad ${key}`;
    }
    return {
        id: o.id, title: o.title, phase: [...(o.phase as RulePhase[])],
        enforcement: o.enforcement as RuleEnforcement, severity: o.severity as RuleSeverity, status: o.status as RuleStatus,
        ...(o.check !== undefined ? { check: o.check as string } : {}),
        ...(o.promptText !== undefined ? { promptText: o.promptText as string } : {}),
        ...(o.fixTransform !== undefined ? { fixTransform: o.fixTransform as string } : {}),
    };
}

/** Validate a raw rules array: valid rules kept (first wins on a duplicate id), the rest reported. */
export function validateRules(raw: unknown): { rules: ConsultingRule[]; dropped: { id: string; reason: string }[] } {
    const rules: ConsultingRule[] = [];
    const dropped: { id: string; reason: string }[] = [];
    if (!Array.isArray(raw)) return { rules, dropped: [{ id: '(catalogue)', reason: 'rules is not an array' }] };
    const seen = new Set<string>();
    for (const item of raw) {
        const result = validateRule(item);
        const id = typeof (item as { id?: unknown } | null)?.id === 'string' ? (item as { id: string }).id : '(unknown)';
        if (typeof result === 'string') { dropped.push({ id, reason: result }); continue; }
        if (seen.has(result.id)) { dropped.push({ id: result.id, reason: 'duplicate id' }); continue; }
        seen.add(result.id);
        rules.push(result);
    }
    return { rules, dropped };
}

const loaded = validateRules((rulesJson as { rules: unknown }).rules);
for (const d of loaded.dropped) logger.warn('ConsultingRules', `dropped rule "${d.id}": ${d.reason}`);

export const CONSULTING_RULES: readonly ConsultingRule[] = Object.freeze(loaded.rules);

export function ruleFor(id: string): ConsultingRule | undefined {
    return CONSULTING_RULES.find((r) => r.id === id);
}

/** Every rule that applies in a phase, in catalogue order. */
export function rulesForPhase(phase: RulePhase): ConsultingRule[] {
    return CONSULTING_RULES.filter((r) => r.phase.includes(phase));
}

/** The prompt lines a phase carries: advice/ai rules their text, code rules a short hint. Rules without text add none. */
export function promptLinesFor(phase: RulePhase): string[] {
    return rulesForPhase(phase)
        .filter((r) => typeof r.promptText === 'string' && r.promptText.length > 0)
        .map((r) => r.promptText as string);
}
