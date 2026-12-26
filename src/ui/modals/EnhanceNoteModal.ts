import { App, Modal, Notice, Setting } from 'obsidian';
import { logger } from '../../utils/logger';
import type AIOrganiserPlugin from '../../main';
import type { FeatureGatedAction } from '../utils/featureActions';
import { createChoiceRow } from '../components/ChoiceRow';

export interface EnhanceAction extends FeatureGatedAction {
    id: string;
    icon?: string;
    label: string;
    description: string;
    onClick: () => void | Promise<void>;
}

export class EnhanceNoteModal extends Modal {
    private plugin: AIOrganiserPlugin;
    private actions: EnhanceAction[];

    constructor(app: App, plugin: AIOrganiserPlugin, actions: EnhanceAction[]) {
        super(app);
        this.plugin = plugin;
        this.actions = actions;
    }

    onOpen(): void {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('ai-organiser-modal-content');
        contentEl.addClass('ai-organiser-enhance-modal');

        contentEl.createEl('h2', { text: this.plugin.t.modals.enhance.title });

        const actionsContainer = contentEl.createDiv({ cls: 'ai-organiser-choice-list' });

        const rows = this.actions.map(action => createChoiceRow(actionsContainer, {
            icon: action.icon,
            title: action.label,
            description: action.description,
            onChoose: () => { void this.run(action); },
        }));
        window.setTimeout(() => rows[0]?.focus(), 50);

        new Setting(contentEl)
            .addButton(btn => btn
                .setButtonText(this.plugin.t.modals.cancel)
                .onClick(() => this.close()));
    }

    private async run(action: EnhanceAction): Promise<void> {
        this.close();
        try {
            await action.onClick();
        } catch (error) {
            logger.error('UI', 'Enhance action error:', error);
            new Notice(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    onClose(): void {
        this.contentEl.empty();
    }
}
