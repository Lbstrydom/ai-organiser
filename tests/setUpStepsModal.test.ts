/** @vitest-environment happy-dom */
/** The window "Set up: {name}": it leads through every step, and never says ready while one is open. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => { const h = await import('./helpers/domObsidian'); return { ...h.domObsidian(await orig() as object), Setting: h.DomSetting }; });
const h = vi.hoisted(() => ({ facts: null as unknown, opened: [] as string[], reloaded: 0, fail: false, heard: {} as Record<string, string | null>, waiting: new Set<string>(), file: null as unknown, onOpen: [] as ((x: unknown) => void)[], onCreate: [] as ((x: unknown) => void)[] }));
vi.mock('../src/services/aiJobFacts', async (orig) => ({ ...await orig<typeof import('../src/services/aiJobFacts')>(), readAiFacts: async () => (h.facts ? { ok: true, value: h.facts } : { ok: false, error: 'x' }) }));
vi.mock('../src/services/aiLines', async (orig) => ({
    ...await orig<typeof import('../src/services/aiLines')>(),
    lineOf: async (_p: unknown, job: AiJobId, f: AiFacts) => {
        const answer = answerJob(job, f);
        const result = answer.now && job in h.heard ? { at: Date.now(), failure: h.heard[job], tested: true } : null;
        return { job, answer, ask: null, result, state: stateOf(answer, result as never), toTest: false };
    },
}));
vi.mock('../src/utils/noticeUtils', async (orig) => ({
    ...await orig<typeof import('../src/utils/noticeUtils')>(),
    openSettingsSection: (_p: unknown, id: string) => { if (h.fail) throw new Error('no settings'); h.opened.push(`section:${id}`); },
    openSettingsAiJob: (_p: unknown, job: string) => { h.opened.push(`job:${job}`); },
}));
vi.mock('../src/services/pluginLifecycle', () => ({ reloadSelf: () => { h.reloaded++; return { ok: true, value: 'started' }; } }));

import { actionName } from '../src/core/actionRegistry';
import { stateOf } from '../src/services/aiAdvice';
import { answerJob, type AiFacts, type AiJobId } from '../src/services/aiJobs';
import { en } from '../src/i18n/en';
import type { FeatureId } from '../src/core/features';
import { isResumeIntent } from '../src/core/resumeIntent';
import { DEFAULT_SETTINGS, type AIOrganiserSettings } from '../src/core/settings';
import type { GuideItemId } from '../src/services/guide/featureGuide';
import { SetUpStepsModal } from '../src/ui/modals/SetUpStepsModal';
import { clearMockNotices, mockNotices } from './mocks/obsidian';
import { installObsidianDomShims } from './helpers/obsidianDom';

const s = en.guide.setUp;
const facts = (cloud: string, mainReady = true) => ({ cloud, ownServerIsMain: false, mainReady, companyKeys: new Set(mainReady ? [cloud] : []), ownKeys: new Map(), ownServerForSearch: false, builtInAllowed: false, strictSound: false, chosen: {}, azure: null });
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };

async function openFor(id: GuideItemId, on: Partial<Record<FeatureId, boolean>> = {}, over: Partial<AIOrganiserSettings> = {}, save: () => Promise<void> = async () => undefined, newNotes = false) {
    const settings = { ...structuredClone(DEFAULT_SETTINGS), ...over, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, ...on } };
    const run = vi.fn();
    const children = new Set<{ unload(): void }>();
    const plugin = {
        t: en, settings, manifest: { id: 'ai-organiser' }, featureReloadPending: false, aiRetest: { get now() { return h.waiting.size > 0 ? { waiting: h.waiting } : null; } }, openSetUp: (x: string) => { h.opened.push(`steps:${x}`); }, saveSettings: vi.fn(save), openWelcome: () => { h.opened.push('welcome'); },
        addChild: (c: { unload(): void }) => { children.add(c); }, removeChild: (c: { unload(): void }) => { if (children.delete(c)) c.unload(); },
        app: { vault: { getAllFolders: () => [], on: (_: string, f: (x: unknown) => void) => { h.onCreate.push(f); return f; }, offref: (f: unknown) => { h.onCreate = h.onCreate.filter((g) => g !== f); } }, workspace: { getActiveFile: () => h.file, on: (_: string, f: (x: unknown) => void) => { h.onOpen.push(f); return f; }, offref: (f: unknown) => { h.onOpen = h.onOpen.filter((g) => g !== f); } },
            ...(newNotes ? { commands: { commands: { 'file-explorer:new-file': {} }, executeCommandById: () => { h.opened.push('new-note'); return true; } } } : {}) },
        registerEvent: () => undefined,
    };
    const modal = new SetUpStepsModal(plugin.app as never, plugin as never, id, run);
    modal.open();
    await settle();
    const main = (): HTMLButtonElement | null => modal.contentEl.querySelector<HTMLButtonElement>('button.mod-cta');
    const press = async (): Promise<void> => { main()!.click(); await settle(); };
    return { modal, plugin, settings, run, children, main, press, text: () => modal.contentEl.textContent ?? '' };
}

beforeEach(() => { installObsidianDomShims(); clearMockNotices(); Object.assign(h, { facts: facts('claude'), opened: [], reloaded: 0, fail: false, heard: { text: null, youtube: null }, waiting: new Set(), file: {}, onOpen: [], onCreate: [] }); });
afterEach(() => { document.body.replaceChildren(); });

describe('the way to a thing', () => {
    it('YouTube without an AI: the main AI, then the key for videos, then the action', async () => {
        h.facts = facts('openai', false);
        const w = await openFor('youtube');
        await w.press();
        expect(h.opened).toEqual(['welcome']);
        expect(w.text()).not.toContain(s.ready.replace('{name}', en.guide.extras.youtube));
        h.facts = facts('claude');
        window.dispatchEvent(new Event('focus'));
        await settle();
        await w.press();
        expect(h.opened).toEqual(['welcome', 'job:youtube']);
        h.facts = facts('gemini');
        window.dispatchEvent(new Event('focus'));
        await settle();
        expect(w.text()).toContain(s.ready.replace('{name}', en.guide.extras.youtube));
        expect(w.main()!.textContent).toBe(actionName(en, 'smart-summarize'));
        await w.press();
        expect(w.run).toHaveBeenCalledWith('smart-summarize');
    });
    it('is not ready while the test says that it does not work, and the button leads to that job', async () => {
        h.facts = facts('gemini');
        h.heard = { text: null, youtube: 'key-refused' };
        const w = await openFor('youtube');
        expect(w.text()).toContain(en.yourAi.failedToday);
        expect(w.text()).not.toContain(s.ready.replace('{name}', en.guide.extras.youtube));
        expect(w.main()!.textContent).toBe(s.setUp);
        await w.press();
        expect(h.opened).toEqual(['job:youtube']);
        expect(w.run).not.toHaveBeenCalled();
    });
    it('waits for a test that runs, and shows its answer by itself', async () => {
        h.facts = facts('gemini');
        h.waiting = new Set(['youtube']);
        const w = await openFor('youtube');
        expect(w.text()).toContain(en.yourAi.checking);
        expect(w.main()).toBeNull();
        h.waiting = new Set();
        await new Promise((r) => setTimeout(r, 1100));
        await settle();
        expect(w.text()).toContain(s.ready.replace('{name}', en.guide.extras.youtube));
    });
    it('says when nothing has been tested yet, and offers the test beside the first use', async () => {
        h.facts = facts('gemini');
        h.heard = { text: null };
        const w = await openFor('youtube');
        expect(w.text()).toContain(s.untested.replace('{name}', en.guide.extras.youtube));
        const test = Array.from(w.modal.contentEl.querySelectorAll('button')).find((b) => b.textContent === en.yourAi.test)!;
        test.click();
        expect(h.opened).toEqual(['job:youtube']);
        expect(w.main()).not.toBeNull();
    });
    it('a thing without an action of its own ends with where it is done', async () => {
        const hold = await openFor('folder-holds', { 'folder-holds': true });
        expect(hold.text()).toContain(s.endHolds);
        await hold.press();
        const on = { 'cloud-inventory': true, 'cloud-offload': true } as const;
        await (await openFor('cloud-offload', on)).press();
        const pair = { id: 'a', driveFolderId: 'b', vaultFolder: 'C', label: '' };
        await (await openFor('cloud-offload', on, { cloudInventoryPairs: [pair] } as never)).press();
        expect(h.opened).toEqual(['section:sub-protected-folders', 'steps:cloud-inventory', 'section:sub-cloud-inventory']);
        const pairs = { cloudInventoryPairs: [{ ...pair, localMountFolder: 'D:/x' }] } as never;
        await (await openFor('cloud-offload', { ...on, 'embed-scan': false }, pairs)).press();
        expect(h.opened.at(-1)).toBe('steps:embed-scan');
        const ready = await openFor('cloud-offload', { ...on, 'embed-scan': true }, pairs);
        await ready.press();
        expect(ready.run).toHaveBeenCalledWith('find-embeds');
    });
    it('sees a Drive folder that is connected while the list is open', async () => {
        const w = await openFor('cloud-offload', { 'cloud-inventory': true, 'cloud-offload': true });
        w.settings.cloudInventoryPairs = [{ id: 'a', driveFolderId: 'b', vaultFolder: 'C', label: '' }] as never;
        window.dispatchEvent(new Event('focus'));
        await settle();
        expect(w.main()!.textContent).toBe(s.openSettings);
    });
    it('closed while a step is being saved, it draws nothing and waits for nothing', async () => {
        let saved = (): void => undefined;
        const w = await openFor('note-filing', { 'inbox-sweep': true }, {}, () => new Promise((r) => { saved = r; }));
        await w.press();
        w.modal.close();
        saved();
        await settle();
        expect(w.settings.noteFiling).toBe(true);
        expect(w.text()).toBe('');
    });
    it('a job that a new installation left out is wanted now', async () => {
        const w = await openFor('youtube', {}, { aiJobsLeftOut: ['youtube', 'pdf'] });
        await w.press();
        expect(w.settings.aiJobsLeftOut).toEqual(['pdf']);
        expect(h.opened).toEqual(['job:youtube']);
    });
    it('ready without an open note: says to open one, instead of a button that goes nowhere', async () => {
        h.file = null;
        const w = await openFor('translate');
        expect(w.main()).toBeNull();
        expect(w.text()).toContain(s.openNote.replace('{action}', actionName(en, 'smart-translate')));
    });
    it('a video goes in a new note when none is open, and the action runs once, when that is there', async () => {
        h.file = null;
        h.facts = facts('gemini');
        const w = await openFor('youtube', {}, {}, undefined, true);
        await w.press();
        expect(h.opened).toEqual(['new-note']);
        expect(w.run).not.toHaveBeenCalled();
        const another = { path: 'Another.md' }, synced = { path: 'Synced' }, fresh = { path: 'Untitled.md' };
        const say = (to: ((x: unknown) => void)[], file: object): void => { for (const f of [...to]) f(file); };
        say(h.onOpen, another);
        say(h.onCreate, synced);
        say(h.onCreate, fresh);
        fresh.path = 'Renamed.md';
        say(h.onOpen, another);
        await settle();
        expect(w.run).not.toHaveBeenCalled();
        say(h.onOpen, fresh);
        say(h.onOpen, fresh);
        await settle();
        expect(w.run).toHaveBeenCalledTimes(1);
        expect(w.run).toHaveBeenCalledWith('smart-summarize');
    });
    it('offers the button again when a note is open by now', async () => {
        h.file = null;
        const w = await openFor('translate');
        h.file = {};
        window.dispatchEvent(new Event('focus'));
        await settle();
        expect(w.main()!.textContent).toBe(actionName(en, 'smart-translate'));
    });
    it('looks again when a window on top of it is gone', async () => {
        const w = await openFor('newsletter', { newsletter: true });
        expect(w.text()).toContain(en.settingsPages.needs.newsletter.desc);
        await w.press();
        expect(h.opened).toEqual(['section:sub-newsletter']);
        const top = w.modal.containerEl.parentElement!.appendChild(document.createElement('div'));
        await settle();
        w.settings.newsletterScriptUrl = 'https://example.com/s';
        top.remove();
        await settle();
        expect(w.text()).toContain(s.ready.replace('{name}', en.features.newsletter.label));
    });
    it('has one main button, on the first open step', async () => {
        const w = await openFor('newsletter');
        expect(w.modal.contentEl.querySelectorAll('button.mod-cta')).toHaveLength(1);
        expect(w.main()!.textContent).toBe(s.turnOn);
    });
    it('page pictures are agreed to in the settings, never by turning on here', async () => {
        const w = await openFor('visual-search', { 'semantic-search': true });
        await w.press();
        expect(h.opened).toEqual(['section:sub-visual-search']);
        expect(w.settings.featureFlags['visual-search']).not.toBe(true);
    });
    it('the weekly rhythm is saved together with the way back, then loads again', async () => {
        const w = await openFor('weekly-rhythm', { 'plaud-import': true });
        await w.press();
        expect(w.settings.weeklyRhythm).toBe(true);
        expect(w.settings.pendingResume).toMatchObject({ kind: 'guide', id: 'weekly-rhythm' });
        expect(isResumeIntent(w.settings.pendingResume)).toBe(true);
        expect(w.plugin.saveSettings).toHaveBeenCalledTimes(1);
        expect(h.reloaded).toBe(1);
    });
    it('a save that fails changes nothing and says so', async () => {
        const w = await openFor('weekly-rhythm', { 'plaud-import': true }, {}, async () => { throw new Error('disk full'); });
        await w.press();
        expect(w.settings.weeklyRhythm).toBe(false);
        expect(w.settings.pendingResume).toBeUndefined();
        expect(h.reloaded).toBe(0);
        expect(mockNotices.length).toBe(1);
    });
    it('a switch from the settings that still waits for the reload is no "ready"', async () => {
        const w = await openFor('sketch', { sketch: false });
        w.settings.featureFlags = { ...w.settings.featureFlags, sketch: true };
        w.plugin.featureReloadPending = true;
        window.dispatchEvent(new Event('focus'));
        await settle();
        expect(w.text()).toContain(s.reloadFirst);
        await w.press();
        expect(h.reloaded).toBe(1);
    });
    it('a step that cannot be opened says so and can be tried again', async () => {
        h.fail = true;
        const w = await openFor('newsletter', { newsletter: true });
        await w.press();
        expect(mockNotices.length).toBe(1);
        h.fail = false;
        await w.press();
        expect(h.opened).toEqual(['section:sub-newsletter']);
    });
    it('goes away with the plugin, and draws nothing after that', async () => {
        const w = await openFor('youtube');
        for (const c of [...w.children]) c.unload();
        window.dispatchEvent(new Event('focus'));
        await settle();
        expect(w.text()).toBe('');
        expect(w.children.size).toBe(0);
    });
});
