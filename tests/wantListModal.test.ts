// @vitest-environment happy-dom
/** "What do you want to do?", used through its ticks and buttons. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIOrganiserSettings } from '../src/core/settings';
import { en } from '../src/i18n/en';
import { defaultFeatureFlags } from '../src/services/featureService';
import { startOfNewInstall, type WantId } from '../src/services/wants';
import { WantListModal } from '../src/ui/modals/WantListModal';
import { makeFullSettings } from './helpers/fullSettingsFixtures';
import { askOf } from '../src/services/aiCheck';
import { keyOf, person, started } from './helpers/aiPerson';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { asPlugin } from './helpers/pluginFixtures';
import { Platform } from './mocks/obsidian';

vi.mock('obsidian', async (orig) => (await import('./helpers/domObsidian')).domObsidian(await orig() as object));
vi.mock('../src/services/vector/hashUtils', async (orig) => (await import('./helpers/plainHash')).plainHash(await orig<object>()));
const reloadSelf = vi.hoisted(() => vi.fn(() => ({ ok: true })));
vi.mock('../src/services/pluginLifecycle', () => ({ reloadSelf }));

const w = en.settingsPages.wants;
const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };

async function open(over: Partial<AIOrganiserSettings> = {}, also?: ReadonlySet<WantId>) {
    document.body.replaceChildren();
    const settings = makeFullSettings({ cloudServiceType: 'claude', cloudApiKey: 'k' });
    startOfNewInstall(settings, defaultFeatureFlags());
    Object.assign(settings, over);
    const app = { vault: {}, workspace: {} };
    const plugin = asPlugin({
        app, settings, t: en, manifest: { id: 'ai-organiser' }, secretStorageService: person({ settings }).secretStorageService,
        saveSettings: vi.fn(async () => {}), applyFeatureFlags: vi.fn(async (flags: AIOrganiserSettings['featureFlags']) => { settings.featureFlags = flags; }),
    });
    const modal = new WantListModal(app as never, plugin, also);
    modal.open();
    await flush();
    const label = (id: WantId): HTMLElement => Array.from(modal.contentEl.querySelectorAll<HTMLElement>('label')).find((l) => l.querySelector('span > span')?.textContent === w.names[id])!;
    const tick = (id: WantId): HTMLInputElement => label(id).querySelector('input')!;
    const main = (): HTMLButtonElement => modal.contentEl.querySelector('button.mod-cta')!;
    const press = async (): Promise<void> => { main().click(); await flush(); };
    return { modal, plugin, settings, label, tick, main, press };
}

beforeEach(() => { installObsidianDomShims(); Platform.isMobile = false; vi.clearAllMocks(); });

describe('the ticks', () => {
    it('something that is set up and did not work says so, with what to do', async () => {
        const plugin = await started({ settings: { cloudServiceType: 'claude' }, secrets: keyOf('claude') });
        const ask = await askOf(plugin, 'pdf');
        if (!ask) throw new Error('nobody reads PDFs');
        await plugin.aiHeard.note(ask.use, 'no-credit', true);
        const modal = new WantListModal(plugin.app, plugin);
        modal.open();
        await vi.waitFor(() => expect(modal.contentEl.textContent).toContain(en.yourAi.failedToday));
        expect(modal.contentEl.textContent).toContain(en.guidance['ai-no-credit'].nextStep);
        modal.close();
    });
    it('a new user sees none set, and beside each what it needs with the key that is there', async () => {
        const ui = await open();
        expect(ui.modal.contentEl.querySelectorAll('input:checked')).toHaveLength(0);
        expect(ui.label('youtube').textContent).toContain('Gemini');
        expect(ui.label('pdf').querySelector('.ai-organiser-want-need')).toBeNull();
        expect(ui.label('newsletters').textContent).toContain(en.settingsPages.needs.newsletter.short);
    });

    it('closing it stores nothing', async () => {
        const ui = await open();
        const before = JSON.stringify(ui.settings);
        ui.tick('kindle').click();
        ui.modal.close();
        expect(JSON.stringify(ui.settings)).toBe(before);
        expect(ui.plugin.saveSettings).not.toHaveBeenCalled();
    });

    it('a tick that turns something on says so on the button, and stores it with a reload', async () => {
        const ui = await open();
        expect(ui.main().textContent).toBe(w.done);
        ui.tick('kindle').click();
        expect(ui.main().textContent).toBe(w.reload);
        await ui.press();
        expect(ui.settings.featureFlags.kindle).toBe(true);
        expect(reloadSelf).toHaveBeenCalledOnce();
        expect(ui.modal.modalEl.isConnected).toBe(false);
    });

    it('a tick that is only a job of the AI needs no reload', async () => {
        const ui = await open();
        ui.tick('pdf').click();
        expect(ui.main().textContent).toBe(w.done);
        await ui.press();
        expect(ui.settings.aiJobsLeftOut).toEqual(['youtube', 'recordings']);
        expect(reloadSelf).not.toHaveBeenCalled();
    });

    it('ticks of "Help me choose" are set but not done', async () => {
        const ui = await open({}, new Set(['kindle']));
        expect(ui.tick('kindle').checked).toBe(true);
        expect(ui.settings.featureFlags.kindle).toBe(false);
    });

    it('what else would go off is said first, and done only at the second press', async () => {
        const flags = { ...defaultFeatureFlags(), 'inbox-sweep': true, 'google-tasks-export': true, projects: true };
        const ui = await open({ featureFlags: flags as never });
        ui.tick('tasks').click();
        await ui.press();
        expect(ui.modal.contentEl.querySelector('.mod-warning')!.textContent).toContain(en.features['google-tasks-export'].label);
        expect(ui.settings.featureFlags['inbox-sweep']).toBe(true);
        await ui.press();
        expect(ui.settings.featureFlags['inbox-sweep']).toBe(false);
    });

    it('a write that fails is told, and the window stays', async () => {
        const ui = await open();
        vi.mocked(ui.plugin.applyFeatureFlags).mockResolvedValue(undefined);
        ui.tick('kindle').click();
        await ui.press();
        expect(ui.modal.contentEl.querySelector('.mod-warning')!.textContent).toBeTruthy();
        expect(ui.modal.modalEl.isConnected).toBe(true);
        expect(ui.main().disabled).toBe(false);
    });

    it('on a phone, what only a computer can do cannot be ticked', async () => {
        Platform.isMobile = true;
        const ui = await open();
        expect(ui.tick('onedrive').disabled).toBe(true);
        expect(ui.label('onedrive').textContent).toContain(en.settingsPages.computerOnly);
        expect(ui.tick('kindle').disabled).toBe(false);
    });
});
