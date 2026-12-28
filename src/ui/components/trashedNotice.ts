/**
 * The notice after a note went to the trash, the same from the waiting page and the file window: what still stands, and Undo.
 */
import { Notice } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { undoTrash, type TrashReceipt } from '../../services/filing/fileNote';
import { plural } from '../../utils/plural';
import { refreshProcessViews } from '../views/processRefresh';
import { doneNotice } from './doneNotice';

export function trashedNotice(plugin: AIOrganiserPlugin, receipt: TrashReceipt, next?: () => void): void {
    const t = plugin.t.filing;
    const text = [t.trashed, receipt.meeting ? t.trashedMeeting : '', receipt.links ? plural(t.trashedLinks, receipt.links) : ''].filter(Boolean).join(' ');
    doneNotice(text, async () => {
        const r = await undoTrash(plugin, receipt);
        new Notice(r.ok ? t.undone : formatGuidance(describeError(plugin.t, r.error)), r.ok ? 4000 : 10000);
        refreshProcessViews(plugin.app);
    }, t.undo, next, t.next, 'fileNote');
}
