/**
 * Turning "Help me file notes" on or off takes effect at once, without a restart: the command is added or taken away, the waiting page and its
 * count read again, and open notes redraw (the File button). Off from the start adds nothing, and turning it off leaves nothing behind.
 */
import type AIOrganiserPlugin from '../../main';
import { registerFilingCommands } from '../../commands/filingCommands';
import { refreshActionButtons } from '../../ui/meetingActionsButton';
import { noteFilingOn } from './filingGate';

export const FILE_NOTE_COMMAND_ID = 'file-note';
const added = new WeakSet<object>();

export function applyNoteFilingSetting(plugin: AIOrganiserPlugin, on: (settings: AIOrganiserPlugin['settings']) => boolean = noteFilingOn): void {
    const want = on(plugin.settings);
    if (want && !added.has(plugin)) { registerFilingCommands(plugin); added.add(plugin); }
    if (!want && added.has(plugin)) { plugin.removeCommand(FILE_NOTE_COMMAND_ID); added.delete(plugin); }
    plugin.waitingStore?.request({ immediate: true });
    plugin.app.workspace.updateOptions();
    refreshActionButtons(plugin.app);
}

/** Called once at load, after the commands are registered: remembers that the command already exists when filing was on. */
export function noteFilingCommandRegistered(plugin: AIOrganiserPlugin): void { added.add(plugin); }
