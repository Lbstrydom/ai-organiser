/** "Add to a note…" as both windows offer it: the choice of the note, and what is said afterwards. */
import { Notice, type TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { canUndo, mayTake, undoAdd, type Added } from '../services/filing/addToNote';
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

/** Undo, and what came of it. A save that failed can work in a moment, so that is offered again; a changed note is not. */
export async function takeBack(plugin: AIOrganiserPlugin, added: Added, done: string): Promise<void> {
    const t = plugin.t.filing;
    const r = await undoAdd(plugin, added);
    if (r.ok) new Notice(done, 6000);
    else if (r.error === 'add-failed') doneNotice(formatGuidance(describeError(plugin.t, r.error)), () => takeBack(plugin, added, done), t.undo, undefined, t.next);
    else new Notice(formatGuidance(describeError(plugin.t, r.error)), 12000);
    refreshProcessViews(plugin.app);
}

/** Say it, with Undo when there is something to take back. */
export function addedNotice(plugin: AIOrganiserPlugin, added: Added, next?: () => void): void {
    const t = plugin.t.filing;
    doneNotice(addedText(plugin, added), canUndo(added) ? () => takeBack(plugin, added, t.addUndone) : null, t.undo, next, t.next);
}
