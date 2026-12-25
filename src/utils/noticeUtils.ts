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
import type AIOrganiserPlugin from '../main';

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

interface SettingTabWithReveal { revealSubSection?: (parentId: string, subId: string) => void; display?: () => unknown; render?: () => Promise<void>; containerEl?: HTMLElement }

/** Sections above fill in just after the page is drawn, and some only once they come near the screen: a smooth scroll that began before goes to
 *  where the section was. So the section is put in its place after the page is drawn, and again while the rest still moves it. */
const SECTION_SETTLE_MS = [150, 250, 400];

/**
 * Open AI Organiser's settings at one sub-section: the parent and the sub-section are opened
 * and scrolled into view. Uses the same deep link the notices use.
 */
export function openSettingsSection(plugin: Pick<AIOrganiserPlugin, 'app' | 'manifest'>, parentId: string, subId: string): void {
    const api = (plugin.app as unknown as AppWithSetting & { setting?: { activeTab?: SettingTabWithReveal } }).setting;
    if (!api || typeof api.open !== 'function' || typeof api.openTabById !== 'function') return;
    api.open();
    api.openTabById(plugin.manifest.id);
    const tab = api.activeTab;
    tab?.revealSubSection?.(parentId, subId);
    if (!tab?.render) { void tab?.display?.(); return; }
    void tab.render().then(() => {
        for (const ms of SECTION_SETTLE_MS) window.setTimeout(() => tab.containerEl?.querySelector(`[data-section-id="${subId}"]`)?.scrollIntoView({ block: 'start' }), ms);
    });
}

/**
 * Obsidian takes away the page of a plugin that is turned off, so a reload from our settings would leave an empty page. Returns what opens the
 * page again at the section of `from`, unless the person has closed the settings meanwhile or went to another page. Undefined outside the settings.
 */
export function settingsPageReopener(plugin: Pick<AIOrganiserPlugin, 'app' | 'manifest'>, from: HTMLElement): (() => void) | undefined {
    const setting = (plugin.app as unknown as { setting?: { activeTab?: { id?: string } | null; modalEl?: HTMLElement } }).setting;
    const id = plugin.manifest.id;
    if (setting?.activeTab?.id !== id) return undefined;
    const section = from.closest('details[data-section-id]');
    const sub = section?.getAttribute('data-section-id') ?? 'features';
    const parent = section?.parentElement?.closest('details[data-section-id]')?.getAttribute('data-section-id') ?? sub;
    return () => {
        const now = setting.activeTab?.id;
        // Not `containerEl`: when the settings have a window of their own it is never in a document.
        if (!setting.modalEl?.isConnected || (now && now !== id)) return;
        openSettingsSection(plugin, parent, sub);
    };
}
