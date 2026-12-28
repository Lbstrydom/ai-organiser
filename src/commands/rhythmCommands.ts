import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { actionIcon, actionName } from '../core/actionRegistry';
import { isPeopleFile } from '../core/peopleFiles';
import { addMenuProvider } from '../ui/pluginMenu';
import { weeklyRhythmOn } from '../services/rhythm/rhythmGate';
import { BringBackModal } from '../ui/modals/BringBackModal';
import { LinkEarlierMeetingsModal } from '../ui/modals/LinkEarlierMeetingsModal';
import { raiseAvailable } from '../services/rhythm/raiseChoices';
import { openWaitingPage } from './processCommands';
import { openSameMeeting } from '../ui/modals/SameMeetingModal';
import { seriesNoteAt } from '../services/rhythm/meetingSeries';

/** Open "Bring back on…" for one note (the command and anything that wants the same window come here). */
export function openBringBackOn(plugin: AIOrganiserPlugin, path: string): void {
    if (!weeklyRhythmOn(plugin.settings)) return;
    new BringBackModal(plugin.app, plugin, path).open();
}

/**
 * Registered only while the weekly rhythm is on at load (a load-time snapshot, like filing): off adds nothing to the palette. The gate is asked
 * again when the command runs, so a switch turned off since load makes it unavailable. Its place in the menu is the menu work's (the tasks group is full).
 */
export function registerRhythmCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'bring-back-on',
        name: actionName(plugin.t, 'bring-back-on'),
        icon: actionIcon('bring-back-on'),
        checkCallback: (checking) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!(file instanceof TFile) || file.extension !== 'md' || !weeklyRhythmOn(plugin.settings)) return false;
            if (!checking) openBringBackOn(plugin, file.path);
            return true;
        },
    });
    // On any note but the plugin's own people files. Which notes show it above the groups is the menu's to say.
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' || target.kind === 'editor' ? target.file : null;
        if (file?.extension !== 'md' || isPeopleFile(file.path) || !weeklyRhythmOn(plugin.settings)) return [];
        return [{ id: 'bring-back-on', title: actionName(plugin.t, 'bring-back-on'), icon: actionIcon('bring-back-on'), run: () => openBringBackOn(plugin, file.path) }];
    });
    // Search-only (the tasks menu group is full). The review is a mode of the waiting page: the command opens the page and starts it.
    plugin.addCommand({
        id: 'weekly-review',
        name: actionName(plugin.t, 'weekly-review'),
        icon: actionIcon('weekly-review'),
        checkCallback: (checking) => {
            if (!weeklyRhythmOn(plugin.settings)) return false;
            if (!checking) openWaitingPage(plugin, 'review');
            return true;
        },
    });
    // Search-only (the tasks menu group is full). The note asks by itself when it finds a likely meeting; this is the way in when it does not.
    plugin.addCommand({
        id: 'same-meeting-as',
        name: actionName(plugin.t, 'same-meeting-as'),
        icon: actionIcon('same-meeting-as'),
        checkCallback: (checking) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!(file instanceof TFile) || !weeklyRhythmOn(plugin.settings) || seriesNoteAt(plugin, file.path) === null) return false;
            if (!checking) openSameMeeting(plugin, file.path);
            return true;
        },
    });
    // Search-only (the tasks menu group is full). Needs the people folder as well, so without one the command is not offered.
    plugin.addCommand({
        id: 'link-earlier-meetings',
        name: actionName(plugin.t, 'link-earlier-meetings'),
        icon: actionIcon('link-earlier-meetings'),
        checkCallback: (checking) => {
            if (!raiseAvailable(plugin.settings)) return false;
            if (!checking) new LinkEarlierMeetingsModal(plugin.app, plugin).open();
            return true;
        },
    });
}
