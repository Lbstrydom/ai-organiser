/**
 * The same page on two devices when the pad is not open: a sync service lets the last save of a picture win, or puts the other one beside it
 * as a conflict copy. Pages this device wrote on are looked at when their file changes and at the start; strokes that are gone go back in.
 */
import { Notice, TFile, type TAbstractFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { isFeatureEnabled } from '../featureService';
import { logger } from '../../utils/logger';
import { sketchPages } from './sketchExport';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { conflictOf } from './sketchPage';

/** Long enough for a sync service to be done with the file, and for one notice where several pages come at once */
const WAIT_MS = 3000;
/** A file that a sync service still holds is free a moment later */
const TRIES = 3;

export function watchPages(plugin: AIOrganiserPlugin): void {
    const waiting = new Set<string>();
    const failed = new Map<string, number>();
    let timer: number | null = null;
    const on = (): boolean => isFeatureEnabled(plugin.settings, 'sketch');
    const look = async (): Promise<void> => {
        timer = null;
        const paths = [...waiting];
        waiting.clear();
        if (!on()) return;
        let [both, notJoined] = [0, false];
        for (const path of paths) {
            const done = await sketchPages(plugin).check(path);
            if (done.ok) { failed.delete(path); if (done.value) both++; continue; }
            logger.warn('Sketch', 'A page of two devices could not be put together', done.error);
            const times = (failed.get(path) ?? 0) + 1;
            failed.set(path, times);
            // The strokes are still kept on this device: tried again when the file changes, and at the next start
            if (times < TRIES) add([path]); else { failed.delete(path); notJoined = true; }
        }
        if (notJoined) new Notice(formatGuidance(describeError(plugin.t, 'sketch-not-joined')), 12_000);
        if (both > 0) new Notice(plugin.t.sketch.bothKept, 9000);
    };
    const add = (paths: readonly string[]): void => {
        for (const p of paths) waiting.add(p);
        if (waiting.size > 0) timer ??= window.setTimeout(() => void look(), WAIT_MS);
    };
    const changed = (file: TAbstractFile): void => {
        if (!(file instanceof TFile) || file.extension !== 'png' || !on()) return;
        if (conflictOf(file.path) !== null || sketchPages(plugin).wrote(file.path)) add([file.path]);
    };
    // The files of the vault come as "created" while it is being opened
    plugin.app.workspace.onLayoutReady(() => {
        plugin.registerEvent(plugin.app.vault.on('create', changed));
        plugin.registerEvent(plugin.app.vault.on('modify', changed));
        if (on()) add([...sketchPages(plugin).wrotePaths(), ...plugin.app.vault.getFiles().filter((f) => conflictOf(f.path) !== null).map((f) => f.path)]);
    });
    plugin.register(() => { if (timer !== null) window.clearTimeout(timer); });
}
