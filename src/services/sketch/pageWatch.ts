/**
 * The same page on two devices when the pad is not open: a sync service lets the last save of a picture win, or puts the other one beside it
 * as a conflict copy. Pages this device wrote on are looked at when their file changes and at the start; strokes that are gone go back in.
 */
import { Notice, TFile, type TAbstractFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { isFeatureEnabled } from '../featureService';
import { logger } from '../../utils/logger';
import { sketchPages } from './sketchExport';
import { conflictOf } from './sketchPage';

/** Long enough for a sync service to be done with the file, and for one notice where several pages come at once */
const WAIT_MS = 3000;

export function watchPages(plugin: AIOrganiserPlugin): void {
    const waiting = new Set<string>();
    let timer: number | null = null;
    const on = (): boolean => isFeatureEnabled(plugin.settings, 'sketch');
    const look = async (): Promise<void> => {
        timer = null;
        const paths = [...waiting];
        waiting.clear();
        if (!on()) return;
        let both = 0;
        for (const path of paths) {
            const done = await sketchPages(plugin).check(path);
            if (!done.ok) logger.warn('Sketch', 'A page of two devices could not be put together', done.error);
            else if (done.value) both++;
        }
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
