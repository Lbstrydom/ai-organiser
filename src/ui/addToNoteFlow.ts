/** "Add to a note…" as both windows offer it: the choice of the note, and what is said afterwards. */
import { Notice, type TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { mayTake, undoAdd, type Added } from '../services/filing/addToNote';
import { doneNotice } from './components/doneNotice';
import { KeepTargetPicker } from './modals/KeepTargetPicker';
import { refreshProcessViews } from './views/processRefresh';

/** Nothing is chosen beforehand; closing the list changes nothing. */
export function chooseNote(plugin: AIOrganiserPlugin, capture: TFile, onPick: (target: TFile) => void): void {
    new KeepTargetPicker(plugin.app, plugin, onPick, mayTake(plugin, capture)).open();
}

export function addedText(plugin: AIOrganiserPlugin, added: Added): string {
    const t = plugin.t.filing;
    const said = added.kind === 'link' ? (added.had ? t.addedLinkAlready : t.addedLink) : !added.marked ? t.addedStillWaits : added.had ? t.addedAlready : t.addedTo;
    return said.replace('{note}', () => added.target.basename);
}

/** Say it, with Undo when there is something to take back. */
export function addedNotice(plugin: AIOrganiserPlugin, added: Added, next?: () => void): void {
    const t = plugin.t.filing;
    const undo = async (): Promise<void> => {
        const r = await undoAdd(plugin, added);
        new Notice(r.ok ? t.addUndone : formatGuidance(describeError(plugin.t, r.error)), r.ok ? 6000 : 12000);
        refreshProcessViews(plugin.app);
    };
    doneNotice(addedText(plugin, added), added.had && !added.marked ? null : undo, t.undo, next, t.next);
}
