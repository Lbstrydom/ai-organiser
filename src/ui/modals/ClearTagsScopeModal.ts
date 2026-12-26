import { App, Modal, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { createChoiceRow } from '../components/ChoiceRow';
import { keepTabInside } from '../utils/domUtils';

export type ClearTagsScope = 'note' | 'folder' | 'vault';

interface ScopeOption {
    value: ClearTagsScope;
    label: string;
    description: string;
    icon: string;
}

export class ClearTagsScopeModal extends Modal {
    private plugin: AIOrganiserPlugin;
    private onConfirm: (scope: ClearTagsScope) => void;

    constructor(
        app: App,
        plugin: AIOrganiserPlugin,
        onConfirm: (scope: ClearTagsScope) => void
    ) {
        super(app);
        this.plugin = plugin;
        this.onConfirm = onConfirm;
    }

    onOpen(): void {
        const { contentEl } = this;
        keepTabInside(this.modalEl);
        contentEl.empty();
        contentEl.addClass('ai-organiser-scope-modal');

        // Title
        contentEl.createEl('h2', {
            text: this.plugin.t.modals.clearTagsScope.title,
            cls: 'ai-organiser-scope-title'
        });

        // Get context for descriptions
        const activeFile = this.app.workspace.getActiveFile();
        const noteName = activeFile?.basename || 'No file open';
        const folderName = activeFile?.parent?.path || 'Root';
        const folderFiles = activeFile?.parent
            ? this.plugin.getNonExcludedMarkdownFilesFromFolder(activeFile.parent).length
            : 0;
        const vaultFiles = this.plugin.getNonExcludedMarkdownFiles().length;

        const options: ScopeOption[] = [
            {
                value: 'note',
                label: this.plugin.t.modals.clearTagsScope.thisNote,
                description: noteName,
                icon: 'file-text'
            },
            {
                value: 'folder',
                label: this.plugin.t.modals.clearTagsScope.currentFolder,
                description: `${folderName} (${folderFiles} notes)`,
                icon: 'folder'
            },
            {
                value: 'vault',
                label: this.plugin.t.modals.clearTagsScope.entireVault,
                description: `${vaultFiles} notes`,
                icon: 'database'
            }
        ];

        const optionsContainer = contentEl.createDiv({ cls: 'ai-organiser-scope-options' });

        for (const option of options) {
            this.renderOptionCard(optionsContainer, option);
        }

        // Cancel button only (options execute directly on click)
        const buttonContainer = contentEl.createDiv({ cls: 'ai-organiser-scope-buttons' });
        // This removes something: the keyboard starts on Cancel, never on a choice
        new Setting(buttonContainer)
            .addButton(btn => {
                btn.setButtonText(this.plugin.t.modals.cancel).onClick(() => this.close());
                window.setTimeout(() => btn.buttonEl.focus(), 50);
            });
    }

    private renderOptionCard(container: HTMLElement, option: ScopeOption): HTMLButtonElement {
        return createChoiceRow(container, {
            icon: option.icon,
            title: option.label,
            description: option.description,
            // A choice acts at once
            onChoose: () => {
                this.close();
                this.onConfirm(option.value);
            },
        });
    }

    onClose(): void {
        this.contentEl.empty();
    }
}
