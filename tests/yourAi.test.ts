// @vitest-environment happy-dom
/** The page "Your AI", used through its buttons and fields, with the real services behind it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => vi.fn());
vi.mock('obsidian', async () => {
    const { domObsidian, DomSetting } = await import('./helpers/domObsidian');
    return { ...domObsidian(await import('./mocks/obsidian')), Setting: DomSetting, requestUrl: http };
});

import { PLUGIN_SECRET_IDS as OWN, PROVIDER_TO_SECRET_ID } from '../src/core/secretIds';
import type { FeatureId } from '../src/core/features';
import { en } from '../src/i18n/en';
import type { AiJobId } from '../src/services/aiJobs';
import type { AIOrganiserSettingTab } from '../src/ui/settings/AIOrganiserSettingTab';
import { newYourAiMemory, YourAiSection } from '../src/ui/settings/YourAiSection';
import { AZURE, AZURE_KEYS, keyOf, own, started, type Person } from './helpers/aiPerson';
import { installObsidianDomShims } from './helpers/obsidianDom';

const t = en.yourAi;
const names = en.aiJobs.names;
const FLAGS: Partial<Record<FeatureId, boolean>> = { digitisation: true, 'semantic-search': true, 'audio-narration': true, minutes: true, research: false, 'visual-search': false, newsletter: false };
let status = 200;
const flush = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };

beforeEach(() => {
    installObsidianDomShims();
    Object.assign(HTMLElement.prototype, { scrollIntoView: () => undefined });
    document.body.replaceChildren();
    status = 200;
    http.mockReset();
    http.mockImplementation(async () => ({
        status, headers: {}, text: status === 200 ? '{"choices":[{}],"content":[{}]}' : '{"error":{"message":"no"}}', arrayBuffer: new ArrayBuffer(0),
        json: { text: 'x', data: [{ embedding: [1], index: 0 }], embedding: { values: [1] } },
    }));
});

async function open(who: Person) {
    const plugin = await started({ ...who, settings: { featureFlags: FLAGS as never, ...who.settings } });
    const page = document.body.appendChild(document.createElement('div'));
    const tab = { yourAi: newYourAiMemory(), reveal: vi.fn(), display: vi.fn() };
    const draw = (): void => { page.replaceChildren(); new YourAiSection(plugin, page, tab as unknown as AIOrganiserSettingTab).display(); };
    tab.display.mockImplementation(draw);
    draw();
    await flush();
    const ui = {
        plugin, tab,
        text: () => page.textContent ?? '',
        row: (job: AiJobId): HTMLElement => {
            const row = Array.from(page.querySelectorAll<HTMLElement>('.ai-organiser-your-ai-job')).find((r) => r.querySelector('span')?.textContent === names[job]);
            if (!row) throw new Error(`no line for ${job}`);
            return row;
        },
        state: (job: AiJobId) => ui.row(job).querySelector('.setting-item span:nth-child(2)')?.textContent ?? '',
        find: (label: string, within: HTMLElement = page) => Array.from(within.querySelectorAll('button')).find((b) => b.textContent === label),
        press: async (label: string, within: HTMLElement = page) => {
            const button = ui.find(label, within);
            if (!button || button.disabled) throw new Error(`no button "${label}" in: ${within.textContent}`);
            button.click();
            await flush();
        },
        typeKey: async (within: HTMLElement, value: string) => {
            const input = within.querySelector('input') as HTMLInputElement;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await flush();
        },
    };
    return ui;
}
const GEMINI: Person = { settings: { cloudServiceType: 'gemini', embeddingProvider: 'gemini', embeddingModel: 'x' }, secrets: keyOf('gemini') };

describe('what a line says', () => {
    it('only the jobs of features that are on, and nothing is called working before it worked', async () => {
        const ui = await open(GEMINI);
        expect(() => ui.row('web-research')).toThrow();
        expect(ui.state('text')).toBe(`?${t.untested}. ${t.by.replace('{company}', 'Gemini (Google)')}`);
        expect(ui.state('pictures')).toContain(t.onlyUse);
        expect(ui.state('recordings')).toContain(t.missing);
        expect(ui.text()).not.toContain('✓');
        expect(http).not.toHaveBeenCalled();
    });
    it('after the check: worked, with what cannot be checked still "not tested"', async () => {
        const ui = await open(GEMINI);
        await ui.press(t.check);
        await vi.waitFor(() => expect(ui.state('text')).toContain(`✓${t.workedToday}`));
        await vi.waitFor(() => expect(ui.text()).toContain(t.checkDone));
        expect(ui.state('search')).toContain(t.workedToday);
        expect(ui.state('youtube')).toContain(t.untested);
        expect(ui.state('recordings')).toContain(t.missing);
    });
    it('a refused key: the reason and what to do', async () => {
        status = 401;
        const ui = await open(GEMINI);
        await ui.press(t.check);
        await vi.waitFor(() => expect(ui.state('text')).toContain(`✗${t.failedToday}`));
        expect(ui.state('text')).toContain(en.guidance['ai-key-refused'].message);
        await vi.waitFor(() => expect(ui.text()).toContain(t.checkDone));
        await ui.press(t.whatNow, ui.row('text'));
        expect(ui.find(t.setUp)).toBeDefined();
    });
    it('a key store that cannot be read: no job is called missing', async () => {
        const ui = await open(GEMINI);
        const { getSecret } = ui.plugin.secretStorageService;
        ui.plugin.secretStorageService.getSecret = () => Promise.reject(new Error('locked'));
        ui.tab.display();
        await flush();
        expect(ui.text()).toContain(t.unreadable);
        expect(ui.text()).not.toContain(t.missing);
        ui.plugin.secretStorageService.getSecret = getSecret;
        await ui.press(t.tryAgain);
        expect(ui.state('text')).toContain(t.untested);
    });
    it('stop: every line is as it was', async () => {
        const ui = await open(GEMINI);
        http.mockImplementation(() => new Promise(() => undefined));
        await ui.press(t.check);
        expect(ui.state('text')).toContain(t.checking);
        await ui.press(t.stop);
        expect(ui.state('text')).toContain(t.untested);
        expect(ui.find(t.check)).toBe(document.activeElement);
    });
});

describe('a key that is missing', () => {
    it('is entered at the job, asked, stored and used; the same key does the others too', async () => {
        const ui = await open({ settings: { cloudServiceType: 'claude', embeddingProvider: 'openai' }, secrets: keyOf('claude') });
        await ui.press(t.whatNow, ui.row('recordings'));
        expect(ui.row('recordings').textContent).toContain(t.leaves.recordings.replace('{company}', 'OpenAI'));
        expect(ui.row('recordings').textContent).toContain(names.search); // what else this key does
        await ui.typeKey(ui.row('recordings'), 'sk-new');
        expect(http).not.toHaveBeenCalled();
        await ui.press(t.checkAndUse, ui.row('recordings'));
        await vi.waitFor(() => expect(ui.state('recordings')).toContain(t.workedToday));
        expect(await ui.plugin.secretStorageService.getSecret(PROVIDER_TO_SECRET_ID.openai as string)).toBe('sk-new');
        expect(ui.state('search')).toContain(t.untested);
        expect(document.activeElement?.closest('.ai-organiser-your-ai-job')).toBe(ui.row('recordings'));
    });
    it('a refused key is not stored and stays in the field; another failure can be kept, and is never called working', async () => {
        const ui = await open({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') });
        await ui.press(t.whatNow, ui.row('recordings'));
        await ui.typeKey(ui.row('recordings'), 'sk-new');
        status = 401;
        await ui.press(t.checkAndUse, ui.row('recordings'));
        await vi.waitFor(() => expect(ui.row('recordings').textContent).toContain(en.guidance['ai-key-refused'].message));
        expect(ui.find(t.keepUntested)).toBeUndefined();
        expect(ui.row('recordings').querySelector('input')?.value).toBe('sk-new');
        expect(await ui.plugin.secretStorageService.getSecret(PROVIDER_TO_SECRET_ID.openai as string)).toBeNull();
        status = 503;
        await ui.press(t.checkAndUse, ui.row('recordings'));
        await vi.waitFor(() => expect(ui.find(t.keepUntested)).toBeDefined());
        await ui.press(t.keepUntested);
        await vi.waitFor(() => expect(ui.state('recordings')).toContain(t.failedToday));
    });
    it('leaving the page while a key is asked stores nothing', async () => {
        const ui = await open({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') });
        await ui.press(t.whatNow, ui.row('recordings'));
        await ui.typeKey(ui.row('recordings'), 'sk-new');
        let arrive = (_v: unknown): void => undefined;
        http.mockImplementation(() => new Promise((resolve) => { arrive = resolve; }));
        await ui.press(t.checkAndUse, ui.row('recordings'));
        ui.tab.yourAi.run?.abort(); // what the settings page does when it closes
        arrive({ status: 200, headers: {}, text: '{}', json: { text: 'x' } });
        await flush();
        expect(await ui.plugin.secretStorageService.getSecret(PROVIDER_TO_SECRET_ID.openai as string)).toBeNull();
    });
    it('leaving the job out while its key is asked stores nothing', async () => {
        const ui = await open({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') });
        await ui.press(t.whatNow, ui.row('recordings'));
        await ui.typeKey(ui.row('recordings'), 'sk-new');
        let arrive = (_v: unknown): void => undefined;
        http.mockImplementation(() => new Promise((resolve) => { arrive = resolve; }));
        await ui.press(t.checkAndUse, ui.row('recordings'));
        await ui.press(t.leaveOut, ui.row('recordings'));
        arrive({ status: 200, headers: {}, text: '{}', json: { text: 'x' } });
        await flush();
        expect(await ui.plugin.secretStorageService.getSecret(PROVIDER_TO_SECRET_ID.openai as string)).toBeNull();
        expect(ui.state('recordings')).toContain(t.leftOut);
    });
    it('a key that is tried while a check runs ends the check: no line stays at "checking"', async () => {
        const ui = await open({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') });
        await ui.press(t.whatNow, ui.row('recordings'));
        http.mockImplementation(() => new Promise(() => undefined));
        await ui.press(t.check);
        expect(ui.state('text')).toContain(t.checking);
        await ui.typeKey(ui.row('recordings'), 'sk-new');
        await ui.press(t.checkAndUse, ui.row('recordings'));
        expect(ui.state('text')).toContain(t.untested);
        expect(ui.find(t.check)).toBeDefined();
    });
    it('two redraws at once: one check for the key that was just chosen', async () => {
        const ui = await open(GEMINI);
        ui.tab.yourAi.ask = ['text'];
        ui.tab.display();
        ui.tab.display();
        await flush();
        await vi.waitFor(() => expect(ui.state('text')).toContain(t.workedToday));
        expect(http).toHaveBeenCalledTimes(1);
    });
    it('a stored key that is refused can be replaced where it stands', async () => {
        const ui = await open({ settings: { cloudServiceType: 'claude', audioTranscriptionProvider: 'openai' }, secrets: { ...keyOf('claude'), ...keyOf('openai') } });
        status = 401;
        await ui.press(t.check);
        await vi.waitFor(() => expect(ui.text()).toContain(t.checkDone));
        await ui.press(t.whatNow, ui.row('recordings'));
        expect(ui.row('recordings').querySelector('.ai-organiser-your-ai-key span')?.textContent).toBe(t.wayKeyNew.replace('{company}', 'OpenAI'));
        status = 200;
        await ui.typeKey(ui.row('recordings'), 'sk-new');
        await ui.press(t.checkAndUse, ui.row('recordings'));
        await vi.waitFor(() => expect(ui.state('recordings')).toContain(t.workedToday));
    });
    it('typing a key while a check runs leaves the check alone', async () => {
        const ui = await open({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') });
        await ui.press(t.whatNow, ui.row('recordings'));
        const answer = http.getMockImplementation() as (r: unknown) => Promise<unknown>;
        let go = (): void => undefined;
        const gate = new Promise<void>((resolve) => { go = resolve; });
        http.mockImplementation(async (r: unknown) => { await gate; return answer(r); });
        await ui.press(t.check);
        expect(ui.state('text')).toContain(t.checking);
        await ui.typeKey(ui.row('recordings'), 'sk-new');
        go();
        await vi.waitFor(() => expect(ui.text()).toContain(t.checkDone));
        await flush();
        expect(ui.state('text')).toContain(t.workedToday);
        // and the key is still in its field
        expect(ui.row('recordings').querySelector('input')?.value).toBe('sk-new');
    });
    it('left out: quiet, turned back with one click, and nothing else changes', async () => {
        const ui = await open({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') });
        const flags = structuredClone(ui.plugin.settings.featureFlags);
        await ui.press(t.whatNow, ui.row('youtube'));
        await ui.press(t.leaveOut, ui.row('youtube'));
        expect(ui.state('youtube')).toContain(t.leftOut);
        expect(ui.plugin.settings.featureFlags).toEqual(flags);
        await ui.press(t.undo, ui.row('youtube'));
        expect(ui.state('youtube')).toContain(t.missing);
    });
});

describe('company Azure', () => {
    const azure: Person = { settings: { ...AZURE, azureOpenAIEndpoint: '' }, secrets: AZURE_KEYS };
    it('says what IT can add and what nobody can; the request holds no address and no key', async () => {
        const ui = await open(azure);
        expect(ui.state('youtube')).toContain(t.impossibleAzure);
        await ui.press(t.requestButton.replace('{n}', '3'));
        const text = document.querySelector('textarea')?.value ?? '';
        expect(text).toContain(`1. ${t.parts.speech}`);
        expect(text).toContain(t.parts.search);
        expect(text).not.toMatch(/https?:|KEY-|claude-x/);
    });
    it('an outside company is only offered, with what leaves and the warning beside it', async () => {
        const ui = await open(azure);
        await ui.press(t.whatNow, ui.row('recordings'));
        const line = ui.row('recordings').textContent ?? '';
        expect(line.indexOf(t.wayIt)).toBeLessThan(line.indexOf(t.outsideAzure));
        expect(line).toContain(t.leaves.recordings.replace('{company}', 'OpenAI'));
    });
    it('strict sound: no field for another company, and the reason', async () => {
        const ui = await open({ ...azure, settings: { ...azure.settings, azureSpeechRequired: true } });
        await ui.press(t.whatNow, ui.row('recordings'));
        expect(ui.row('recordings').querySelector('input')).toBeNull();
        expect(ui.row('recordings').textContent).toContain(t.strictSound);
    });
    it('the address that answered is offered, used on a click, and then works', async () => {
        const ui = await open(azure);
        await ui.press(t.check);
        await vi.waitFor(() => expect(ui.text()).toContain(t.checkDone));
        expect(ui.state('recordings')).toContain(t.missing);
        await ui.press(t.whatNow, ui.row('recordings'));
        expect(ui.plugin.settings.azureSpeechEndpoint).toBe('');
        await ui.press(t.useIt, ui.row('recordings'));
        await vi.waitFor(() => expect(ui.state('recordings')).toContain(t.workedToday));
    });
    it('a part that is done outside says so, and goes back to Azure', async () => {
        const ui = await open({ settings: { ...azure.settings, azureCapabilities: { transcription: { mode: 'byo' } } }, secrets: { ...AZURE_KEYS, ...keyOf('openai'), ...own(OWN.YOUTUBE) } });
        expect(ui.state('recordings')).toContain(t.byChoice.replace('{company}', 'OpenAI'));
        await ui.press(t.change, ui.row('recordings'));
        await ui.press(t.useIt, ui.row('recordings'));
        expect(ui.state('recordings')).toContain(t.missing);
        await ui.press(t.change, ui.row('youtube'));
        await ui.press(t.stop, ui.row('youtube'));
        expect(ui.state('youtube')).toContain(t.impossible);
    });
    it.each([
        ['a key of another company', { embeddingProvider: 'gemini' }, true],
        ['an AI on an own server, which has no key', { embeddingProvider: 'ollama' }, false],
    ] as const)('back to Azure from %s: "stays stored" only when there is a key', async (_who, over, said) => {
        const ui = await open({ settings: { ...azure.settings, embeddingModel: 'x', azureCapabilities: { embeddings: { mode: 'byo' } }, ...over }, secrets: { ...AZURE_KEYS, ...keyOf('gemini') } });
        await ui.press(t.change, ui.row('search'));
        expect(ui.row('search').textContent).toContain(t.wayAzureDesc);
        expect(ui.row('search').textContent!.includes(t.wayAzureKept)).toBe(said);
    });
});
