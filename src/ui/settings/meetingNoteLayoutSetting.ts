/** How a meeting note is laid out: one choice, stored as the two switches it has always been. */
import { Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { execLayoutNeeds, type ExecLayoutNeed } from '../../services/meetingPipeline/meetingFunctions';

export function renderMeetingNoteLayout(el: HTMLElement, plugin: AIOrganiserPlugin, tab: AIOrganiserSettingTab): void {
    const s = plugin.settings;
    const mp = plugin.t.meetingPipeline;
    const needName: Record<ExecLayoutNeed, string> = { 'read-whole': mp.readWholeName, functions: mp.functionsName, 'standard-style': mp.execLayoutNeedsStyle };
    // Chosen without what it needs, a layout does nothing: say so, and which setting is missing
    const showNeeds = (): void => {
        const needs = s.meetingExecLayout || s.meetingLevelsLayout ? execLayoutNeeds(s) : [];
        note.setText(needs.length === 0 ? '' : mp.execLayoutInactive.replace('{needs}', needs.map((n) => needName[n]).join(', ')));
    };
    new Setting(el)
        .setName(mp.layoutChoiceName)
        .setDesc(mp.layoutChoiceDesc)
        .addDropdown((dd) => dd
            .addOption('classic', mp.layoutClassic)
            .addOption('brief', mp.layoutBrief)
            .addOption('levels', mp.layoutShort)
            // The short page wins when both switches are on, as it does when a note is made
            .setValue(s.meetingLevelsLayout ? 'levels' : s.meetingExecLayout ? 'brief' : 'classic')
            .onChange(async (value) => {
                s.meetingExecLayout = value === 'brief';
                s.meetingLevelsLayout = value === 'levels';
                tab.changed();
                await plugin.saveSettings();
            }));
    const note = el.createEl('p', { cls: 'setting-item-description' });
    showNeeds();
    // Other settings of the page change what a layout needs
    tab.watch(note, showNeeds);
}
