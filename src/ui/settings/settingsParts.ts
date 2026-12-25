/** The pieces that the pages of the settings are made of: a line that leads somewhere, and one drawn section. */
import { setIcon } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { logger } from '../../utils/logger';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { foldRareRows } from './moreOptions';
import { SETTINGS_SECTIONS } from './settingsSections';

export interface Door { icon?: string; name: string; desc: string; /** Said before the description, because something is to be done. */ open?: string; id?: string; go: () => void }

export function drawDoor(parent: HTMLElement, { icon, name, desc, open, id, go }: Door): HTMLElement {
    const el = parent.createEl('button', { cls: 'ai-organiser-settings-door', attr: { type: 'button', ...(id ? { 'data-door': id } : {}) } });
    if (icon) setIcon(el.createSpan({ cls: 'ai-organiser-settings-door-icon' }), icon);
    const texts = el.createSpan({ cls: 'ai-organiser-settings-door-text' });
    texts.createSpan({ text: name, cls: 'ai-organiser-settings-door-name' });
    const small = texts.createSpan({ cls: 'ai-organiser-settings-door-desc' });
    if (open) small.createSpan({ text: desc ? `${open} · ` : open, cls: 'ai-organiser-settings-door-open' });
    small.appendText(desc);
    setIcon(el.createSpan({ cls: 'ai-organiser-settings-door-icon' }), 'chevron-right');
    el.addEventListener('click', go);
    return el;
}

/** Remember that a fold is open, so that a redraw of the page does not close it. */
export function keepOpen(fold: HTMLDetailsElement, id: string, tab: AIOrganiserSettingTab): void {
    fold.open = tab.openFolds.has(id);
    fold.addEventListener('toggle', () => { if (fold.open) tab.openFolds.add(id); else tab.openFolds.delete(id); });
}

/** Draw one section. Its own first heading goes: the page says what it is, with `titled` as a heading of the page's own. */
export async function drawSection(plugin: AIOrganiserPlugin, tab: AIOrganiserSettingTab, parent: HTMLElement, id: string, titled: boolean): Promise<HTMLElement> {
    const { t } = plugin;
    const { title, Section } = SETTINGS_SECTIONS[id];
    const el = parent.createDiv({ cls: 'ai-organiser-settings-part', attr: { 'data-section-id': id } });
    try {
        await new Section(plugin, el, tab).display();
    } catch (error) {
        // One section that fails must not take the others with it.
        logger.error('Settings', `The section ${id} could not be drawn`, error);
        el.createEl('p', { text: t.settingsPages.notDrawn.replace('{section}', title(t)), cls: 'mod-warning' });
    }
    if (el.firstElementChild?.hasClass('ai-organiser-settings-header')) el.firstElementChild.remove();
    const fold = foldRareRows(el, t, id);
    if (fold) keepOpen(fold, `more:${id}`, tab);
    if (titled) {
        const heading = el.createEl('h3', { text: title(t), cls: 'ai-organiser-settings-part-title' });
        el.prepend(heading);
    }
    return el;
}
