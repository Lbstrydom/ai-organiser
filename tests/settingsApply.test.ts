import { describe, it, expect, vi } from 'vitest';
import { createApplyRunner, describeFailedParts } from '../src/core/settingsApply';
import { describeError, isGuidanceCode } from '../src/core/friendlyErrors';
import { getTranslations } from '../src/i18n';

describe('applying saved settings', () => {
    it('a failing part is recorded, later parts still run, and the outcome names it', async () => {
        const run = createApplyRunner();
        const after = vi.fn();
        expect(await run.part('AI provider', () => { throw new Error('no key'); })).toBe(false);
        expect(await run.part('upkeep', async () => { after(); })).toBe(true);
        expect(after).toHaveBeenCalled();
        expect(run.outcome().failed).toEqual(['AI provider']);
        expect(describeFailedParts(run.outcome())).toBe('AI provider');
    });

    it('rejected async parts are recorded too, and an all-good run reports nothing', async () => {
        const run = createApplyRunner();
        await run.part('search index', () => Promise.reject(new Error('x')));
        await run.part('search index', () => Promise.reject(new Error('y')));
        expect(describeFailedParts(run.outcome())).toBe('search index');
        expect(createApplyRunner().outcome().failed).toEqual([]);
    });

    it('settings-not-applied has guidance with a next step', () => {
        expect(isGuidanceCode('settings-not-applied')).toBe(true);
        const g = describeError(getTranslations('en'), 'settings-not-applied');
        expect(g.message).toMatch(/saved/);
        expect(g.nextStep.length).toBeGreaterThan(0);
    });
});
