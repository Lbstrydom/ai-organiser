/**
 * Embed Scan Scope Modal
 * Scope picker with keyboard navigation and ARIA support.
 * Follows TagScopeModal pattern with accessibility improvements.
 */

import { App, Modal } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { createChoiceRow } from '../components/ChoiceRow';
import { getCanvasFilesInFolder, getMarkdownFilesInFolder } from '../../services/embedScanService';
import { listAllReferrerFiles } from '../../services/referrerSet';
import { nameContainer } from '../utils/domUtils';

export type EmbedScanScope = 'note' | 'folder' | 'vault';

interface ScopeOption {
    value: EmbedScanScope;
    label: string;
    description: string;
    icon: string;
}

export class EmbedScanScopeModal extends Modal {
    private plugin: AIOrganiserPlugin;
    onConfirm: (scope: EmbedScanScope) => void;

    constructor(
        app: App,
        plugin: AIOrganiserPlugin,
        onConfirm: (scope: EmbedScanScope) => void
    ) {
        super(app);
        this.plugin = plugin;
        this.onConfirm = onConfirm;
    }

    onOpen(): void {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('ai-organiser-scope-modal');

        const t = this.plugin.t;
        const es = t.embedScan;

        // Title
        contentEl.createEl('h2', {
            text: es.scopeTitle,
            cls: 'ai-organiser-scope-title'
        });

        // Description
        contentEl.createEl('p', {
            text: es.scopeDescription,
            cls: 'ai-organiser-scope-description'
        });

        // One-time explainer: what the scan does and does not do
        const explainerKey = 'embed-scan-explainer';
        if (!this.plugin.settings.featureSetupCompletedAt[explainerKey]) {
            const card = contentEl.createDiv({ cls: 'ai-organiser-setup-explainer', attr: { role: 'note' } });
            card.createEl('strong', { text: es.explainerTitle });
            card.createEl('p', { text: es.explainerBody });
            const gotIt = card.createEl('button', { text: es.explainerDismiss, attr: { type: 'button' } });
            gotIt.addEventListener('click', () => {
                this.plugin.settings.featureSetupCompletedAt[explainerKey] = new Date().toISOString();
                void this.plugin.saveSettings();
                card.remove();
            });
        }

        // Context
        const activeFile = this.app.workspace.getActiveFile();
        const noteName = activeFile?.basename || es.noFileOpen;
        const folderName = activeFile?.parent?.path || 'Root';
        // The same notes and canvases the scan will read (excluded folders included: every one is a possible referrer).
        const folderFiles = activeFile?.parent
            ? getMarkdownFilesInFolder(this.app, activeFile.parent).length + getCanvasFilesInFolder(activeFile.parent).length
            : 0;
        const vaultFiles = listAllReferrerFiles(this.app).length;

        const options: ScopeOption[] = [
            {
                value: 'note',
                label: es.scopeNote,
                description: noteName,
                icon: 'file-text'
            },
            {
                value: 'folder',
                label: es.scopeFolder,
                description: `${folderName} (${folderFiles} ${es.notesLabel})`,
                icon: 'folder'
            },
            {
                value: 'vault',
                label: es.scopeVault,
                description: `${vaultFiles} ${es.notesLabel}`,
                icon: 'vault'
            }
        ];

        const optionsContainer = contentEl.createDiv({
            cls: 'ai-organiser-scope-options',
            attr: { role: 'group' }
        });
        nameContainer(optionsContainer, es.scopeTitle);

        const cards: HTMLElement[] = [];
        for (const option of options) {
            const card = this.renderOptionCard(optionsContainer, option);
            cards.push(card);
        }

        // Arrow key navigation between cards
        optionsContainer.addEventListener('keydown', (e: KeyboardEvent) => {
            const focusedIdx = cards.indexOf(document.activeElement as HTMLElement);
            if (focusedIdx === -1) return;

            let nextIdx = -1;
            if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
                nextIdx = (focusedIdx + 1) % cards.length;
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
                nextIdx = (focusedIdx - 1 + cards.length) % cards.length;
            }

            if (nextIdx !== -1) {
                e.preventDefault();
                cards[nextIdx].focus();
            }
        });

        // Auto-focus first card
        window.setTimeout(() => cards[0]?.focus(), 50);
    }

    private renderOptionCard(container: HTMLElement, option: ScopeOption): HTMLButtonElement {
        return createChoiceRow(container, {
            icon: option.icon,
            title: option.label,
            description: option.description,
            onChoose: () => {
                this.onConfirm(option.value);
                this.close();
            },
        });
    }

    onClose(): void {
        this.contentEl.empty();
    }
}
