import { describe, expect, it } from 'vitest';
import {
    VISUAL_CAPABILITIES, INSIGHT_RELATIONSHIP, INSIGHTS, RELATIONSHIPS, capabilityFor, capabilitiesForRelationship,
    eligibleCapabilities, validateCapabilityEntries,
} from '../src/services/presentationIr/visualCapabilities';
import { BlockSchema } from '../src/services/presentationIr/slideIr';
import { suggestedVisualSchema } from '../src/services/presentationIr/consultantStoryboard';
import { POLICY_ALL_OFF, type PresentationFeaturePolicy } from '../src/services/presentationIr/featurePolicy';
import registryJson from '../src/services/presentationIr/data/visual-capabilities.json';
import insightJson from '../src/services/presentationIr/data/insight-relationships.json';
import { budgetFor } from '../src/services/presentationIr/slotBudgets';

const IR_KINDS: string[] = BlockSchema.options.map((o) => (o.shape.kind as unknown as { value: string }).value);
const STORYBOARD_TYPES: string[] = [...suggestedVisualSchema.options];
const WAVE_1 = ['key-figure', 'kpi-row', 'chevron-process', 'from-to', 'status-cards', 'comparison-columns', 'options-recommendation', 'pros-cons', 'next-steps'];
const TERMINAL = new Set(['bullets', 'paragraph', 'none']);

describe('registry loads whole', () => {
    it('keeps every entry in the file (nothing dropped at load)', () => {
        expect(VISUAL_CAPABILITIES.length).toBe((registryJson as { entries: unknown[] }).entries.length);
    });
    it('has unique ids', () => {
        expect(new Set(VISUAL_CAPABILITIES.map((c) => c.id)).size).toBe(VISUAL_CAPABILITIES.length);
    });
});

describe('completeness, both directions', () => {
    it('every IR block kind has an entry', () => {
        expect(IR_KINDS.length).toBeGreaterThan(10);
        for (const kind of IR_KINDS) {
            expect(VISUAL_CAPABILITIES.some((c) => c.irKind === kind), `IR kind ${kind}`).toBe(true);
        }
    });
    it('every storyboard visual type has an entry', () => {
        for (const t of STORYBOARD_TYPES) {
            expect(VISUAL_CAPABILITIES.some((c) => c.phase1Type === t), `storyboard type ${t}`).toBe(true);
        }
    });
    it('every entry\'s irKind exists (or is the pattern kind) and every phase1Type is a storyboard type', () => {
        for (const c of VISUAL_CAPABILITIES) {
            expect([...IR_KINDS, 'pattern'], c.id).toContain(c.irKind);
            if (c.phase1Type !== undefined) expect(STORYBOARD_TYPES, c.id).toContain(c.phase1Type);
        }
    });
    it('every entry\'s fallback exists as an IR kind; only terminal primitives have none', () => {
        for (const c of VISUAL_CAPABILITIES) {
            if (c.fallback === null) expect(TERMINAL.has(c.id), `${c.id} has no fallback`).toBe(true);
            else expect(IR_KINDS, `${c.id} fallback`).toContain(c.fallback);
        }
    });
    it('2x2 and harvey are judgement visuals; the nine wave-1 patterns are pattern-gated pattern entries', () => {
        expect(capabilityFor('matrix-2x2')?.gate).toBe('judgement');
        expect(capabilityFor('harvey')?.gate).toBe('judgement');
        for (const id of WAVE_1) {
            const c = capabilityFor(id);
            expect(c, id).toBeDefined();
            expect(c?.irKind).toBe('pattern');
            expect(c?.gate).toBe('pattern');
            expect(c?.patternId).toBe(id);
        }
    });
});

describe('the insight map', () => {
    it('is total, onto relationships', () => {
        for (const i of INSIGHTS) expect(RELATIONSHIPS).toContain(INSIGHT_RELATIONSHIP[i]);
        expect(Object.keys((insightJson as { map: object }).map).sort()).toEqual([...INSIGHTS].sort());
    });
    it('every entry\'s insights map into its own relationships', () => {
        for (const c of VISUAL_CAPABILITIES) {
            for (const i of c.insights) expect(c.relationships, `${c.id}/${i}`).toContain(INSIGHT_RELATIONSHIP[i]);
        }
    });
});

describe('capacity matches the slot budgets (one source)', () => {
    it('no entry promises more label characters than its slot holds', () => {
        for (const c of VISUAL_CAPABILITIES) {
            const b = budgetFor(c.id);
            if (b !== undefined) expect(c.capacity.maxLabelChars, c.id).toBeLessThanOrEqual(b);
        }
    });
    it('capacity ranges are well formed', () => {
        for (const c of VISUAL_CAPABILITIES) expect(c.capacity.maxItems).toBeGreaterThanOrEqual(c.capacity.minItems);
    });
});

describe('degrade on a malformed entry', () => {
    const good = (registryJson as { entries: unknown[] }).entries[0] as Record<string, unknown>;
    it('drops a bad entry and keeps the rest', () => {
        const bad = { ...good, id: 'bad-gate', gate: 'nope' };
        const noId = { ...good, id: '' };
        const outsideInsight = { ...good, id: 'bad-insight', relationships: ['text'], insights: ['trend'] };
        const r = validateCapabilityEntries([good, bad, noId, outsideInsight, 42, null]);
        expect(r.entries.map((e) => e.id)).toEqual([good.id]);
        expect(r.dropped.length).toBe(5);
        expect(r.dropped.find((d) => d.id === 'bad-insight')?.reason).toMatch(/maps outside/);
    });
    it('drops a duplicate id and a bad capacity', () => {
        const r = validateCapabilityEntries([good, good, { ...good, id: 'x', capacity: { minItems: 3, maxItems: 1, maxLabelChars: 5 } }]);
        expect(r.entries.length).toBe(1);
        expect(r.dropped.map((d) => d.reason)).toEqual(['duplicate id', 'capacity maxItems below minItems']);
    });
    it('a non-array registry yields nothing, not a throw', () => {
        expect(validateCapabilityEntries({}).entries).toEqual([]);
    });
});

describe('eligibility', () => {
    const on: PresentationFeaturePolicy = { ...POLICY_ALL_OFF, patterns: true };
    it('all-off excludes patterns, keeps judgement visuals (today\'s behaviour: always)', () => {
        const ids = eligibleCapabilities(POLICY_ALL_OFF).map((c) => c.id);
        for (const id of WAVE_1) expect(ids).not.toContain(id);
        expect(ids).toContain('harvey');
    });
    it('judgement off excludes 2x2 and harvey', () => {
        const ids = eligibleCapabilities({ ...POLICY_ALL_OFF, judgementVisuals: 'off' }).map((c) => c.id);
        expect(ids).not.toContain('harvey');
        expect(ids).not.toContain('matrix-2x2');
    });
    it('patterns on lists the patterns for their relationship', () => {
        expect(capabilitiesForRelationship('sequence', on).map((c) => c.id)).toContain('chevron-process');
        expect(capabilitiesForRelationship('sequence', POLICY_ALL_OFF).map((c) => c.id)).not.toContain('chevron-process');
        expect(capabilitiesForRelationship('time-series', POLICY_ALL_OFF).map((c) => c.id)).toEqual(['line-chart']);
    });
    it('capabilityFor an unknown id is undefined', () => {
        expect(capabilityFor('nope')).toBeUndefined();
    });
});

describe('consulting rules catalogue', () => {
    it('has R1–R15 and the §4.5/§4.7 defect codes, none dropped at load', async () => {
        const { CONSULTING_RULES, ruleFor, rulesForPhase, promptLinesFor, validateRules } = await import('../src/services/presentationIr/consultingRules');
        const raw = (await import('../src/services/presentationIr/data/consulting-rules.json')).default as { rules: unknown[] };
        expect(CONSULTING_RULES.length).toBe(raw.rules.length);
        for (let i = 1; i <= 15; i++) expect(ruleFor(`R${i}`), `R${i}`).toBeDefined();
        for (const code of ['TI-TOPIC', 'TI-UNQUANT', 'BODY-RESTATE', 'BODY-MULTI', 'PROCESS-AS-TEXT', 'FILL-LOW', 'FILL-HIGH', 'DIVERSITY-LOW', 'X-COUNT', 'X-VALUE', 'X-PART-WHOLE', 'X-RANK', 'V-LINE-UNORDERED', 'V-SHARE-SUM', 'ES-UNMAPPED', 'ES-NUMBER-ABSENT', 'ES-GAP']) {
            const r = ruleFor(code);
            expect(r, code).toBeDefined();
            expect(r?.status).toBe('shadow');
            expect(r?.enforcement).toBe('code');
            expect(r?.fixTransform).toBeTruthy();
        }
        expect(rulesForPhase('render').map((r) => r.id)).toContain('R12');
        expect(rulesForPhase('storyboard').map((r) => r.id)).not.toContain('R12');
        // advice/ai rules become prompt lines; deterministic output
        expect(promptLinesFor('storyboard')).toEqual(promptLinesFor('storyboard'));
        expect(promptLinesFor('storyboard').join('\n')).toContain('situation, complication and question');
        expect(promptLinesFor('render').length).toBeGreaterThan(0);
        expect(promptLinesFor('render').join('\n')).not.toContain('situation');
        const bad = validateRules([{ id: 'X', title: 't', phase: ['nope'], enforcement: 'code', severity: 'minor', status: 'shadow' }, raw.rules[0]]);
        expect(bad.rules.length).toBe(1);
        expect(bad.dropped[0].reason).toBe('bad phase');
    });
});
