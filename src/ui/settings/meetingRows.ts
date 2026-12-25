/** Rows about the people in a meeting. They stand with the meeting notes; where those are off, with the imported recordings. */
import { Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';

export function meetingPeopleRows(el: HTMLElement, plugin: AIOrganiserPlugin): void {
    const s = plugin.settings;
    const mp = plugin.t.meetingPipeline;
    const names = (value: string): string[] => value.split(',').map((n) => n.trim()).filter((n) => n !== '');
    new Setting(el).setName(mp.myNamesName).setDesc(mp.myNamesDesc).addText((text) => text.setValue(s.meetingMyNames.join(', ')).onChange(async (value) => {
        s.meetingMyNames = names(value);
        await plugin.saveSettings();
    }));
    new Setting(el).setName(mp.knownPeopleName).setDesc(mp.knownPeopleDesc).addTextArea((text) => text.setValue(s.meetingKnownPeople.join(', ')).onChange(async (value) => {
        s.meetingKnownPeople = names(value);
        await plugin.saveSettings();
    }));
}
