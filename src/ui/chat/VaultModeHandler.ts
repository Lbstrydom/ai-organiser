import { ButtonComponent, Notice } from 'obsidian';
import { RAGService } from '../../services/ragService';
import { searchProblem } from '../../services/embeddings/embeddingUnavailable';
import { INDEX_SCHEMA_VERSION } from '../../services/vector/types';
import { buildVaultFallbackPrompt } from '../../services/prompts';
import { foundPagePictures } from '../../services/visualEmbedding/foundPagePictures';
import { FolderScopePickerModal } from '../modals/FolderScopePickerModal';
import type { ChatModeHandler, ModalContext, SendResult } from './ChatModeHandler';
import type { Translations } from '../../i18n/types';

export class VaultModeHandler implements ChatModeHandler {
    readonly mode = 'vault' as const;
    private ragService: RAGService | null = null;
    private toldAboutPictures = false;
    /** The entire vault until the person picks a folder, whatever note is open. */
    private folderScope: string | null = null;
    private offerEntireVault = false;
    private contextPanelContainer: HTMLElement | null = null;
    private onContextUpdateCallback?: () => void;

    private notify(message: string, duration?: number): Notice {
        return new Notice(message, duration);
    }

    private ensureRagService(ctx: ModalContext): RAGService | null {
        if (!ctx.plugin.vectorStore) return null;
        this.ragService ??= new RAGService(
            ctx.plugin.vectorStore,
            ctx.plugin.settings,
            ctx.plugin.embeddingService,
            // Phase 7: visual evidence in vault chat (null when the visual lane is down —
            // the service is then byte-identical to text-only RAG).
            ctx.plugin.visualRetrieval,
        );
        return this.ragService;
    }

    isAvailable(ctx: ModalContext): boolean {
        return !!ctx.plugin.vectorStore
            && ctx.semanticSearchEnabled
            && ctx.vaultDocCount > 0
            && ctx.hasEmbeddingService;
    }

    unavailableReason(t: Translations): string {
        return t.modals.unifiedChat.vaultUnavailable;
    }

    getIntroMessage(t: Translations): string {
        return t.modals.unifiedChat.introVault;
    }

    getPlaceholder(t: Translations): string {
        return t.modals.unifiedChat.placeholderVault || t.modals.unifiedChat.placeholder;
    }

    setContextUpdateCallback(callback: () => void): void {
        this.onContextUpdateCallback = callback;
    }

    renderContextPanel(container: HTMLElement, ctx: ModalContext): void {
        this.contextPanelContainer = container;

        const t = ctx.plugin.t.modals.unifiedChat;
        const status = t.indexStatus
            .replace('{count}', String(ctx.vaultDocCount))
            .replace('{version}', ctx.vaultIndexVersion || 'unknown');
        container.createEl('div', { cls: 'ai-organiser-chat-context-line', text: status });

        if (ctx.vaultDocCount > 0 && ctx.vaultIndexVersion !== INDEX_SCHEMA_VERSION) {
            container.createEl('div', {
                cls: 'ai-organiser-chat-context-warning',
                text: t.indexOutdated
            });
        }

        // Folder scope indicator + picker button
        const scopeRow = container.createEl('div', { 
            cls: 'ai-organiser-chat-context-line ai-organiser-chat-scope-row' 
        });

        scopeRow.createEl('span', {
            cls: 'ai-organiser-chat-scope-text',
            text: this.getScopeDisplayText(ctx)
        });

        new ButtonComponent(scopeRow)
            .setButtonText(this.folderScope 
                ? t.changeScopeButton 
                : t.scopeToFolderButton)
            .setClass('ai-organiser-chat-scope-btn')
            .onClick(() => this.showFolderPicker(ctx));

        if (this.offerEntireVault && this.folderScope) {
            new ButtonComponent(scopeRow)
                .setButtonText(t.searchEntireVaultButton)
                .setClass('ai-organiser-chat-scope-btn')
                .onClick(() => this.chooseScope(ctx, null));
        }
    }

    private chooseScope(ctx: ModalContext, folderPath: string | null): void {
        this.folderScope = folderPath && folderPath !== '/' ? folderPath : null;
        this.offerEntireVault = false;
        this.rerenderContextPanel(ctx);
    }

    private getScopeDisplayText(ctx: ModalContext): string {
        const t = ctx.fullPlugin.t.modals.unifiedChat;
        if (!this.folderScope) {
            return t.scopeEntireVault;
        }
        // Show last folder name for brevity
        const parts = this.folderScope.split('/');
        const folderName = parts[parts.length - 1] || this.folderScope;
        return t.scopeFolder.replace('{folder}', folderName);
    }

    private showFolderPicker(ctx: ModalContext): void {
        const t = ctx.fullPlugin.t.modals.folderScopePicker;
        new FolderScopePickerModal(ctx.app, ctx.fullPlugin, {
            title: t?.title || 'Select Folder Scope',
            description: 'Limit vault search to a specific folder and its subfolders',
            allowSkip: true,
            defaultFolder: this.folderScope || undefined,
            onSelect: (folderPath: string | null) => this.chooseScope(ctx, folderPath)
        }).open();
    }

    private rerenderContextPanel(ctx: ModalContext): void {
        if (!this.contextPanelContainer) return;
        this.contextPanelContainer.empty();
        this.renderContextPanel(this.contextPanelContainer, ctx);
        // Notify parent to update if callback provided
        this.onContextUpdateCallback?.();
    }

    async buildPrompt(query: string, history: string, ctx: ModalContext): Promise<SendResult> {
        const t = ctx.plugin.t.modals.unifiedChat;

        if (!ctx.plugin.embeddingService) {
            return {
                prompt: buildVaultFallbackPrompt(query, history),
                systemNotice: t.embeddingMissing
            };
        }

        const ragService = this.ensureRagService(ctx);
        if (!ragService) {
            return {
                prompt: buildVaultFallbackPrompt(query, history),
                systemNotice: t.vaultUnavailable
            };
        }

        const problem = searchProblem(ctx.fullPlugin, t.embeddingMissing);
        if (problem) return { prompt: buildVaultFallbackPrompt(query, history), systemNotice: problem };

        const metadata = await ctx.plugin.vectorStore?.getMetadata();
        const docCount = metadata?.totalDocuments ?? 0;
        if (docCount === 0) {
            return {
                prompt: buildVaultFallbackPrompt(query, history),
                systemNotice: t.noContextFallback
            };
        }

        const statusNotice = new Notice(t.searchingContext, 0);
        
        // As it was asked: the person can choose another folder while the search runs.
        const scope = this.folderScope;
        const context = await ragService.retrieveContext(
            query,
            undefined,
            {
                maxChunks: ctx.plugin.settings.ragContextChunks || 5,
                minSimilarity: 0.5,
                folderScope: scope || undefined
            }
        );
        
        statusNotice.hide();

        // A question can be answered by a page alone, with no note text found.
        const pages = context.items?.filter((item) => item.kind === 'attachment-page').length ?? 0;
        // A folder that gives next to nothing: offer the rest of the vault.
        const little = !!scope && context.totalChunks + pages < 2;
        if (scope === this.folderScope && little !== this.offerEntireVault) {
            this.offerEntireVault = little;
            this.rerenderContextPanel(ctx);
        }
        const offer = little ? t.littleInFolder.replace('{folder}', scope ?? '') : undefined;
        if (context.totalChunks > 0 || pages > 0) {
            this.notify(
                t.foundChunks
                    .replace('{count}', String(context.totalChunks + pages))
                    .replace('{sources}', String(context.sources.length)),
                3000
            );
            const historySection = history
                ? `\n<conversation_history>\n${history}\n</conversation_history>\n`
                : '';
            const scopeNote = scope
                ? ` Results are limited to the "${scope}/" folder and its subfolders.`
                : '';
            const systemPrompt = `You are a helpful assistant that answers questions based on the user's personal knowledge vault.${scopeNote}${historySection}`;
            const { pictures, heldBack } = await foundPagePictures(ctx.fullPlugin, context.items);
            const tell = heldBack && !this.toldAboutPictures;
            this.toldAboutPictures ||= heldBack;
            return {
                prompt: ragService.buildRAGPrompt(query, context, systemPrompt),
                sources: context.sources,
                ...(pictures.length > 0 ? { pictures } : {}),
                ...(offer || tell ? { systemNotice: [offer, tell ? t.pageSentAsText : ''].filter(Boolean).join(' ') } : {}),
            };
        }
        // The first question of a session can be what shows that another model made the index.
        return {
            prompt: buildVaultFallbackPrompt(query, history),
            systemNotice: searchProblem(ctx.fullPlugin, t.embeddingMissing) ?? offer ?? t.noContextFallback
        };
    }

    getActionDescriptors(_t: Translations): [] {
        return [];
    }

    dispose(): void {
        this.contextPanelContainer = null;
        this.onContextUpdateCallback = undefined;
    }
}
