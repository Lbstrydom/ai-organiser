import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { FEATURE_REGISTRY, type FeatureId } from '../src/core/features';
import { defaultFeatureFlags, isFeatureEnabled } from '../src/services/featureService';
import { applyActivation, planActivation } from '../src/services/featureActivation';
import { setupNeeds } from '../src/services/setupNeeds';
import { leftOutWith, planWants, saveWants, startOfNewInstall, wantAlso, WANT_GROUPS, WANT_IDS, WANTS, wantsOn, type WantHost, type WantId } from '../src/services/wants';
import { en } from '../src/i18n/en';

type Settings = WantHost['settings'];
const make = (flags: Partial<Record<FeatureId, boolean>> = {}, leftOut?: string[]): Settings =>
    ({ featureFlags: { ...defaultFeatureFlags(), ...flags }, ...(leftOut ? { aiJobsLeftOut: leftOut } : {}) });
const all = (on: boolean): Partial<Record<FeatureId, boolean>> => Object.fromEntries(FEATURE_REGISTRY.filter((f) => !f.core).map((f) => [f.id, on]));
const enabled = (flags: Partial<Record<FeatureId, boolean>>): string[] => FEATURE_REGISTRY.filter((f) => isFeatureEnabled({ featureFlags: flags }, f.id)).map((f) => f.id);

describe('the ticks', () => {
    it('each stands in one group and has its words', () => {
        expect(Object.values(WANT_GROUPS).flat().sort()).toEqual([...WANT_IDS].sort());
        for (const id of WANT_IDS) expect(en.settingsPages.wants.names[id]).toBeTruthy();
        for (const id of WANT_IDS) expect(WANTS[id].features.length > 0 || !!WANTS[id].job, id).toBe(true);
    });

    it.each(WANT_IDS)('%s: a tick turns on its own feature and what that needs, and nothing else', (id) => {
        const settings = make(all(false), ['youtube', 'pdf']);
        const plan = planWants(settings, new Set(), new Set([id]));
        const expected = [...enabled(settings.featureFlags), ...WANTS[id].features, ...wantAlso(settings, id)];
        expect(new Set(enabled(plan.flags))).toEqual(new Set(expected));
        expect(plan.switches).toBe(WANTS[id].features.length > 0);
        expect(plan.leftOut).toEqual(['youtube', 'pdf'].filter((job) => job !== WANTS[id].job));
        expect([...wantsOn({ featureFlags: plan.flags, aiJobsLeftOut: plan.leftOut })]).toContain(id);
    });

    it.each(WANT_IDS)('%s: taking it away and setting it again gives the same settings', (id) => {
        const settings = make(all(true), []);
        const before = wantsOn(settings);
        expect(before.size).toBe(WANT_IDS.length);
        const without = new Set([...before].filter((other) => other !== id));
        const plan = planWants(settings, before, without);
        for (const feature of WANTS[id].features) expect(isFeatureEnabled({ featureFlags: plan.flags }, feature)).toBe(false);
        const back = planWants({ featureFlags: plan.flags, aiJobsLeftOut: plan.leftOut }, without, before);
        expect(back.leftOut).toEqual([]);
        for (const feature of WANTS[id].features) expect(isFeatureEnabled({ featureFlags: back.flags }, feature)).toBe(true);
    });

    it('says what else goes off, but not what the person took away as well', () => {
        const settings = make(all(true));
        const before = wantsOn(settings);
        const without = (...ids: WantId[]) => new Set([...before].filter((id) => !ids.includes(id)));
        const tasks = planWants(settings, before, without('tasks'));
        for (const id of tasks.alsoOff) expect(WANTS.tasks.features).not.toContain(id);
        for (const id of tasks.alsoOff) expect(isFeatureEnabled({ featureFlags: tasks.flags }, id)).toBe(false);
        expect(planWants(settings, before, before)).toMatchObject({ switches: false, alsoOff: [] });
    });

    it('nothing changed: nothing is stored', async () => {
        const host = { settings: make(), saveSettings: vi.fn(), applyFeatureFlags: vi.fn() };
        const before = wantsOn(host.settings);
        expect(await saveWants(host, before, new Set(before))).toEqual({ ok: true, value: 'same' });
        expect(host.saveSettings).not.toHaveBeenCalled();
        expect(host.applyFeatureFlags).not.toHaveBeenCalled();
    });

    it('switches go through the one way that also stops what a feature still does; a job alone is only saved', async () => {
        const settings = make({ kindle: false }, ['pdf']);
        const host: WantHost = { settings, saveSettings: vi.fn(async () => {}), applyFeatureFlags: vi.fn(async (flags) => { settings.featureFlags = flags; }) };
        const before = wantsOn(settings);
        expect(await saveWants(host, before, new Set([...before, 'pdf']))).toEqual({ ok: true, value: 'saved' });
        expect(settings.aiJobsLeftOut).toEqual([]);
        expect(host.applyFeatureFlags).not.toHaveBeenCalled();
        expect(await saveWants(host, wantsOn(settings), new Set([...wantsOn(settings), 'kindle']))).toEqual({ ok: true, value: 'reload' });
        expect(isFeatureEnabled(settings, 'kindle')).toBe(true);
    });

    it('a write that fails leaves the ticks as they were', async () => {
        const settings = make({ kindle: false }, ['pdf']);
        const { featureFlags } = settings;
        const host: WantHost = { settings, saveSettings: async () => { throw new Error('disk'); }, applyFeatureFlags: async () => { /* could not store: old flags stay */ } };
        const before = wantsOn(settings);
        expect(await saveWants(host, before, new Set([...before, 'pdf']))).toEqual({ ok: false, error: 'setting-not-saved' });
        expect(await saveWants(host, before, new Set([...before, 'pdf', 'kindle']))).toEqual({ ok: false, error: 'setting-not-saved' });
        expect(settings.aiJobsLeftOut).toEqual(['pdf']);
        expect(settings.featureFlags).toBe(featureFlags);
    });

    it('a new install starts with none of the ticks', () => {
        const settings = make();
        startOfNewInstall(settings, defaultFeatureFlags());
        expect([...wantsOn(settings)]).toEqual([]);
        expect(isFeatureEnabled(settings, 'summarize')).toBe(true);
        expect(settings.aiJobsLeftOut).toEqual(['youtube', 'pdf', 'recordings']);
    });

    it('a feature takes the job of its tick along, whichever way it is switched', async () => {
        const settings = make({ minutes: false }, ['youtube', 'recordings']);
        const on = { ...settings.featureFlags, minutes: true };
        expect(leftOutWith(settings, on)).toEqual(['youtube']);
        expect(planWants(settings, wantsOn(settings), new Set([...wantsOn(settings), 'record'])).leftOut).toEqual(['youtube']);
        expect(leftOutWith({ featureFlags: on, aiJobsLeftOut: ['youtube'] }, settings.featureFlags)).toEqual(['youtube', 'recordings']);
        // Nothing of it changes: the very same list, also when there is none
        expect(leftOutWith(settings, settings.featureFlags)).toBe(settings.aiJobsLeftOut);
        expect(leftOutWith(make({ kindle: false }), { ...make().featureFlags, kindle: true })).toBeUndefined();
        // From the menu, with a write that fails and one that does not
        const host = { settings, saveSettings: vi.fn().mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined) };
        const plan = planActivation(settings.featureFlags, 'minutes', false);
        expect((await applyActivation(host, plan)).ok).toBe(false);
        expect(settings.aiJobsLeftOut).toEqual(['youtube', 'recordings']);
        expect((await applyActivation(host, plan)).ok).toBe(true);
        expect(settings.aiJobsLeftOut).toEqual(['youtube']);
    });
});

describe('steps that only the person can do', () => {
    const settings = (over: Partial<typeof DEFAULT_SETTINGS> = {}) => ({ ...structuredClone(DEFAULT_SETTINGS), ...over });
    const steps = (s: ReturnType<typeof settings>, phone = false) => setupNeeds(s, phone).map((n) => n.step);

    it('nothing is asked for a feature that is off', () => {
        expect(steps(settings({ featureFlags: all(false) as never }))).toEqual([]);
    });
    it('everything on and nothing set up: each step once', () => {
        const found = steps(settings({ featureFlags: all(true) as never, sweepInboxFolders: [], aiShareFolders: [] }));
        expect(new Set(found).size).toBe(found.length);
        expect([...found].sort()).toEqual(['claude-folder', 'drive', 'google-tasks', 'inbox-folders', 'newsletter', 'share-folders']);
        for (const step of found) expect(en.settingsPages.needs[step].name).toBeTruthy();
    });
    it('set up: nothing more is asked', () => {
        expect(steps(settings({
            featureFlags: all(true) as never, sweepInboxFolders: ['In'], aiShareFolders: ['Share'], newsletterScriptUrl: 'x', tasksScriptUrl: 'x', cloudInventoryScriptUrl: 'x', claudeImportSourceFolder: 'x',
        }))).toEqual([]);
    });
    it('what only a computer can do is not asked for on a phone', () => {
        expect(steps(settings({ featureFlags: all(true) as never }), true)).not.toContain('claude-folder');
    });
    it('a step that two features share is also said when only the second is asked about', () => {
        const s = settings({ featureFlags: all(true) as never, sweepInboxFolders: [] });
        expect(setupNeeds(s, false, ['capture-inbox'])).toEqual([{ step: 'inbox-folders', feature: 'capture-inbox' }]);
        expect(setupNeeds(s, false, ['translate'])).toEqual([]);
    });
    it('names the feature that is on: the capture inbox alone also needs its folders', () => {
        const flags = { ...all(false), 'capture-inbox': true };
        const s = settings({ featureFlags: flags as never, sweepInboxFolders: [] });
        if (isFeatureEnabled(s, 'capture-inbox')) expect(setupNeeds(s, false)).toEqual([{ step: 'inbox-folders', feature: isFeatureEnabled(s, 'inbox-sweep') ? 'inbox-sweep' : 'capture-inbox' }]);
    });
});
