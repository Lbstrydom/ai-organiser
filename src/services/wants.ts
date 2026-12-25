/** "What do you want to do?": the ticks, each with what it turns on and the job that an AI must be able to do for it. Words are in `settingsPages.wants`. */
import { err, ok, type Result } from '../core/result';
import type { AiJobId } from './aiJobs';
import { FEATURE_BY_ID, type FeatureId } from '../core/features';
import { dependentsOf, isFeatureEnabled, resolveDisable, resolveEnable, type FeatureFlagsHost } from './featureService';

export const WANT_GROUPS = {
    take: ['youtube', 'pdf', 'pictures', 'newsletters', 'kindle', 'listen'],
    work: ['record', 'tasks', 'find', 'web'],
    make: ['make', 'onedrive', 'drive', 'ai-apps'],
} as const;
export type WantGroup = keyof typeof WANT_GROUPS;
export type WantId = (typeof WANT_GROUPS)[WantGroup][number];

export const WANTS: Readonly<Record<WantId, { readonly features: readonly FeatureId[]; readonly job?: AiJobId }>> = {
    youtube: { features: [], job: 'youtube' },
    pdf: { features: [], job: 'pdf' },
    pictures: { features: ['digitisation'], job: 'pictures' },
    newsletters: { features: ['newsletter'] },
    kindle: { features: ['kindle'] },
    listen: { features: ['audio-narration'], job: 'read-aloud' },
    record: { features: ['minutes'], job: 'recordings' },
    tasks: { features: ['inbox-sweep'] },
    find: { features: ['semantic-search'], job: 'search' },
    web: { features: ['research'], job: 'web-research' },
    make: { features: ['presentation', 'export'] },
    onedrive: { features: ['onedrive-link'] },
    drive: { features: ['cloud-inventory'] },
    'ai-apps': { features: ['ai-workspaces'] },
};
export const WANT_IDS = Object.keys(WANTS) as WantId[];

type Flags = Partial<Record<FeatureId, boolean>>;
interface WantSettings extends FeatureFlagsHost { aiJobsLeftOut?: string[] }

/** The ticks as the settings are now. A tick without a feature is on while its job is not left out. */
export function wantsOn(settings: WantSettings): Set<WantId> {
    return new Set(WANT_IDS.filter((id) => {
        const { features, job } = WANTS[id];
        return features.length > 0 ? features.every((f) => isFeatureEnabled(settings, f)) : !settings.aiJobsLeftOut?.includes(job ?? '');
    }));
}

/** Other features that a tick turns on because its own need them. Said beside it. */
export function wantAlso(settings: WantSettings, id: WantId): FeatureId[] {
    const { features } = WANTS[id];
    return [...new Set(features.flatMap((f) => resolveEnable(settings.featureFlags ?? {}, f).also))].filter((f) => !features.includes(f));
}

export interface WantPlan {
    readonly flags: Flags;
    readonly leftOut: string[];
    /** True when a feature goes on or off, which needs a reload. */
    readonly switches: boolean;
    /** Features that go off only because one that they need goes off: asked before it is done. */
    readonly alsoOff: readonly FeatureId[];
}

/** What the changed ticks do to the settings as they are now: first what goes away, then what comes, so that a feature a new tick needs stays on. */
export function planWants(settings: WantSettings, before: ReadonlySet<WantId>, after: ReadonlySet<WantId>): WantPlan {
    const off = WANT_IDS.filter((id) => before.has(id) && !after.has(id));
    const on = WANT_IDS.filter((id) => !before.has(id) && after.has(id));
    let flags: Flags = { ...settings.featureFlags };
    const asked = new Set<FeatureId>(off.flatMap((id) => WANTS[id].features));
    const also = new Set<FeatureId>();
    for (const feature of asked) {
        for (const dependent of dependentsOf({ featureFlags: flags }, feature)) also.add(dependent);
        flags = resolveDisable({ featureFlags: flags }, feature).flags;
    }
    for (const feature of on.flatMap((id) => WANTS[id].features)) flags = resolveEnable(flags, feature).flags;
    const jobs = (ids: readonly WantId[]): string[] => ids.filter((id) => WANTS[id].features.length === 0).map((id) => WANTS[id].job ?? '');
    const back = jobs(on);
    const ticked = [...new Set([...(settings.aiJobsLeftOut ?? []).filter((job) => !back.includes(job)), ...jobs(off)])];
    const leftOut = leftOutWith({ ...settings, aiJobsLeftOut: ticked }, flags) ?? [];
    const ids = Object.keys(FEATURE_BY_ID) as FeatureId[];
    return {
        flags, leftOut,
        switches: ids.some((id) => isFeatureEnabled(settings, id) !== isFeatureEnabled({ featureFlags: flags }, id)),
        alsoOff: [...also].filter((id) => !asked.has(id) && !isFeatureEnabled({ featureFlags: flags }, id)),
    };
}

/**
 * The jobs left out once these flags are the settings. A feature that a tick turns on or off takes its job along, whichever way it was switched:
 * turned on, the job is wanted again; turned off, nothing is said to be missing for it. The same list comes back when nothing changes.
 */
export function leftOutWith(settings: WantSettings, flags: Flags): string[] | undefined {
    const left = settings.aiJobsLeftOut;
    const next = new Set(left);
    for (const { features, job } of Object.values(WANTS)) {
        if (!job || features.length === 0) continue;
        const on = (from: FeatureFlagsHost): boolean => features.every((id) => isFeatureEnabled(from, id));
        const [was, is] = [on(settings), on({ featureFlags: flags })];
        if (is && !was) next.delete(job);
        if (was && !is) next.add(job);
    }
    return next.size === (left?.length ?? 0) && (left ?? []).every((job) => next.has(job)) ? left : [...next];
}

/** What a new install does not have on until somebody ticks it. Existing installs are never touched by this. */
const NOT_AT_START: readonly FeatureId[] = ['research', 'presentation', 'minutes', 'export', 'semantic-search'];

export function startOfNewInstall(settings: WantSettings, defaults: Flags): void {
    settings.featureFlags = { ...defaults, ...Object.fromEntries(NOT_AT_START.map((id) => [id, false])) };
    settings.aiJobsLeftOut = ['youtube', 'pdf', 'recordings'];
}

export interface WantHost {
    settings: WantSettings & { featureFlags: Flags };
    saveSettings(): Promise<void>;
    /** Stores the flags, and stops what a feature that goes off still does (a shared file is withdrawn, an index is removed). */
    applyFeatureFlags(flags: Flags): Promise<void>;
}

/** Settings with a change of features being stored: the ticks and the activation window wait for each other. */
export const saving = new WeakSet<object>();

/** Store the changed ticks in one write, worked out from the settings of this moment. A failed write leaves them as they were. */
export async function saveWants(host: WantHost, before: ReadonlySet<WantId>, after: ReadonlySet<WantId>): Promise<Result<'same' | 'saved' | 'reload'>> {
    const { settings } = host;
    if (WANT_IDS.every((id) => before.has(id) === after.has(id))) return ok('same');
    // One at a time: the plan of a second one would hold what the first can still take back.
    if (saving.has(settings)) return err('setting-not-saved');
    saving.add(settings);
    const was = settings.aiJobsLeftOut;
    const { flags, leftOut, switches } = planWants(settings, before, after);
    settings.aiJobsLeftOut = leftOut;
    try {
        if (switches) await host.applyFeatureFlags(flags);
        else await host.saveSettings();
        // It puts the old flags back by itself when they could not be stored.
        if (!switches || settings.featureFlags === flags) return ok(switches ? 'reload' : 'saved');
    } catch { /* told below */ } finally { saving.delete(settings); }
    // Only what is still ours: something else can have been set meanwhile.
    if (settings.aiJobsLeftOut === leftOut) settings.aiJobsLeftOut = was;
    return err('setting-not-saved');
}
