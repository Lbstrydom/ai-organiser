import { describe, it, expect } from 'vitest';
import {
    resolvePolicy, reconcileStoredPolicy, isAllOff, isEligible, POLICY_ALL_OFF, POLICY_MEMBERS, BUILT_MEMBERS,
} from '../src/services/presentationIr/featurePolicy';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';

describe('feature policy resolver', () => {
    it('resolves every member off while the master switch is off, whatever the overrides say', () => {
        for (const planMode of ['storyline', 'direct'] as const) {
            const r = resolvePolicy({ framework: false, overrides: { designerPass: true, slideChecks: 'shown' } }, { planMode });
            expect(r.policy).toBe(POLICY_ALL_OFF);
            expect(isAllOff(r.policy)).toBe(true);
            expect(r.disabled).toEqual([]);
        }
    });

    it('keeps today\'s judgement-visual behaviour in the all-off policy (debt C3)', () => {
        expect(POLICY_ALL_OFF.judgementVisuals).toBe('always');
    });

    it('gives the storyline path the "what on means" defaults that are built', () => {
        const { policy } = resolvePolicy({ framework: true }, { planMode: 'storyline' });
        expect(policy.capabilityGuide).toBe(true);
        expect(policy.computedVisuals).toBe(true);
        expect(policy.designerPass).toBe(true);
        expect(policy.slideChecks).toBe('shadow');
        expect(policy.execSummaryCheck).toBe(true);
        expect(policy.judgementVisuals).toBe('grounded-only');
        // Members whose code has not shipped resolve off with a reason.
        for (const m of POLICY_MEMBERS) {
            if (!BUILT_MEMBERS.has(m)) expect(policy[m]).toBe(POLICY_ALL_OFF[m]);
        }
    });

    it('gives the direct path only the checks (and patterns once built), never the designer or repair', () => {
        const { policy, disabled } = resolvePolicy({ framework: true, overrides: { designerPass: true, autoRepair: 'both', keepIfBetter: true } }, { planMode: 'direct' });
        expect(policy.designerPass).toBe(false);
        expect(policy.autoRepair).toBe('off');
        expect(policy.execSummaryCheck).toBe(false);
        expect(policy.slideChecks).toBe('shadow');
        expect(disabled.some((d) => d.member === 'designerPass' && d.reason === 'not-on-this-path')).toBe(true);
    });

    it('disables an unmet member with a stated reason instead of rejecting the settings', () => {
        const r = resolvePolicy({ framework: true, overrides: { capabilityGuide: false } }, { planMode: 'storyline' });
        expect(r.policy.designerPass).toBe(false);
        expect(r.disabled).toContainEqual({ member: 'designerPass', reason: 'needs-capability-guide' });
    });

    it('reports unknown members and invalid values and never honours them', () => {
        const r = resolvePolicy({ framework: true, overrides: { warpDrive: true, slideChecks: 'loud' } }, { planMode: 'storyline' });
        expect(r.disabled).toContainEqual({ member: 'warpDrive', reason: 'unknown-member' });
        expect(r.disabled).toContainEqual({ member: 'slideChecks', reason: 'invalid-value' });
        expect(r.policy.slideChecks).toBe('shadow');
        expect((r.policy as unknown as Record<string, unknown>).warpDrive).toBeUndefined();
    });

    it('honours a valid override', () => {
        const r = resolvePolicy({ framework: true, overrides: { slideChecks: 'shown' } }, { planMode: 'storyline' });
        expect(r.policy.slideChecks).toBe('shown');
    });

    it('keeps judgement visuals "off" when overridden, and eligibility then excludes them', () => {
        const r = resolvePolicy({ framework: true, overrides: { judgementVisuals: 'off' } }, { planMode: 'storyline' });
        expect(r.policy.judgementVisuals).toBe('off');
        expect(isEligible('judgement', r.policy)).toBe(false);
        expect(isEligible('none', r.policy)).toBe(true);
        expect(isEligible('pattern', POLICY_ALL_OFF)).toBe(false);
    });
});

describe('stored policy reconciliation (debt C2)', () => {
    const on = resolvePolicy({ framework: true }, { planMode: 'storyline' }).policy;

    it('a behaviour member stored off stays off; turning one off in settings also wins', () => {
        const stored = { ...on, designerPass: false };
        expect(reconcileStoredPolicy(stored, on).policy.designerPass).toBe(false);
        expect(reconcileStoredPolicy(on, POLICY_ALL_OFF).policy.designerPass).toBe(false);
    });

    it('content members come from the stored policy so a deck renders as it was built', () => {
        const stored = { ...POLICY_ALL_OFF, judgementVisuals: 'grounded-only' };
        expect(reconcileStoredPolicy(stored, POLICY_ALL_OFF).policy.judgementVisuals).toBe('grounded-only');
    });

    it('drops and reports an unknown stored member', () => {
        const r = reconcileStoredPolicy({ ...on, futureThing: 1 }, on);
        expect(r.disabled).toContainEqual({ member: 'futureThing', reason: 'unknown-member' });
    });

    it('a missing stored policy is the current one', () => {
        expect(reconcileStoredPolicy(undefined, on).policy).toBe(on);
    });
});

describe('settings for the framework', () => {
    it('defaults off and migrates a stored file without the keys to off', () => {
        expect(DEFAULT_SETTINGS.presentationDesignerFramework).toBe(false);
        expect(DEFAULT_SETTINGS.presentationDesignerOverrides).toEqual({});
        const old: Record<string, unknown> = { presentationModelRoles: { storyboardGenerator: null, independentCritic: null } };
        migrateOldSettings(old);
        expect(old.presentationDesignerFramework).toBe(false);
        expect(old.presentationDesignerOverrides).toEqual({});
        expect((old.presentationModelRoles as Record<string, unknown>).slideDesigner).toBeNull();
    });
});

describe('audit A-r1 H2: prototype keys are unknown members', () => {
    it('reports toString / constructor / __proto__ as unknown and never throws', () => {
        const overrides = JSON.parse('{"toString":true,"constructor":"on","__proto__":{"x":1}}') as Record<string, unknown>;
        const r = resolvePolicy({ framework: true, overrides }, { planMode: 'storyline' });
        const proto = r.disabled.filter((d) => ['toString', 'constructor', '__proto__'].includes(d.member));
        expect(proto).toHaveLength(3);
        expect(proto.every((d) => d.reason === 'unknown-member')).toBe(true);
        expect(() => reconcileStoredPolicy(overrides, r.policy)).not.toThrow();
    });
});

describe('Cluster C members (PR 4)', () => {
    it('stay off with the framework on unless overridden, and resolve on when overridden', () => {
        const on = resolvePolicy({ framework: true }, { planMode: 'storyline' }).policy;
        for (const m of ['bindings', 'renderChecks', 'renderChecksScored', 'titleRules', 'numberFormat', 'statusColours'] as const) expect(on[m]).toBe(false);
        expect(on.overflowPolicy).toBe('legacy');
        const over = resolvePolicy({ framework: true, overrides: { renderChecks: true, renderChecksScored: true, overflowPolicy: 'reflow', bindings: true, numberFormat: true, titleRules: true, statusColours: true } }, { planMode: 'storyline' });
        expect(over.policy.renderChecks).toBe(true);
        expect(over.policy.renderChecksScored).toBe(true);
        expect(over.policy.overflowPolicy).toBe('reflow');
        expect(over.disabled.filter((d) => d.reason === 'not-built')).toEqual([]);
    });

    it('scored checks and reflow still need the render checks', () => {
        const r = resolvePolicy({ framework: true, overrides: { renderChecksScored: true, overflowPolicy: 'reflow' } }, { planMode: 'storyline' });
        expect(r.policy.renderChecksScored).toBe(false);
        expect(r.policy.overflowPolicy).toBe('legacy');
        expect(r.disabled.map((d) => d.reason)).toEqual(['needs-render-checks', 'needs-render-checks']);
    });
});
