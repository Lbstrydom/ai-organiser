/**
 * The Repair button of a meeting note whose layout is unclear: it puts back `aio-layout: brief` on a note that plainly is a brief note
 * ({@link repairLayout}) and changes nothing else. One reviewed-seam edit, after the protected-folder check.
 */
import type AIOrganiserPlugin from '../../main';
import { TFile } from 'obsidian';
import { assertWritableActive } from '../../core/protectedPaths';
import { err, ok, type Result } from '../../core/result';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { repairLayout } from './meetingActions';

/** Whether the note at `notePath` can be repaired, as it reads now */
export async function canRepairLayout(plugin: AIOrganiserPlugin, notePath: string): Promise<boolean> {
    const file = plugin.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) return false;
    try { return repairLayout(await plugin.app.vault.read(file)) !== null; } catch { return false; }
}

/** Put the layout property back; the note is unchanged when it is no longer plainly a brief note (`meeting-note-layout-unclear`). */
export async function repairLayoutKey(plugin: AIOrganiserPlugin, notePath: string): Promise<Result<void>> {
    const writable = assertWritableActive('modify', notePath);
    if (!writable.ok) return err(writable.error);
    const file = plugin.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) return err('plaud-process-note-changed');
    const text = await plugin.app.vault.read(file);
    const edited = await applyNoteEdit(plugin, {
        kind: 'composite', filePath: notePath, baseline: text,
        recompute: (current) => {
            const repaired = repairLayout(current);
            return repaired === null ? err('meeting-note-layout-unclear') : ok({ content: repaired });
        },
        // The person pressed Repair for exactly this: one property line in the frontmatter. The guards still apply.
    }, { review: false });
    return edited.ok ? ok(undefined) : err(edited.error);
}
