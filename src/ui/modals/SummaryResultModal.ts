/**
 * Summary Result Modal
 * Shows a preview of generated summary content with insert/copy/discard options
 */

import { App, Modal, Setting, MarkdownRenderer, Component } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { mainFirstOnPhone } from '../utils/domUtils';

export type SummaryResultAction = 'cursor' | 'copy' | 'discard';

export class SummaryResultModal extends Modal {
    private plugin: AIOrganiserPlugin;
    private content: string;
    private onAction: (action: SummaryResultAction) => void;
    private component: Component;
    private actionFired = false;

    constructor(
        app: App,
        plugin: AIOrganiserPlugin,
        content: string,
        onAction: (action: SummaryResultAction) => void,
        private readonly title?: string,
        /** What the main button says, when the summary does not go to the cursor. */
        private readonly insertLabel?: string,
        /** Where the main button puts the text. */
        private readonly where?: string
    ) {
        super(app);
        this.plugin = plugin;
        this.content = content;
        this.onAction = onAction;
        this.component = new Component();
    }

    onOpen(): void {
        const { contentEl } = this;
        const sr = this.plugin.t.modals.summaryResult;
        contentEl.empty();
        contentEl.addClass('ai-organiser-modal-content');
        contentEl.addClass('ai-organiser-summary-result-modal');

        contentEl.createEl('h2', { text: this.title ?? sr.title });

        // Scrollable preview area
        const previewEl = contentEl.createDiv({ cls: 'ai-organiser-summary-preview' });
        this.component.load();
        void MarkdownRenderer.render(
            this.app,
            this.content,
            previewEl,
            '',
            this.component
        ).then(() => this.wireInternalLinks(previewEl));

        if (this.where) contentEl.createEl('p', { cls: 'setting-item-description', text: this.where });

        // Action buttons
        let discard!: HTMLElement;
        new Setting(contentEl).setClass('ai-organiser-button-row')
            .addButton(btn => {
                discard = btn.buttonEl;
                btn.setButtonText(sr.discard)
                    .onClick(() => {
                        this.fireAction('discard');
                    });
            })
            .addButton(btn => btn
                .setButtonText(sr.copyToClipboard)
                .onClick(() => {
                    this.fireAction('copy');
                }))
            .addButton(btn => {
                btn.setButtonText(this.insertLabel ?? sr.insertAtCursor)
                    .setCta()
                    .onClick(() => {
                        this.fireAction('cursor');
                    });
                // Enter keeps the text: it never throws it away
                window.setTimeout(() => btn.buttonEl?.focus({ preventScroll: true }), 50);
            });
        mainFirstOnPhone(discard);
    }

    private fireAction(action: SummaryResultAction): void {
        this.actionFired = true;
        this.close();
        this.onAction(action);
    }

    /**
     * Wire click handlers for `a.internal-link` elements rendered by
     * MarkdownRenderer. Obsidian's default click delegation lives on the
     * workspace leaf, not on Modal DOM, so wiki-link clicks inside a modal
     * are dead without this. Fixes user report 2026-04-23: "View full
     * transcript" link in YouTube summary modal was unclickable.
     */
    private wireInternalLinks(root: HTMLElement): void {
        const links = root.querySelectorAll<HTMLAnchorElement>('a.internal-link');
        links.forEach(link => {
            link.addEventListener('click', (evt) => {
                evt.preventDefault();
                evt.stopPropagation();
                const href = link.dataset.href || link.getAttribute('href') || '';
                if (!href) return;
                // In a tab of its own: following a link is not throwing the text away
                void this.app.workspace.openLinkText(href, '', true);
            });
        });
    }

    onClose(): void {
        this.component.unload();
        this.contentEl.empty();
        // ESC / X dismissal — treat as discard so the wrapping Promise resolves
        if (!this.actionFired) {
            this.actionFired = true;
            this.onAction('discard');
        }
    }
}
