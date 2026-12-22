/**
 * Which model takes a slides role with today's settings. The chat runs on it and the Slides settings show it, so what is shown is
 * what happens.
 */
import type AIOrganiserPlugin from '../../main';
import type { Result } from '../../core/result';
import type { AdapterType } from '../adapters';
import { logger } from '../../utils/logger';
import { ALL_ADAPTERS, PROVIDER_DEFAULT_MODEL } from '../adapters/providerRegistry';
import { resolveProviderConnection } from '../apiKeyHelpers';
import { effectiveAzureClaudeDeployment, effectiveAzureGptModel } from '../azure/azureModelSync';
import { isAzureMode } from '../azure/endpointResolver';
import { routeRole } from '../llm/optionCapabilities';
import { resolveForProvider } from '../specialistModelResolver';
import { resolveProviderProfile, type ProviderProfile } from '../providerProfile';
import { resolvePolicy } from './featurePolicy';
import { familyOf, resolveReviewerFamily, type PresentationRole, type ResolvedRole } from './presentationModelResolver';

/**
 * The providers a role may need that are set up (key found, and for Azure an endpoint). Only the chosen ones and, for an unchosen
 * reviewer, the possible other-family ones are looked up; in Azure mode a personal Claude or OpenAI key is not even read, and
 * with a local main model none is.
 */
async function connectedProviders(plugin: AIOrganiserPlugin, profile: ProviderProfile, reviewerFamily: 'main' | 'other'): Promise<Set<AdapterType>> {
    const roles = plugin.settings.presentationModelRoles;
    const wanted = new Set<string>(Object.values(roles ?? {}).filter((p): p is string => !!p));
    if (reviewerFamily === 'other' && !roles?.independentCritic && profile.provider !== 'local') {
        wanted.add('azure-claude').add('azure-openai');
        if (!isAzureMode(plugin.settings)) wanted.add('claude').add('openai');
    }
    const known = ALL_ADAPTERS.filter((p) => wanted.has(p));
    const found = await Promise.all(known.map((p) => resolveProviderConnection(plugin, p)));
    return new Set(known.filter((_p, i) => found[i] !== null));
}

export interface SlideRole { readonly profile: ProviderProfile; readonly resolved: Result<ResolvedRole> }

/** `reviewerFamily`: the policy member; 'main' = an unchosen reviewer is the main model, exactly as without the framework. */
export async function resolveSlideRole(plugin: AIOrganiserPlugin, role: PresentationRole, reviewerFamily: 'main' | 'other'): Promise<SlideRole> {
    const s = plugin.settings;
    const profile = await resolveProviderProfile(plugin);
    const ready = await connectedProviders(plugin, profile, reviewerFamily);
    const resolved = resolveReviewerFamily(role, {
        profile, roles: s.presentationModelRoles, reviewerFamily,
        hasKey: (p) => ready.has(p),
        azureDeployment: (p) => (p === 'azure-openai' ? effectiveAzureGptModel(s) : effectiveAzureClaudeDeployment(s)),
    });
    return { profile, resolved };
}

/** `model`: the name in use today, a `latest-*` choice looked up. */
export interface ModelInUse { readonly provider: AdapterType | 'local'; readonly model: string }
export interface ReviewPairing {
    readonly writer: ModelInUse;
    readonly reviewer: ModelInUse;
    /**
     * `different`: two model families. `same-model`, `same-family`: what they share. `unknown`: a family is not recognised.
     */
    readonly relation: 'different' | 'same-model' | 'same-family' | 'unknown';
    /** Why the main model reviews although another was wanted. */
    readonly fallback?: 'no-other-model' | 'chosen-not-set-up' | 'cannot-switch' | 'local';
    /** The person picked the reviewer. */
    readonly chosen: boolean;
    /** An unchosen reviewer is picked automatically (the designer framework is on). */
    readonly automatic: boolean;
}

function inUse(provider: AdapterType | 'local', model: string): ModelInUse {
    return { provider, model: provider === 'local' ? model : resolveForProvider(provider, model || PROVIDER_DEFAULT_MODEL[provider]) || model };
}

/** Who writes the outline and who reviews it right now. Null when a role cannot be resolved. Never throws. */
export async function describeReview(plugin: AIOrganiserPlugin): Promise<ReviewPairing | null> {
    try {
        const s = plugin.settings;
        const { reviewerFamily } = resolvePolicy({ framework: s.presentationDesignerFramework === true, overrides: s.presentationDesignerOverrides }, { planMode: 'storyline' }).policy;
        const [w, r] = await Promise.all([resolveSlideRole(plugin, 'storyboard_generator', reviewerFamily), resolveSlideRole(plugin, 'structural_critic', reviewerFamily)]);
        if (!w.resolved.ok || !r.resolved.ok) return null;
        const main = inUse(r.profile.provider, r.profile.model);
        const got = r.resolved.value;
        const chosen = !!s.presentationModelRoles?.independentCritic;
        const automatic = !chosen && reviewerFamily === 'other';
        let fallback: ReviewPairing['fallback'];
        if (got.fellBackToMain) fallback = chosen ? 'chosen-not-set-up' : 'no-other-model';
        else if ((got.modelOverride || got.crossProvider) && routeRole(got.provider, !got.crossProvider).route === 'downgrade') fallback = 'cannot-switch';
        else if (automatic && main.provider === 'local' && !got.crossProvider) fallback = 'local';
        const writer = inUse(w.resolved.value.provider, w.resolved.value.resolvedModel);
        const reviewer = fallback ? main : inUse(got.provider, got.resolvedModel);
        return { writer, reviewer, relation: relationOf(writer, reviewer), ...(fallback ? { fallback } : {}), chosen, automatic };
    } catch (e) {
        logger.warn('Presentation', `who writes and reviews could not be read: ${e instanceof Error ? e.name : 'error'}`);
        return null;
    }
}

function relationOf(a: ModelInUse, b: ModelInUse): ReviewPairing['relation'] {
    if (a.provider === b.provider && a.model === b.model) return 'same-model';
    const fa = familyOf(a.provider, a.model);
    const fb = familyOf(b.provider, b.model);
    if (fa === 'other' || fb === 'other') return 'unknown';
    if (fa !== fb) return 'different';
    return a.model === b.model ? 'same-model' : 'same-family';
}
