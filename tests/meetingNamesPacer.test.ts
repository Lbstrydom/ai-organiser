// @vitest-environment happy-dom
/**
 * A naming call that never answers, through the real Azure service and its pacer at the default limit: the summaries of other meetings go
 * on beside it, and its place comes back when it ends. (Obsidian cannot cancel a request that is under way.)
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), requestUrl: vi.fn() }));

import { requestUrl } from 'obsidian';
import AIOrganiserPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { disposeAzurePacers } from '../src/services/azure/azureRequestPacer';
import { pluginContext, summarizeText } from '../src/services/llmFacade';
import { suggestSpeakerNames } from '../src/services/speakerNames/speakerNameSuggester';
import { labelledTranscript } from '../src/services/meetingPipeline/speakerLabels';
import { makeSettingsPlugin, setupSettingsDom } from './helpers/settingsHarness';
import { TWO_SPEAKERS } from './helpers/meetingNamesWorld';
import { FIXED } from '../src/core/fixedValues';

const request = requestUrl as unknown as ReturnType<typeof vi.fn>;
const reply = { choices: [{ message: { content: 'done' } }] };
const answer = { status: 200, headers: {}, text: JSON.stringify(reply), json: reply };
const turns = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };

beforeEach(() => { setupSettingsDom(); disposeAzurePacers(); });
afterEach(() => { disposeAzurePacers(); });

it('summaries go on beside a naming call that never answers, and its place comes back when it ends', async () => {
    const { plugin } = await makeSettingsPlugin({ Plugin: AIOrganiserPlugin, defaults: DEFAULT_SETTINGS, t: en }, {
        serviceType: 'cloud', cloudServiceType: 'azure-openai', cloudModel: 'gpt-5.5', azureGPTModel: 'gpt-5.5',
        azureOpenAIEndpoint: 'https://my-resource.openai.azure.com', azureAIEndpoint: 'https://my-resource.services.ai.azure.com', azureApiKey: 'AZ-KEY',
    });
    const places = FIXED.azureConcurrentRequests;
    expect(places).toBeGreaterThan(1);
    const open: Array<(v: unknown) => void> = [];
    request.mockReset();
    request.mockImplementation(() => new Promise((resolve) => { open.push(resolve); }));
    const naming = suggestSpeakerNames(plugin, labelledTranscript(TWO_SPEAKERS), []);
    await turns();
    expect(request).toHaveBeenCalledTimes(1);

    // Every other place is free: those summaries are sent at once, and only one too many has to wait
    const summaries = Array.from({ length: places }, () => summarizeText(pluginContext(plugin as never), 'Summarise this'));
    await turns();
    expect(request).toHaveBeenCalledTimes(places);
    // One summary is done: the next takes its place, with the naming call still unanswered
    open[1](answer);
    await turns();
    expect(request).toHaveBeenCalledTimes(places + 1);
    for (const r of open.slice(1)) r(answer);
    for (const s of await Promise.all(summaries)) expect(s.error ?? '').toBe('');
    // Its place comes back when the call ends
    open[0](answer);
    await naming;
    const all = Array.from({ length: places }, () => summarizeText(pluginContext(plugin as never), 'Summarise this'));
    await turns();
    expect(request).toHaveBeenCalledTimes(2 * places + 1);
    for (const r of open) r(answer);
    await Promise.all(all);
});
