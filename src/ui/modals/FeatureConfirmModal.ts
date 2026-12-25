import { App, Modal, Setting } from 'obsidian';

export interface FeatureConfirmOptions {
    title: string;
    body: string;
    confirmText: string;
    cancelText: string;
    /** The answer stops something, so its button is a warning. */
    warning: boolean;
    onConfirm: () => void;
    onCancel: () => void;
    /** The window that holds the switch. Settings can sit in its own window; the question must open there, not behind it. */
    hostDocument?: Document;
}

/**
 * Asked before a switch also changes other features. Closing it in any way is "no": the caller puts the switch back.
 */
export class FeatureConfirmModal extends Modal {
    private readonly opts: FeatureConfirmOptions;
    private decided = false;

    constructor(app: App, opts: FeatureConfirmOptions) {
        super(app);
        this.opts = opts;
    }

    onOpen(): void {
        const host = this.opts.hostDocument;
        if (host && host !== this.containerEl.ownerDocument) host.body.appendChild(this.containerEl);
        const { contentEl } = this;
        contentEl.empty();
        contentEl.createEl('h3', { text: this.opts.title });
        contentEl.createEl('p', { text: this.opts.body });
        new Setting(contentEl)
            .addButton((b) => b
                .setButtonText(this.opts.cancelText)
                .onClick(() => this.close()))
            .addButton((b) => {
                b.setButtonText(this.opts.confirmText).onClick(() => { this.decided = true; this.opts.onConfirm(); this.close(); });
                if (this.opts.warning) b.setWarning();
                else b.setCta();
            });
    }

    onClose(): void {
        // Esc / X / cancel button → revert. The confirm button sets `decided` first.
        if (!this.decided) this.opts.onCancel();
        this.contentEl.empty();
    }
}
