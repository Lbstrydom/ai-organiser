import { isKeptOutOfSearch } from '../../core/settings';
import { App, Modal, Notice, TFile } from 'obsidian';
import { toModelText } from '../../utils/excalidrawContent';
import { logger } from '../../utils/logger';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import type AIOrganiserPlugin from '../../main';
import { RAGService } from '../../services/ragService';
import { isFeatureEnabled } from '../../services/featureService';
import { searchProblem } from '../../services/embeddings/embeddingUnavailable';
import { SearchResult } from '../../services/vector/types';

export class RelatedNotesModal extends Modal {
    private plugin: AIOrganiserPlugin;
    private ragService: RAGService | null = null;
    private results: SearchResult[] = [];
    private statusEl: HTMLElement | null = null;
    private listEl: HTMLElement | null = null;
    private folderScope: string | null = null;
    /** Bumped by every fetch and on close: only the newest request may write to the window. */
    private requestGeneration = 0;

    /** `note`: the note the window is about, taken when it was asked for. */
    constructor(app: App, plugin: AIOrganiserPlugin, private readonly note: TFile | null = app.workspace.getActiveFile()) {
        super(app);
        this.plugin = plugin;
        this.initializeRAGService();
        this.titleEl.setText(this.plugin.t.commands.showRelatedNotes);
    }

    private initializeRAGService(): void {
        if (this.plugin.vectorStore && isFeatureEnabled(this.plugin.settings, 'semantic-search')) {
            this.ragService = new RAGService(
                this.plugin.vectorStore,
                this.plugin.settings,
                this.plugin.embeddingService
            );
        }
    }

    private normalizeFolderPath(path: string | undefined | null): string | null {
        if (!path || path === '/' || path === '') return null;
        return path;
    }

    async onOpen(): Promise<void> {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('ai-organiser-related-notes-modal');

        // Derive initial folder scope from active file
        const currentFile = this.note;
        this.folderScope = this.normalizeFolderPath(currentFile?.parent?.path);

        const header = contentEl.createDiv({ cls: 'ai-organiser-related-notes-header' });
        header.createEl('h3', { text: this.plugin.t.commands.showRelatedNotes });

        // Scope toggle + refresh in a controls row
        const controls = header.createDiv({ cls: 'ai-organiser-related-notes-modal-controls' });

        const t = this.plugin.t?.modals?.relatedNotes;

        // Scope toggle buttons
        const scopeGroup = controls.createDiv({ cls: 'ai-organiser-related-notes-scope-toggle' });

        const isRootLevel = this.folderScope === null;

        const folderBtn = scopeGroup.createEl('button', {
            text: t?.scopeFolder || 'This folder',
            cls: !isRootLevel ? 'mod-cta' : ''
        });
        if (isRootLevel) {
            folderBtn.disabled = true;
            folderBtn.title = 'Note is at vault root — no parent folder';
        }
        const vaultBtn = scopeGroup.createEl('button', {
            text: t?.scopeAllNotes || 'All notes',
            cls: isRootLevel ? 'mod-cta' : ''
        });

        folderBtn.addEventListener('click', () => {
            const scope = this.normalizeFolderPath(this.note?.parent?.path);
            if (scope === null) return; // Root-level — no-op
            this.folderScope = scope;
            folderBtn.addClass('mod-cta');
            vaultBtn.removeClass('mod-cta');
            void this.fetchRelatedNotes();
        });

        vaultBtn.addEventListener('click', () => {
            this.folderScope = null;
            vaultBtn.addClass('mod-cta');
            folderBtn.removeClass('mod-cta');
            void this.fetchRelatedNotes();
        });

        const refreshButton = controls.createEl('button', {
            cls: 'mod-cta',
            text: t?.refresh || 'Refresh'
        });
        refreshButton.addEventListener('click', () => { void (async () => {
            refreshButton.disabled = true;
            await this.fetchRelatedNotes();
            refreshButton.disabled = false;
        })(); });

        this.statusEl = contentEl.createDiv({ cls: 'ai-organiser-related-notes-status' });
        this.listEl = contentEl.createEl('ul', { cls: 'ai-organiser-related-notes-list' });

        await this.fetchRelatedNotes();
    }

    onClose(): void {
        this.requestGeneration++;
        this.contentEl.empty();
    }

    private async fetchRelatedNotes(): Promise<void> {
        if (!this.statusEl || !this.listEl) {
            return;
        }

        const generation = ++this.requestGeneration;
        const superseded = (): boolean => generation !== this.requestGeneration;

        if (!this.ragService) {
            this.initializeRAGService();
        }

        if (!isFeatureEnabled(this.plugin.settings, 'semantic-search')) {
            this.statusEl.setText(this.plugin.t.messages.semanticSearchDisabled);
            this.listEl.empty();
            return;
        }

        const problem = searchProblem(this.plugin, this.plugin.t.messages.vectorStoreFailed);
        if (problem) {
            this.statusEl.setText(problem);
            this.listEl.empty();
            return;
        }

        if (!this.plugin.vectorStore || !this.ragService) {
            this.statusEl.setText(this.plugin.t.messages.vectorStoreFailed);
            this.listEl.empty();
            return;
        }

        const currentFile = this.note;
        if (!currentFile || currentFile.extension !== 'md') {
            this.statusEl.setText(this.plugin.t.messages.noActiveFile);
            this.listEl.empty();
            return;
        }

        this.statusEl.setText(this.plugin.t.messages.findingRelatedNotes);
        this.listEl.empty();

        try {
            const content = toModelText(await this.app.vault.cachedRead(currentFile), currentFile.path);
            if (superseded()) return;
            if (!content.trim()) {
                this.statusEl.setText(this.plugin.t.messages.noContent);
                return;
            }

            const limit = this.plugin.settings.relatedNotesCount || 15;
            const results = await this.ragService.getRelatedNotes(
                currentFile, content, limit,
                { folderScope: this.folderScope }
            );
            if (superseded()) return;
            this.results = results;
            if (this.results.length === 0) {
                // The first search of a session can be what shows that another model made the index.
                this.statusEl.setText(isKeptOutOfSearch(this.plugin.settings, currentFile.path) ? this.plugin.t.messages.relatedKeptOut
                    : searchProblem(this.plugin, this.plugin.t.messages.vectorStoreFailed) ?? this.plugin.t.messages.noRelatedNotes);
                return;
            }

            this.statusEl.setText('');
            this.renderResults();
        } catch (error) {
            logger.error('Search', 'Related notes modal error:', error);
            if (superseded()) return;
            this.statusEl.setText(this.plugin.t.messages.relatedNotesFailed);
            this.listEl.empty();
        }
    }

    private renderResults(): void {
        if (!this.listEl) return;
        this.listEl.empty();

        for (const result of this.results) {
            const itemEl = this.listEl.createEl('li', { cls: 'ai-organiser-related-notes-item' });
            const fileName = result.document.filePath.split('/').pop()?.replace('.md', '') || 'Untitled';
            const linkEl = itemEl.createEl('a', {
                cls: 'ai-organiser-related-notes-link internal-link',
                text: fileName
            });

            linkEl.addEventListener('click', (e) => {
                e.preventDefault();
                void this.openNote(result.document.filePath);
                this.close();
            });
        }
    }

    private async openNote(filePath: string): Promise<void> {
        try {
            const file = this.app.vault.getFileByPath(filePath);
            if (file instanceof TFile) {
                await this.app.workspace.openLinkText(filePath, '', false);
                return;
            }
        } catch (error) {
            logger.error('Search', `Could not open ${filePath}`, error);
        }
        new Notice(formatGuidance(describeError(this.plugin.t, 'note-open-failed')));
    }
}
