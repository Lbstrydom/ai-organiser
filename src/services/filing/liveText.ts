/**
 * The text of a note as the person sees it. An open editor saves to the file about two seconds after a keystroke, so the file can be behind;
 * every decision about a note's text (is there a date on it, are its actions pending, has it changed since it was shown) is made on this, not on
 * `vault.read`. Same rule as the write port: an editor in Reading view is not the live text, the file is.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { findEditorForFile } from '../noteEdit/noteWritePort';

export async function readLive(plugin: AIOrganiserPlugin, file: TFile): Promise<string> {
    // No fallback to the file when the editor cannot be asked: its text may be ahead, so a failure here is a failure of the caller's step.
    const editor = typeof plugin.app.workspace?.getLeavesOfType === 'function' ? findEditorForFile(plugin.app, file) : null;
    return editor ? editor.getValue() : plugin.app.vault.read(file);
}
