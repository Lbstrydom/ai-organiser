import { describe, it, expect, vi } from 'vitest';
import { resolveReviewerFamily, resolvePresentationRole } from '../src/services/presentationIr/presentationModelResolver';
import type { ReviewerFamilyContext } from '../src/services/presentationIr/presentationModelResolver';
import type { AdapterType } from '../src/services/adapters';
import type { ProviderProfile } from '../src/services/providerProfile';
import { AZURE_DEFAULT_CLAUDE_MODEL, AZURE_DEFAULT_GPT_MODEL } from '../src/core/azureDefaults';

const profile = (provider: string, model: string): ProviderProfile => ({ provider, model }) as unknown as ProviderProfile;
function ctx(main: ProviderProfile, keys: AdapterType[], over: Partial<ReviewerFamilyContext> = {}): ReviewerFamilyContext {
    return {
        profile: main,
        roles: { storyboardGenerator: null, independentCritic: null },
        hasKey: (p) => keys.includes(p),
        reviewerFamily: 'other',
        ...over,
    };
}

describe('resolveReviewerFamily', () => {
    it('picks the other family when a direct provider has a stored key (claude main → openai)', () => {
        const r = resolveReviewerFamily('structural_critic', ctx(profile('claude', 'latest-sonnet'), ['openai']));
        expect(r.ok && r.value).toMatchObject({ provider: 'openai', family: 'openai', crossProvider: true, modelOverride: '' });
        expect(r.ok && r.value.fellBackToMain).toBeUndefined();
        expect(r.ok && r.value.resolvedModel).toBeTruthy();
        expect(r.ok && r.value.resolvedModel).not.toBe('');
    });

    it('picks claude when the generator is openai, for both reviewer roles', () => {
        for (const role of ['structural_critic', 'visual_critic'] as const) {
            const r = resolveReviewerFamily(role, ctx(profile('openai', 'latest-gpt'), ['claude']));
            expect(r.ok && r.value).toMatchObject({ provider: 'claude', family: 'claude', crossProvider: true });
        }
    });

    it('prefers the Azure sibling surface over a direct provider, with the azureDefaults deployment', () => {
        const r = resolveReviewerFamily('structural_critic', ctx(profile('azure-claude', AZURE_DEFAULT_CLAUDE_MODEL), ['azure-openai', 'openai']));
        expect(r.ok && r.value).toMatchObject({ provider: 'azure-openai', family: 'openai', resolvedModel: AZURE_DEFAULT_GPT_MODEL, crossProvider: true });
    });

    it('uses the user\'s configured Azure deployment when the caller supplies it', () => {
        const r = resolveReviewerFamily('visual_critic', ctx(profile('azure-openai', AZURE_DEFAULT_GPT_MODEL), ['azure-claude'], { azureDeployment: () => 'my-claude-deployment' }));
        expect(r.ok && r.value).toMatchObject({ provider: 'azure-claude', resolvedModel: 'my-claude-deployment' });
    });

    it('never falls to a personal key in Azure mode: no Azure sibling means the main provider, flagged', () => {
        const r = resolveReviewerFamily('structural_critic', ctx(profile('azure-claude', AZURE_DEFAULT_CLAUDE_MODEL), ['openai'], { azureConfigured: () => false }));
        expect(r.ok && r.value.provider).toBe('azure-claude');
        expect(r.ok && r.value.fellBackToMain).toBe(true);
    });

    it('no other-family provider configured → main, flagged so the handler shows reviewer-no-other-model', () => {
        const r = resolveReviewerFamily('structural_critic', ctx(profile('claude', 'latest-sonnet'), ['claude']));
        expect(r.ok && r.value).toMatchObject({ provider: 'claude', fellBackToMain: true, crossProvider: false, modelOverride: '' });
        expect(r.ok && r.value.warning).toBeTruthy();
    });

    it('an explicit independentCritic choice always wins', () => {
        const c = ctx(profile('claude', 'latest-sonnet'), ['openai', 'gemini'], { roles: { storyboardGenerator: null, independentCritic: 'gemini' } });
        const r = resolveReviewerFamily('structural_critic', c);
        expect(r).toEqual(resolvePresentationRole('structural_critic', c));
        expect(r.ok && r.value.provider).toBe('gemini');
        // Even a same-family explicit choice is honoured (the independence label says `same` later).
        const same = ctx(profile('claude', 'latest-sonnet'), ['openai', 'claude'], { roles: { storyboardGenerator: null, independentCritic: 'claude' } });
        expect(resolveReviewerFamily('visual_critic', same)).toEqual(resolvePresentationRole('visual_critic', same));
    });

    it('policy reviewerFamily "main" leaves behaviour unchanged', () => {
        const c = ctx(profile('claude', 'latest-sonnet'), ['openai'], { reviewerFamily: 'main' });
        expect(resolveReviewerFamily('structural_critic', c)).toEqual(resolvePresentationRole('structural_critic', c));
    });

    describe('a writer that is neither Claude nor OpenAI', () => {
        const pick = (main: ProviderProfile, keys: AdapterType[]) => {
            const r = resolveReviewerFamily('structural_critic', ctx(main, keys));
            return r.ok ? r.value : null;
        };
        it('Gemini: Claude first, else OpenAI, else an Azure surface', () => {
            const main = profile('gemini', 'latest-pro');
            expect(pick(main, ['openai', 'claude'])).toMatchObject({ provider: 'claude', crossProvider: true });
            expect(pick(main, ['openai', 'azure-claude'])).toMatchObject({ provider: 'openai', crossProvider: true });
            expect(pick(main, ['azure-openai'])).toMatchObject({ provider: 'azure-openai', crossProvider: true });
        });
        it('an unknown family: the same; nothing set up is flagged', () => {
            const main = profile('groq', 'some-open-model');
            expect(pick(main, ['openai'])).toMatchObject({ provider: 'openai', crossProvider: true });
            expect(pick(main, [])).toMatchObject({ provider: 'groq', fellBackToMain: true });
        });
        it('a gateway that runs Claude is a Claude writer', () => {
            for (const id of ['claude-sonnet-4-6', 'anthropic/claude-sonnet-4-6', 'global.anthropic.claude-sonnet-4-6']) {
                expect(pick(profile('openrouter', id), ['claude', 'openai'])).toMatchObject({ provider: 'openai' });
            }
            expect(pick(profile('openrouter', 'openai/gpt-5.2'), ['claude', 'openai'])).toMatchObject({ provider: 'claude' });
        });
        it('a local main model: no cloud reviewer unasked', () => {
            const c = ctx(profile('local', 'my-model'), ['claude', 'openai']);
            expect(resolveReviewerFamily('structural_critic', c)).toEqual(resolvePresentationRole('structural_critic', c));
        });
    });

    it('does not touch the generator or designer roles', () => {
        const c = ctx(profile('claude', 'latest-sonnet'), ['openai']);
        for (const role of ['storyboard_generator', 'slide_designer', 'storyboard_repair'] as const) {
            expect(resolveReviewerFamily(role, c)).toEqual(resolvePresentationRole(role, c));
        }
    });

    it('measures the generator after its own role choice (generator on openai while main is claude)', () => {
        const c = ctx(profile('claude', 'latest-sonnet'), ['openai', 'claude'], { roles: { storyboardGenerator: 'openai', independentCritic: null } });
        const r = resolveReviewerFamily('structural_critic', c);
        // The generator is openai; the opposite is claude, which is main here: a model override, not a specialist service.
        expect(r.ok && r.value).toMatchObject({ provider: 'claude', crossProvider: false });
        expect(r.ok && r.value.modelOverride).toBeTruthy();
    });
});

describe('resolveReviewerFamily never throws (audit B-r5 H3)', () => {
    it('turns a throwing key probe into an error result', () => {
        const boom = (): boolean => { throw new Error('keychain locked'); };
        const roles = { storyboardGenerator: null, independentCritic: 'openai' } as unknown as ReviewerFamilyContext['roles'];
        expect(() => resolveReviewerFamily('structural_critic', ctx(profile('claude', 'latest-sonnet'), [], { hasKey: boom, roles }))).not.toThrow();
        const r = resolveReviewerFamily('structural_critic', ctx(profile('claude', 'latest-sonnet'), [], { hasKey: boom, roles }));
        // Either an error, or the main provider flagged as a fallback: never the unprobed provider.
        expect(!r.ok || (r.value.provider === 'claude' && r.value.fellBackToMain === true)).toBe(true);
        expect(() => resolveReviewerFamily('structural_critic', ctx(profile('claude', 'latest-sonnet'), [], { hasKey: boom }))).not.toThrow();
    });
});

describe('Azure mode, every direction (final review B round 2)', () => {
    it('never picks a direct provider when the generator or the main provider is on Azure', () => {
        const mirror = resolveReviewerFamily('structural_critic', ctx(profile('azure-openai', AZURE_DEFAULT_GPT_MODEL), ['claude'], { azureConfigured: () => false }));
        expect(mirror.ok && mirror.value.provider).toBe('azure-openai');
        const mainOnAzure = resolveReviewerFamily('structural_critic', ctx(profile('azure-claude', AZURE_DEFAULT_CLAUDE_MODEL), ['openai', 'claude'], {
            azureConfigured: () => false,
            roles: { storyboardGenerator: 'claude', independentCritic: null } as unknown as ReviewerFamilyContext['roles'],
        }));
        expect(mainOnAzure.ok && mainOnAzure.value.provider === 'openai').toBe(false);
    });
});

describe('Azure configured, no Azure route for the reviewer: never a personal key', () => {
    const personalKeys = () => vi.fn<(p: AdapterType) => boolean>((p) => p === 'claude' || p === 'openai');
    const directProbes = (hasKey: ReturnType<typeof personalKeys>): AdapterType[] => hasKey.mock.calls.map((c) => c[0]).filter((p) => p === 'claude' || p === 'openai');

    it('generator on Azure: the review runs on the main Azure provider with a stated reason, and no personal key is probed', () => {
        const hasKey = personalKeys();
        const r = resolveReviewerFamily('structural_critic', ctx(profile('azure-openai', AZURE_DEFAULT_GPT_MODEL), [], { hasKey, azureConfigured: () => false }));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.provider).toBe('azure-openai');
        expect(r.value.fellBackToMain).toBe(true);
        expect(r.value.warning).toMatch(/no claude provider is configured/i);
        expect(directProbes(hasKey)).toEqual([]);
    });

    it('main provider on Azure, generator on a direct provider: the review stays on the main Azure provider with a stated reason, and no personal key is probed', () => {
        const hasKey = personalKeys();
        const roles = { storyboardGenerator: 'claude', independentCritic: null } as unknown as ReviewerFamilyContext['roles'];
        const r = resolveReviewerFamily('structural_critic', ctx(profile('azure-claude', AZURE_DEFAULT_CLAUDE_MODEL), [], { hasKey, roles, azureConfigured: () => false }));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.provider).toBe('azure-claude');
        expect(r.value.fellBackToMain).toBe(true);
        expect(r.value.warning).toMatch(/no openai provider is configured/i);
        expect(directProbes(hasKey).filter((p) => p === 'openai')).toEqual([]);
    });
});
