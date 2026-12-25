// @vitest-environment happy-dom
/** The set-up window, used through its fields and buttons. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFile } from 'obsidian';
import { actionName } from '../src/core/actionRegistry';
import { en } from '../src/i18n/en';
import type { AIOrganiserSettings } from '../src/core/settings';
import { aiFailureText, type AiFailure } from '../src/services/aiFailure';
import type { MainAi } from '../src/services/mainAi';
import { FirstTimeModal } from '../src/ui/modals/FirstTimeModal';
import { makeFullSettings } from './helpers/fullSettingsFixtures';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { asPlugin } from './helpers/pluginFixtures';
import { Platform, createTFile } from './mocks/obsidian';

vi.mock('obsidian', async (orig) => {
    const { domObsidian, DomSetting } = await import('./helpers/domObsidian');
    return { ...domObsidian(await orig() as object), Setting: DomSetting };
});
const checkMainAi = vi.hoisted(() => vi.fn());
const useMainAi = vi.hoisted(() => vi.fn());
const findLocal = vi.hoisted(() => vi.fn());
vi.mock('../src/services/mainAi', async (orig) => ({ ...await orig() as object, checkMainAi, useMainAi, findLocal }));
const summarizeNote = vi.hoisted(() => vi.fn());
const setupText = vi.hoisted(() => ({ value: '' }));
vi.mock('../src/ui/modals/AzureConfigImportModal', () => ({ AzureConfigImportModal: class { constructor(_a: unknown, _t: unknown, private readonly done: (raw: string) => void) {} open(): void { this.done(setupText.value); } } }));
vi.mock('../src/services/aiCheck', async (orig) => ({ ...await orig() as object, askOf: async () => ({ use: {} }) }));
vi.mock('../src/commands/summarizeCommands', () => ({ summarizeNote }));

const w = en.welcome;
const { help } = en.yourAi;
const wants = en.settingsPages.wants.names;
const gone = { value: false };
const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
type Run = { signal: AbortSignal; onFailure: (t: string) => void; onInserted: () => void };

async function open(o: { settings?: Partial<AIOrganiserSettings>; note?: string | null; heard?: AiFailure | 'unreadable' } = {}) {
    document.body.replaceChildren();
    const settings = makeFullSettings({ cloudServiceType: 'openai', cloudApiKey: '', ...o.settings });
    const note = o.note === null ? null : createTFile('Trip.md');
    const openFile = vi.fn(async () => undefined);
    const app = {
        workspace: { getActiveFile: () => note, getLeaf: () => ({ openFile }) },
        vault: { cachedRead: async () => o.note ?? 'Some words', getAbstractFileByPath: (path: string) => (gone.value ? null : path === note?.path ? note : null) },
    };
    const plugin = asPlugin({ app, settings, t: en, aiRetest: { open: () => () => undefined }, aiHeard: { of: async () => { if (o.heard === 'unreadable') throw new Error('storage'); return o.heard ? { at: 1, failure: o.heard } : null; } }, secretStorageService: { isAvailable: () => true, getProviderKey: async () => null, getSecret: async () => null, resolveApiKey: async () => settings.azureApiKey || null } });
    const actions = { jobs: vi.fn(), browse: vi.fn(), seen: vi.fn() };
    const modal = new FirstTimeModal(app as never, plugin, actions);
    modal.open();
    await flush();
    const shown = (el: Element): boolean => !el.closest('.ai-organiser-hidden');
    const ui = {
        modal, plugin, actions, openFile, settings, note: note as unknown as TFile,
        text: () => modal.contentEl.textContent ?? '',
        status: () => modal.contentEl.querySelector('[role=status]')?.textContent ?? '',
        buttons: () => Array.from(modal.contentEl.querySelectorAll('button')).map((b) => b.textContent ?? ''),
        find: (label: string) => Array.from(modal.contentEl.querySelectorAll('button')).find((b) => b.textContent?.startsWith(label)),
        press: async (label: string) => {
            const button = ui.find(label);
            if (!button || button.disabled) throw new Error(`no button "${label}" in ${ui.buttons().join(' | ')}`);
            button.click();
            await flush();
        },
        inputs: () => Array.from(modal.contentEl.querySelectorAll('input')).filter(shown),
        lists: () => Array.from(modal.contentEl.querySelectorAll('select')).filter(shown),
        type: async (at: number, value: string, paste = false) => {
            const input = ui.inputs()[at];
            if (paste) input.dispatchEvent(new Event('paste'));
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await flush();
        },
        choose: async (value: string) => {
            const [list] = ui.lists();
            list.value = value;
            list.dispatchEvent(new Event('change'));
            await flush();
        },
    };
    return ui;
}
const candidatesOf = (call: number): MainAi[] => checkMainAi.mock.calls[call][2] as MainAi[];

beforeEach(() => {
    installObsidianDomShims();
    vi.resetAllMocks();
    Platform.isMobile = false;
    gone.value = false;
    checkMainAi.mockImplementation(async (_app, _settings, candidates: MainAi[]) => ({ ok: true, value: candidates[0] }));
    useMainAi.mockImplementation(async (plugin: { settings: object }, candidate: MainAi) => { Object.assign(plugin.settings, candidate.set); return { ok: true, value: undefined }; });
});

describe('which AI', () => {
    it('three ways on a computer and help to choose; no program on a phone', async () => {
        expect((await open()).buttons().map((b) => b.slice(0, 8))).toEqual([w.doorKey, w.doorAzure, w.doorLocal, help.door].map((d) => d.slice(0, 8)));
        Platform.isMobile = true;
        expect((await open()).find(w.doorLocal)).toBeUndefined();
    });
});

describe('help me choose', () => {
    it('ticks lead to the smallest start, and that to the page and key of its company; nothing is stored', async () => {
        const ui = await open();
        const before = JSON.stringify(ui.settings);
        await ui.press(help.door);
        const tick = (name: string): void => { Array.from(ui.modal.contentEl.querySelectorAll('label')).find((l) => l.textContent === name)?.querySelector('input')?.click(); };
        tick(wants.youtube);
        tick(wants.record);
        await ui.press(help.next);
        expect(ui.buttons()[0]).toContain('Gemini (Google)');
        expect(ui.buttons()[0]).toContain(help.later.replace('{jobs}', en.aiJobs.names.recordings).replace('{company}', 'OpenAI'));
        expect(ui.buttons()[1]).toContain(help.here);
        await ui.press(help.firstKey.slice(0, 10));
        expect(ui.buttons().filter((b) => b.startsWith(w.openPage.slice(0, 13)))).toEqual([w.openPage.replace('{company}', 'Gemini (Google)')]);
        await ui.press(w.back);
        await ui.press(w.back);
        expect(ui.inputs().filter((i) => i.checked)).toHaveLength(2); // the ticks are still there
        expect(JSON.stringify(ui.settings)).toBe(before);
    });
    it('one key for everything says so; a phone gets no program', async () => {
        Platform.isMobile = true;
        const ui = await open();
        await ui.press(help.door);
        for (const job of ['youtube', 'pdf'] as const) Array.from(ui.modal.contentEl.querySelectorAll('label')).find((l) => l.textContent === wants[job])?.querySelector('input')?.click();
        expect(ui.inputs().filter((i) => i.checked)).toHaveLength(2);
        await ui.press(help.next);
        expect(ui.buttons()[0]).toContain(help.oneKey.split('{')[0]);
        expect(ui.buttons()[0]).toContain('Gemini (Google)');
        expect(ui.find(help.here)).toBeUndefined();
    });
});

describe('a note that was deleted', () => {
    it('is not offered again after its summary', async () => {
        const ui = await open({ settings: { cloudServiceType: 'openai', cloudApiKey: 'k' } });
        summarizeNote.mockImplementationOnce(async () => { gone.value = true; return 'closed'; });
        await ui.press(w.summarise);
        expect(ui.find(w.summarise)).toBeUndefined();
        expect(ui.find(w.chooseNote)).toBeDefined();
    });
});

describe('a key', () => {
    it('a pasted key that names its company is checked at once, stored, and the note can be summarised', async () => {
        const ui = await open();
        await ui.press(w.doorKey);
        await ui.type(0, ' sk-ant-abc ', true);
        expect(candidatesOf(0)[0]).toMatchObject({ company: 'claude', key: 'sk-ant-abc' });
        expect(useMainAi.mock.calls[0][1]).toBe(candidatesOf(0)[0]);
        expect(ui.status()).toBe(`✓ ${w.answered.replace('{company}', 'Claude (Anthropic)')}`);
        expect(ui.find(w.summarise)?.textContent).toContain('Trip');
    });
    it('typing never starts a check by itself', async () => {
        const ui = await open();
        await ui.press(w.doorKey);
        await ui.type(0, 'sk-ant-abc');
        expect(checkMainAi).not.toHaveBeenCalled();
        await ui.press(w.check);
        expect(checkMainAi).toHaveBeenCalledTimes(1);
    });
    it('a key that says nothing asks for the company first', async () => {
        const ui = await open();
        await ui.press(w.doorKey);
        expect(ui.lists()).toHaveLength(0);
        await ui.type(0, 'abcdef', true);
        expect(checkMainAi).not.toHaveBeenCalled();
        expect(ui.find(w.check)?.disabled).toBe(true);
        await ui.choose('mistral');
        await ui.press(w.check);
        expect(candidatesOf(0)[0]).toMatchObject({ company: 'mistral', key: 'abcdef' });
    });
    it('a key of a company that only searches is named', async () => {
        const ui = await open();
        await ui.press(w.doorKey);
        await ui.type(0, 'pa-abc', true);
        expect(ui.status()).toContain('Voyage AI');
        expect(ui.find(w.check)?.disabled).toBe(true);
    });
    it('a refused key is not kept; any other failure can be kept, and never looks tested', async () => {
        checkMainAi.mockResolvedValueOnce({ ok: false, error: 'key-refused' }).mockResolvedValueOnce({ ok: false, error: 'busy' });
        const ui = await open();
        await ui.press(w.doorKey);
        await ui.type(0, 'sk-ant-abc', true);
        expect(ui.status()).toContain(en.guidance['ai-key-refused'].message);
        expect(ui.find(w.keep)).toBeUndefined();
        expect(document.activeElement).toBe(ui.find(w.check));
        await ui.press(w.check);
        expect(useMainAi).not.toHaveBeenCalled();
        await ui.press(w.keep);
        expect(useMainAi).toHaveBeenCalledTimes(1);
        expect(ui.status()).toBe(`✗ ${w.keptAnyway}`);
        expect(ui.text()).not.toContain('✓');
    });
    it('a changed field ends the check: its late answer stores nothing', async () => {
        let answer: (v: unknown) => void = () => undefined;
        checkMainAi.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
        const ui = await open();
        await ui.press(w.doorKey);
        await ui.type(0, 'sk-ant-old', true);
        const old = candidatesOf(0)[0];
        const signal = checkMainAi.mock.calls[0][3] as AbortSignal;
        await ui.type(0, 'sk-ant-new');
        expect(signal.aborted).toBe(true);
        answer({ ok: true, value: old });
        await flush();
        expect(useMainAi).not.toHaveBeenCalled();
        expect(ui.status()).toBe('');
        await ui.press(w.check);
        expect(useMainAi.mock.calls.map((c) => (c[1] as MainAi).key)).toEqual(['sk-ant-new']);
    });
    it.each(['stop', 'again', 'close'] as const)('%s ends the check', async (how) => {
        let answer: (v: unknown) => void = () => undefined;
        checkMainAi.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
        const ui = await open();
        await ui.press(w.doorKey);
        await ui.type(0, 'sk-ant-old', true);
        if (how === 'close') ui.modal.close();
        else await ui.press(w.stop);
        if (how === 'again') await ui.press(w.check);
        answer({ ok: true, value: candidatesOf(0)[0] });
        await flush();
        // The second check answered first and was stored; the late answer of the first one stores nothing.
        expect(useMainAi).toHaveBeenCalledTimes(how === 'again' ? 1 : 0);
        if (how === 'again') expect(useMainAi.mock.calls[0][1]).toBe(candidatesOf(1)[0]);
        if (how === 'close') expect(ui.actions.seen).toHaveBeenCalledTimes(1);
    });
    it('while it is stored, nothing can be changed', async () => {
        let done: (v: unknown) => void = () => undefined;
        useMainAi.mockImplementationOnce(() => new Promise((r) => { done = r; }));
        const ui = await open();
        await ui.press(w.doorKey);
        await ui.type(0, 'sk-ant-abc', true);
        expect(ui.inputs()[0].closest('[inert]')).not.toBeNull();
        done({ ok: false, error: 'setting-not-saved' });
        await flush();
        expect(ui.inputs()[0].closest('[inert]')).toBeNull();
    });
    it('a save that fails says why and keeps the key in the field', async () => {
        useMainAi.mockResolvedValueOnce({ ok: false, error: 'setting-not-saved' });
        const ui = await open();
        await ui.press(w.doorKey);
        await ui.type(0, 'sk-ant-abc', true);
        expect(ui.status()).toContain(en.guidance['setting-not-saved'].message);
        expect(ui.inputs()[0].value).toBe('sk-ant-abc');
    });
});

describe('Azure', () => {
    it('address and key; the name only when none of the usual names is there', async () => {
        checkMainAi.mockResolvedValueOnce({ ok: false, error: 'model-unknown' });
        const ui = await open();
        await ui.press(w.doorAzure);
        expect(ui.inputs()).toHaveLength(2);
        await ui.type(0, 'https://res.openai.azure.com');
        await ui.type(1, 'K');
        await ui.press(w.check);
        expect(ui.inputs()).toHaveLength(3);
        expect(ui.status()).toBe(`✗ ${w.modelUnknown}`);
        expect(document.activeElement).toBe(ui.inputs()[2]);
        await ui.type(2, 'our-gpt');
        await ui.press(w.check);
        expect(candidatesOf(1)[0]).toMatchObject({ company: 'azure-openai', key: 'K', set: { cloudModel: 'our-gpt' } });
        expect(ui.status()).toContain('OpenAI in Azure');
    });
    it('a set-up text: both addresses are on screen; editing one makes only that one count', async () => {
        setupText.value = JSON.stringify({ azureAIEndpoint: 'https://example-resource.services.ai.azure.com', azureOpenAIEndpoint: 'https://example.openai.azure.com' });
        checkMainAi.mockResolvedValue({ ok: false, error: 'busy' });
        const ui = await open();
        await ui.press(w.doorAzure);
        await ui.press(w.pasteSetup);
        expect(ui.inputs()[0].value).toBe('https://example-resource.services.ai.azure.com');
        expect(ui.text()).toContain(w.addressAlso.replace('{address}', 'https://example.openai.azure.com'));
        await ui.type(1, 'K');
        await ui.press(w.check);
        expect(candidatesOf(0)[0].set).toMatchObject({ azureOpenAIEndpoint: 'https://example.openai.azure.com' });
        await ui.type(0, 'https://res.services.ai.azure.com');
        await ui.press(w.check);
        const sets = JSON.stringify(candidatesOf(1).map((c) => c.set));
        expect(sets).toContain('https://res.services.ai.azure.com');
        expect(sets).not.toMatch(/example/);
    });
    it('another address is refused before anything is sent', async () => {
        const ui = await open();
        await ui.press(w.doorAzure);
        await ui.type(0, 'https://example.com');
        await ui.type(1, 'K');
        await ui.press(w.check);
        expect(checkMainAi).not.toHaveBeenCalled();
        expect(ui.status()).toContain(en.guidance['azure-address-invalid'].message);
    });
});

describe('on this computer', () => {
    it('one model: no question', async () => {
        findLocal.mockResolvedValue({ ok: true, value: { endpoint: 'http://localhost:11434/v1/chat/completions', models: ['m'] } });
        const ui = await open();
        await ui.press(w.doorLocal);
        expect(candidatesOf(0)[0]).toMatchObject({ company: 'own-server', set: { localModel: 'm' } });
        expect(ui.text()).toContain(w.staysHere);
    });
    it('several: the person chooses', async () => {
        findLocal.mockResolvedValue({ ok: true, value: { endpoint: 'http://localhost:1/v1', models: ['a', 'b'] } });
        const ui = await open();
        await ui.press(w.doorLocal);
        expect(checkMainAi).not.toHaveBeenCalled();
        await ui.choose('b');
        await ui.press(w.localUse);
        expect(candidatesOf(0)[0].set.localModel).toBe('b');
    });
    it('Look again offers nothing from the earlier look', async () => {
        findLocal.mockResolvedValueOnce({ ok: true, value: { endpoint: 'http://localhost:1/v1', models: ['a', 'b'] } }).mockReturnValueOnce(new Promise(() => undefined));
        const ui = await open();
        await ui.press(w.doorLocal);
        expect(ui.find(w.localUse)).toBeDefined();
        await ui.press(w.lookAgain);
        expect(ui.status()).toBe(w.localLooking);
        expect(ui.buttons()).toEqual([w.back]);
    });
    it('not running, and running without a model, are different answers', async () => {
        findLocal.mockResolvedValueOnce({ ok: false, error: 'local-ai-not-running' }).mockResolvedValueOnce({ ok: true, value: { endpoint: 'x', models: [] } });
        const ui = await open();
        await ui.press(w.doorLocal);
        expect(ui.status()).toContain(en.guidance['local-ai-not-running'].message);
        expect(ui.find(w.openOllama)).toBeDefined();
        await ui.press(w.lookAgain);
        expect(ui.status()).toBe(w.localNoModel);
        expect(ui.find(w.openOllama)).toBeUndefined();
    });
});

describe('with an AI, and the first summary', () => {
    const READY = { settings: { cloudApiKey: 'k' } };

    it('opens on what can be done now', async () => {
        const ui = await open(READY);
        expect(ui.status()).toBe(w.homeNow.replace('{company}', 'OpenAI'));
        for (const label of [w.summarise, w.chooseNote, w.useOther, w.jobs, w.browse]) expect(ui.find(label), label).toBeDefined();
        await ui.press(w.jobs);
        expect(ui.actions.jobs).toHaveBeenCalled();
    });
    it('a key that was refused: at once where a key goes, with the reason', async () => {
        const cloud = await open({ ...READY, heard: 'key-refused' });
        expect(cloud.status()).toContain(aiFailureText(en, 'key-refused'));
        expect(cloud.find(w.check)?.disabled).toBe(true);
        expect(cloud.find(w.chooseNote)).toBeUndefined();
        const address = 'https://a.services.ai.azure.com';
        const azure = await open({ settings: { cloudServiceType: 'azure-claude', cloudModel: 'x', azureAIEndpoint: address, azureApiKey: 'k' }, heard: 'key-refused' });
        expect(azure.status()).toContain(aiFailureText(en, 'key-refused'));
        expect(azure.inputs()[0].value).toBe(address);
    });
    it('another standing failure is said; one that passes by itself is not', async () => {
        expect((await open({ ...READY, heard: 'no-credit' })).status()).toContain(aiFailureText(en, 'no-credit'));
        expect((await open({ ...READY, heard: 'busy' })).status()).toBe(w.homeNow.replace('{company}', 'OpenAI'));
    });
    it('when the last answer cannot be looked up, the window opens as usual', async () => {
        const ui = await open({ ...READY, heard: 'unreadable' });
        expect(ui.status()).toBe(w.homeNow.replace('{company}', 'OpenAI'));
        expect(ui.find(w.useOther)).toBeDefined();
    });
    it('no open note, or one without words: only choosing one', async () => {
        for (const note of [null, '---\ntags: []\n---\n']) {
            const ui = await open({ ...READY, note });
            expect(ui.find(w.summarise)).toBeUndefined();
            expect(ui.find(w.chooseNote)).toBeDefined();
        }
    });
    it('says that the summary is in the note only when it was written', async () => {
        const ui = await open(READY);
        summarizeNote.mockResolvedValueOnce('cursor');
        await ui.press(w.summarise);
        expect(ui.status()).toBe(w.nextTime.replace('{action}', actionName(en, 'smart-summarize')));
        expect(ui.find(w.openIt)).toBeUndefined();
        summarizeNote.mockImplementationOnce(async (_p, _f, run: Run) => { run.onInserted(); return 'cursor'; });
        await ui.press(w.summarise);
        expect(summarizeNote.mock.calls[0][1]).toBe(ui.note);
        expect(ui.status()).toContain(w.inserted.replace('{note}', 'Trip'));
        await ui.press(w.openIt);
        expect(ui.openFile).toHaveBeenCalledWith(ui.note);
        expect(ui.actions.seen).toHaveBeenCalledTimes(1);
    });
    it('on a phone the way back is the menu button', async () => {
        Platform.isMobile = true;
        const ui = await open(READY);
        summarizeNote.mockResolvedValueOnce('cursor');
        await ui.press(w.summarise);
        expect(ui.status()).toBe(w.nextTimePhone.replace('{action}', actionName(en, 'smart-summarize')));
    });
    it('a failure stays in the window, with the way to try again', async () => {
        const ui = await open(READY);
        summarizeNote.mockImplementationOnce(async (_p, _f, run: Run) => { run.onFailure('Because.'); });
        await ui.press(w.summarise);
        expect(ui.status()).toBe('✗ Because.');
        expect(ui.find(w.summarise)).toBeDefined();
    });
    it('an unexpected error is told without its own text', async () => {
        const ui = await open(READY);
        summarizeNote.mockRejectedValueOnce(new Error('EIO secret detail'));
        await ui.press(w.summarise);
        expect(ui.status()).toContain(en.guidance.unknown.message);
        expect(ui.status()).not.toContain('secret');
    });
    it('Stop ends it at once', async () => {
        let run!: Run;
        summarizeNote.mockImplementationOnce((_p, _f, r: Run) => { run = r; return new Promise(() => undefined); });
        const ui = await open(READY);
        await ui.press(w.summarise);
        expect(ui.status()).toBe(w.summarising);
        await ui.press(w.stop);
        expect(run.signal.aborted).toBe(true);
        expect(ui.status()).toBe(w.stopped);
        expect(ui.find(w.summarise)).toBeDefined();
    });
});
