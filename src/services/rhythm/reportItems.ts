/**
 * What you wait for from a person, read from the sweep report. One reader of the report, parsed once per change of the file and shared; a report
 * that cannot be read (or is over 2 MB) is `failed` and never an empty list; one that is not configured or was deleted is `absent`. Done ticks one
 * report line by its id through the note-edit seam, in the sweep's own queue; a task in Google Tasks stays as it is.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { normalisePath } from '../../core/protectedPaths';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { readLive } from '../filing/liveText';
import { runExclusive } from '../inboxSweep/sweepCommit';
import { MAX_REPORT_CHARS, readReportItems, tickDone, validateReportPath, type ReportItem } from '../inboxSweep/sweepReport';
import { findPerson, type PersonIndex } from './personNotes';
import { logger } from '../../utils/logger';

export type ReportState = { state: 'absent' } | { state: 'ok'; items: readonly ReportItem[] } | { state: 'failed'; error: string };

interface Cached { path: string; mtime: number; size: number; items: readonly ReportItem[] }
const caches = new WeakMap<object, Cached>();

/** How many times the report was really read and parsed (for the tests that count work). */
export const reportReads = { count: 0 };

export async function readReport(plugin: AIOrganiserPlugin): Promise<ReportState> {
    const raw = (plugin.settings.sweepReportPath ?? '').trim();
    if (raw === '') return { state: 'absent' };
    const path = normalisePath(raw);
    const file = plugin.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return { state: 'absent' };
    if (file.stat.size > MAX_REPORT_CHARS) return { state: 'failed', error: 'sweep-report-too-large' };
    const held = caches.get(plugin);
    if (held && held.path === path && held.mtime === file.stat.mtime && held.size === file.stat.size) return { state: 'ok', items: held.items };
    const seen = { mtime: file.stat.mtime, size: file.stat.size };
    try {
        reportReads.count++;
        const parsed = readReportItems(await plugin.app.vault.cachedRead(file));
        if (!parsed.ok) return { state: 'failed', error: parsed.error };
        // Not remembered when the file changed while it was being read: the next read sees the new version.
        if (file.stat.mtime === seen.mtime && file.stat.size === seen.size) caches.set(plugin, { path, ...seen, items: parsed.value });
        return { state: 'ok', items: parsed.value };
    } catch (e) {
        logger.warn('Rhythm', `The sweep report could not be read (${e instanceof Error ? e.message : 'unknown'})`);
        return { state: 'failed', error: 'sweep-report-unreadable' };
    }
}

/**
 * The open waiting lines of each person, oldest first, in one pass. A line belongs to a person only when its name matches exactly one note;
 * with none or several it joins nobody and stays in the weekly review's waiting step.
 */
export function waitingByPerson(items: readonly ReportItem[], index: PersonIndex): Map<string, ReportItem[]> {
    const out = new Map<string, ReportItem[]>();
    for (const item of items) {
        if (item.ticked || !item.waiting?.name) continue;
        const hit = findPerson(index, item.waiting.name);
        if (!hit) continue;
        const list = out.get(hit.path) ?? [];
        list.push(item);
        out.set(hit.path, list);
    }
    for (const list of out.values()) list.sort((a, b) => a.day.localeCompare(b.day) || a.line - b.line);
    return out;
}

/** Done: tick the one report line with this id. `report-line-gone` when it is no longer there; the report is read again by the caller. */
export function tickReportItem(plugin: AIOrganiserPlugin, id: string): Promise<Result<void>> {
    return runExclusive(async (): Promise<Result<void>> => {
        try {
            const path = validateReportPath(plugin.settings.sweepReportPath, plugin.settings.protectedFolders);
            if (!path.ok) return err(path.error === 'protected-path' ? 'protected-path' : 'report-line-gone');
            const file = plugin.app.vault.getAbstractFileByPath(path.value);
            if (!(file instanceof TFile)) return err('report-line-gone');
            const baseline = await readLive(plugin, file);
            const done = await applyNoteEdit(plugin, {
                kind: 'composite', filePath: path.value, baseline,
                recompute: (latest) => {
                    const next = tickDone(latest, new Set([id]));
                    return next.found.length === 0 ? err('report-line-gone') : ok({ content: next.text });
                },
            }, { review: false });
            return done.ok ? ok(undefined) : err(done.error);
        } catch (e) {
            logger.error('Rhythm', 'The report line could not be ticked', e);
            return err('write-failed');
        }
    });
}
