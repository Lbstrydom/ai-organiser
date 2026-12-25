/**
 * Privacy Notice Modal
 * Shows a one-time privacy warning for cloud LLM usage
 */

import { App, Modal } from 'obsidian';
import type { Translations } from '../../i18n/types';
import { companyName } from '../../services/aiJobs';

export class PrivacyNoticeModal extends Modal {
    private provider: string;
    private onChoice: (proceed: boolean) => void;
    private t: Translations;
    private answer = false;

    constructor(
        app: App,
        translations: Translations,
        provider: string,
        onChoice: (proceed: boolean) => void
    ) {
        super(app);
        this.t = translations;
        this.provider = provider;
        this.onChoice = onChoice;
    }

    onOpen(): void {
        const { contentEl } = this;
        contentEl.addClass('ai-organiser-modal-content');
        contentEl.addClass('ai-organiser-privacy-notice-modal');

        contentEl.createEl('h2', { text: this.t.modals.privacy.title });

        const { description, once } = this.t.modals.privacy;
        contentEl.createEl('p', { text: description.replace('{provider}', () => companyName(this.provider, true)) });
        contentEl.createEl('p', { text: once, cls: 'setting-item-description' });

        // Buttons
        const buttonContainer = contentEl.createEl('div', { cls: 'ai-organiser-modal-buttons' });

        const cancelBtn = buttonContainer.createEl('button', {
            text: this.t.modals.privacy.cancelButton
        });
        cancelBtn.onclick = () => this.close();

        const proceedBtn = buttonContainer.createEl('button', {
            text: this.t.modals.privacy.proceedButton,
            cls: 'mod-cta'
        });
        proceedBtn.onclick = () => {
            this.answer = true;
            this.close();
        };
    }

    onClose(): void {
        this.contentEl.empty();
        // However it closes: who asked waits for an answer.
        this.onChoice(this.answer);
    }
}
