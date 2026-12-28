// @vitest-environment happy-dom
/** The page "Your AI", used through its buttons and fields, with the real services behind it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => vi.fn());
vi.mock('../src/services/vector/hashUtils', async (orig) => (await import('./helpers/plainHash')).plainHash(await orig<object>()));
vi.mock('obsidian', async () => {
    const { domObsidian, DomSetting } = await import('./helpers/domObsidian');
    return { ...domObsidian(await import('./mocks/obsidian')), Setting: DomSetting, requestUrl: http };
});

import { PLUGIN_SECRET_IDS as OWN, PROVIDER_TO_SECRET_ID } from '../src/core/secretIds';
import type { FeatureId } from '../src/core/features';
import type AIOrganiserPlugin from '../src/main';
import { en } from '../src/i18n/en';
import type { AiJobId } from '../src/services/aiJobs';
import type { AIOrganiserSettingTab } from '../src/ui/settings/AIOrganiserSettingTab';
import { newYourAiMemory, YourAiSection } from '../src/ui/settings/YourAiSection';
import { bodyText, good, reply, type Sent } from './helpers/aiServer';
import { AZURE, AZURE_KEYS, keyOf, own, started, type Person } from './helpers/aiPerson';
import { installObsidianDomShims } from './helpers/obsidianDom';

const t = en.yourAi;
/** A line that says what is needed, told from one that says a test failed. */
const MISSING = /^✗(Needs |Not set up|Not chosen|Your key|Not available)/;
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
    http.mockImplementation(async (req: Sent & { throw?: boolean }) => reply(status === 200 ? good(req) : { status, text: '{"error":{"message":"no"}}' }, req));
});

/** `auto`: as in the settings, where what has no result is tested by itself. Without it, only clicks send something. */
async function open(who: Person, { auto = false, only = undefined as AiJobId[] | undefined, plugin: there = undefined as AIOrganiserPlugin | undefined } = {}) {
    const plugin = there ?? await started({ ...who, settings: { featureFlags: FLAGS as never, ...who.settings } });
    const page = document.body.appendChild(document.createElement('div'));
    const tab = { yourAi: newYourAiMemory(), reveal: vi.fn(), display: vi.fn() };
    const draw = (): void => { page.replaceChildren(); new YourAiSection(plugin, page, tab as unknown as AIOrganiserSettingTab, only).display(); };
    const close = auto ? plugin.aiRetest.open((run) => tab.yourAi.retested?.(run), document) : (): void => undefined;
    tab.display.mockImplementation(draw);
    draw();
    await flush();
    const ui = {
        plugin, tab, close,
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
        expect(ui.state('text')).toBe(`${t.setUpOnly} ${t.by.replace('{company}', 'Gemini (Google)')}`);
        expect(ui.state('pictures')).toContain(t.setUpOnly);
        expect(ui.state('recordings')).toMatch(MISSING);
        expect(ui.text()).not.toContain('✓');
        expect(http).not.toHaveBeenCalled();
    });
    it('after the check no job that is set up stays without an answer', async () => {
        const ui = await open(GEMINI);
        await ui.press(t.check);
        await vi.waitFor(() => expect(ui.state('text')).toContain(`✓${t.workedToday}`));
        await vi.waitFor(() => expect(ui.text()).toContain(t.checkDone));
        for (const job of ['search', 'pictures', 'pdf', 'youtube', 'read-aloud'] as const) expect(ui.state(job)).toContain(t.workedToday);
        expect(ui.text()).not.toContain(t.setUpOnly);
        expect(ui.text()).not.toContain(t.noAnswer);
        expect(ui.state('recordings')).toMatch(MISSING);
    });
    it('a refused key: the reason and what to do', async () => {
        status = 401;
        const ui = await open(GEMINI);
        await ui.press(t.check);
        await vi.waitFor(() => expect(ui.state('text')).toContain(`✗${t.failedToday}`));
        await vi.waitFor(() => expect(ui.text()).toContain(t.oneKey.replace('{company}', 'Gemini (Google)')));
        expect(ui.text()).toContain(en.guidance['ai-key-refused'].nextStep);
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
        expect(ui.text()).not.toMatch(MISSING);
        ui.plugin.secretStorageService.getSecret = getSecret;
        await ui.press(t.tryAgain);
        expect(ui.state('text')).toContain(t.setUpOnly);
    });
    it('an own test for a line that is not tested, and only for that job', async () => {
        const ui = await open(GEMINI);
        await ui.press(t.test, ui.row('pictures'));
        await vi.waitFor(() => expect(ui.state('pictures')).toContain(t.workedToday));
        expect(http).toHaveBeenCalledTimes(1);
        expect(ui.state('pdf')).toContain(t.setUpOnly);
        expect(ui.find(t.test, ui.row('pictures'))).toBeUndefined();
        expect(document.activeElement?.closest('.ai-organiser-your-ai-job')).toBe(ui.row('pictures'));
    });
    it('busy after it worked: still worked, with what happened this time', async () => {
        const ui = await open(GEMINI);
        await ui.press(t.check);
        await vi.waitFor(() => expect(ui.text()).toContain(t.checkDone));
        status = 503;
        await ui.press(t.check);
        await vi.waitFor(() => expect(ui.state('pictures')).toContain(t.thisTime));
        await vi.waitFor(() => expect(ui.text()).toContain(t.checkDone));
        expect(ui.state('pictures')).toContain(`✓${t.workedToday}`);
        expect(ui.state('pictures')).toContain(en.guidance['ai-busy'].message);
    });
    it('beside the button: exactly what these jobs send', async () => {
        const ui = await open(GEMINI);
        const said = ui.text();
        for (const job of ['text', 'pictures', 'pdf', 'youtube'] as const) expect(said).toContain(t.sends[job]);
        expect(said).not.toContain(t.sends.recordings); // nobody would do it
        expect(said).not.toContain(t.sends['web-research']); // off
        expect(said).not.toContain('{what}');
    });
    describe('pictures of pages with the company\'s Azure', () => {
        const flags = { ...FLAGS, 'visual-search': true } as never;
        it('no name for the model: missing, not "not tested"', async () => {
            const ui = await open({ settings: { ...AZURE, featureFlags: flags }, secrets: AZURE_KEYS });
            expect(ui.state('page-pictures')).toMatch(MISSING);
            expect(ui.find(t.test, ui.row('page-pictures'))).toBeUndefined();
        });
        it('named and tested, and it cannot: said, and it can be tested again', async () => {
            const ui = await open({ settings: { ...AZURE, featureFlags: flags, azureCapabilities: { 'visual-embeddings': { mode: 'azure', deployment: 'embed-x' } } }, secrets: AZURE_KEYS });
            expect(ui.state('page-pictures')).toContain(t.setUpOnly);
            status = 400;
            await ui.press(t.test, ui.row('page-pictures'));
            await vi.waitFor(() => expect(ui.state('page-pictures')).toContain(`✗${t.failedToday}`));
            expect(ui.plugin.settings.azureVisualImageProbe?.status).toBe('unsupported');
            status = 200;
            await ui.press(t.testAgain, ui.row('page-pictures'));
            await vi.waitFor(() => expect(ui.state('page-pictures')).toContain(`✓${t.workedToday}`));
        });
    });
    it('stop: every line is as it was', async () => {
        const ui = await open(GEMINI);
        http.mockImplementation(() => new Promise(() => undefined));
        await ui.press(t.check);
        expect(ui.state('text')).toContain(t.checking);
        await ui.press(t.stop);
        await vi.waitFor(() => expect(ui.state('text')).toContain(en.guidance['ai-test-stopped'].message));
        expect(ui.find(t.check)).toBe(document.activeElement);
    });
});

describe('opening the page', () => {
    const done = (ui: Awaited<ReturnType<typeof open>>) => vi.waitFor(() => { expect(ui.text()).toContain(t.workedToday); expect(ui.text()).not.toContain(t.checking); });
    it('tests what is set up and has no result, once; the next time nothing is sent', async () => {
        const ui = await open(GEMINI, { auto: true });
        await done(ui);
        for (const job of ['text', 'search', 'pictures', 'pdf', 'youtube', 'read-aloud'] as const) expect(ui.state(job)).toContain(t.workedToday);
        expect(ui.state('recordings')).toMatch(MISSING);
        expect(ui.text()).not.toContain('?A'); // no sign that asks
        const hosts = new Set(http.mock.calls.map(([req]) => new URL((req as Sent).url).host));
        expect(hosts).toEqual(new Set(['generativelanguage.googleapis.com']));
        http.mockClear();
        ui.tab.display();
        await flush();
        ui.close();
        const again = await open(GEMINI, { auto: true, plugin: ui.plugin });
        expect(again.state('text')).toContain(t.workedToday);
        expect(http).not.toHaveBeenCalled();
    });
    it('while it runs each line says so, and two redraws at once send it once', async () => {
        let go = (): void => undefined;
        const gate = new Promise<void>((resolve) => { go = resolve; });
        const answer = http.getMockImplementation() as (r: unknown) => Promise<unknown>;
        http.mockImplementation(async (r: unknown) => { await gate; return answer(r); });
        const ui = await open(GEMINI, { auto: true });
        ui.tab.display();
        ui.tab.display();
        await flush();
        expect(ui.state('text')).toBe(t.checking);
        go();
        await done(ui);
        const texts = http.mock.calls.map(([req]) => bodyText(req as Sent));
        expect(new Set(texts).size).toBe(texts.length);
    });
    it('no answer: said in words with "Test again", and not sent again without a click, also after a restart', async () => {
        status = 503;
        const ui = await open(GEMINI, { auto: true });
        await vi.waitFor(() => expect(ui.state('pictures')).toContain(en.guidance['ai-busy'].message));
        await vi.waitFor(() => expect(ui.text()).not.toContain(t.checking));
        expect(ui.state('pictures').startsWith(t.noAnswer)).toBe(true);
        expect(ui.text()).not.toMatch(/✓/);
        ui.close();
        http.mockClear();
        status = 200;
        const again = await open(GEMINI, { auto: true, plugin: ui.plugin });
        expect(http).not.toHaveBeenCalled();
        await again.press(t.testAgain, again.row('pictures'));
        await vi.waitFor(() => expect(again.state('pictures')).toContain(t.workedToday));
        expect(http).toHaveBeenCalledTimes(1);
    });
    it('stopped: it stays stopped', async () => {
        http.mockImplementation(() => new Promise(() => undefined));
        const ui = await open(GEMINI, { auto: true });
        await vi.waitFor(() => expect(http).toHaveBeenCalled());
        await ui.press(t.stop);
        await vi.waitFor(() => expect(ui.state('text')).toContain(en.guidance['ai-test-stopped'].message));
        http.mockClear();
        ui.tab.display();
        await flush();
        expect(http).not.toHaveBeenCalled();
    });
    it('a key that did not work keeps its reason and "Save it anyway" when the other tests end', async () => {
        let go = (): void => undefined;
        const gate = new Promise<void>((resolve) => { go = resolve; });
        const answer = http.getMockImplementation() as (r: unknown) => Promise<unknown>;
        http.mockImplementation(async (r: Sent) => { if (r.url.includes('anthropic')) { await gate; return answer(r); } return { status: 503, text: '{}', json: {}, headers: {}, arrayBuffer: new ArrayBuffer(0) }; });
        const ui = await open({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') }, { auto: true });
        await vi.waitFor(() => expect(ui.state('text')).toBe(t.checking));
        await ui.press(t.whatNow, ui.row('recordings'));
        await ui.typeKey(ui.row('recordings'), 'sk-new');
        await ui.press(t.checkAndUse, ui.row('recordings'));
        await vi.waitFor(() => expect(ui.find(t.keepAnyway)).toBeDefined());
        go();
        await vi.waitFor(() => expect(ui.state('text')).toContain(t.workedToday));
        await flush();
        expect(ui.row('recordings').textContent).toContain(en.guidance['ai-busy'].message);
        expect(ui.find(t.keepAnyway)).toBeDefined();
        expect(ui.find(t.check)).toBeDefined();
    });
    it('when nothing can be noted, it is still asked only once', async () => {
        const ui = await open(GEMINI, { auto: true });
        await done(ui);
        const plugin = await started({ ...GEMINI, settings: { featureFlags: FLAGS as never, ...GEMINI.settings } });
        for (const name of ['note', 'noteUnclear'] as const) vi.spyOn(plugin.aiHeard, name).mockRejectedValue(new Error('full'));
        http.mockClear();
        const again = await open(GEMINI, { auto: true, plugin });
        await vi.waitFor(() => { expect(http).toHaveBeenCalled(); expect(plugin.aiRetest.now).toBeNull(); });
        const sent = http.mock.calls.length;
        again.tab.display();
        await flush();
        await flush();
        expect(http).toHaveBeenCalledTimes(sent);
    });
    it('a feature that is turned on later is tested too, with the same key', async () => {
        const ui = await open({ ...GEMINI, settings: { ...GEMINI.settings, featureFlags: { ...FLAGS, digitisation: false } as never } }, { auto: true });
        await done(ui);
        expect(ui.text()).not.toContain(en.aiJobs.names.pictures);
        ui.plugin.settings.featureFlags = FLAGS as never;
        ui.tab.display();
        await vi.waitFor(() => expect(ui.state('pictures')).toContain(t.workedToday));
    });
    it('leaving at once does not lose the tests; the page of a place sends nothing', async () => {
        const ui = await open(GEMINI, { auto: true });
        ui.close();
        await vi.waitFor(() => expect(ui.plugin.aiRetest.now).toBeNull());
        http.mockClear();
        const place = await open({ settings: { cloudServiceType: 'openai' }, secrets: keyOf('openai') }, { auto: true, only: ['text', 'pdf'] });
        expect(place.state('text')).toContain(t.setUpOnly);
        expect(http).not.toHaveBeenCalled();
    });
});

describe('set up wrongly', () => {
    it('Azure without its key: every line is there and says what is missing', async () => {
        const ui = await open({ settings: { ...AZURE }, secrets: {} }, { auto: true });
        expect(ui.text()).not.toContain(t.unreadable);
        expect(ui.state('text')).toMatch(MISSING);
        expect(ui.state('pdf')).toMatch(MISSING);
        expect(http).not.toHaveBeenCalled();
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
        expect(ui.state('search')).toContain(t.setUpOnly);
        expect(document.activeElement?.closest('.ai-organiser-your-ai-job')).toBe(ui.row('recordings'));
    });
    it('a refused key is not stored and stays in the field; another failure can be kept, and is never called working', async () => {
        const ui = await open({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') });
        await ui.press(t.whatNow, ui.row('recordings'));
        await ui.typeKey(ui.row('recordings'), 'sk-new');
        status = 401;
        await ui.press(t.checkAndUse, ui.row('recordings'));
        await vi.waitFor(() => expect(ui.row('recordings').textContent).toContain(en.guidance['ai-key-refused'].message));
        expect(ui.find(t.keepAnyway)).toBeUndefined();
        expect(ui.row('recordings').querySelector('input')?.value).toBe('sk-new');
        expect(await ui.plugin.secretStorageService.getSecret(PROVIDER_TO_SECRET_ID.openai as string)).toBeNull();
        status = 503;
        await ui.press(t.checkAndUse, ui.row('recordings'));
        await vi.waitFor(() => expect(ui.find(t.keepAnyway)).toBeDefined());
        await ui.press(t.keepAnyway);
        await vi.waitFor(() => expect(ui.state('recordings')).toBe(`${t.noAnswer} ${en.guidance['ai-busy'].message} ${en.guidance['ai-busy'].nextStep}`));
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
        await vi.waitFor(() => expect(ui.state('text')).toContain(en.guidance['ai-test-stopped'].message));
        expect(ui.find(t.check)).toBeDefined();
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
        expect(ui.state('youtube')).toMatch(MISSING);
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
        expect(ui.state('recordings')).toMatch(MISSING);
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
        expect(ui.state('recordings')).toMatch(MISSING);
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

describe('one refused key, many jobs', () => {
    const GONE = en.guidance['ai-key-refused'].message;
    const TO_DO = en.guidance['ai-key-refused'].nextStep;
    const times = (text: string, part: string): number => text.split(part).length - 1;
    const refused = async (who: Person) => {
        status = 401;
        const ui = await open(who);
        await ui.press(t.check);
        await vi.waitFor(() => expect(ui.text()).toContain(t.checkDone));
        return ui;
    };

    it('says it once at the top with one button; each job keeps a short state', async () => {
        const ui = await refused(GEMINI);
        expect(times(ui.text(), TO_DO)).toBe(1);
        expect(times(ui.text(), GONE)).toBe(0);
        expect(ui.text()).toContain(t.oneKey.replace('{company}', 'Gemini (Google)'));
        for (const job of ['text', 'pictures', 'pdf', 'youtube', 'search'] as const) expect(ui.state(job)).toBe(`✗${t.failedToday}.`);
        const open = vi.spyOn(ui.plugin, 'openWelcome').mockImplementation(() => undefined);
        await ui.press(t.fixKey);
        expect(open).toHaveBeenCalledTimes(1);
    });

    it('a job with another key keeps its own sentence', async () => {
        const ui = await refused({ ...GEMINI, secrets: { ...GEMINI.secrets, ...own(OWN.AUDIO) }, settings: { ...GEMINI.settings, audioTranscriptionProvider: 'openai' } });
        expect(ui.state('recordings')).toContain(GONE);
        expect(times(ui.text(), t.fixKey)).toBe(1);
    });

    it('a shared key that is not the main AI\'s: the button opens the field for it', async () => {
        const ui = await refused({ ...GEMINI, secrets: { ...GEMINI.secrets, [OWN.AUDIO]: 'OTHER', [OWN.EMBEDDING]: 'OTHER' }, settings: { ...GEMINI.settings, audioTranscriptionProvider: 'openai', embeddingProvider: 'openai' } });
        const openWelcome = vi.spyOn(ui.plugin, 'openWelcome').mockImplementation(() => undefined);
        const other = Array.from(document.querySelectorAll<HTMLElement>('.ai-organiser-your-ai-one-key')).find((row) => row.textContent?.includes(names.recordings))!;
        await ui.press(t.fixKey, other);
        expect(openWelcome).not.toHaveBeenCalled();
        expect(ui.row('recordings').contains(document.activeElement)).toBe(true);
        expect(document.activeElement?.tagName).toBe('INPUT');
    });

    it('the same text as a key at another company is another key', async () => {
        const ui = await refused({ ...GEMINI, secrets: { ...GEMINI.secrets, [OWN.AUDIO]: 'KEY-gemini' }, settings: { ...GEMINI.settings, audioTranscriptionProvider: 'openai' } });
        expect(ui.state('recordings')).toContain(GONE);
    });
});
