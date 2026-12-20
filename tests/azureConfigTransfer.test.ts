import { describe, it, expect } from 'vitest';
import { buildAzureConfigExport, applyAzureConfigImport } from '../src/services/azure/azureConfigTransfer';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';

function makeSettings(overrides: Partial<AIOrganiserSettings> = {}): AIOrganiserSettings {
    return { ...DEFAULT_SETTINGS, ...overrides } as AIOrganiserSettings;
}

describe('buildAzureConfigExport', () => {
    it('never includes the API key or any secret-shaped field', () => {
        const settings = makeSettings({ azureApiKey: 'super-secret-key' });
        const json = JSON.stringify(buildAzureConfigExport(settings));
        expect(json).not.toContain('super-secret-key');
        expect(json).not.toContain('azureApiKey');
    });

    it('includes the fields a team actually needs to sync', () => {
        const settings = makeSettings({
            azureAIEndpoint: 'https://foo.services.ai.azure.com',
            azureOpenAIEndpoint: 'https://foo.azure-api.net/foundry',
            azureRoutingMode: 'deployment-based',
            azureDeployments: { chat: 'gpt-5.6-terra', embeddings: 'text-embedding-3-large' },
            azureClaudeViaOpenAIGateway: true,
            azurePerDeploymentRpm: { 'gpt-5.6-terra': 250 },
        });
        const exported = buildAzureConfigExport(settings);
        expect(exported.schemaVersion).toBe(1);
        expect(exported.azureAIEndpoint).toBe('https://foo.services.ai.azure.com');
        expect(exported.azureDeployments).toEqual({ chat: 'gpt-5.6-terra', embeddings: 'text-embedding-3-large' });
        expect(exported.azureClaudeViaOpenAIGateway).toBe(true);
        expect(exported.azurePerDeploymentRpm).toEqual({ 'gpt-5.6-terra': 250 });
    });
});

describe('applyAzureConfigImport', () => {
    it('applies well-typed fields and reports which ones', () => {
        const settings = makeSettings();
        const result = applyAzureConfigImport(settings, {
            azureAIEndpoint: 'https://new.services.ai.azure.com',
            azureRoutingMode: 'deployment-based',
            azureDeployments: { chat: 'gpt-5.6-terra' },
            azureClaudeViaOpenAIGateway: true,
        });
        expect(result.ok).toBe(true);
        expect(result.appliedFields).toContain('azureAIEndpoint');
        expect(result.appliedFields).toContain('azureRoutingMode');
        expect(result.appliedFields).toContain('azureDeployments');
        expect(settings.azureAIEndpoint).toBe('https://new.services.ai.azure.com');
        expect(settings.azureRoutingMode).toBe('deployment-based');
        expect(settings.azureDeployments?.chat).toBe('gpt-5.6-terra');
        expect(settings.azureClaudeViaOpenAIGateway).toBe(true);
    });

    it('rejects a non-object payload without throwing', () => {
        const settings = makeSettings();
        const result = applyAzureConfigImport(settings, 'not an object');
        expect(result.ok).toBe(false);
        expect(result.error).toBeTruthy();
    });

    it('skips malformed fields instead of applying garbage or throwing', () => {
        const settings = makeSettings({ azureMaxRpm: 60 });
        const result = applyAzureConfigImport(settings, {
            azureRoutingMode: 'not-a-real-mode',
            azureMaxRpm: 'sixty', // wrong type — must be skipped, not coerced
            azureAIEndpoint: 'https://valid.services.ai.azure.com', // this one is fine
        });
        expect(result.ok).toBe(true);
        expect(result.appliedFields).not.toContain('azureRoutingMode');
        expect(result.appliedFields).not.toContain('azureMaxRpm');
        expect(settings.azureMaxRpm).toBe(60); // unchanged
        expect(settings.azureAIEndpoint).toBe('https://valid.services.ai.azure.com');
    });

    it('never applies an azureApiKey field even if present in the payload (defense in depth)', () => {
        const settings = makeSettings({ azureApiKey: 'original' });
        applyAzureConfigImport(settings, { azureApiKey: 'injected-from-import' });
        expect(settings.azureApiKey).toBe('original');
    });

    it('an empty/unrecognized payload applies nothing and reports not-ok', () => {
        const settings = makeSettings();
        const result = applyAzureConfigImport(settings, { someRandomField: 'x' });
        expect(result.ok).toBe(false);
        expect(result.appliedFields).toEqual([]);
    });

    it('round-trips export -> import cleanly', () => {
        const source = makeSettings({
            azureAIEndpoint: 'https://a.services.ai.azure.com',
            azureOpenAIEndpoint: 'https://a.azure-api.net/foundry',
            azureRoutingMode: 'deployment-based',
            azureDeployments: { chat: 'gpt-5.6-terra', embeddings: 'text-embedding-3-large' },
            azurePerDeploymentRpm: { 'gpt-5.6-terra': 250, 'claude-sonnet-5': 501 },
            azureSpeechRegion: 'swedencentral',
        });
        const exported = buildAzureConfigExport(source);
        const target = makeSettings();
        const result = applyAzureConfigImport(target, JSON.parse(JSON.stringify(exported)));
        expect(result.ok).toBe(true);
        expect(target.azureAIEndpoint).toBe(source.azureAIEndpoint);
        expect(target.azureDeployments).toEqual(source.azureDeployments);
        expect(target.azurePerDeploymentRpm).toMatchObject(source.azurePerDeploymentRpm);
        expect(target.azureSpeechRegion).toBe(source.azureSpeechRegion);
    });
});

describe('applyAzureConfigImport — GPT model and the chat model', () => {
    it('azure-openai main: an imported GPT model becomes the chat model', () => {
        const settings = makeSettings({ cloudServiceType: 'azure-openai', cloudModel: 'gpt-old', azureGPTModel: 'gpt-old' });
        applyAzureConfigImport(settings, { azureGPTModel: 'gpt-new' });
        expect(settings.azureGPTModel).toBe('gpt-new');
        expect(settings.cloudModel).toBe('gpt-new');
    });

    it('azure-claude main: the chat model is left alone', () => {
        const settings = makeSettings({ cloudServiceType: 'azure-claude', cloudModel: 'claude-x', azureGPTModel: 'gpt-old' });
        applyAzureConfigImport(settings, { azureGPTModel: 'gpt-new' });
        expect(settings.cloudModel).toBe('claude-x');
    });

    it('a blank imported GPT model is skipped and not reported as applied', () => {
        const settings = makeSettings({ cloudServiceType: 'azure-openai', cloudModel: 'gpt-a', azureGPTModel: 'gpt-b' });
        const result = applyAzureConfigImport(settings, { azureGPTModel: '  ', azureOpenAIEndpoint: 'https://x.openai.azure.com' });
        expect([settings.cloudModel, settings.azureGPTModel]).toEqual(['gpt-a', 'gpt-b']);
        expect(result.appliedFields).not.toContain('azureGPTModel');
    });

    it('a blob without a GPT model does not touch either value', () => {
        const settings = makeSettings({ cloudServiceType: 'azure-openai', cloudModel: 'gpt-a', azureGPTModel: 'gpt-b' });
        applyAzureConfigImport(settings, { azureOpenAIEndpoint: 'https://x.openai.azure.com' });
        expect([settings.cloudModel, settings.azureGPTModel]).toEqual(['gpt-a', 'gpt-b']);
    });
});

describe('Azure config transfer — Claude model', () => {
    it('round-trips the optional Claude model', () => {
        const exported = buildAzureConfigExport(makeSettings({ azureClaudeModel: 'claude-sonnet-5-5' }));
        const settings = makeSettings();
        const result = applyAzureConfigImport(settings, exported);
        expect(settings.azureClaudeModel).toBe('claude-sonnet-5-5');
        expect(result.appliedFields).toContain('azureClaudeModel');
    });

    it('a blob without Claude settings leaves the stored value', () => {
        const settings = makeSettings({ azureClaudeModel: 'claude-opus-5-5' });
        applyAzureConfigImport(settings, { azureAIEndpoint: 'https://x.services.ai.azure.com' });
        expect(settings.azureClaudeModel).toBe('claude-opus-5-5');
    });
});

it('a shared setup that names only the summary or diagram deployment is taken over', () => {
    for (const taskModels of [{ summarization: 'team-claude' }, { mermaid: 'team-claude' }]) {
        const settings = makeSettings({ cloudServiceType: 'azure-claude', taskModels: {} } as Partial<AIOrganiserSettings>);
        expect(applyAzureConfigImport(settings, { taskModels }).ok).toBe(true);
        expect(settings.taskModels).toMatchObject({ chat: 'team-claude', summarization: 'team-claude', mermaid: 'team-claude' });
    }
});
