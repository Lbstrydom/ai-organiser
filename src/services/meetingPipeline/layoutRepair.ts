/**
 * The Repair button of a meeting note whose layout is unclear: it puts back `aio-layout: brief` on a note that plainly is a brief note
 * ({@link repairLayout}) and changes nothing else. One reviewed-seam edit, after the protected-folder check. Never rejects: every failure,
 * a failed read included, is a `Result.err` with a stable code.
 */
import type AIOrganiserPlugin from '../../main';
import { TFile } from 'obsidian';
import { assertWritableActive } from '../../core/protectedPaths';
import { err, ok, type Result } from '../../core/result';
import { logger } from '../../utils/logger';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { repairLayout } from './meetingActions';

/**
 * Repair could not read or write the note (an I/O failure, not a layout problem): its own guidance, and Repair is not offered again for
 * it, so a failure never looks like the layout problem Repair fixes.
 */
export const REPAIR_FAILED = 'meeting-layout-repair-failed';

/** The note as it reads now, or the code of why it cannot be read */
async function readNote(plugin: AIOrganiserPlugin, notePath: string): Promise<Result<string>> {
    const file = plugin.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) return err('plaud-process-note-changed');
    try {
        return ok(await plugin.app.vault.read(file));
    } catch (e) {
        logger.warn('MeetingPipeline', `Could not read ${notePath} to repair its layout`, e);
        return err(REPAIR_FAILED);
    }
}

/**
 * Whether Repair can be offered for the note as it reads now: `ok(true)` eligible, `ok(false)` not a note Repair may change, `err` when
 * the note cannot be read (logged; the button stays hidden).
 */
export async function repairAvailability(plugin: AIOrganiserPlugin, notePath: string): Promise<Result<boolean>> {
    const text = await readNote(plugin, notePath);
    return text.ok ? ok(repairLayout(text.value) !== null) : err(text.error);
}

/** Put the layout property back; the note is unchanged when it is no longer plainly a brief note (`meeting-note-layout-unclear`). */
export async function repairLayoutKey(plugin: AIOrganiserPlugin, notePath: string): Promise<Result<void>> {
    const writable = assertWritableActive('modify', notePath);
    if (!writable.ok) return err(writable.error);
    const text = await readNote(plugin, notePath);
    if (!text.ok) return err(text.error);
    try {
        const edited = await applyNoteEdit(plugin, {
            kind: 'composite', filePath: notePath, baseline: text.value,
            recompute: (current) => {
                const repaired = repairLayout(current);
                return repaired === null ? err('meeting-note-layout-unclear') : ok({ content: repaired });
            },
            // The person pressed Repair for exactly this: one property line in the frontmatter. The guards still apply.
        }, { review: false });
        return edited.ok ? ok(undefined) : err(edited.error);
    } catch (e) {
        logger.warn('MeetingPipeline', `Could not repair the layout of ${notePath}`, e);
        return err(REPAIR_FAILED);
    }
}
