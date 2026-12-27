import { App, Modal, ButtonComponent } from 'obsidian';
import type AIOrganiserPlugin from '../../main';

/** `focusConfirm`: Enter presses the confirm button, not the first one; for a question whose safe answer is "confirm" */
export interface ConfirmLabels { confirm?: string; cancel?: string; focusConfirm?: boolean }

export class ConfirmationModal extends Modal {
    private focusOnOpen: HTMLButtonElement | null = null;

    constructor(app: App, title: string, message: string, onConfirm: () => void, plugin?: AIOrganiserPlugin, labels?: ConfirmLabels, onCancel?: () => void) {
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
            .onClick(() => {
                onCancel?.();
                this.close();
            });

        // Add confirm button
        const confirm = new ButtonComponent(buttonContainer)
            .setButtonText(confirmText)
            .setCta()
            .onClick(() => {
                onConfirm();
                this.close();
            });
        if (labels?.focusConfirm) this.focusOnOpen = confirm.buttonEl;
    }

    onOpen(): void {
        const button = this.focusOnOpen;
        // After Obsidian has given the first button the focus
        if (button) window.setTimeout(() => button.focus(), 0);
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

/** Like `confirmWithModal`, but tells the cancel button apart from a window that was closed without an answer. */
export function answerWithModal(plugin: AIOrganiserPlugin, title: string, body: string, labels?: ConfirmLabels): Promise<'yes' | 'no' | 'closed'> {
    return new Promise((resolve) => {
        let answer: 'yes' | 'no' | 'closed' = 'closed';
        const modal = new ConfirmationModal(plugin.app, title, body, () => { answer = 'yes'; }, plugin, labels, () => { answer = 'no'; });
        const close = modal.onClose.bind(modal);
        modal.onClose = () => { close(); resolve(answer); };
        modal.open();
    });
}
