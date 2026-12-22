/**
 * Presentation model resolver (plan Cluster B / Phase 4) — a THIN resolver built
 * ON the existing model infra (`specialistModelResolver`, `modelCapabilities`,
 * `providerProfile`, `providerRegistry`); it introduces NO new model catalog (plan
 * M1). It maps the pipeline's 5 logical roles to the 2 user-facing settings (M8),
 * resolves each to a concrete provider + `latest-*`-resolved model, and applies the
 * cross-family-independence + competence invariant for the critic.
 *
 * Phases 1-3 do NOT depend on this (they use the configured main model); it's
 * additive — the generator role can opt a role onto a different provider, and the
 * Cluster D critic resolves through `independent_critic` for a cross-family check.
 */
import type { Result } from '../../core/result';
import { err, ok } from '../../core/result';
import type { AdapterType } from '../adapters';
import type { ProviderProfile } from '../providerProfile';
import type { Fidelity } from '../types';
import { resolveForProvider } from '../specialistModelResolver';
import { PROVIDER_DEFAULT_MODEL, ALL_ADAPTERS } from '../adapters/providerRegistry';
import { parseClaudeModel, parseGeminiModel, parseOpenAIModel } from '../adapters/modelCapabilities';

export type PresentationRole =
    | 'storyboard_generator' | 'storyboard_disambiguator' | 'storyboard_repair'
    | 'structural_critic' | 'visual_critic' | 'slide_designer';

/** The user-facing settings the roles collapse onto (plan M8; `slideDesigner` from the slide designer framework). */
export type RoleSettingKey = 'storyboardGenerator' | 'independentCritic' | 'slideDesigner';

export type ProviderFamily = 'claude' | 'openai' | 'gemini' | 'other';

export interface PresentationModelRoles {
    /** A provider id (CloudServiceType/AdapterType) or null = "Main" (configured provider). */
    storyboardGenerator: string | null;
    independentCritic: string | null;
    /** The slide designer's provider; null/absent = the outline writer's resolved model (one creator voice, O9). */
    slideDesigner?: string | null;
}

export interface RoleResolveContext {
    /** From `resolveProviderProfile(plugin)` — the configured main provider + model. */
    profile: ProviderProfile;
    roles: PresentationModelRoles;
    /** Key-presence probe (a chosen non-main provider needs a key, else we fall back to Main). */
    hasKey: (provider: AdapterType) => boolean;
    /** The user's configured Azure deployment for a surface. Default: the pinned default in `azureDefaults.ts`. */
    azureDeployment?: (provider: 'azure-claude' | 'azure-openai') => string | undefined;
}

export interface ResolvedRole {
    provider: AdapterType | 'local';
    /** Concrete model id, resolved from the provider's `latest-*` sentinel. */
    resolvedModel: string;
    /** For a SAME-provider role: the model override to pass through. '' = use the configured main model. */
    modelOverride: string;
    /** True when the role runs on a DIFFERENT provider than main — caller must build a specialist service (modelOverride alone can't switch adapters). */
    crossProvider: boolean;
    family: ProviderFamily;
    /** Non-fatal advisory (missing key → Main, shared family, weak tier). */
    warning?: string;
    /** True when the CHOSEN provider could not be used (unknown id, no key) and this is the main provider instead. */
    fellBackToMain?: boolean;
}

/** Map a logical role to its backing user setting (M8: generator-voice vs critic). */
export function settingForRole(role: PresentationRole): RoleSettingKey {
    if (role === 'structural_critic' || role === 'visual_critic') return 'independentCritic';
    if (role === 'slide_designer') return 'slideDesigner';
    return 'storyboardGenerator';
}

/** Coarse, SAFE family map — only the unambiguous single-family providers; everything else is 'other' (won't false-match the independence check). */
export function providerFamily(provider: AdapterType | 'local'): ProviderFamily {
    if (provider === 'claude' || provider === 'azure-claude') return 'claude';
    if (provider === 'openai' || provider === 'azure-openai') return 'openai';
    if (provider === 'gemini') return 'gemini';
    return 'other'; // local / bedrock / vertex / groq / … (multi-family or unknown)
}

/**
 * Family of a resolved role — refines an ambiguous multi-family gateway (OpenRouter,
 * Bedrock, Vertex, Groq, …) by parsing its concrete MODEL id (audit M10/M14), so a
 * gateway running Claude is recognised as the 'claude' family for the independence check.
 */
export function familyOf(provider: AdapterType | 'local', model: string): ProviderFamily {
    const byProvider = providerFamily(provider);
    if (byProvider !== 'other') return byProvider;
    // A gateway puts the vendor in front: "anthropic/claude-…", "global.anthropic.claude-…"
    const bare = (model.split('/').pop() ?? model).replace(/^(?:[a-z-]+\.)+(?=[a-z])/, '');
    if (parseClaudeModel(bare)) return 'claude';
    if (parseGeminiModel(bare)) return 'gemini';
    if (parseOpenAIModel(bare)) return 'openai';
    return 'other';
}

export type Independence = 'same' | 'different' | 'unknown';

/**
 * A call's model identity when it is CONCRETE (llm-option-fidelity D1): a model id the
 * response reported, or one sent in this call's body (`per-call`). An alias, a
 * service-config name or a deployment name is routing evidence only and yields null.
 */
/** A `latest-*` sentinel or a provider `*-latest` alias names whatever model is current, not a fixed one. */
function isAliasId(model: string): boolean {
    return /(^|[-_.:/])latest($|[-_.:/])/i.test(model);
}

function concreteIdentity(f: Fidelity | undefined): { provider: Fidelity['provider']; model: string } | null {
    if (!f) return null;
    if (f.reportedModel) {
        // A provider can echo back an alias; an alias is routing evidence, not an identity.
        return isAliasId(f.reportedModel) ? null : { provider: f.provider, model: f.reportedModel };
    }
    if (f.routing === 'per-call' && f.requestedModel && !isAliasId(f.requestedModel)) {
        return { provider: f.provider, model: f.requestedModel };
    }
    return null;
}

/**
 * Compare the generator's and the critic's ACTUAL model identity after the calls ran
 * (D1/D3). `same` and `different` need two concrete identities; everything else,
 * including a missing `fidelity`, is `unknown` — never independent. Equal routing
 * evidence never proves `same`, and unequal routing evidence never proves `different`.
 * One exception: two calls that ran on providers which each serve a single, different
 * family (Azure Claude and Azure OpenAI) are `different` whatever name the reply carries,
 * because a deployment may report an alias.
 */
export function independenceFor(generator: Fidelity | undefined, critic: Fidelity | undefined): Independence {
    if (generator && critic) {
        const gp = providerFamily(generator.provider);
        const cp = providerFamily(critic.provider);
        if (gp !== 'other' && cp !== 'other' && gp !== cp) return 'different';
    }
    const g = concreteIdentity(generator);
    const c = concreteIdentity(critic);
    if (!g || !c) return 'unknown';
    if (g.provider === c.provider) return g.model === c.model ? 'same' : 'different';
    const gf = familyOf(g.provider, g.model);
    const cf = familyOf(c.provider, c.model);
    return gf !== 'other' && cf !== 'other' && gf !== cf ? 'different' : 'unknown';
}

/** Light competence heuristic — flag obviously weak tiers for a reasoning/critic role. */
function isWeakTier(provider: AdapterType | 'local', model: string): boolean {
    if (provider === 'claude' || provider === 'azure-claude') return parseClaudeModel(model)?.tier === 'haiku';
    if (provider === 'gemini') {
        const t = parseGeminiModel(model)?.tier;
        return t === 'flash' || t === 'nano';
    }
    return false;
}

function mainResolution(profile: ProviderProfile, warning?: string, fellBackToMain = false): ResolvedRole {
    return {
        provider: profile.provider,
        resolvedModel: profile.model,
        modelOverride: '',
        crossProvider: false,
        family: familyOf(profile.provider, profile.model),
        ...(warning ? { warning } : {}),
        ...(fellBackToMain ? { fellBackToMain: true } : {}),
    };
}

const AZURE_SURFACES: readonly AdapterType[] = ['azure-claude', 'azure-openai'];

/** The model of a service built for `provider`: on Azure the user's own deployment, else the quality tier. */
function specialistModelFor(provider: AdapterType, ctx: RoleResolveContext): string {
    return AZURE_SURFACES.includes(provider)
        ? ctx.azureDeployment?.(provider as 'azure-claude' | 'azure-openai') || PROVIDER_DEFAULT_MODEL[provider]
        : qualityModelFor(provider);
}

/** The quality-tier model of a provider: its `latest-*` sentinel resolved against the live catalog. */
function qualityModelFor(provider: AdapterType): string {
    return resolveForProvider(provider, '') || PROVIDER_DEFAULT_MODEL[provider] || '';
}

/**
 * Resolve the provider + model for a presentation role. Never throws. Falls back
 * to Main (with a warning) when the chosen provider has no key. For a critic that
 * ends up sharing the generator's family, returns a (non-fatal) independence warning.
 */
export function resolvePresentationRole(role: PresentationRole, ctx: RoleResolveContext): Result<ResolvedRole> {
    const key = settingForRole(role);
    const chosen = ctx.roles[key];
    // The designer defaults to the outline writer's model, so a deck has one creator voice.
    if (key === 'slideDesigner' && !chosen) return resolvePresentationRole('storyboard_generator', ctx);

    if (!chosen) return ok(mainResolution(ctx.profile)); // "Main"

    // Validate the persisted provider string before casting (audit H4/M6) — an
    // unknown/corrupt value falls back to Main instead of resolving garbage.
    if (!(ALL_ADAPTERS as readonly string[]).includes(chosen)) {
        return ok(mainResolution(ctx.profile, `Unknown provider "${chosen}" for this role — using the main provider instead.`, true));
    }
    const provider = chosen as AdapterType;
    const isMain = provider === ctx.profile.provider;
    if (!isMain && !ctx.hasKey(provider)) {
        return ok(mainResolution(ctx.profile, `No API key for ${provider} — using the main provider instead.`, true));
    }

    const resolvedModel = isMain ? qualityModelFor(provider) : specialistModelFor(provider, ctx);
    const result: ResolvedRole = {
        provider,
        resolvedModel,
        // Same-provider → switch the model via modelOverride; cross-provider → the
        // caller builds a specialist service for `provider` (adapters can't be
        // switched by modelOverride alone).
        modelOverride: isMain ? resolvedModel : '',
        crossProvider: !isMain,
        family: familyOf(provider, resolvedModel),
    };

    const warnings: string[] = [];
    if (key === 'independentCritic') {
        const gen = resolvePresentationRole('storyboard_generator', ctx);
        if (gen.ok && gen.value.family !== 'other' && gen.value.family === result.family) {
            warnings.push(`Critic shares the generator's ${result.family} model family — cross-family independence is reduced.`);
        }
    }
    if (isWeakTier(provider, resolvedModel)) {
        warnings.push('The chosen model is a low tier; a stronger model is recommended for this role.');
    }
    if (warnings.length) result.warning = warnings.join(' ');
    return ok(result);
}

export interface ReviewerFamilyContext extends RoleResolveContext {
    /** The policy member `reviewerFamily` (O9): 'other' = prefer the opposite model family; 'main' = today's behaviour. */
    reviewerFamily: 'main' | 'other';
    /** Is this Azure surface set up (endpoint and key)? Default: `hasKey`. */
    azureConfigured?: (provider: 'azure-claude' | 'azure-openai') => boolean;
}

/**
 * Resolve a presentation role with the reviewer-family rule (O9, plan §2.2 "Independence and
 * models"). Only the critic roles are affected, and only when the user left `independentCritic`
 * unset and the policy's `reviewerFamily` is `'other'`: the reviewer then runs on the first
 * configured Claude or OpenAI that is not the resolved writer's family (Claude first, for a writer of
 * another or an unknown family). In Azure mode only the Azure surfaces count; otherwise the direct
 * provider with a stored key comes first, then an Azure surface that is set up. An explicit choice wins,
 * and with a local main model nothing changes. When no such provider is configured the result is the main
 * provider with `fellBackToMain: true`, which the handler shows as `reviewer-no-other-model`. Never throws.
 */
export function resolveReviewerFamily(role: PresentationRole, ctx: ReviewerFamilyContext): Result<ResolvedRole> {
    // Never throws (audit B-r5 H3): the plain resolution is guarded too, and a failure there is an error result.
    const plain = (): Result<ResolvedRole> => {
        try { return resolvePresentationRole(role, ctx); } catch (e) { return err(e instanceof Error ? e.message : String(e)); }
    };
    if (settingForRole(role) !== 'independentCritic' || ctx.reviewerFamily !== 'other' || ctx.roles.independentCritic) return plain();
    try {
        const generator = resolvePresentationRole('storyboard_generator', ctx);
        if (!generator.ok) return plain();
        const gen = generator.value;
        // A local main model means the text stays on this computer: no cloud reviewer is picked unasked.
        if (ctx.profile.provider === 'local') return plain();
        const wanted = (['claude', 'openai'] as const).filter((f) => f !== gen.family);
        const azureConfigured = ctx.azureConfigured ?? ((p) => ctx.hasKey(p));
        // In Azure mode there is no fallback to a personal key: an Azure generator gets an Azure reviewer
        // or the main provider, never a direct one (final review B HIGH). Otherwise the main provider
        // needs no key probe; any other provider needs a stored key (never a silent borrow).
        const azureMode = AZURE_SURFACES.includes(gen.provider as AdapterType) || AZURE_SURFACES.includes(ctx.profile.provider);
        const onAzure = wanted.map((f) => (f === 'claude' ? 'azure-claude' as const : 'azure-openai' as const)).filter((p) => p === ctx.profile.provider || azureConfigured(p));
        const direct = azureMode ? [] : wanted.filter((p) => p === ctx.profile.provider || ctx.hasKey(p));
        const provider: AdapterType | undefined = azureMode ? onAzure[0] : direct[0] ?? onAzure[0];
        if (!provider) {
            return ok(mainResolution(ctx.profile, `No ${wanted.map((f) => (f === 'claude' ? 'Claude' : 'OpenAI')).join(' or ')} provider is configured for an independent review — it runs on the main provider.`, true));
        }
        const isMain = provider === ctx.profile.provider;
        const resolvedModel = specialistModelFor(provider, ctx);
        const result: ResolvedRole = {
            provider,
            resolvedModel,
            modelOverride: isMain ? resolvedModel : '',
            crossProvider: !isMain,
            family: familyOf(provider, resolvedModel),
        };
        if (isWeakTier(provider, resolvedModel)) result.warning = 'The chosen model is a low tier; a stronger model is recommended for this role.';
        return ok(result);
    } catch {
        return plain();
    }
}
