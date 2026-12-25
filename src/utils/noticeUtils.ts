/**
 * Notice helpers — shared interactive Notice patterns.
 *
 * Plan: docs/plans/ux-frontend-fixes.md (FIX-06)
 *
 * Why a helper: at least three feature-gated toasts ("semantic search not
 * enabled", "newsletter not enabled", etc.) share the "click to open settings"
 * shape. Centralising here keeps the typed cast for `app.setting` in one place
 * (no `@ts-ignore` per Obsidian Bot rule) and gives us a single seam for
 * future a11y/scroll-to-section improvements.
 */

import { Notice, Platform } from 'obsidian';
import type { SettingsPageId } from '../core/settingsPlaces';
import type AIOrganiserPlugin from '../main';
import type { AiJobId } from '../services/aiJobs';

interface SettingApi { open(): void; openTabById(id: string): void }
interface AppWithSetting { setting?: SettingApi }

const DESKTOP_TIMEOUT_MS = 8000;
const MOBILE_TIMEOUT_MS = 12000;

/**
 * Show a Notice with a "Open settings" CTA that jumps the user to the plugin
 * settings tab when clicked. Falls back to a plain text Notice if the helper
 * cannot host an interactive button (defensive — Obsidian's Notice has
 * accepted DocumentFragment for years, but the fallback covers older builds
 * and any future API tightening).
 *
 * @param plugin   AI Organiser plugin instance — used for app, manifest, t
 * @param message  Localized message text (sentence case)
 * @param timeoutMs  Optional override; defaults to 8000 desktop / 12000 mobile
 * @returns The created Notice, in case the caller wants to hide it early
 */
export function noticeWithSettingsLink(
    plugin: AIOrganiserPlugin,
    message: string,
    timeoutMs?: number,
): Notice {
    const timeout = timeoutMs ?? (Platform.isMobile ? MOBILE_TIMEOUT_MS : DESKTOP_TIMEOUT_MS);
    const buttonLabel = plugin.t.common?.openSettings ?? 'Open settings';

    try {
        const fragment = document.createDocumentFragment();
        const wrapper = document.createElement('div');
        wrapper.className = 'ai-organiser-notice-with-action';
        fragment.appendChild(wrapper);

        const messageEl = document.createElement('p');
        messageEl.className = 'ai-organiser-notice-message';
        messageEl.textContent = message;
        wrapper.appendChild(messageEl);

        const button = document.createElement('button');
        button.className = 'ai-organiser-notice-settings-link mod-cta';
        button.textContent = buttonLabel;
        button.setAttribute('aria-label', buttonLabel);
        wrapper.appendChild(button);

        const notice = new Notice(fragment, timeout);
        button.addEventListener('click', () => {
            const api = (plugin.app as unknown as AppWithSetting).setting;
            if (api && typeof api.open === 'function' && typeof api.openTabById === 'function') {
                api.open();
                api.openTabById(plugin.manifest.id);
            }
            notice.hide();
        });
        return notice;
    } catch {
        // Defensive fallback — plain Notice still surfaces the message.
        return new Notice(message, timeout);
    }
}

/**
 * A Notice with one action button (for example "Continue: Sweep inbox"). Clicking runs the
 * action and hides the notice. Falls back to a plain Notice if a fragment cannot be built.
 */
export function noticeWithAction(message: string, buttonLabel: string, onClick: () => void, timeoutMs = 15000): Notice {
    try {
        const fragment = activeDocument.createDocumentFragment();
        const wrapper = activeDocument.createElement('div');
        wrapper.className = 'ai-organiser-notice-with-action';
        fragment.appendChild(wrapper);
        const messageEl = activeDocument.createElement('p');
        messageEl.className = 'ai-organiser-notice-message';
        messageEl.textContent = message;
        wrapper.appendChild(messageEl);
        const button = activeDocument.createElement('button');
        button.className = 'ai-organiser-notice-settings-link mod-cta';
        button.textContent = buttonLabel;
        wrapper.appendChild(button);
        const notice = new Notice(fragment, timeoutMs);
        button.addEventListener('click', () => { notice.hide(); onClick(); });
        return notice;
    } catch {
        return new Notice(message, timeoutMs);
    }
}

interface OurSettingTab { containerEl?: HTMLElement; yourAi?: { openJob: string | null; focus: string | null }; id?: string; page?: SettingsPageId | null; showPage?: (page: SettingsPageId | null) => void; revealSection?: (sectionId: string) => void; display?: () => unknown }

/** Open AI Organiser's settings and let `go` choose what they show. */
function openSettings(plugin: Pick<AIOrganiserPlugin, 'app' | 'manifest'>, go: (tab: OurSettingTab) => void): void {
    const api = (plugin.app as unknown as AppWithSetting & { setting?: { activeTab?: OurSettingTab } }).setting;
    if (!api || typeof api.open !== 'function' || typeof api.openTabById !== 'function') return;
    api.open();
    api.openTabById(plugin.manifest.id);
    const tab = api.activeTab;
    if (!tab) return;
    go(tab);
    void tab.display?.();
}

/** Open AI Organiser's settings at one section: its page, with the section in view. */
export function openSettingsSection(plugin: Pick<AIOrganiserPlugin, 'app' | 'manifest'>, sectionId: string): void {
    openSettings(plugin, (tab) => tab.revealSection?.(sectionId));
}

/** Open AI Organiser's settings at one page; null is the first one. */
export function openSettingsPage(plugin: Pick<AIOrganiserPlugin, 'app' | 'manifest'>, page: SettingsPageId | null): void {
    openSettings(plugin, (tab) => tab.showPage?.(page));
}

/** The page draws its lines when it has read the keys, and Obsidian then puts the focus on the whole page: the line is looked for until both are done. */
function bringUp(tab: OurSettingTab, job: AiJobId, tries: number, seen = 0): void {
    window.setTimeout(() => {
        const line = tab.containerEl?.querySelector(`#ai-organiser-your-ai-${job}`)?.closest('.ai-organiser-your-ai-job');
        if (line) {
            line.querySelector<HTMLElement>('button')?.focus();
            line.scrollIntoView({ block: 'start' });
        }
        if (tries > 0 && seen < 3) bringUp(tab, job, tries - 1, line ? seen + 1 : 0);
    }, 100);
}

/** Open the page "Your AI" at one job, with the ways to get it. */
export function openSettingsAiJob(plugin: Pick<AIOrganiserPlugin, 'app' | 'manifest'>, job: AiJobId): void {
    openSettings(plugin, (tab) => {
        tab.showPage?.('your-ai');
        if (tab.yourAi) { tab.yourAi.openJob = job; tab.yourAi.focus = job; }
        bringUp(tab, job, 20);
    });
}

/**
 * Obsidian takes away the page of a plugin that is turned off, so a reload from our settings would leave an empty page. Returns what opens the
 * same page again, unless the person has closed the settings meanwhile or went to another plugin's. Undefined outside the settings.
 */
export function settingsPageReopener(plugin: Pick<AIOrganiserPlugin, 'app' | 'manifest'>): (() => void) | undefined {
    const setting = (plugin.app as unknown as { setting?: { activeTab?: OurSettingTab | null; modalEl?: HTMLElement } }).setting;
    const id = plugin.manifest.id;
    if (setting?.activeTab?.id !== id) return undefined;
    const page = setting.activeTab.page ?? null;
    return () => {
        const now = setting.activeTab?.id;
        // Not `containerEl`: when the settings have a window of their own it is never in a document.
        if (!setting.modalEl?.isConnected || (now && now !== id)) return;
        openSettingsPage(plugin, page);
    };
}
