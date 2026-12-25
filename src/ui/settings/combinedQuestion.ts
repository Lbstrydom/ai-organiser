/** One question of the settings page, and under "As I set it below" the settings it stands for (`services/combinedQuestions.ts`). */
import { Notice, Setting, type DropdownComponent } from 'obsidian';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import type { AIOrganiserSettings } from '../../core/settings';
import type AIOrganiserPlugin from '../../main';
import { answerOf, QUESTIONS, type QuestionId } from '../../services/combinedQuestions';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { saveSettingsOf } from './saveSetting';

const OWN = 'own';

/** The settings with an on and an off. */
export type SwitchKey = { [K in keyof AIOrganiserSettings]-?: AIOrganiserSettings[K] extends boolean ? K : never }[keyof AIOrganiserSettings];

/** The plain row of one on-off setting. It also shows a change that another row of the page made. */
export function switchRow(el: HTMLElement, plugin: AIOrganiserPlugin, tab: AIOrganiserSettingTab, key: SwitchKey, name: string, desc: string): void {
    const s = plugin.settings;
    new Setting(el).setName(name).setDesc(desc).addToggle((toggle) => {
        toggle.setValue(s[key]).onChange((value) => {
            if (s[key] === value) return;
            s[key] = value;
            void plugin.saveSettings();
            tab.changed();
        });
        tab.watch(toggle.toggleEl, () => { if (toggle.getValue() !== s[key]) toggle.setValue(s[key]); });
    });
}

/** `rows` draws the settings themselves; it is called only while they are shown. */
export function drawQuestion(el: HTMLElement, plugin: AIOrganiserPlugin, tab: AIOrganiserSettingTab, id: QuestionId, rows: (box: HTMLElement) => void): void {
    const t = plugin.t.questions;
    const answers: Readonly<Record<string, { name: string; does: string }>> = t[id].answers;
    let list: DropdownComponent | null = null;
    /** The choice that is being saved or waits for its turn. */
    let wanted: string | null = null;
    let newest = 0;
    const box = el.createDiv({ cls: 'ai-organiser-question-rows' });
    // The list stays the same element, so that the focus stays on it; what stands under it is drawn again.
    const shown = (): string => (tab.openQuestions.has(id) ? null : answerOf(id, plugin.settings)) ?? OWN;
    new Setting(el).setName(t[id].name).setDesc(t[id].description).addDropdown((dropdown) => {
        list = dropdown;
        for (const answer of QUESTIONS[id](plugin.settings)) dropdown.addOption(answer.id, answers[answer.id].name);
        dropdown.addOption(OWN, t.own.name).setValue(shown()).onChange(async (value) => {
            if (value === OWN) { tab.openQuestions.add(id); show(); return; }
            const answer = QUESTIONS[id](plugin.settings).find((x) => x.id === value);
            if (!answer || (!wanted && value === shown())) return;
            tab.openQuestions.delete(id);
            if (value === wanted) return;
            wanted = value;
            const mine = ++newest;
            // The same settings must not be changed one by one meanwhile: a failure would put them back
            box.inert = true;
            const saved = await saveSettingsOf(plugin, `question:${id}`, answer.sets);
            // A newer choice draws the page when it is done
            if (mine !== newest) return;
            wanted = null;
            box.inert = false;
            // Rows that were opened meanwhile show what is stored now
            box.empty();
            if (saved === 'failed') new Notice(formatGuidance(describeError(plugin.t, 'setting-not-saved')), 8000);
            tab.changed();
        });
    });
    const says = el.createEl('p', { cls: 'setting-item-description ai-organiser-question-says', attr: { 'aria-live': 'polite' } });
    el.append(box);
    // A change of one of these rows must not take the rows away, also when they now happen to match an answer
    box.addEventListener('change', () => tab.openQuestions.add(id), true);
    box.addEventListener('click', () => tab.openQuestions.add(id), true);
    const show = (): void => {
        const now = shown();
        if (list && list.getValue() !== now) list.setValue(now);
        const text = now === OWN ? t.own.does : answers[now].does;
        if (says.textContent !== text) says.setText(text);
        if (now !== OWN) box.empty();
        else if (!box.hasChildNodes()) rows(box);
    };
    tab.watch(box, show);
    show();
}
