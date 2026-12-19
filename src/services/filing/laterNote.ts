/**
 * Setting a note aside until a later day, and bringing it back. The rule for the property is `laterDate.ts`; these are the two writes, each one
 * `applyNoteEdit` on the one frontmatter line, so every other byte of the note stays and a protected note is refused.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { runExclusive } from '../inboxSweep/sweepCommit';
import { LATER_KEY, removeLaterText, setLaterText, validateLaterDay } from './laterDate';

/** Set the note aside until `day` (a real day after today). Returns what `aio-later` was before (null when it had none), for Undo. */
export function setLater(plugin: AIOrganiserPlugin, path: string, day: string, now: number = Date.now()): Promise<Result<string | null>> {
    return runExclusive(async () => {
        const valid = validateLaterDay(day, now);
        if (!valid.ok) return err('filing-later-invalid');
        const file = plugin.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) return err('filing-gone');
        const text = await plugin.app.vault.read(file);
        const before = readFrontmatterRecord(text)?.[LATER_KEY];
        const done = await applyNoteEdit(plugin, {
            kind: 'composite', filePath: path, baseline: text,
            recompute: (current) => { const next = setLaterText(current, day); return next.ok ? ok({ content: next.value }) : err(next.error); },
        }, { review: false });
        return done.ok ? ok(typeof before === 'string' ? before : null) : err(done.error);
    });
}

/** Take `aio-later` off one or more notes (Bring back now, and Undo of Later). The count is how many changed. */
export function bringBack(plugin: AIOrganiserPlugin, paths: readonly string[], restore?: string | null): Promise<Result<number>> {
    return runExclusive(async () => {
        let changed = 0;
        let failed = 0;
        for (const path of paths) {
            const file = plugin.app.vault.getAbstractFileByPath(path);
            if (!(file instanceof TFile)) continue;
            const text = await plugin.app.vault.read(file);
            if (readFrontmatterRecord(text)?.[LATER_KEY] === undefined) continue;
            const done = await applyNoteEdit(plugin, {
                kind: 'composite', filePath: path, baseline: text,
                recompute: (current) => {
                    if (restore === undefined || restore === null) return ok({ content: removeLaterText(current) });
                    const next = setLaterText(current, restore);
                    return next.ok ? ok({ content: next.value }) : err(next.error);
                },
            }, { review: false });
            if (done.ok) changed++; else failed++;
        }
        return failed > 0 ? err('filing-failed') : ok(changed);
    });
}
