import { Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { actionName } from '../core/actionRegistry';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { writeGuideNote } from '../services/guide/guideNote';
import { logger } from '../utils/logger';

let writing = false;

/** Write or refresh the guide note and show it as it reads. */
export async function openFeatureGuide(plugin: AIOrganiserPlugin): Promise<void> {
    if (writing) return;
    writing = true;
    try {
        const res = await writeGuideNote(plugin, actionName(plugin.t, 'open-feature-guide'));
        if (!res.ok) {
            new Notice(formatGuidance(describeError(plugin.t, res.error)), 8000);
            return;
        }
        try {
            const file = plugin.app.vault.getAbstractFileByPath(res.value.path);
            if (file instanceof TFile) await plugin.app.workspace.getLeaf(false).openFile(file, { state: { mode: 'preview' } });
        } catch (e) {
            logger.warn('Guide', 'Could not open the guide note', e);
            new Notice(plugin.t.guide.writtenAt.replace('{path}', res.value.path), 8000);
        }
    } finally {
        writing = false;
    }
}
