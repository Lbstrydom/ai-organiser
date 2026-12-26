import { App, Modal, ButtonComponent } from 'obsidian';
import type AIOrganiserPlugin from '../../main';

export class ConfirmationModal extends Modal {
    constructor(app: App, title: string, message: string, onConfirm: () => void, plugin?: AIOrganiserPlugin, labels?: { confirm?: string; cancel?: string }) {
        super(app);
        this.containerEl.addClass('ai-organiser-modal-container');
        this.contentEl.addClass('ai-organiser-modal-content');

        // Get translation text or fallback to English
        const cancelText = labels?.cancel || plugin?.t?.modals?.cancel || 'Cancel';
        const confirmText = labels?.confirm || plugin?.t?.modals?.confirm || 'Confirm';

        // Create title with warning icon
        this.contentEl.createEl('h3', {
            cls: 'ai-organiser-modal-title',
            text: `${title}`
        });

        // Create message
        this.contentEl.createEl('p', {
            cls: 'ai-organiser-modal-message',
            text: message
        });

        // Create buttons container
        const buttonContainer = this.contentEl.createDiv('ai-organiser-modal-buttons');

        // Add cancel button
        new ButtonComponent(buttonContainer)
            .setButtonText(cancelText)
            .onClick(() => this.close());

        // Add confirm button
        new ButtonComponent(buttonContainer)
            .setButtonText(confirmText)
            .setCta()
            .onClick(() => {
                onConfirm();
                this.close();
            });
    }
}

/** Ask the question and resolve true on confirm, false on any other way of closing. */
export function confirmWithModal(plugin: AIOrganiserPlugin, title: string, body: string, labels?: { confirm?: string; cancel?: string }): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        let answered = false;
        const modal = new ConfirmationModal(plugin.app, title, body, () => { answered = true; resolve(true); }, plugin, labels);
        const close = modal.onClose.bind(modal);
        modal.onClose = () => { close(); if (!answered) resolve(false); };
        modal.open();
    });
}
