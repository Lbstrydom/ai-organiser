/**
 * PermissionFileModal: the second paste for a combined Google script that lists Drive folders. Shown after the script is copied.
 * It keeps both texts, so copying the permissions file never loses a script that was not pasted yet.
 */
import { App, Modal, Notice, Setting } from 'obsidian';
import type { Translations } from '../../i18n/types';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { logger } from '../../utils/logger';
import { keepOpenOnOutsideClick } from '../utils/domUtils';

/** A button that puts a text on the clipboard and says so. */
export function addCopyButton(container: HTMLElement, t: Translations, label: string, copied: string, text: () => string | Promise<string>, cta = false): void {
    new Setting(container).addButton((b) => {
        b.setButtonText(label).onClick(() => {
            void (async () => {
                try {
                    await navigator.clipboard.writeText(await text());
                    new Notice(copied, 8000);
                } catch (e) {
                    logger.error('GoogleScript', 'Could not copy', e);
                    new Notice(formatGuidance(describeError(t, 'unknown')), 9000);
                }
            })();
        });
        if (cta) b.setCta();
    });
}

export class PermissionFileModal extends Modal {
    constructor(app: App, private readonly t: Translations, private readonly texts: { script: string; manifest: string }) {
        super(app);
    }

    onOpen(): void {
        keepOpenOnOutsideClick(this);
        const c = this.t.cloudInventory;
        const { contentEl } = this;
        contentEl.createEl('h2', { text: c.permissionTitle });
        contentEl.createEl('p', { text: c.permissionWhy });
        contentEl.createEl('p', { text: c.permissionScriptFirst });
        addCopyButton(contentEl, this.t, c.copyScriptAgain, c.scriptCopied, () => this.texts.script);
        contentEl.createEl('p', { text: c.permissionShow });
        contentEl.createEl('p', { text: c.permissionPaste });
        addCopyButton(contentEl, this.t, c.copyPermissions, c.permissionsCopied, () => this.texts.manifest, true);
        contentEl.createEl('p', { text: c.permissionThenDeploy });
        new Setting(contentEl).addButton((b) => b.setButtonText(c.permissionDone).onClick(() => this.close()));
    }

    onClose(): void {
        this.contentEl.empty();
    }
}
