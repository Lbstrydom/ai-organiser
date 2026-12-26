import { App, Modal, Notice, setIcon } from 'obsidian';
import { logger } from '../../utils/logger';
import { makeActivatable } from '../utils/activatable';
import { createChoiceRow } from '../components/ChoiceRow';
import type { AIOrganiserSettings } from '../../core/settings';
import type { ConversationSummary } from '../../utils/chatExportUtils';
import type { ConversationPersistenceService } from '../../services/chat/conversationPersistenceService';
import type { ProjectConfig, ProjectService } from '../../services/chat/projectService';
import type { Translations } from '../../i18n/types';
import type { ChatMode } from '../chat/ChatModeHandler';

export type ResumePickerResult =
    | { action: 'resume'; filePath: string; projectId?: string }
    | { action: 'new'; initialMode?: ChatMode }
    | { action: 'new-in-project'; projectId: string }
    | { action: 'create-project'; name: string }
    | null;

/** Action returned when user makes a selection in the resume picker. */
export type ResumeAction =
    | { type: 'new' }
    | { type: 'cancel' }
    | { type: 'resume'; filePath: string; state: import('../../utils/chatExportUtils').ConversationState }
    | { type: 'new-in-project'; projectId: string }
    | { type: 'new-project' };

export class ChatResumePickerModal extends Modal {
    private result: ResumePickerResult = null;
    private resolvePromise: ((result: ResumePickerResult) => void) | null = null;

    constructor(
        app: App,
        private readonly persistenceService: ConversationPersistenceService,
        private readonly projectService: ProjectService,
        private readonly settings: AIOrganiserSettings,
        private readonly t: Translations['modals']['unifiedChat'],
        /** Show only saved presentations (opened from the slides create panel). */
        private readonly presentationsOnly = false,
        /** Over an open chat window: only what was there before, nothing that starts a new one. */
        private readonly earlierOnly = false,
    ) {
        super(app);
    }

    async onOpen(): Promise<void> {
        const { contentEl, titleEl } = this;
        titleEl.setText(this.presentationsOnly ? this.t.slideCreateSavedPresentations : this.earlierOnly ? this.t.earlierChats : this.t.resumeTitle);
        contentEl.addClass('ai-organiser-resume-picker-modal');
        contentEl.empty();
        if (this.presentationsOnly) {
            await this.renderPresentationsOnly(contentEl);
            return;
        }

        const [projects, conversations] = await Promise.all([
            this.projectService.listProjects(),
            this.persistenceService.listRecent(20),
        ]);

        if (projects.length === 0 && conversations.length === 0) {
            if (this.earlierOnly) {
                contentEl.createEl('p', { cls: 'setting-item-description', text: this.t.earlierChatsNone });
                return;
            }
            // Nothing to show — resolve immediately with new
            this.resolve({ action: 'new' });
            this.close();
            return;
        }

        // 1. Action rows at the TOP (user feedback 2026-04-20 — mirrors the
        //    Claude / ChatGPT web pattern: "start something new" is the
        //    primary affordance, history is the reference shelf below).
        if (!this.earlierOnly) {
            createChoiceRow(contentEl, {
                icon: 'message-square-plus',
                title: this.t.resumeNewConversation,
                onChoose: () => { this.resolve({ action: 'new' }); this.close(); },
            });
            createChoiceRow(contentEl, {
                icon: 'presentation',
                title: this.t.resumeNewPresentation,
                onChoose: () => { this.resolve({ action: 'new', initialMode: 'presentation' }); this.close(); },
            });
            createChoiceRow(contentEl, {
                icon: 'folder-plus',
                title: this.t.resumeNewProject,
                onChoose: () => { void this.handleCreateProject(); },
            });
        }

        // 2. Projects — collapsible <details>, collapsed by default so history
        //    doesn't compete visually with the new-action buttons above.
        if (projects.length > 0) {
            const details = contentEl.createEl('details', { cls: 'ai-organiser-resume-collapsible' });
            const summary = details.createEl('summary', { cls: 'ai-organiser-resume-section-header' });
            summary.createSpan({ text: this.t.resumeProjects });
            summary.createSpan({
                cls: 'ai-organiser-resume-section-count',
                text: ` (${projects.length})`,
            });
            for (const project of projects) {
                await this.renderProjectRow(details, project);
            }
        }

        // 3. Unfiled conversations — split into Presentations (findable at a
        //    glance) and Recent chats, each collapsible (Phase 1 sister-
        //    backport §1D). Presentations first because they represent more
        //    work and users more often want to resume a deck than a chat.
        const unfiled = conversations.filter(c => !c.projectId);
        const presentations = unfiled.filter(c => c.mode === 'presentation');
        const chats = unfiled.filter(c => c.mode !== 'presentation');

        if (presentations.length > 0) {
            const details = contentEl.createEl('details', { cls: 'ai-organiser-resume-collapsible' });
            const summary = details.createEl('summary', { cls: 'ai-organiser-resume-section-header' });
            summary.createSpan({ text: this.t.resumePresentations });
            summary.createSpan({
                cls: 'ai-organiser-resume-section-count',
                text: ` (${presentations.length})`,
            });
            for (const conv of presentations) {
                this.renderConversationRow(details, conv);
            }
        }

        let firstChat: HTMLElement | null = null;
        if (chats.length > 0) {
            const details = contentEl.createEl('details', { cls: 'ai-organiser-resume-collapsible' });
            // Opened to see earlier chats: they are shown, not folded away
            details.open = this.earlierOnly;
            const summary = details.createEl('summary', { cls: 'ai-organiser-resume-section-header' });
            summary.createSpan({ text: this.t.resumeRecent });
            summary.createSpan({
                cls: 'ai-organiser-resume-section-count',
                text: ` (${chats.length})`,
            });
            for (const conv of chats) {
                this.renderConversationRow(details, conv);
            }
            if (this.earlierOnly) firstChat = details.querySelector<HTMLElement>('.ai-organiser-choice-row');
        }

        // Keyboard navigation
        this.setupKeyboardNav(contentEl, firstChat);
    }

    /** The saved presentations alone, open; choosing one resumes it, Escape keeps the current chat. */
    private async renderPresentationsOnly(contentEl: HTMLElement): Promise<void> {
        const saved = await this.persistenceService.listRecent(20, undefined, 'presentation');
        if (saved.length === 0) {
            contentEl.createEl('p', { cls: 'setting-item-description', text: this.t.slideCreateNoSavedPresentations });
            return;
        }
        for (const conv of saved) this.renderConversationRow(contentEl, conv);
        this.setupKeyboardNav(contentEl);
    }

    waitForResult(): Promise<ResumePickerResult> {
        return new Promise(resolve => { this.resolvePromise = resolve; });
    }

    onClose(): void {
        // ESC = new conversation
        if (!this.result) {
            this.resolvePromise?.({ action: 'new' });
        }
        this.contentEl.empty();
    }

    private async renderProjectRow(container: HTMLElement, project: ProjectConfig): Promise<void> {
        const count = await this.projectService.countConversations(project.id);
        createChoiceRow(container, {
            icon: 'folder',
            title: project.name,
            description: this.t.resumeProjectChats.replace('{count}', String(count)),
            onChoose: () => { this.resolve({ action: 'new-in-project', projectId: project.id }); this.close(); },
        });
    }

    /** A choice and its rename pencil side by side: a button cannot hold another control. */
    private renderConversationRow(container: HTMLElement, conv: ConversationSummary): void {
        const row = container.createDiv({ cls: 'ai-organiser-resume-conv-row' });

        const meta = this.formatTimeAgo(conv.updatedAt ?? conv.lastActiveAt ?? new Date().toISOString());
        const slidePart = conv.slideCount
            ? `${this.t.resumeSlides.replace('{count}', String(conv.slideCount))} · `
            : '';
        createChoiceRow(row, {
            icon: conv.mode === 'presentation' ? 'layout-template' : 'message-square',
            title: conv.title,
            description: `${slidePart}${this.t.resumeMessages.replace('{count}', String(conv.messageCount))} · ${meta}`,
            onChoose: () => { this.resolve({ action: 'resume', filePath: conv.filePath, projectId: conv.projectId }); this.close(); },
        });

        // Rename button — pencil icon beside the choice
        const renameBtn = row.createSpan({ cls: 'ai-organiser-resume-row-rename', attr: { 'aria-label': this.t.resumeRename } });
        setIcon(renameBtn, 'pencil');
        makeActivatable(renameBtn, () => this.handleInlineRename(conv, row));
    }

    private handleInlineRename(conv: ConversationSummary, row: HTMLElement): void {
        // None hidden = not already editing
        const choice = row.querySelector<HTMLButtonElement>('.ai-organiser-choice-row');
        if (!choice || choice.hidden) return;
        const input = document.createElement('input');
        input.type = 'text';
        input.value = conv.title;
        input.className = 'ai-organiser-resume-rename-input';
        input.setAttribute('aria-label', this.t.resumeRename);
        choice.hidden = true;
        row.insertBefore(input, choice);
        input.focus();
        input.select();

        let finished = false;
        /** `refocus`: the person ended the edit with a key, so the keyboard goes back to the choice. */
        const restore = (refocus = false) => {
            finished = true;
            const title = choice.querySelector('.ai-organiser-choice-title');
            if (title) title.textContent = conv.title;
            choice.hidden = false;
            input.remove();
            if (refocus) choice.focus();
        };

        const commit = async (refocus = false) => {
            // Enter is followed by a blur while the write runs: one write only
            if (finished) return;
            finished = true;
            const newTitle = input.value.trim();
            if (newTitle && newTitle !== conv.title) {
                try {
                    await this.persistenceService.renameConversation(conv.filePath, newTitle);
                    conv.title = newTitle;
                } catch (error) {
                    // The old title stays on the row, which says the rename did not happen
                    logger.error('Chat', 'Rename failed:', error);
                    new Notice(this.t.resumeRenameFailed);
                }
            }
            restore(refocus);
        };

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); void commit(true); }
            // While the write runs, Escape cannot take back what is already being saved
            if (e.key === 'Escape') { e.preventDefault(); if (!finished) restore(true); }
            e.stopPropagation(); // prevent row keyboard nav from intercepting
        });
        input.addEventListener('blur', () => { void commit(); });
    }

    private async handleCreateProject(): Promise<void> {
        // One name field at a time; leaving it puts the keyboard back where it was
        if (this.contentEl.querySelector('.ai-organiser-resume-project-name-row')) return;
        const opener = document.activeElement as HTMLElement | null;
        const name = await this.promptProjectName();
        if (!name) { opener?.focus(); return; }
        this.resolve({ action: 'create-project', name });
        this.close();
    }

    private promptProjectName(): Promise<string | null> {
        return new Promise(resolve => {
            const input = document.createElement('input');
            input.type = 'text';
            input.placeholder = this.t.resumeProjectName;
            // Simple inline prompt in modal footer
            const footer = this.contentEl.createDiv({ cls: 'ai-organiser-resume-project-name-row' });
            footer.appendChild(input);

            const createBtn = footer.createEl('button', { text: this.t.resumeProjectCreate, cls: 'mod-cta' });
            const cancelBtn = footer.createEl('button', { text: this.t.resumeProjectCancel });

            const done = (value: string | null) => {
                footer.remove();
                resolve(value);
            };

            createBtn.addEventListener('click', () => done(input.value.trim() || null));
            cancelBtn.addEventListener('click', () => done(null));
            input.addEventListener('keydown', e => {
                if (e.key === 'Enter') done(input.value.trim() || null);
                if (e.key === 'Escape') done(null);
            });
            input.focus();
        });
    }

    private resolve(result: ResumePickerResult): void {
        this.result = result;
        this.resolvePromise?.(result);
    }

    private formatTimeAgo(isoString: string): string {
        const diff = Date.now() - new Date(isoString).getTime();
        const minutes = Math.floor(diff / 60000);
        const hours = Math.floor(minutes / 60);
        const days = Math.floor(hours / 24);
        let time = '';
        if (days > 0) time = `${days}d`;
        else if (hours > 0) time = `${hours}h`;
        else time = `${minutes}m`;
        return this.t.resumeTimeAgo.replace('{time}', time);
    }

    /** The arrows move between the choices; Enter and Space are the buttons' own. */
    private setupKeyboardNav(container: HTMLElement, first?: HTMLElement | null): void {
        // The keyboard starts on the first choice, or on the one asked for
        window.setTimeout(() => (first ?? container.querySelector<HTMLElement>('.ai-organiser-choice-row'))?.focus(), 50);
        container.addEventListener('keydown', (e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            // Only choices that can be seen: not in a closed section, not the one being renamed
            const all = Array.from(container.querySelectorAll<HTMLElement>('.ai-organiser-choice-row'))
                .filter(row => !row.hidden && !row.closest('details:not([open])'));
            const idx = all.indexOf(document.activeElement as HTMLElement);
            e.preventDefault();
            all[e.key === 'ArrowDown' ? Math.min(idx + 1, all.length - 1) : Math.max(idx - 1, 0)]?.focus();
        });
    }
}
