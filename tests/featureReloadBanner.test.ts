/**
 * Switching features asks for a reload once, not once per switch: no stacked notices, and one banner
 * in the Features settings whose button reloads AI Organiser (Obsidian stays open).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { App } from 'obsidian';
import AIOrganiserPlugin from '../src/main';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { FeaturesSettingsSection } from '../src/ui/settings/FeaturesSettingsSection';
import { en } from '../src/i18n/en';
import { clearMockNotices, mockNotices } from './mocks/obsidian';

interface MockEl {
    textContent: string;
    className: string;
    children: MockEl[];
    createEl(tag: string, options?: unknown): MockEl;
    createDiv(options?: unknown): MockEl;
    _dispatch(event: string): void;
}

/** An empty element of the mock DOM. */
async function mockElement(): Promise<MockEl> {
    const { Modal } = await import('./mocks/obsidian');
    return new Modal({} as never).contentEl as unknown as MockEl;
}

const all = (el: MockEl): MockEl[] => [el, ...el.children.flatMap(all)];

async function renderBanner(app: unknown, pending = true): Promise<MockEl> {
    const container = await mockElement();
    const plugin = { app, manifest: { id: 'ai-organiser' }, t: en, featureReloadPending: pending, settings: { featureFlags: {} } };
    const section = new FeaturesSettingsSection(plugin as never, container as never, {} as never);
    (section as unknown as { renderReloadBanner(): void }).renderReloadBanner();
    return container;
}

describe('feature switches and the reload prompt', () => {
    beforeEach(() => clearMockNotices());

    it('switching nine features stacks no reload notices', async () => {
        const plugin = new AIOrganiserPlugin(new App() as never, { id: 'test', version: '1.0.0' } as never);
        plugin.settings = { ...DEFAULT_SETTINGS };
        plugin.settingTab = { render: vi.fn().mockResolvedValue(undefined) } as never;
        vi.spyOn(plugin, 'saveSettings').mockResolvedValue(undefined);
        const ids = ['canvas', 'translate', 'export', 'flashcards', 'sketch', 'kindle', 'bases', 'research', 'minutes'];
        const flags: Record<string, boolean> = {};
        for (const id of ids) {
            flags[id] = true;
            await plugin.applyFeatureFlags({ ...flags });
        }
        expect(mockNotices).toEqual([]);
        expect(plugin.featureReloadPending).toBe(true);
    });

    it('shows nothing while no change is waiting', async () => {
        const container = await renderBanner({}, false);
        expect(container.children).toEqual([]);
    });

    it('the one banner reloads AI Organiser from its button', async () => {
        const calls: string[] = [];
        const app = {
            plugins: {
                disablePlugin: (id: string) => { calls.push(`disable ${id}`); return Promise.resolve(); },
                enablePlugin: (id: string) => { calls.push(`enable ${id}`); return Promise.resolve(); },
            },
        };
        const container = await renderBanner(app);
        const button = all(container).find((el) => el.textContent === en.features.reloadNow);
        expect(button).toBeDefined();
        button?._dispatch('click');
        button?._dispatch('click');
        await new Promise((r) => setTimeout(r, 0));
        expect(calls).toEqual(['disable ai-organiser', 'enable ai-organiser']);
    });

    it('can be pressed again after a reload that fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        let attempts = 0;
        const app = { plugins: { disablePlugin: () => { attempts++; return Promise.reject(new Error('no')); }, enablePlugin: () => Promise.resolve() } };
        const container = await renderBanner(app);
        const button = all(container).find((el) => el.textContent === en.features.reloadNow);
        button?._dispatch('click');
        await new Promise((r) => setTimeout(r, 0));
        button?._dispatch('click');
        await new Promise((r) => setTimeout(r, 0));
        expect(attempts).toBe(2);
        expect(mockNotices[0]).toContain(en.guidance['features-reload-failed'].nextStep);
    });

    it('says what to do when it cannot reload itself', async () => {
        const container = await renderBanner({});
        all(container).find((el) => el.textContent === en.features.reloadNow)?._dispatch('click');
        expect(mockNotices).toHaveLength(1);
        expect(mockNotices[0]).toContain(en.guidance['features-reload-unsupported'].nextStep);
    });

    describe('from the settings window', () => {
        /** The window as Obsidian behaves (measured in 1.16): with a window of its own only the inner element is in a document, and the page of a plugin that is turned off goes away. */
        function settingsWindow(during: (setting: { activeTab: unknown; modalEl: { isConnected: boolean } }) => void = () => undefined) {
            const opened: string[] = [];
            const revealed: string[][] = [];
            const page = { id: 'ai-organiser', revealSubSection: (...ids: string[]) => revealed.push(ids), display: () => undefined };
            const setting = {
                activeTab: page as unknown, containerEl: { isConnected: false }, modalEl: { isConnected: true },
                open: () => undefined, openTabById: (id: string) => { opened.push(id); setting.activeTab = page; },
            };
            const app = { setting, plugins: {
                disablePlugin: () => { setting.activeTab = null; during(setting); return Promise.resolve(); },
                enablePlugin: () => Promise.resolve(),
            } };
            return { app, setting, opened, revealed };
        }
        const press = async (app: unknown): Promise<void> => {
            all(await renderBanner(app)).find((el) => el.textContent === en.features.reloadNow)?._dispatch('click');
            await new Promise((r) => setTimeout(r, 0));
        };

        it('opens the page again after the reload, at the features', async () => {
            const w = settingsWindow();
            await press(w.app);
            expect(w.opened).toEqual(['ai-organiser']);
            expect(w.revealed).toEqual([['features', 'features']]);
        });

        it('leaves the person alone who closed the window or went to another page meanwhile', async () => {
            for (const during of [(s: { modalEl: { isConnected: boolean } }) => { s.modalEl.isConnected = false; }, (s: { activeTab: unknown }) => { s.activeTab = { id: 'other' }; }]) {
                const w = settingsWindow(during);
                await press(w.app);
                expect(w.opened).toEqual([]);
            }
        });

        it('does not open the settings when they were not open, or when the plugin did not start again', async () => {
            const w = settingsWindow();
            w.setting.activeTab = null;
            await press(w.app);
            expect(w.opened).toEqual([]);
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const failing = settingsWindow();
            failing.app.plugins.enablePlugin = () => Promise.reject(new Error('no'));
            await press(failing.app);
            expect(failing.opened).toEqual([]);
        });
    });
});
