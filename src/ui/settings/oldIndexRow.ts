import { Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { formatFileSize } from '../../services/embedScanService';
import { logger } from '../../utils/logger';

/** "Files of the older index": they can be large and lie in a visible folder, but only the person knows whether another computer still needs them. */
export function renderOldIndexRow(el: HTMLElement, plugin: AIOrganiserPlugin): void {
    const service = plugin.vectorStoreService;
    if (!service?.canIndexHere) return;
    const t = plugin.t.modals.manageIndex;
    const place = el.createDiv({ cls: 'ai-organiser-old-index' });
    const files = service.oldFiles;
    void files.size().catch((error: unknown) => {
        logger.warn('Search', 'The files of the older search index could not be looked at', error);
        return null;
    }).then((size) => {
        if (size === 0) return;
        if (size === null) {
            new Setting(place).setName(t.oldFilesName).setDesc(t.oldFilesUnreadable);
            return;
        }
        const row = new Setting(place).setName(t.oldFilesName).setDesc(t.oldFilesDesc.replace('{size}', formatFileSize(size)));
        row.addButton((button) => button.setButtonText(t.oldFilesButton).onClick(async () => {
            button.setDisabled(true);
            const moved = await files.trash();
            if (!moved.ok) {
                row.setDesc(formatGuidance(describeError(plugin.t, moved.error)));
                button.setDisabled(false);
                return;
            }
            place.empty();
            place.createEl('p', { cls: 'setting-item-description', attr: { role: 'status' }, text: t.oldFilesDone });
        }));
    });
}
