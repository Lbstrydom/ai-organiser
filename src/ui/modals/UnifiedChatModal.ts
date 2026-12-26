import { markJob } from '../components/jobNotice';
import { aiErrorText } from '../../services/aiFailure';
import { App, ButtonComponent, Component, MarkdownRenderer, Menu, Modal, Notice, TFile, TextAreaComponent, setIcon } from 'obsidian';
import { keepFieldsNamed } from '../utils/domUtils';
import { logger } from '../../utils/logger';
import { toModelText } from '../../utils/excalidrawContent';
import { enableAutoExpand } from '../../utils/uiUtils';
import { renderProviderBadge } from '../components/providerBadge';
import { formatConversationHistory, formatExportMarkdown } from '../../utils/chatExportUtils';
import { getChatExportFullPath, resolveOutputPath } from '../../core/settings';
import { ensureFolderExists, getAvailableFilePath } from '../../utils/minutesUtils';
import { summarizeText, sendMultimodal, pluginContext } from '../../services/llmFacade';
import { buildProgressIndicator, type ProgressIndicatorHandle } from '../../services/progress/progressIndicatorDom';
import { buildInsertSummaryPrompt, HighlightChatMessage } from '../../services/prompts/highlightChatPrompts';
import { buildChatFileNamePrompt } from '../../services/prompts/chatPrompts';
import { splitIntoBlocks } from '../../utils/highlightExtractor';
import type { ChatMode, ChatModeHandler, ChatPluginContext, ModalContext, UnifiedChatOptions, ActionCallbacks } from '../chat/ChatModeHandler';
import { NoteModeHandler } from '../chat/NoteModeHandler';
import { VaultModeHandler } from '../chat/VaultModeHandler';
import { HighlightModeHandler } from '../chat/HighlightModeHandler';
import { ResearchModeHandler } from '../chat/ResearchModeHandler';
import { FreeChatModeHandler } from '../chat/FreeChatModeHandler';
import { PresentationModeHandler } from '../chat/PresentationModeHandler';
import { getExtendDisplayMs } from '../../services/chat/presentationConstants';
import { ConversationCompactionService } from '../../services/chat/conversationCompactionService';
import { ConversationPersistenceService } from '../../services/chat/conversationPersistenceService';
import { ProjectService } from '../../services/chat/projectService';
import { GlobalMemoryService } from '../../services/chat/globalMemoryService';
import { ChatResumePickerModal } from './ChatResumePickerModal';
import { ChatSearchModal } from './ChatSearchModal';
import { ProjectTreePickerModal } from './ProjectTreePickerModal';
import { ChatSearchService } from '../../services/chat/chatSearchService';
import type { ConversationState } from '../../utils/chatExportUtils';
import { PresentationLayoutController } from '../controllers/PresentationLayoutController';
import { CHATMODE_FEATURE, type FeatureId } from '../../core/features';
import { filterEnabledActions } from '../utils/featureActions';
import { isFeatureEnabled } from '../../services/featureService';


import { replaceSelectionWithBlock } from '../../utils/editorUtils';
import { mainCapabilityModel } from '../../services/azure/azureModelSync';
import { holdNote, type NoteTarget } from '../../services/noteEdit/applyNoteEdit';
import { writeResult } from '../resultWindow';
import { searchProblem } from '../../services/embeddings/embeddingUnavailable';
import { noticeWithSettingsLink } from '../../utils/noticeUtils';
interface ChatMessage {
    role: 'user' | 'assistant' | 'system';
    content: string;
    timestamp: number;
    sources?: string[];
    /** The words say why a try failed: shown, never inserted into a note. */
    failed?: boolean;
}

export function createHistoryMap(): Map<ChatMode, ChatMessage[]> {
    return new Map<ChatMode, ChatMessage[]>([
        ['note', []],
        ['vault', []],
        ['highlight', []],
        ['research', []],
        ['free', []],
        ['presentation', []],
    ]);
}

export function firstAvailableMode(
    ctx: ModalContext,
    handlers: Map<ChatMode, ChatModeHandler>
): ChatMode | null {
    const order: ChatMode[] = ['note', 'highlight', 'vault', 'research', 'free'];
    for (const mode of order) {
        const handler = handlers.get(mode);
        if (handler?.isAvailable(ctx)) return mode;
    }
    return null;
}

export function selectInitialMode(
    ctx: ModalContext,
    handlers: Map<ChatMode, ChatModeHandler>
): ChatMode | null {
    if (ctx.options.initialMode) {
        const handler = handlers.get(ctx.options.initialMode);
        if (handler?.isAvailable(ctx)) return ctx.options.initialMode;
    }

    // The heuristic 'highlight' picks must route through the SAME availability
    // contract as every other branch (audit M11) — `isAvailable(ctx)` also covers
    // the feature gate (when `smart-note` is off the handler isn't in the map, so
    // `?.isAvailable` is undefined → falls through to a present mode; Gemini-R9-G1).
    const highlightAvailable = handlers.get('highlight')?.isAvailable(ctx) ?? false;
    if (ctx.options.editorSelection?.trim() && highlightAvailable) {
        return 'highlight';
    }

    if (ctx.options.noteContent && highlightAvailable) {
        const blocks = splitIntoBlocks(ctx.options.noteContent);
        if (blocks.some(b => b.hasHighlight)) return 'highlight';
    }

    if (handlers.get('vault')?.isAvailable(ctx)) return 'vault';

    if (handlers.get('note')?.isAvailable(ctx)) return 'note';

    if (handlers.get('free')?.isAvailable(ctx)) return 'free';

    return firstAvailableMode(ctx, handlers);
}

export function nextGeneration(current: number): number {
    return current + 1;
}

export function isStaleGeneration(expected: number, current: number): boolean {
    return expected !== current;
}

export class UnifiedChatModal extends Modal {
    private readonly plugin: ChatPluginContext;
    private readonly options: UnifiedChatOptions;

    private handlers = new Map<ChatMode, ChatModeHandler>();
    private activeMode: ChatMode | null = null;
    private readonly historyMap = createHistoryMap();
    private ctx!: ModalContext;

    private requestGeneration = 0;
    private isProcessing = false;
    private earlierButton?: HTMLButtonElement;
    /** One talk is being put in another's place: nothing is sent or switched until it is there. */
    private changingTalk = false;
    /** A handler's button action is running; `sendNext` is what it wants sent when it ends. */
    private actionRunning = false;
    private sendNext?: string;

    private modeBarEl?: HTMLElement;
    private contextEl?: HTMLElement;
    private chatContainer?: HTMLElement;
    private inputRowEl?: HTMLElement;
    private inputArea?: TextAreaComponent;
    private sendButton?: ButtonComponent;
    private actionsEl?: HTMLElement;
    private layoutController?: PresentationLayoutController;
    /** Shared waiting indicator (waiting-state-ux) — replaces the bespoke
     *  thinking-indicator DOM with the SSOT builder used by ProgressReporter too. */
    private thinkingHandle?: ProgressIndicatorHandle;

    private component?: Component;
    /** The note that was open when the window opened: a tab can be given another note while the AI works. */
    private heldNote: NoteTarget | null = null;

    private compactionService?: ConversationCompactionService;
    private persistenceService?: ConversationPersistenceService;
    private projectService?: ProjectService;
    private globalMemoryService?: GlobalMemoryService;
    private activeProjectId?: string;
    private modeCreatedAt = new Map<ChatMode, string>();
    private freeChatHandler?: FreeChatModeHandler;
    private presentationHandler?: PresentationModeHandler;
    /** User-defined conversation title — overrides auto-derived first-message title. */
    private customTitle?: string;
    /** Unsubscribe from provider-profile changes (badge re-render, R2-M4). */
    private profileChangeUnsub?: () => void;

    constructor(app: App, plugin: ChatPluginContext, options: UnifiedChatOptions) {
        super(app);
        this.plugin = plugin;
        this.options = options;
        this.titleEl.setText(this.plugin.t.modals.unifiedChat.title);
        markJob(this.titleEl, 'chat');
    }

    private notify(message: string, duration?: number): Notice {
        return new Notice(message, duration);
    }

    async onOpen(): Promise<void> {
        keepFieldsNamed(this.contentEl);
        this.contentEl.empty();
        this.modalEl.addClass('ai-organiser-chat-modal');
        this.contentEl.addClass('ai-organiser-chat-modal-content');

        // Add rename icon in the modal header alongside the title (persistence only)
        if (this.plugin.settings.enableChatPersistence) {
            this.addRenameTitleButton();
        }

        // Cache editor reference before modal takes focus
        this.heldNote = holdNote(this.app, this.app.workspace.activeEditor);
        // The note of the text the window was given, taken before the first wait
        const noteFile = this.options.attachFile ? undefined : this.app.workspace.getActiveFile() ?? undefined;

        // Initialize persistence and project services
        // Audit R1 H4: serialize pruning BEFORE the resume picker reads
        // `listRecent()` — otherwise a just-expired conversation could be
        // deleted mid-read and produce a phantom entry in the picker, or
        // worse be "resumed" onto a file that was just unlinked.
        let prunePromise: Promise<unknown> | null = null;
        if (this.plugin.settings.enableChatPersistence) {
            this.persistenceService = new ConversationPersistenceService(this.app, this.plugin.settings);
            prunePromise = this.persistenceService
                .pruneOldConversations(this.plugin.settings.chatRetentionDays)
                .catch((e: unknown) => {
                    // Don't block bootstrap on prune failure; log + continue.
                    logger.warn('UnifiedChat', 'pruneOldConversations failed', e);
                });
        }
        this.projectService = new ProjectService(this.app, this.plugin.settings);
        this.globalMemoryService = new GlobalMemoryService(this.app, this.plugin.settings);

        this.ctx = await this.buildContext(noteFile);
        const researchHandler = new ResearchModeHandler(this.plugin as unknown as import('../../main').default);
        researchHandler.setFillInputCallback((text: string) => {
            if (this.inputArea) {
                this.inputArea.setValue(text);
                this.inputArea.inputEl.focus();
            }
        });
        this.freeChatHandler = new FreeChatModeHandler(this.app, {
            onModelChange: (model: string) => {
                this.compactionService?.updateModel(model);
            },
            // In turn: two documents that end together would each ask for a project and make one.
            onProjectIndexRequest: (req) => {
                this.projectIndexing = this.projectIndexing.then(() => this.handleProjectIndexRequest(req))
                    .catch((e: unknown) => logger.warn('Chat', 'An indexed document could not be saved to the project', e));
            },
        });
        if (this.plugin.embeddingService) {
            this.freeChatHandler.setEmbeddingService(this.plugin.embeddingService);
        }
        this.freeChatHandler.setProjectService(this.projectService);
        // Feature-gate the chat-mode entries (FT-2 5th site / R3-H3). Each entry
        // carries its owning feature from CHATMODE_FEATURE (the SSOT — note/vault/free
        // are unmapped → always present) and is dropped via the shared
        // `filterEnabledActions` helper (FT-13) when that feature is disabled.
        const modeEntries: Array<{ mode: ChatMode; handler: ChatModeHandler; feature?: FeatureId }> = [
            { mode: 'note', handler: new NoteModeHandler(), feature: CHATMODE_FEATURE['note'] },
            { mode: 'vault', handler: new VaultModeHandler(), feature: CHATMODE_FEATURE['vault'] },
            { mode: 'highlight', handler: new HighlightModeHandler(() => this.updateInputAndActions()), feature: CHATMODE_FEATURE['highlight'] },
            { mode: 'research', handler: researchHandler, feature: CHATMODE_FEATURE['research'] },
            { mode: 'free', handler: this.freeChatHandler, feature: CHATMODE_FEATURE['free'] },
            { mode: 'presentation', handler: new PresentationModeHandler({
                refreshInput: () => this.updateInputState(),
                send: (text) => this.sendForPerson(text),
                ...(this.persistenceService ? { openSaved: () => void this.openSavedPresentations() } : {}),
            }), feature: CHATMODE_FEATURE['presentation'] },
        ];
        this.handlers = new Map<ChatMode, ChatModeHandler>(
            filterEnabledActions(modeEntries, this.plugin.settings).map((e) => [e.mode, e.handler]),
        );
        this.presentationHandler = this.handlers.get('presentation') as PresentationModeHandler | undefined;

        // Load global memory
        if (this.globalMemoryService) {
            const globalMemory = await this.globalMemoryService.loadMemory();
            this.freeChatHandler?.setGlobalMemory(globalMemory);
        }

        // Initialize compaction service
        this.compactionService = new ConversationCompactionService({
            provider: this.plugin.settings.cloudServiceType,
            model: mainCapabilityModel(this.plugin.settings),
            summarize: async (prompt: string) => summarizeText(pluginContext(this.plugin), prompt),
        });

        // Show resume picker if persistence is enabled and data exists.
        // H4: await pruning first so the picker's listRecent() never races
        // with a concurrent delete of an expired conversation.
        if (prunePromise) await prunePromise;
        let resumedMode: ChatMode | null = null;
        // A direct build-from-outline action (B3) bypasses the resume picker — it's a
        // one-shot command that opens straight into slides and builds them. So does
        // Create slides: it opens on the create panel, which offers Saved presentations.
        const opensSlides = !!this.options.buildStorylineNotePath || this.options.initialMode === 'presentation';
        // Opened about one file: an earlier conversation is about something else
        const { attachFile, startNew } = this.options;
        if (this.persistenceService && this.projectService && !opensSlides && !attachFile && !startNew) {
            const resumeResult = await this.showResumePicker();
            if (resumeResult?.action === 'resume') {
                resumedMode = await this.resumeConversation(resumeResult.filePath);
            } else if (resumeResult?.action === 'new' && resumeResult.initialMode) {
                resumedMode = resumeResult.initialMode;
            } else if (resumeResult?.action === 'new-in-project' && resumeResult.projectId) {
                await this.loadProjectContext(resumeResult.projectId);
                resumedMode = 'free';
            } else if (resumeResult?.action === 'create-project' && resumeResult.name) {
                const id = await this.projectService.createProject(resumeResult.name);
                this.persistenceService?.startNew('free');
                await this.loadProjectContext(id);
                resumedMode = 'free';
            }
        }

        const initialMode = resumedMode ?? selectInitialMode(this.ctx, this.handlers);
        if (this.options.only && initialMode !== this.options.initialMode) {
            this.close();
            const t = this.plugin.t.modals.unifiedChat;
            noticeWithSettingsLink(this.ctx.fullPlugin, searchProblem(this.ctx.fullPlugin, t.embeddingMissing) ?? t.vaultUnavailable);
            return;
        }
        if (!initialMode) {
            this.renderEmptyState();
            return;
        }

        const requested = this.options.initialMode;
        if (requested && requested !== initialMode) {
            this.showFallbackNotice(requested);
        }

        this.activeMode = initialMode;
        this.ensureIntroMessage(initialMode);
        this.renderShell();
        this.renderAll();

        if (attachFile && this.freeChatHandler) {
            const reading = this.notify(this.plugin.t.messages.readingFile.replace('{name}', () => attachFile.name), 0);
            void this.freeChatHandler.attachVaultFile(attachFile, this.ctx, { notify: (message) => this.notify(message) }).finally(() => reading.hide());
        }

        // B3: rebuild a deck from a saved storyline note, then re-render so the
        // canvas mounts with the new deck. Contained (never rejects).
        const storylinePath = this.options.buildStorylineNotePath;
        if (storylinePath && this.activeMode === 'presentation' && this.presentationHandler) {
            void this.presentationHandler.buildFromStorylineNote(this.ctx, storylinePath)
                .then(() => this.renderAll());
        }

        // Re-render the mode-bar (incl. the trust badge) when the provider
        // profile changes while the modal is open (R2-M4).
        const fullPlugin = this.plugin as unknown as import('../../main').default;
        this.profileChangeUnsub = fullPlugin.onProfileChange(() => this.renderModeBar());
    }

    onClose(): void {
        this.profileChangeUnsub?.();
        this.profileChangeUnsub = undefined;
        this.closeOpenReply();
        if (this.plugin.settings.enableChatPersistence && this.persistenceService) {
            void this.persistenceService.saveNow(this.buildConversationState());
        }
        this.persistenceService?.cancelAllPending();
        this.compactionService?.resetAll();
        this.requestGeneration = nextGeneration(this.requestGeneration);
        this.component?.unload();
        for (const handler of this.handlers.values()) {
            handler.dispose();
        }
        this.layoutController?.dispose();
        this.contentEl.empty();
    }

    private async buildContext(noteFile: TFile | undefined): Promise<ModalContext> {
        const metadata = await this.plugin.vectorStore?.getMetadata();
        return {
            app: this.app,
            plugin: this.plugin,
            fullPlugin: this.plugin as unknown as import('../../main').default, // Cast to full plugin type
            options: {
                ...this.options,
                // The note as the person's own text: without what is kept for later
                ...(this.options.noteContent ? { noteContent: toModelText(this.options.noteContent) } : {}),
                noteFile
            },
            vaultDocCount: metadata?.totalDocuments ?? 0,
            vaultIndexVersion: metadata?.version ?? 'unknown',
            hasEmbeddingService: !!this.plugin.embeddingService,
            semanticSearchEnabled: isFeatureEnabled(this.plugin.settings, 'semantic-search')
        };
    }

    private renderShell(): void {
        this.modeBarEl = this.contentEl.createDiv({ cls: 'ai-organiser-chat-mode-bar' });
        this.contextEl = this.contentEl.createDiv({ cls: 'ai-organiser-chat-context' });
        this.chatContainer = this.contentEl.createDiv({ cls: 'ai-organiser-chat-area' });

        const inputRow = this.contentEl.createDiv({ cls: 'ai-organiser-chat-input-row' });
        this.inputRowEl = inputRow;
        this.inputArea = new TextAreaComponent(inputRow);
        this.inputArea.setPlaceholder(this.getActiveHandler().getPlaceholder(this.plugin.t));
        this.inputArea.inputEl.rows = 4;
        this.inputArea.inputEl.spellcheck = true;

        // Auto-expand textarea as user types (up to max-height in CSS)
        enableAutoExpand(this.inputArea.inputEl);

        this.inputArea.inputEl.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void this.handleSend();
            }
        });

        this.sendButton = new ButtonComponent(inputRow)
            .setIcon('arrow-up')
            .setTooltip(this.plugin.t.modals.unifiedChat.send)
            // Send is the PRIMARY action in every chat mode — make it the visual
            // CTA so emphasis lands here, not on a secondary action-bar button.
            .setCta()
            .onClick(() => void this.handleSend());

        this.actionsEl = this.contentEl.createDiv({ cls: 'ai-organiser-chat-actions' });

        // Slides side-rail workspace controller. Owns the marker class + rail
        // reparent + resize/collapse; presentation-only, inert in other modes.
        this.layoutController = new PresentationLayoutController({
            contentEl: this.contentEl,
            chatAreaEl: this.chatContainer,
            inputRowEl: inputRow,
            getLayout: () => this.plugin.settings.presLayout,
            persistLayout: async (next) => {
                this.plugin.settings.presLayout = next;
                await (this.plugin as unknown as import('../../main').default).saveSettings();
            },
            labels: () => this.plugin.t.presentationLayout,
        });
    }

    private renderAll(): void {
        this.renderModeBar();
        this.renderContextPanel();
        this.renderMessages();
        this.renderActionsBar();
        this.updateInputState();
    }

    private renderModeBar(): void {
        if (!this.modeBarEl || !this.activeMode) return;
        this.modeBarEl.empty();

        const t = this.plugin.t.modals.unifiedChat;
        const modes: Array<{ mode: ChatMode; label: string }> = [
            { mode: 'note', label: t.modeNote },
            { mode: 'vault', label: t.modeVault },
            { mode: 'highlight', label: t.modeHighlight },
            { mode: 'research', label: (t as Record<string, string>).modeResearch || 'Research' },
            { mode: 'free', label: t.modeFree },
            { mode: 'presentation', label: t.modePresentation },
        ];

        for (const { mode, label } of modes) {
            const handler = this.handlers.get(mode);
            if (!handler) continue;

            const available = handler.isAvailable(this.ctx);
            const button = this.modeBarEl.createEl('button', {
                cls: 'ai-organiser-chat-mode-tab',
                text: label
            });

            if (mode === this.activeMode) {
                button.addClass('ai-organiser-chat-mode-tab-active');
            }

            if (available) {
                button.addEventListener('click', () => this.switchMode(mode));
            } else {
                button.addClass('ai-organiser-chat-mode-tab-disabled');
                button.setAttr('title', handler.unavailableReason(this.plugin.t));
                button.setAttr('disabled', 'true');
            }
        }

        // A grey tab says why in words: a title is not shown on a phone
        const why = modes.flatMap(({ mode, label }) => { const h = this.handlers.get(mode); return h && !h.isAvailable(this.ctx) ? [`${label}: ${h.unavailableReason(this.plugin.t)}`] : []; });

        // Search button
        const searchBtn = this.modeBarEl.createEl('button', {
            cls: 'ai-organiser-chat-mode-tab',
            attr: { 'aria-label': 'Search conversations' },
        });
        setIcon(searchBtn, 'search');
        searchBtn.addEventListener('click', () => this.openChatSearch());

        // The window opens on what was chosen; what was said before is one press away
        // Only where chats are kept: otherwise the talk that is open could not be saved first
        this.earlierButton = undefined;
        if (this.persistenceService && this.projectService && this.plugin.settings.enableChatPersistence) {
            this.earlierButton = this.modeBarEl.createEl('button', { cls: 'ai-organiser-chat-mode-tab', text: t.earlierChats });
            this.earlierButton.disabled = this.isProcessing;
            this.earlierButton.addEventListener('click', () => void this.openEarlierChats());
        }

        // Provider trust badge (UX §3) — derived from the resolved profile.
        const fullPlugin = this.plugin as unknown as import('../../main').default;
        renderProviderBadge(this.modeBarEl, fullPlugin.providerProfile, this.plugin.t);
        if (why.length) this.modeBarEl.createDiv({ cls: 'ai-organiser-chat-mode-why', text: why.join(' · ') });
    }

    /**
     * The earlier chats and projects, over this window. It stays open, so what is typed stays where it is, unsent,
     * and research results stay. The talk that was open is saved before another one takes its place.
     */
    private async openEarlierChats(): Promise<void> {
        if (this.isProcessing || !this.persistenceService || !this.projectService) return;
        const modal = new ChatResumePickerModal(
            this.app, this.persistenceService, this.projectService, this.plugin.settings,
            this.plugin.t.modals.unifiedChat, false, true,
        );
        modal.open();
        const result = await modal.waitForResult();
        // Asked again: a send may have started while the list was open
        if ((result?.action !== 'resume' && result?.action !== 'new-in-project') || this.isProcessing || this.changingTalk) return;
        this.changingTalk = true;
        const title = this.customTitle;
        try {
            if (this.getActiveHistory().some(msg => msg.role === 'user')) {
                await this.persistenceService.saveNow(this.buildConversationState());
            }
            if (result.action === 'new-in-project') {
                // Loaded first: if that fails, the talk has not been touched
                await this.loadProjectContext(result.projectId);
                this.persistenceService.startNew('free');
                this.historyMap.get('free')?.splice(0);
                this.activeMode = 'free';
                this.ensureIntroMessage('free');
            } else {
                // A name given to the talk that was open is not the next one's
                this.customTitle = undefined;
                const mode = await this.resumeConversation(result.filePath);
                if (!mode) throw new Error('the chat could not be read');
                this.activeMode = mode;
            }
        } catch (e) {
            // The talk that is still open keeps the name the person gave it
            this.customTitle = title;
            logger.warn('Chat', 'Could not open an earlier chat', e);
            this.notify(this.plugin.t.modals.unifiedChat.earlierChatsFailed);
            return;
        } finally {
            this.changingTalk = false;
        }
        this.renderAll();
    }

    private openChatSearch(): void {
        const searchService = new ChatSearchService(this.app, this.plugin.settings);
        const modal = new ChatSearchModal(this.app, this.plugin.t, searchService, {
            onSelect: (filePath, projectId) => {
                void this.loadConversationFromSearch(filePath, projectId);
            },
        });
        modal.open();
    }

    private async loadConversationFromSearch(filePath: string, projectId?: string): Promise<void> {
        if (projectId) {
            await this.loadProjectContext(projectId);
        }
        const mode = await this.resumeConversation(filePath);
        if (mode && mode !== this.activeMode) {
            this.switchMode(mode);
        }
        this.renderAll();
    }

    private renderContextPanel(): void {
        if (!this.contextEl || !this.activeMode) return;
        this.contextEl.empty();

        const handler = this.getActiveHandler();
        handler.renderContextPanel(this.contextEl, this.ctx);
        this.syncPresentationLayout();
    }

    /** Drive the side-rail layout controller from the active mode + deck state.
     *  Centralised here because renderContextPanel runs after every
     *  renderAll/switchMode/post-generation/project change. Non-presentation
     *  modes (or an empty deck) make the controller restore the stacked layout. */
    private syncPresentationLayout(): void {
        if (!this.layoutController) return;
        const ls = this.activeMode === 'presentation' && this.presentationHandler
            ? this.presentationHandler.getLayoutState()
            : { hasDeck: false, deckVersion: 0, reviewingStoryline: false };
        this.layoutController.sync({
            mode: this.activeMode ?? '',
            hasDeck: ls.hasDeck,
            deckVersion: ls.deckVersion,
            reviewingStoryline: ls.reviewingStoryline,
        });
    }

    private renderMessages(): void {
        if (!this.chatContainer || !this.activeMode) return;
        this.chatContainer.empty();

        this.component?.unload();
        this.component = new Component();
        this.component.load();

        const messages = this.historyMap.get(this.activeMode) || [];

        if (messages.length === 0) {
            this.chatContainer.createDiv({
                cls: 'ai-organiser-chat-empty-state',
                text: this.plugin.t.modals.unifiedChat.startChat
            });
            return;
        }

        for (const message of messages) {
            // Slides mode demotes operational status (Saved / Exported / Polished)
            // to transient toasts — so skip persisted `system` bubbles here. This
            // also cleans up decks whose transcripts were saved before that change.
            // Genuine Slides turns are `user` (instructions) and `assistant` (replies).
            if (this.activeMode === 'presentation' && message.role === 'system') continue;

            const messageEl = this.chatContainer.createDiv({
                cls: `ai-organiser-chat-msg ai-organiser-chat-msg-${message.role}`
            });

            const contentEl = messageEl.createDiv({ cls: 'ai-organiser-chat-msg-content' });
            if (message.role === 'assistant') {
                void MarkdownRenderer.render(this.app, message.content, contentEl, '', this.component);
            } else {
                contentEl.textContent = message.content;
            }

            if (message.sources && message.sources.length > 0) {
                const sourcesEl = messageEl.createDiv({ cls: 'ai-organiser-chat-msg-sources' });
                sourcesEl.createEl('strong', { text: this.plugin.t.modals.unifiedChat.sourcesLabel });
                const listEl = sourcesEl.createEl('ul');
                for (const source of message.sources) {
                    const itemEl = listEl.createEl('li');
                    const linkEl = itemEl.createEl('a', {
                        text: source,
                        cls: 'internal-link'
                    });
                    linkEl.addEventListener('click', (event) => {
                        event.preventDefault();
                        const file = this.app.vault.getFileByPath(source);
                        if (file) {
                            void this.app.workspace.getLeaf().openFile(file);
                        }
                    });
                }
            }

            messageEl.createDiv({
                cls: 'ai-organiser-chat-msg-time',
                text: new Date(message.timestamp).toLocaleTimeString()
            });
        }

        // Re-append the (detached, not destroyed) waiting indicator so it stays
        // pinned to the bottom after the transcript rebuild.
        if (this.thinkingHandle) {
            this.chatContainer.appendChild(this.thinkingHandle.el);
        }

        this.chatContainer.scrollTop = this.chatContainer.scrollHeight;
    }

    private renderActionsBar(): void {
        if (!this.actionsEl || !this.activeMode) return;
        this.actionsEl.empty();

        const t = this.plugin.t.modals.unifiedChat;
        const hasEditor = this.heldNote !== null;
        const lastAnswer = this.getLastAssistantMessage();

        const clearButton = new ButtonComponent(this.actionsEl)
            .setButtonText(t.clear)
            .onClick(() => this.handleClear());

        const insertAnswerButton = new ButtonComponent(this.actionsEl)
            .setButtonText(t.insertLastAnswer)
            .onClick(() => void this.handleInsertLastAnswer());

        if (!hasEditor || !lastAnswer || this.isProcessing) {
            insertAnswerButton.setDisabled(true);
            insertAnswerButton.setTooltip(hasEditor ? t.noAnswerYet : t.noEditor);
        }

        const descriptors = this.getActiveHandler().getActionDescriptors(this.plugin.t);
        for (const descriptor of descriptors) {
            const label = (t as Record<string, string>)[descriptor.labelKey] || descriptor.labelKey;
            const tooltip = (t as Record<string, string>)[descriptor.tooltipKey] || '';
            const choices = descriptor.menu;
            const button = new ButtonComponent(this.actionsEl)
                .setButtonText(label)
                .setTooltip(tooltip)
                .onClick((evt) => {
                    if (!choices?.length) { void this.handleAction(descriptor.id); return; }
                    // A button with choices (Export slides): a short menu, one action per choice.
                    const menu = new Menu();
                    for (const choice of choices) {
                        const choiceLabel = (t as Record<string, string>)[choice.labelKey] || choice.labelKey;
                        menu.addItem((item) => item.setTitle(choiceLabel).onClick(() => void this.handleAction(choice.id)));
                    }
                    menu.showAtMouseEvent(evt);
                });

            if (descriptor.isDefault) {
                button.setCta();
            }

            const needsEditor = descriptor.requiresEditor !== false; // default true
            if (!descriptor.isEnabled || (needsEditor && !hasEditor) || this.isProcessing) {
                button.setDisabled(true);
                button.setTooltip(needsEditor && !hasEditor ? t.noEditor : tooltip);
            }
        }

        const waitNote = this.isProcessing ? this.getActiveHandler().getWaitNote?.(this.plugin.t) : null;
        if (waitNote) this.actionsEl.createDiv({ cls: 'ai-organiser-chat-actions-wait', text: waitNote, attr: { role: 'status' } });

        const exportButton = new ButtonComponent(this.actionsEl)
            .setButtonText(t.export)
            .onClick(() => void this.handleExport());

        if (this.isProcessing) {
            clearButton.setDisabled(true);
            exportButton.setDisabled(true);
        }

        // Project dropdown (Free Chat and Presentation modes)
        if ((this.activeMode === 'free' || this.activeMode === 'presentation') && this.projectService) {
            this.renderProjectDropdown(this.actionsEl);
        }
    }

    /** Append a pencil rename icon to the modal title element. */
    private addRenameTitleButton(): void {
        const t = this.plugin.t.modals.unifiedChat;
        const btn = this.titleEl.createSpan({
            cls: 'ai-organiser-chat-rename-btn',
            attr: { 'aria-label': t.resumeRename },
        });
        setIcon(btn, 'pencil');
        btn.addEventListener('click', () => { void this.showRenamePrompt(); });
    }

    /** Show an inline rename prompt below the modal title. */
    private showRenamePrompt(): void {
        const t = this.plugin.t.modals.unifiedChat;
        // Build a small inline form anchored to the title element
        const overlay = this.modalEl.createDiv({ cls: 'ai-organiser-chat-rename-overlay' });
        const input = overlay.createEl('input', { type: 'text' });
        input.placeholder = t.resumeRenamePlaceholder;
        input.value = this.customTitle ?? '';
        const saveBtn = overlay.createEl('button', { text: t.resumeRenameSave, cls: 'mod-cta' });
        const cancelBtn = overlay.createEl('button', { text: t.resumeRenameCancel });

        const commit = async () => {
            const newTitle = input.value.trim() || undefined;
            this.customTitle = newTitle;
            this.titleEl.childNodes.forEach(n => { if (n.nodeType === Node.TEXT_NODE) n.textContent = newTitle ?? t.title; });
            overlay.remove();
            // Persist immediately if file already exists
            const filePath = this.activeMode ? this.persistenceService?.getCurrentFilePath(this.activeMode) : null;
            if (filePath) {
                await this.persistenceService!.renameConversation(filePath, newTitle ?? '');
            } else {
                this.triggerAutosave();
            }
        };

        const cancel = () => overlay.remove();

        saveBtn.addEventListener('click', () => { void commit(); });
        cancelBtn.addEventListener('click', cancel);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); void commit(); }
            if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        });
        input.focus();
        input.select();
    }

    private renderProjectDropdown(container: HTMLElement): void {
        const t = this.plugin.t.modals.unifiedChat;
        const btn = container.createEl('button', {
            cls: 'ai-organiser-project-dropdown-btn' + (this.activeProjectId ? ' is-active' : ''),
        });
        setIcon(btn, 'folder');
        btn.createSpan({ text: ` ${this.activeProjectId ? (this.freeChatHandler?.getProjectName() ?? t.projectDropdownLabel) : t.projectDropdownLabel} ▾` });
        btn.addEventListener('click', () => this.openProjectTreePicker());
    }

    private openProjectTreePicker(): void {
        if (!this.projectService) return;
        const modal = new ProjectTreePickerModal(
            this.app,
            this.plugin.t,
            this.projectService,
            {
                onSelectProject: (projectId: string) => {
                    void this.switchToProject(projectId);
                },
                onLeaveProject: () => {
                    this.leaveProject();
                },
            },
            this.activeProjectId,
        );
        modal.open();
    }

    private async switchToProject(projectId: string): Promise<void> {
        if (this.plugin.settings.enableChatPersistence && this.persistenceService) {
            void this.persistenceService.saveNow(this.buildConversationState());
            // Clear file handle so next save goes into the new project's folder
            this.persistenceService.startNew(this.activeMode!);
        }
        await this.loadProjectContext(projectId);
        this.renderActionsBar();
        this.renderContextPanel();
    }

    private leaveProject(): void {
        this.activeProjectId = undefined;
        this.freeChatHandler?.clearProjectContext();
        this.presentationHandler?.clearProjectContext();
        // Clear file handle so leaving a project starts a fresh inbox conversation
        this.persistenceService?.startNew(this.activeMode!);
        this.renderActionsBar();
        this.renderContextPanel();
    }

    private async promptProjectName(): Promise<string | null> {
        return new Promise(resolve => {
            const input = document.createElement('input');
            input.type = 'text';
            input.placeholder = this.plugin.t.modals.unifiedChat.resumeProjectName;
            const modal = document.createElement('div');
            modal.className = 'ai-organiser-inline-prompt';
            modal.appendChild(input);
            const ok = document.createElement('button');
            ok.textContent = this.plugin.t.modals.unifiedChat.resumeProjectCreate;
            ok.className = 'mod-cta';
            const cancel = document.createElement('button');
            cancel.textContent = this.plugin.t.modals.unifiedChat.resumeProjectCancel;
            modal.appendChild(ok);
            modal.appendChild(cancel);
            this.contentEl.appendChild(modal);
            const done = (v: string | null) => { modal.remove(); resolve(v); };
            ok.addEventListener('click', () => done(input.value.trim() || null));
            cancel.addEventListener('click', () => done(null));
            input.addEventListener('keydown', e => {
                if (e.key === 'Enter') done(input.value.trim() || null);
                if (e.key === 'Escape') done(null);
            });
            input.focus();
        });
    }

    private async loadProjectContext(projectId: string): Promise<void> {
        if (!this.projectService) return;
        const config = await this.projectService.findProject(projectId);
        if (!config) return;

        this.activeProjectId = projectId;
        this.freeChatHandler?.clearProjectContext();
        this.freeChatHandler?.setProjectContext(config);
        this.presentationHandler?.clearProjectContext();
        this.presentationHandler?.setProjectContext(config);

        // Rehydrate persisted indexed documents — use plugin service OR handler-level
        // auto-bootstrapped service (set during a prior large-file attachment session)
        const embSvc = this.plugin.embeddingService ?? this.freeChatHandler?.getEmbeddingService() ?? null;
        if (embSvc && this.freeChatHandler) {
            const docs = await this.projectService.loadIndexedDocuments(config);
            for (const doc of docs) {
                await this.freeChatHandler.rehydrateIndexedDocument(doc, embSvc);
            }
        }
    }

    private projectIndexing: Promise<void> = Promise.resolve();

    private async handleProjectIndexRequest(req: { fileName: string; extractedText: string; chunkCount: number }): Promise<void> {
        if (!this.projectService) return;

        if (!this.activeProjectId) {
            const name = await this.promptProjectName();
            if (!name) return;
            this.activeProjectId = await this.projectService.createProject(name);
            this.persistenceService?.startNew('free');
            this.freeChatHandler?.setProjectContext(
                (await this.projectService.findProject(this.activeProjectId))
            );
            this.renderActionsBar();
        }

        await this.projectService.saveIndexedDocument(
            this.activeProjectId,
            req.fileName,
            req.extractedText,
            req.chunkCount,
        );
    }

    private updateInputState(): void {
        if (!this.inputArea || !this.sendButton) return;
        const handler = this.getActiveHandler();
        this.inputArea.setPlaceholder(handler.getPlaceholder(this.plugin.t));
        // Send says what it will do where the mode knows (slides: draft an outline or make slides).
        const sendLabel = handler.getSendLabel?.(this.plugin.t) ?? this.plugin.t.modals.unifiedChat.send;
        this.sendButton.setTooltip(sendLabel);
        this.sendButton.buttonEl.setAttribute('aria-label', sendLabel);

        // An answer being made would be dropped by changing talks: it waits, like the other actions
        if (this.earlierButton) this.earlierButton.disabled = this.isProcessing;

        const canSend = this.canSend();
        this.inputArea.setDisabled(this.isProcessing || !canSend);
        this.sendButton.setDisabled(this.isProcessing || !canSend);
    }

    private updateInputAndActions(): void {
        this.updateInputState();
        this.renderActionsBar();
    }

    private canSend(): boolean {
        if (this.activeMode !== 'highlight') return true;
        const handler = this.handlers.get('highlight');
        if (handler instanceof HighlightModeHandler) {
            return handler.getSelectedPassageTexts().length > 0;
        }
        return true;
    }

    private getActiveHandler(): ChatModeHandler {
        if (!this.activeMode) throw new Error('Active mode not set');
        const handler = this.handlers.get(this.activeMode);
        if (!handler) throw new Error('Mode handler not available');
        return handler;
    }

    private getActiveHistory(): ChatMessage[] {
        if (!this.activeMode) return [];
        return this.historyMap.get(this.activeMode) || [];
    }

    private ensureIntroMessage(mode: ChatMode): void {
        const history = this.historyMap.get(mode);
        if (!history || history.length > 0) return;
        const handler = this.handlers.get(mode);
        if (!handler) return;
        history.push({
            role: 'system',
            content: handler.getIntroMessage(this.plugin.t),
            timestamp: Date.now()
        });
    }

    private addMessage(message: ChatMessage): void {
        if (!this.activeMode) return;
        const history = this.historyMap.get(this.activeMode);
        if (!history) return;
        history.push(message);
        this.renderMessages();
        this.renderActionsBar();
    }

    /** Update last assistant message content in-place (for streaming). */
    private updateLastAssistantMessageContent(content: string): void {
        if (!this.activeMode || !this.chatContainer) return;
        const history = this.historyMap.get(this.activeMode);
        if (!history) return;

        // Find last assistant message in history
        const lastAssistant = [...history].reverse().find(m => m.role === 'assistant');
        if (lastAssistant) {
            lastAssistant.content = content;
        } else {
            // No assistant message yet — add one
            history.push({ role: 'assistant', content, timestamp: Date.now() });
        }

        // Find last assistant message element in DOM and re-render its content
        const msgEls = this.chatContainer.querySelectorAll('.ai-organiser-chat-msg-assistant');
        const lastEl = msgEls[msgEls.length - 1];
        if (lastEl) {
            const contentEl = lastEl.querySelector('.ai-organiser-chat-msg-content');
            if (contentEl) {
                contentEl.empty();
                void MarkdownRenderer.render(this.app, content, contentEl as HTMLElement, '', this.component!);
            }
        } else {
            // No DOM element yet — full re-render
            this.renderMessages();
        }
    }

    private switchMode(mode: ChatMode): void {
        if (this.activeMode === mode || this.changingTalk) return;

        this.closeOpenReply();
        // Persist outgoing mode immediately (bypass debounce)
        if (this.activeMode && this.plugin.settings.enableChatPersistence && this.persistenceService) {
            void this.persistenceService.saveNow(this.buildConversationState());
        }

        if (this.isProcessing) {
            // Abort any in-flight streaming on the current handler before switching
            const prevHandler = this.activeMode ? this.handlers.get(this.activeMode) : null;
            prevHandler?.dispose();

            this.requestGeneration = nextGeneration(this.requestGeneration);
            this.hideThinkingIndicator();
            this.isProcessing = false;
            this.notify(this.plugin.t.modals.unifiedChat.requestCancelled);
        }

        this.activeMode = mode;
        this.ensureIntroMessage(mode);
        this.renderAll();
    }

    /** `text`: sent in place of the input (a button that speaks for the person); what is being typed stays. */
    private async handleSend(text?: string): Promise<void> {
        if (this.isProcessing || this.changingTalk || !this.activeMode || !this.inputArea) return;
        const query = text ?? this.inputArea.getValue().trim();
        if (!query) return;

        if (text === undefined) {
            this.inputArea.setValue('');
            // Reset textarea height after clearing
            this.inputArea.inputEl.addClass('ai-organiser-h-auto');
        }

        this.isProcessing = true;
        this.updateInputState();
        this.renderActionsBar();   // the buttons wait as well: they act on what this send may change
        this.showThinkingIndicator();

        this.addMessage({
            role: 'user',
            content: query,
            timestamp: Date.now()
        });

        const gen = this.requestGeneration = nextGeneration(this.requestGeneration);
        let history: string;
        if (this.compactionService && this.activeMode) {
            history = await this.compactionService.formatHistory(this.activeMode, this.getActiveHistory());
            if (isStaleGeneration(gen, this.requestGeneration)) return;
        } else {
            history = formatConversationHistory(this.getActiveHistory());
        }

        // D3: hold the foreground gate for the whole send so background indexing
        // yields while the user's LLM op is in flight (covers all text modes).
        const fullPlugin = this.plugin as unknown as import('../../main').default;
        await fullPlugin.withForeground(async () => {
        try {
            const result = await this.getActiveHandler().buildPrompt(query, history, this.ctx);

            if (isStaleGeneration(gen, this.requestGeneration)) return;

            // Streaming: handler provides a setup callback for progressive updates
            if (result.streamingSetup) {
                await this.handleStreamingResult(result.streamingSetup, gen);
                return;
            }

            // AD-1: directResponse — handler owns LLM orchestration, skip summarizeText
            if (result.directResponse) {
                const cleanedDirectResponse = this.processMemoryMarkers(result.directResponse);
                this.addMessage({
                    role: 'assistant',
                    content: cleanedDirectResponse,
                    timestamp: Date.now(),
                    sources: result.sources,
                });
                this.triggerAutosave();
                return;
            }

            if (!result.prompt) {
                if (result.systemNotice) {
                    this.addMessage({
                        role: 'system',
                        content: result.systemNotice,
                        timestamp: Date.now()
                    });
                }
                return;
            }

            if (result.systemNotice) {
                this.addMessage({
                    role: 'system',
                    content: result.systemNotice,
                    timestamp: Date.now()
                });
            }

            const response = result.pictures?.length
                ? await sendMultimodal(pluginContext(this.plugin), [{ type: 'text', text: result.prompt }, ...result.pictures])
                : await summarizeText(
                    pluginContext(this.plugin),
                    result.prompt,
                    result.stablePrefix ? { stablePrefix: result.stablePrefix } : undefined,
                );

            if (isStaleGeneration(gen, this.requestGeneration)) return;

            if (response.success && response.content) {
                const cleanedContent = this.processMemoryMarkers(response.content);
                this.addMessage({
                    role: 'assistant',
                    content: cleanedContent,
                    timestamp: Date.now(),
                    sources: result.sources
                });
                this.triggerAutosave();
            } else {
                this.addMessage({
                    role: 'assistant',
                    content: response.error || this.plugin.t.modals.unifiedChat.responseFailed,
                    failed: true,
                    timestamp: Date.now()
                });
                this.triggerAutosave();
            }
        } catch (error) {
            if (isStaleGeneration(gen, this.requestGeneration)) return;
            const errorMsg = this.plugin.t.modals.unifiedChat.errorOccurred
                .replace('{error}', aiErrorText(error));
            this.addMessage({
                role: 'assistant',
                content: errorMsg,
                failed: true,
                timestamp: Date.now()
            });
            this.triggerAutosave();
        } finally {
            if (!isStaleGeneration(gen, this.requestGeneration)) {
                this.isProcessing = false;
                this.hideThinkingIndicator();
                this.updateInputState();
                this.renderActionsBar();
                // Phase 1B F11: re-render the context panel so handlers can
                // surface new state (e.g. presentation mode's iframe preview
                // after generation completes). Without this, the deck exists
                // on the handler but is never rendered until the modal
                // closes + reopens.
                this.renderContextPanel();
            }
        }
        });
    }

    private async handleStreamingResult(
        setup: { start: (callbacks: import('../chat/ChatModeHandler').StreamingCallbacks) => Promise<import('../chat/ChatModeHandler').StreamingResult> },
        gen: number,
    ): Promise<void> {
        // Keep the thinking indicator visible until the first real content chunk
        // arrives so handlers can bubble phase transitions during the pre-stream
        // wait (e.g. Claude Web Search runs multiple searches before any token
        // streams; Dr. Chen persona was staring at "Thinking…" for 150s+).
        this.addMessage({ role: 'assistant', content: '', timestamp: Date.now() });
        let firstChunkArrived = false;
        const streamResult = await setup.start({
            updateMessage: (c) => {
                if (isStaleGeneration(gen, this.requestGeneration)) return;
                if (!firstChunkArrived) {
                    firstChunkArrived = true;
                    this.hideThinkingIndicator();
                }
                this.updateLastAssistantMessageContent(c);
            },
            addSystemNotice: (c) => {
                if (!isStaleGeneration(gen, this.requestGeneration)) {
                    this.addMessage({ role: 'system', content: c, timestamp: Date.now() });
                }
            },
            updateThinking: (msg) => {
                if (!isStaleGeneration(gen, this.requestGeneration) && !firstChunkArrived) {
                    this.showThinkingIndicator(msg);
                }
            },
            updateProgressSplit: (slideFragment, elapsedFragment) => {
                if (!isStaleGeneration(gen, this.requestGeneration) && !firstChunkArrived) {
                    this.updateThinkingProgressSplit(slideFragment, elapsedFragment);
                }
            },
            showCancelButton: (onCancel) => {
                if (!isStaleGeneration(gen, this.requestGeneration) && !firstChunkArrived) {
                    this.setThinkingCancel(onCancel);
                }
            },
            requestBudgetExtension: (context) => {
                if (isStaleGeneration(gen, this.requestGeneration)) {
                    // Stale generation: no user-facing cancel notice needed —
                    // the mode switch itself already superseded this stream.
                    return Promise.resolve('auto-dismiss');
                }
                return this.renderBudgetExtendCard({
                    elapsedMs: context.elapsedMs,
                    softBudgetMs: context.softBudgetMs,
                    hardBudgetMs: context.hardBudgetMs,
                    title: context.title,
                    body: context.body,
                    onRegisterCancelHook: context.onRegisterCancelHook,
                });
            },
        });
        if (!firstChunkArrived) this.hideThinkingIndicator();
        // Guard: if mode was switched mid-stream, discard the result
        if (isStaleGeneration(gen, this.requestGeneration)) return;
        this.updateLastAssistantMessageContent(streamResult.finalContent);
        const activeHistory = this.getActiveHistory();
        const lastMsg = activeHistory.at(-1);
        if (lastMsg && streamResult.sources) lastMsg.sources = streamResult.sources;
        this.triggerAutosave();
    }

    private handleClear(): void {
        if (!this.activeMode) return;

        const history = this.historyMap.get(this.activeMode);
        if (!history) return;
        history.length = 0;
        history.push({
            role: 'system',
            content: this.plugin.t.modals.unifiedChat.chatCleared,
            timestamp: Date.now()
        });
        const handler = this.handlers.get(this.activeMode);
        handler?.onClear?.();

        // Persist the CLEARED state (AFTER onClear, so a presentation deck snapshot
        // is already gone — getSerializableState() returns null with no deck) over
        // the current file, THEN start a fresh conversation. Saving BEFORE onClear
        // (the old order) wrote the deck back to disk, and since reopen auto-restores
        // the most-recently-updated conversation, the just-cleared deck reappeared.
        if (this.plugin.settings.enableChatPersistence && this.persistenceService) {
            void this.persistenceService.saveNow(this.buildConversationState());
        }
        this.persistenceService?.startNew(this.activeMode);
        this.compactionService?.reset(this.activeMode);
        this.modeCreatedAt.delete(this.activeMode);

        this.renderMessages();
        this.renderActionsBar();
        // Repaint the context panel so a cleared presentation deck visibly returns
        // to the create form. Previously only messages + the actions bar were
        // re-rendered, so the stale slide preview stayed painted and Clear looked
        // dead even though the deck state had been reset.
        this.renderContextPanel();
    }

    private async handleExport(): Promise<void> {
        if (!this.activeMode) return;

        const messages = this.getActiveHistory();
        const nonSystemMessages = messages.filter(m => m.role !== 'system');
        if (nonSystemMessages.length === 0) {
            this.notify(this.plugin.t.modals.unifiedChat.exportEmpty);
            return;
        }

        const folder = await this.promptExportFolder();
        if (!folder) return;

        const resolvedFolder = resolveOutputPath(this.plugin.settings, folder, 'Chats');
        try {
            await ensureFolderExists(this.app.vault, resolvedFolder);

            const dateStr = new Date().toISOString().slice(0, 10);
            const fileName = await this.generateChatFileName(nonSystemMessages, dateStr);
            const filePath = await getAvailableFilePath(this.app.vault, resolvedFolder, fileName);

            const title = this.buildExportTitle();
            const markdown = formatExportMarkdown(messages, title);

            await this.app.vault.create(filePath, markdown);
            this.notify(this.plugin.t.modals.unifiedChat.exportSuccess.replace('{path}', filePath));
        } catch (error) {
            logger.error('Chat', 'Chat export error:', error);
            this.notify(this.plugin.t.modals.unifiedChat.exportFailed.replace('{error}', (error as Error).message));
        }
    }

    private buildExportTitle(): string {
        const t = this.plugin.t.modals.unifiedChat;
        const dateLabel = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
        const noteTitle = this.options.noteTitle || t.modeNote;

        switch (this.activeMode) {
            case 'vault':
                return t.exportTitleVault.replace('{date}', dateLabel);
            case 'highlight':
                return t.exportTitleHighlight.replace('{date}', dateLabel);
            case 'note':
            default:
                return t.exportTitleNote
                    .replace('{noteTitle}', noteTitle)
                    .replace('{date}', dateLabel);
        }
    }

    private async generateChatFileName(messages: ChatMessage[], dateStr: string): Promise<string> {
        const fallback = `Chat-${dateStr}.md`;
        try {
            const firstUserMsg = messages.find(m => m.role === 'user');
            if (!firstUserMsg) return fallback;

            const prompt = buildChatFileNamePrompt(
                firstUserMsg.content,
                this.activeMode || 'note',
                this.options.noteTitle
            );
            const ctx = pluginContext(this.plugin);
            const result = await summarizeText(ctx, prompt);

            if (result.success && result.content) {
                const slug = result.content
                    .trim()
                    .replaceAll(/[`'"\n\r]/g, '')
                    .toLowerCase()
                    .replaceAll(/[^a-z0-9-]/g, '-')
                    .replaceAll(/-+/g, '-')
                    .replaceAll(/(^-)|(-$)/g, '')
                    .slice(0, 40);
                if (slug.length > 0) return `${slug}_${dateStr}.md`;
            }
        } catch {
            // Silent fallback
        }
        return fallback;
    }

    private async promptExportFolder(): Promise<string | null> {
        const t = this.plugin.t.modals.unifiedChat;
        const { FolderScopePickerModal } = await import('./FolderScopePickerModal');

        // Default to current note's folder, fallback to settings folder
        const activeFile = this.app.workspace.getActiveFile();
        const defaultFolder = activeFile?.parent?.path || getChatExportFullPath(this.plugin.settings);

        return new Promise((resolve) => {
            let resolved = false;
            const modal = new FolderScopePickerModal(
                this.app,
                this.plugin as unknown as import('../../main').default,
                {
                    title: t.exportTitle,
                    allowSkip: false,
                    allowNewFolder: true,
                    confirmButtonText: t.export,
                    defaultFolder,
                    resolvePreview: (path) => resolveOutputPath(this.plugin.settings, path, 'Chats'),
                    onSelect: (folder) => {
                        resolved = true;
                        resolve(folder);
                    }
                }
            );

            const origOnClose = modal.onClose.bind(modal);
            modal.onClose = () => {
                origOnClose();
                if (!resolved) resolve(null);
            };

            modal.open();
        });
    }

    private handleInsertLastAnswer(): void {
        const editor = this.app.workspace.activeEditor?.editor;
        if (!editor) {
            this.notify(this.plugin.t.modals.unifiedChat.noEditor);
            return;
        }

        const lastAnswer = this.getLastAssistantMessage();
        if (!lastAnswer) {
            this.notify(this.plugin.t.modals.unifiedChat.noAnswerYet);
            return;
        }

        if (!replaceSelectionWithBlock(editor, lastAnswer.content)) return;
        this.notify(this.plugin.t.modals.unifiedChat.answerInserted);
    }

    /** What a button says for the person. Sent when its own action has ended: until then the chat is busy and takes no message. */
    private sendForPerson(text: string): void {
        if (this.actionRunning) this.sendNext = text;
        else void this.handleSend(text);
    }

    /** A reply that was still being made when the window closed or the mode changed says so, instead of staying empty. */
    private closeOpenReply(): void {
        if (!this.isProcessing || !this.activeMode) return;
        const last = this.getActiveHistory().at(-1);
        if (last?.role === 'assistant' && !last.content) last.content = this.plugin.t.modals.unifiedChat.generationCancelled;
    }

    private async handleAction(actionId: string): Promise<void> {
        // One thing at a time: a button drawn before a send began must not act on what that send is changing.
        if (this.isProcessing || this.changingTalk) return;
        // AD-2: delegate to handler if it owns actions
        const handler = this.getActiveHandler();
        if (handler.handleAction) {
            // Sync modal processing state to prevent concurrent sends/clears during handler actions
            const gen = this.requestGeneration;
            this.isProcessing = true;
            this.actionRunning = true;
            this.updateInputState();
            this.renderActionsBar();
            const callbacks: ActionCallbacks = {
                addAssistantMessage: (content) => this.addMessage({
                    role: 'assistant', content, timestamp: Date.now(),
                }),
                addSystemNotice: (content) => this.addMessage({
                    role: 'system', content, timestamp: Date.now(),
                }),
                showThinking: (msg) => this.showThinkingIndicator(msg),
                hideThinking: () => this.hideThinkingIndicator(),
                rerenderActions: () => this.renderActionsBar(),
                rerenderContext: () => this.renderContextPanel(),
                getNote: () => this.heldNote,
                notify: (msg) => this.notify(msg),
                closeModal: () => this.close(),
            };
            try {
                await handler.handleAction(actionId, this.ctx, callbacks);
            } finally {
                const next = this.sendNext;
                this.sendNext = undefined;
                this.actionRunning = false;
                // After a mode change or a close, what runs now is not this action's to release
                if (!isStaleGeneration(gen, this.requestGeneration)) {
                    this.isProcessing = false;
                    this.updateInputState();
                    this.renderActionsBar();
                    if (next !== undefined) void this.handleSend(next);
                }
                this.triggerAutosave();
            }
            return;
        }
        // Legacy fallback for highlight mode
        if (actionId !== 'insert-summary') return;
        await this.handleInsertSummary();
    }

    private async handleInsertSummary(): Promise<void> {
        const into = this.heldNote;
        if (!into) {
            this.notify(this.plugin.t.modals.unifiedChat.noEditor);
            return;
        }

        const handler = this.handlers.get('highlight');
        if (!(handler instanceof HighlightModeHandler)) return;

        const selectedPassages = handler.getSelectedPassageTexts();
        if (selectedPassages.length === 0) {
            this.notify(this.plugin.t.modals.unifiedChat.noPassagesSelected);
            return;
        }

        const gen = this.requestGeneration = nextGeneration(this.requestGeneration);
        this.isProcessing = true;
        this.updateInputState();
        this.showThinkingIndicator();

        try {
            const history = this.getActiveHistory()
                .filter(m => m.role === 'user' || m.role === 'assistant')
                .map(m => ({ role: m.role as HighlightChatMessage['role'], content: m.content }));
            const noteTitle = this.options.noteTitle || this.plugin.t.modals.unifiedChat.modeHighlight;

            const prompt = buildInsertSummaryPrompt(selectedPassages, history, noteTitle);
            const response = await summarizeText(pluginContext(this.plugin), prompt);

            if (isStaleGeneration(gen, this.requestGeneration)) return;

            if (response.success && response.content) {
                const text = response.content;
                await writeResult(this.plugin as unknown as import('../../main').default, into, text, (m, snap) => m.insertBlock(snap, text, { overSelection: true }).tidyHeadings(), this.plugin.t.modals.unifiedChat.summaryInserted);
            } else {
                this.notify(response.error || this.plugin.t.modals.unifiedChat.responseFailed);
            }
        } catch (error) {
            if (isStaleGeneration(gen, this.requestGeneration)) return;
            this.notify(
                this.plugin.t.modals.unifiedChat.errorOccurred
                    .replace('{error}', aiErrorText(error))
            );
        } finally {
            if (!isStaleGeneration(gen, this.requestGeneration)) {
                this.isProcessing = false;
                this.hideThinkingIndicator();
                this.updateInputState();
                this.renderActionsBar();
            }
        }
    }

    private getLastAssistantMessage(): ChatMessage | null {
        const messages = this.getActiveHistory();
        for (let i = messages.length - 1; i >= 0; i -= 1) {
            if (messages[i].role === 'assistant' && !messages[i].failed) return messages[i];
        }
        return null;
    }

    private showThinkingIndicator(message?: string): void {
        if (!this.chatContainer) return;
        const text = message || this.plugin.t.modals.unifiedChat.thinking;

        // In-place phase update — keeps DOM stable so phase-transitions
        // ("Searching web…" → "Extracting sources…" → "Synthesizing…") don't
        // recreate the live region. Single-string API → clear the split fragments.
        if (this.thinkingHandle) {
            this.thinkingHandle.setPhase(text);
            this.thinkingHandle.setStatusFragment('');
            this.thinkingHandle.setElapsed('');
        } else {
            this.buildThinkingIndicator(text);
        }
        this.chatContainer.scrollTop = this.chatContainer.scrollHeight;
    }

    /** Build the shared waiting indicator (waiting-state-ux SSOT) — dots + phase
     *  + aria-live status fragment + aria-hidden elapsed + (on demand) cancel. */
    private buildThinkingIndicator(text: string): void {
        if (!this.chatContainer) return;
        this.thinkingHandle = buildProgressIndicator(this.chatContainer, {
            phaseText: text,
            cancelLabel: this.plugin.t.modals.unifiedChat.cancelGeneration,
        });
        // Slides "create" mode collapses the empty transcript (display:none) so
        // the compose screen centres — but the indicator lives INSIDE that
        // container, so it would be invisible during generation. Mark the
        // container busy so CSS reveals it as a compact strip while we wait.
        // Inert in every other mode (no CSS targets the class there). The class
        // survives transcript rebuilds (empty() clears children, not classes).
        this.chatContainer.addClass('ai-organiser-chat-area-busy');
    }

    /** Split progress update — status fragment (slide-count) + elapsed ticker.
     *  The builder mutates the fragment only on change (keeps the live region
     *  quiet during 1s ticks); elapsed is aria-hidden so it ticks silently. */
    private updateThinkingProgressSplit(slideFragment: string, elapsedFragment: string): void {
        if (!this.thinkingHandle) this.buildThinkingIndicator('');
        this.thinkingHandle?.setStatusFragment(slideFragment);
        this.thinkingHandle?.setElapsed(elapsedFragment);
        if (this.chatContainer) {
            this.chatContainer.scrollTop = this.chatContainer.scrollHeight;
        }
    }

    /** Mount a cancel × button inside the indicator. Idempotent (the builder
     *  replaces any prior handler). */
    private setThinkingCancel(onCancel: () => void): void {
        if (!this.thinkingHandle) this.buildThinkingIndicator('');
        this.thinkingHandle?.mountCancel(onCancel);
    }

    private hideThinkingIndicator(): void {
        this.thinkingHandle?.destroy();
        this.thinkingHandle = undefined;
        // Re-collapse the slides-create transcript void once the wait ends.
        this.chatContainer?.removeClass('ai-organiser-chat-area-busy');
    }

    // ── Extend-budget card (transient — NOT persisted in historyMap) ────────

    /** Render the inline extend-budget card ABOVE the thinking indicator
     *  (same container, so scroll position stays put). Returns a Promise
     *  that resolves 'extend' / 'cancel'. Plan §4 race protocol:
     *    - source 1 (Extend click) → resolve 'extend'
     *    - source 2 (Cancel click / Escape) → resolve 'cancel'  (modal does NOT abort — handler's onSoftBudget inspects and aborts)
     *    - sources 4/5 (completion / hard cap) → controller calls the
     *      registered cancel hook → resolve 'cancel' idempotently. */
    private renderBudgetExtendCard(opts: {
        elapsedMs: number;
        softBudgetMs: number;
        hardBudgetMs: number;
        /** Optional copy overrides — when omitted, the generic
         *  presentation-era copy (extendBudgetTitle + extendBudgetBody) is
         *  used. Research and Minutes pass their own pre-resolved strings. */
        title?: string;
        body?: string;
        onRegisterCancelHook?: (cancel: () => void) => void;
    }): Promise<'extend' | 'cancel' | 'auto-dismiss'> {
        const { elapsedMs, softBudgetMs, hardBudgetMs, onRegisterCancelHook } = opts;
        const t = this.plugin.t.modals.unifiedChat;
        const container = this.chatContainer;
        if (!container) return Promise.resolve('auto-dismiss');

        // Audit Gemini G2: capture previous focus before stealing so we can
        // restore the user's typing context (often a different editor pane)
        // when the card dismisses — instead of warping focus into the chat.
        const previouslyFocused = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;

        const headingId = `ai-organiser-extend-heading-${Date.now()}`;
        const card = document.createElement('div');
        card.className = 'ai-organiser-chat-budget-extend';
        card.setAttribute('role', 'group');
        card.setAttribute('aria-labelledby', headingId);

        const heading = card.createDiv({ cls: 'ai-organiser-chat-budget-extend-title' });
        heading.id = headingId;
        heading.textContent = opts.title ?? t.extendBudgetTitle;

        // Derive extend minutes from the active budget preset (soft→hard gap)
        // so i18n copy can't drift from the real timers. (Audit R2 L1/M5)
        const extendMinutes = Math.round(
            getExtendDisplayMs({ softBudgetMs, hardBudgetMs }) / 60_000,
        );
        const elapsedLabel = this.formatElapsed(elapsedMs);

        const body = card.createDiv({ cls: 'ai-organiser-chat-budget-extend-body' });
        body.textContent = (opts.body ?? t.extendBudgetBody)
            .replace('{elapsed}', elapsedLabel)
            .replace('{extendMinutes}', String(extendMinutes));

        const actions = card.createDiv({ cls: 'ai-organiser-chat-budget-extend-actions' });
        const extendBtn = actions.createEl('button', {
            text: t.extendBudgetConfirm.replace('{extendMinutes}', String(extendMinutes)),
            cls: 'mod-cta',
        });
        const cancelBtn = actions.createEl('button', { text: t.extendBudgetCancel });

        // Insert ABOVE the thinking indicator so the thinking row remains the
        // bottom-most chat element.
        if (this.thinkingHandle) {
            container.insertBefore(card, this.thinkingHandle.el);
        } else {
            container.appendChild(card);
        }

        return new Promise<'extend' | 'cancel' | 'auto-dismiss'>((resolve) => {
            let resolved = false;
            const finish = (choice: 'extend' | 'cancel' | 'auto-dismiss') => {
                if (resolved) return; // idempotent guard
                resolved = true;
                if (keydownListener) card.removeEventListener('keydown', keydownListener);
                // Fade out then remove — respects prefers-reduced-motion via CSS
                card.classList.add('is-dismissing');
                window.setTimeout(() => card.remove(), 200);
                // Audit Gemini G2: restore focus to whatever element had it
                // before the card stole focus, if it's still attached. Falls
                // back to the chat input only if the previous target is gone.
                if (previouslyFocused && previouslyFocused.isConnected) {
                    previouslyFocused.focus();
                } else {
                    this.inputArea?.inputEl?.focus();
                }
                resolve(choice);
            };

            extendBtn.addEventListener('click', () => finish('extend'));
            cancelBtn.addEventListener('click', () => finish('cancel'));

            // Lightweight focus trap: Tab cycles Extend↔Cancel, Escape cancels
            const keydownListener = (e: KeyboardEvent) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    finish('cancel');
                    return;
                }
                if (e.key !== 'Tab') return;
                const active = document.activeElement;
                if (!e.shiftKey && active === cancelBtn) {
                    e.preventDefault();
                    extendBtn.focus();
                } else if (e.shiftKey && active === extendBtn) {
                    e.preventDefault();
                    cancelBtn.focus();
                }
            };
            card.addEventListener('keydown', keydownListener);

            // Audit Gemini G1: terminal-state auto-dismiss resolves with a
            // distinct 'auto-dismiss' value (NOT 'cancel') so callers don't
            // emit a spurious "Generation cancelled" notice on the happy path
            // when a run succeeds after the soft budget fired.
            onRegisterCancelHook?.(() => finish('auto-dismiss'));

            // Focus the primary action on mount.
            extendBtn.focus();
        });
    }

    private formatElapsed(ms: number): string {
        const totalSeconds = Math.floor(ms / 1000);
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        return minutes > 0
            ? `${minutes}m ${seconds.toString().padStart(2, '0')}s`
            : `${seconds}s`;
    }

    private renderEmptyState(): void {
        this.contentEl.createDiv({
            cls: 'ai-organiser-chat-empty-state',
            text: this.plugin.t.modals.unifiedChat.emptyState
        });
    }

    private showFallbackNotice(requested: ChatMode): void {
        const t = this.plugin.t.modals.unifiedChat;
        let message = t.noteUnavailable;
        if (requested === 'vault') {
            message = t.vaultFallbackNotice;
        } else if (requested === 'highlight') {
            message = t.highlightFallbackNotice;
        }
        this.notify(message);
    }

    private triggerAutosave(): void {
        if (!this.plugin.settings.enableChatPersistence || !this.persistenceService || !this.activeMode) return;
        const state = this.buildConversationState();
        this.persistenceService.scheduleSave(state);
    }

    private buildConversationState(): ConversationState {
        const mode = this.activeMode!;
        const messages = this.getActiveHistory();
        const now = new Date().toISOString();
        return {
            version: 1,
            mode,
            messages,
            compactionSummary: this.compactionService?.getCachedSummary(mode) ?? '',
            projectId: (mode === 'free' || mode === 'presentation') ? this.activeProjectId : undefined,
            freeState: mode === 'free' ? this.freeChatHandler?.getSerializableState() : undefined,
            presentationSnapshot: mode === 'presentation'
                ? (this.presentationHandler?.getSerializableState() ?? undefined)
                : undefined,
            customTitle: this.customTitle,
            createdAt: this.modeCreatedAt.get(mode) ?? now,
            lastActiveAt: now,
        };
    }

    private processMemoryMarkers(content: string): string {
        const MEMORY_REGEX = /\[MEMORY:\s*(.+?)\]/g;
        const facts: string[] = [];
        let match: RegExpExecArray | null;
        while ((match = MEMORY_REGEX.exec(content)) !== null) {
            facts.push(match[1].trim());
        }
        if (facts.length === 0) return content;

        for (const fact of facts) {
            if (this.activeProjectId && this.projectService) {
                void this.projectService.addMemory(this.activeProjectId, fact).then(() => {
                    this.freeChatHandler?.addProjectMemoryFact(fact);
                    new Notice(this.plugin.t.modals.unifiedChat.memoryAdded.replace('{fact}', fact), 3000);
                });
            } else if (this.globalMemoryService) {
                void this.globalMemoryService.addMemory(fact).then((added) => {
                    if (added) {
                        this.freeChatHandler?.addGlobalMemoryFact(fact);
                        new Notice(this.plugin.t.modals.unifiedChat.memoryAdded.replace('{fact}', fact), 3000);
                    }
                });
            }
        }

        // Strip markers from displayed text
        return content.replace(/\[MEMORY:\s*.+?\]/g, '').trim();
    }

    /** Saved presentations, from the slides create panel: resume the chosen one in place. */
    private async openSavedPresentations(): Promise<void> {
        if (!this.persistenceService || !this.projectService) return;
        const modal = new ChatResumePickerModal(
            this.app, this.persistenceService, this.projectService, this.plugin.settings,
            this.plugin.t.modals.unifiedChat, true,
        );
        modal.open();
        const result = await modal.waitForResult();
        if (result?.action !== 'resume') return;
        // Keep the conversation that was open, then switch to the chosen one.
        if (this.plugin.settings.enableChatPersistence) await this.persistenceService.saveNow(this.buildConversationState());
        const mode = await this.resumeConversation(result.filePath);
        if (!mode) return;
        this.activeMode = mode;
        this.renderAll();
    }

    private async showResumePicker(): Promise<import('./ChatResumePickerModal').ResumePickerResult> {
        if (!this.persistenceService || !this.projectService) return { action: 'new' };

        const [conversations, projects] = await Promise.all([
            this.persistenceService.listRecent(5),
            this.projectService.listProjects(),
        ]);

        if (conversations.length === 0 && projects.length === 0) return { action: 'new' };

        const modal = new ChatResumePickerModal(
            this.app,
            this.persistenceService,
            this.projectService,
            this.plugin.settings,
            this.plugin.t.modals.unifiedChat,
        );
        modal.open();
        return modal.waitForResult();
    }

    private async resumeConversation(filePath: string): Promise<ChatMode | null> {
        if (!this.persistenceService) return null;
        const state = await this.persistenceService.load(filePath);
        if (!state) return null;

        // Restore messages
        const history = this.historyMap.get(state.mode);
        if (history) {
            history.length = 0;
            history.push(...state.messages);
        }

        // Restore compaction summary
        if (state.compactionSummary) {
            this.compactionService?.restore(state.mode, state.compactionSummary);
        }

        // Restore timestamps
        if (state.createdAt) {
            this.modeCreatedAt.set(state.mode, state.createdAt);
        }

        // Restore free chat state
        if (state.freeState && this.freeChatHandler) {
            this.freeChatHandler.restoreState(state.freeState);
        }

        // Restore presentation state
        if (state.presentationSnapshot && this.presentationHandler) {
            this.presentationHandler.restoreState(state.presentationSnapshot);
        }

        // Restore custom title
        if (state.customTitle) {
            this.customTitle = state.customTitle;
            this.titleEl.setText(state.customTitle);
            markJob(this.titleEl, 'chat');
        }

        // Set file for overwrite on next save
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile) {
            this.persistenceService.setCurrentFile(state.mode, file);
        }

        // Load project context
        if (state.projectId) {
            await this.loadProjectContext(state.projectId);
        }

        return state.mode;
    }
}
