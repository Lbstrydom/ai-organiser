/**
 * Kind of meeting in "Update this meeting note", for a note in levels: a working meeting or an information meeting, and one button that
 * makes the note again in the other layout through the same remake as "Remake the summary".
 */
import { Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';

export type MeetingKindChoice = 'levels' | 'info';
export interface KindOffer { current: MeetingKindChoice; change(kind: MeetingKindChoice): void }

/** `change` is run only for another kind than the note's, and only while `ready` (no reading or save of the window's own is going on) */
export function renderKindSection(parent: HTMLElement, plugin: AIOrganiserPlugin, offer: KindOffer, ready: () => boolean, close: () => void): void {
    const t = plugin.t.noteChanges;
    const root = parent.createDiv({ cls: 'ai-organiser-meeting-kind' });
    let chosen = offer.current;
    let hint: HTMLElement | null = null;
    let kept: HTMLElement | null = null;
    let go: HTMLButtonElement | null = null;
    const show = (): void => {
        const same = chosen === offer.current;
        if (go) go.disabled = same;
        hint?.toggleClass('ai-organiser-hidden', same);
        kept?.toggleClass('ai-organiser-hidden', same || chosen !== 'info');
    };
    new Setting(root)
        .setName(t.kindName)
        .addDropdown((dd) => dd
            .addOption('levels', t.kindWorking)
            .addOption('info', t.kindInfo)
            .setValue(offer.current)
            .onChange((value) => { chosen = value === 'info' ? 'info' : 'levels'; show(); }))
        .addButton((button) => {
            button.setButtonText(t.kindSwitch).onClick(() => {
                if (chosen === offer.current || !ready()) return;
                close();
                offer.change(chosen);
            });
            go = button.buttonEl;
        });
    hint = root.createEl('p', { cls: 'setting-item-description', text: t.kindHint });
    kept = root.createEl('p', { cls: 'setting-item-description', text: t.kindKept });
    show();
}
