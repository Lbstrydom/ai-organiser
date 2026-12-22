/**
 * The slide reviewer runs on the OTHER Azure surface when the key exists only in SecretStorage
 * (Azure keys never sit in the plain-text settings). Real key, endpoint and profile resolvers; only
 * the network is a stub.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestUrl } from 'obsidian';

vi.mock('obsidian', async (orig) => ({ ...(await (orig() as Promise<Record<string, unknown>>)), requestUrl: vi.fn() }));

import { PresentationModeHandler } from '../src/ui/chat/PresentationModeHandler';
import { SecretStorageService } from '../src/services/secretStorageService';
import { PLUGIN_SECRET_IDS, STANDARD_SECRET_IDS } from '../src/core/secretIds';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import { resolveProviderConnection } from '../src/services/apiKeyHelpers';
import { logger } from '../src/utils/logger';
import { summarizeText, type LLMFacadeContext } from '../src/services/llmFacade';
import { en } from '../src/i18n/en';
import { formatGuidance } from '../src/core/friendlyErrors';
import { clearMockNotices, mockNotices } from './mocks/obsidian';
import type { ConsultantStoryboard } from '../src/services/presentationIr/consultantStoryboard';

const FOUNDRY = 'test-foundry-value';
const AZURE_CLAUDE: Partial<AIOrganiserSettings> = {
    serviceType: 'cloud', cloudServiceType: 'azure-claude', cloudModel: 'claude-main-deployment', cloudApiKey: '', azureApiKey: '', azureKeyStored: true,
    azureAIEndpoint: 'https://res.services.ai.azure.com', azureOpenAIEndpoint: 'https://res.openai.azure.com', azureGPTModel: 'gpt-review-deployment',
    presentationDesignerFramework: true,
    presentationModelRoles: { storyboardGenerator: null, independentCritic: null, slideDesigner: null },
};

type RoleRun = { context: LLMFacadeContext; modelOverride: string; downgrade?: { reason: string } };
interface Inner {
    resolveRoleRun(r: unknown, role: string): Promise<RoleRun>;
    buildCritic(r: unknown, catalog: unknown[]): Promise<(s: ConsultantStoryboard) => Promise<{ findings: unknown[] }>>;
    featurePolicy(ctx: unknown, mode: string): unknown;
}

/** Every secret id looked up, in order. */
const read: string[] = [];

function setup(over: Partial<AIOrganiserSettings>, secrets: Record<string, string>) {
    const settings = { ...structuredClone(DEFAULT_SETTINGS), ...AZURE_CLAUDE, ...over } as AIOrganiserSettings;
    const app = { secretStorage: { getSecret: (id: string) => { read.push(id); return secrets[id] ?? null; }, setSecret: () => undefined } };
    const plugin = { app, settings, t: en } as Record<string, unknown>;
    plugin.secretStorageService = new SecretStorageService(app as never, plugin as never);
    const llmCtx = { llmService: { summarizeText: vi.fn(async () => ({ success: false, error: 'main model' })) }, settings };
    const ctx = { app, plugin, fullPlugin: plugin };
    const run = { ctx, llmCtx, abort: new AbortController(),
        generatorFidelity: { provider: settings.cloudServiceType, requestedModel: 'x', reportedModel: settings.cloudServiceType === 'azure-claude' ? 'claude-opus-5-6' : 'gpt-6', routing: 'service-config', dropped: [], adjusted: [] } };
    const handler = new PresentationModeHandler() as unknown as Inner;
    handler.featurePolicy(ctx, 'storyline');
    return { handler, run, llmCtx, settings };
}

const BOARD = {
    schemaVersion: 1, thesis: 'T',
    slides: ['s1', 's2'].map((id) => ({ id, role: 'insight', action_title: `Title ${id}`, core_message: 'm', evidence_span_ids: [], suggested_visual: 'none', visual_data: { type: 'none' } })),
} as unknown as ConsultantStoryboard;

let sent: Array<{ url: string; headers: Record<string, string>; body: { model?: string } }>;
let status: number;
let reported: string;
vi.stubGlobal('window', globalThis);
beforeEach(() => {
    vi.mocked(requestUrl).mockReset();
    clearMockNotices();
    read.length = 0;
    sent = []; status = 200; reported = 'gpt-6';
    vi.mocked(requestUrl).mockImplementation(((req: { url: string; headers: Record<string, string>; body: string }) => {
        sent.push({ url: req.url, headers: req.headers, body: JSON.parse(req.body) as { model?: string } });
        const json = status !== 200 ? { error: { message: 'no' } }
            : req.url.includes('/anthropic/') ? { model: reported, content: [{ type: 'text', text: '[]' }], stop_reason: 'end_turn' }
            : { model: reported, choices: [{ message: { content: '[]' }, finish_reason: 'stop' }] };
        return Promise.resolve({ status, headers: {}, json, text: JSON.stringify(json), arrayBuffer: new ArrayBuffer(0) });
    }) as never);
});

const only = (secrets: Record<string, string> = { [PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY]: FOUNDRY }) => secrets;
const text = (code: keyof typeof en.guidance) => formatGuidance(en.guidance[code]);

describe('nothing chosen, key only in SecretStorage', () => {
    it('Azure Claude writes, the Azure GPT deployment reviews, and no notice is shown', async () => {
        const { handler, run, llmCtx } = setup({}, only());
        const judge = await handler.buildCritic(run, []);
        expect(await judge(BOARD)).toMatchObject({ findings: [] });
        expect(llmCtx.llmService.summarizeText).not.toHaveBeenCalled();
        expect(sent).toHaveLength(1);
        expect(sent[0].url).toBe('https://res.openai.azure.com/openai/v1/chat/completions');
        expect(sent[0].body.model).toBe('gpt-review-deployment');
        expect(Object.values(sent[0].headers).join(' ')).toContain(FOUNDRY);
        expect(mockNotices).toEqual([]);
    });

    it('Azure OpenAI writes, the Azure Claude deployment reviews, and no notice is shown', async () => {
        reported = 'claude-opus-5-6';
        const { handler, run } = setup({ cloudServiceType: 'azure-openai', cloudModel: 'gpt-main', taskModels: { ...DEFAULT_SETTINGS.taskModels, chat: 'claude-review-deployment' } }, only());
        await (await handler.buildCritic(run, []))(BOARD);
        expect(sent).toHaveLength(1);
        expect(sent[0].url).toBe('https://res.services.ai.azure.com/anthropic/v1/messages');
        expect(sent[0].body.model).toBe('claude-review-deployment');
        expect(sent[0].headers.Authorization).toBe(`Bearer ${FOUNDRY}`);
        expect(mockNotices).toEqual([]);
    });

    it('the layout reviewer takes the same route', async () => {
        const { handler, run, llmCtx } = setup({}, only());
        const visual = await handler.resolveRoleRun(run, 'visual_critic');
        expect(visual.context).not.toBe(llmCtx);
        expect(visual.downgrade).toBeUndefined();
    });

    it('a deployment alias in the reply does not raise a doubt: the two surfaces are different families', async () => {
        reported = 'gpt-chat-latest';
        const { handler, run } = setup({}, only());
        await (await handler.buildCritic(run, []))(BOARD);
        expect(sent).toHaveLength(1);
        expect(mockNotices).toEqual([]);
    });
});

describe('routing settings are honoured', () => {
    it('deployment-based routing, api-version pin and the dedicated gateway key', async () => {
        const { handler, run } = setup({
            azureRoutingMode: 'deployment-based', azureDeployments: { chat: 'chat-dep' }, azureApiVersionOverride: { chat: '2030-01-01' },
            azureOpenAIEndpoint: 'https://example-apim.azure-api.net/foundry',
        }, only({ [PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY]: FOUNDRY, [PLUGIN_SECRET_IDS.AZURE_OPENAI]: 'test-gateway-value' }));
        await (await handler.buildCritic(run, []))(BOARD);
        expect(sent[0].url).toBe('https://example-apim.azure-api.net/foundry/openai/deployments/chat-dep/chat/completions?api-version=2030-01-01');
        expect(sent[0].headers['api-key']).toBe('test-gateway-value');
    });

    it('Claude through the gateway sends the gateway key in its own header', async () => {
        reported = 'claude-opus-5-6';
        const { handler, run } = setup({ cloudServiceType: 'azure-openai', cloudModel: 'gpt-main', azureClaudeViaOpenAIGateway: true, azureAIEndpoint: '', azureOpenAIEndpoint: 'https://example-apim.azure-api.net/foundry' },
            only({ [PLUGIN_SECRET_IDS.AZURE_OPENAI]: 'test-gateway-value' }));
        await (await handler.buildCritic(run, []))(BOARD);
        expect(sent[0].url).toBe('https://example-apim.azure-api.net/foundry/anthropic/v1/messages');
        expect(sent[0].headers['api-key']).toBe('test-gateway-value');
        expect(sent[0].headers.Authorization).toBeUndefined();
    });
});

describe('chosen by hand', () => {
    const roles = (independentCritic: string) => ({ presentationModelRoles: { storyboardGenerator: null, independentCritic, slideDesigner: null } });

    it('Azure OpenAI chosen: the configured deployment, no notice', async () => {
        const { handler, run } = setup(roles('azure-openai'), only());
        await (await handler.buildCritic(run, []))(BOARD);
        expect(sent[0]?.body.model).toBe('gpt-review-deployment');
        expect(mockNotices).toEqual([]);
    });

    it('a non-Azure provider with its own key in SecretStorage is used', async () => {
        const { handler, run, llmCtx } = setup({ ...roles('openai'), cloudServiceType: 'claude', cloudModel: 'latest-sonnet' },
            only({ [STANDARD_SECRET_IDS.OPENAI]: 'test-openai-value' }));
        const role = await handler.resolveRoleRun(run, 'structural_critic');
        expect(role.context).not.toBe(llmCtx);
        expect(role.downgrade).toBeUndefined();
        await summarizeText(role.context, 'x');
        expect(sent[0].headers.Authorization).toBe('Bearer test-openai-value');
    });

    it('chosen but not set up: one notice that says so', async () => {
        const { handler, run, llmCtx } = setup(roles('gemini'), only());
        llmCtx.llmService.summarizeText.mockResolvedValue({ success: true, content: '[]' } as never);
        await (await handler.buildCritic(run, []))(BOARD);
        expect(sent).toEqual([]);
        expect(mockNotices).toEqual([text('reviewer-not-set-up')]);
    });
});

describe('it really cannot run', () => {
    it('no other-family surface: one notice that never says a reviewer was chosen, and no personal key is used', async () => {
        const { handler, run, llmCtx } = setup({ azureOpenAIEndpoint: '' }, only({ [PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY]: FOUNDRY, [STANDARD_SECRET_IDS.OPENAI]: 'personal' }));
        llmCtx.llmService.summarizeText.mockResolvedValue({ success: true, content: '[]' } as never);
        await (await handler.buildCritic(run, []))(BOARD);
        expect(sent).toEqual([]);
        expect(llmCtx.llmService.summarizeText).toHaveBeenCalledTimes(1);
        expect(mockNotices).toEqual([text('reviewer-no-other-model')]);
        expect(read).not.toContain(STANDARD_SECRET_IDS.OPENAI);
        expect(read).not.toContain(STANDARD_SECRET_IDS.ANTHROPIC);
        expect(String(mockNotices[0])).not.toMatch(/critic|you chose/i);
    });

    it('the reviewer refuses the call: one notice that the outline was not reviewed', async () => {
        status = 404;
        const { handler, run } = setup({}, only());
        await (await handler.buildCritic(run, []))(BOARD);
        expect(sent.length).toBeGreaterThan(0);
        expect(mockNotices).toEqual([text('reviewer-failed')]);
    });

    it('no user-facing text says "critic"', () => {
        const all = JSON.stringify([en.guidance, en.modals.unifiedChat, en.presentationModels]);
        const values: string[] = [];
        JSON.parse(all, (_k, v: unknown) => { if (typeof v === 'string') values.push(v); return v; });
        expect(values.filter((v) => /\bcritic\b/i.test(v))).toEqual([]);
    });
});

describe('the key lookup itself fails', () => {
    it('reads as not set up, with a warning that carries no error text', async () => {
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const { run } = setup({}, only());
        const plugin = { ...run.ctx.fullPlugin, secretStorageService: { isAvailable: () => { throw new Error('secret detail'); } } };
        expect(await resolveProviderConnection(plugin as never, 'azure-openai')).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret detail|res\.openai/);
        warn.mockRestore();
    });
});

describe('framework off, all roles on Main: unchanged', () => {
    it('runs on the main context and reads no secret for another provider', async () => {
        const { handler, run, llmCtx } = setup({ presentationDesignerFramework: false }, only());
        const role = await handler.resolveRoleRun(run, 'structural_critic');
        expect(role).toEqual({ context: llmCtx, modelOverride: '' });
        expect(new Set(read)).toEqual(new Set([PLUGIN_SECRET_IDS.AZURE_AI_FOUNDRY]));
    });

    it('a failed review stays silent, as before', async () => {
        const { handler, run } = setup({ presentationDesignerFramework: false }, only());
        await (await handler.buildCritic(run, []))(BOARD);
        expect(mockNotices).toEqual([]);
    });
});
