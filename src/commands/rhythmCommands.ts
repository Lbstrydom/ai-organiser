import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { actionName } from '../core/actionRegistry';
import { weeklyRhythmOn } from '../services/rhythm/rhythmGate';
import { BringBackModal } from '../ui/modals/BringBackModal';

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
        icon: 'clock',
        checkCallback: (checking) => {
            const file = plugin.app.workspace.getActiveFile();
            if (!(file instanceof TFile) || file.extension !== 'md' || !weeklyRhythmOn(plugin.settings)) return false;
            if (!checking) openBringBackOn(plugin, file.path);
            return true;
        },
    });
}
