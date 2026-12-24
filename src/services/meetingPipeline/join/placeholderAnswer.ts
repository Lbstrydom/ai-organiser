/**
 * The person's answer about one inbox note, kept in the note itself (`aio-for-meeting`), and the last check before a suggestion is shown.
 * The answer is one property and nothing else in the note changes, through the one write seam, so protected folders refuse it.
 */
import type { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../../main';
import { err, ok, type Result } from '../../../core/result';
import { logger } from '../../../utils/logger';
import { applyNoteEdit } from '../../noteEdit/applyNoteEdit';
import { exclusionReason } from '../../inboxSweep/sweepGuard';
import { meetingGuardPolicy } from '../meetingPolicy';
import { forgetHeld, readPlaceholders, rememberKeptOut, returnedRead, type MeetingPlaceholders } from './meetingHold';
import { ANSWER_FAILED, answerText } from './answerText';

export async function answerForMeeting(plugin: AIOrganiserPlugin, file: TFile, belongs: boolean): Promise<Result<void>> {
    try {
        const baseline = await plugin.app.vault.read(file);
        const done = await applyNoteEdit(plugin, {
            kind: 'composite', filePath: file.path, baseline,
            recompute: (current) => { const next = answerText(current, belongs); return next.ok ? ok({ content: next.value }) : err(next.error); },
        }, { review: false });
        forgetHeld(plugin);
        return done.ok ? ok(undefined) : err(done.error);
    } catch (e) {
        logger.warn('MeetingPipeline', 'The answer about a note could not be written', e);
        return err(ANSWER_FAILED);
    }
}

/**
 * The placeholders that may be shown: a note the keep-out rules cover by its words is neither shown nor held. Only the few notes that would be
 * shown are read, and nothing is sent.
 */
export async function shownPlaceholders(plugin: AIOrganiserPlugin): Promise<MeetingPlaceholders> {
    let all = readPlaceholders(plugin);
    if (await returnedRead(plugin)) all = readPlaceholders(plugin);
    if (all.suggested.length + all.waiting.length === 0) return all;
    const policy = meetingGuardPolicy(plugin);
    const allowed = async (path: string): Promise<boolean> => {
        const file = plugin.app.vault.getFileByPath(path);
        if (!file) return false;
        try {
            const text = await plugin.app.vault.cachedRead(file);
            const keep = exclusionReason(path, text, policy) === null && !text.includes('<!-- aio:');
            rememberKeptOut(plugin, file, !keep);
            return keep;
        } catch { return false; }
    };
    const only = async <T extends { path: string }>(rows: readonly T[]): Promise<T[]> => {
        const keep = await Promise.all(rows.map((r) => allowed(r.path)));
        return rows.filter((_, i) => keep[i]);
    };
    return { suggested: await only(all.suggested), waiting: await only(all.waiting) };
}
