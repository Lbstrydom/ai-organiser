import { App, Notice, TFile } from 'obsidian';
import { toModelText } from '../../utils/excalidrawContent';
import { getFs } from '../../utils/desktopRequire';
import { rememberPickedFile, wasPickedHere } from '../../utils/pickedFiles';
import { tryNativeFilePicker, openVaultFilePicker } from '../utils/filePickers';
import type { ChatMode, ChatModeHandler, ModalContext, SendResult, ActionDescriptor, ActionCallbacks, FreeChatCallbacks } from './ChatModeHandler';
import type { Translations } from '../../i18n/types';
import type { ProjectConfig, ProjectService } from '../../services/chat/projectService';
import type { IEmbeddingService } from '../../services/embeddings/types';
import { AttachmentIndexService } from '../../services/chat/attachmentIndexService';
import { getMaxContentCharsForModel } from '../../services/tokenLimits';
import { DocumentExtractionService } from '../../services/documentExtractionService';
import { loadOfficeParser } from '../../services/officeParsing';
import { IndexingChoiceModal } from '../modals/IndexingChoiceModal';
import { resolveLocalOnnxEmbeddingService } from '../../services/embeddings/embeddingServiceFactory';
import type { AIOrganiserSettings } from '../../core/settings';
import { mainCapabilityModel } from '../../services/azure/azureModelSync';
import { err, ok, type Result } from '../../core/result';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { logger } from '../../utils/logger';

export interface AttachmentEntry {
    path: string;
    name: string;
    extractedText: string;
    mtime: number;
    included: boolean;
    charCount: number;
    truncated: boolean;
}

export interface IndexedAttachmentEntry extends AttachmentEntry {
    indexService: AttachmentIndexService | null;
    indexMode: 'none' | 'temporary' | 'project';
    chunkCount: number;
    indexProgress: number;
    indexState: 'pending' | 'indexing' | 'indexed' | 'error';
    projectNotePath?: string;
}

// Budget fractions
const BUDGET_FRACTION_PROJECT_INSTRUCTIONS = 0.05;
const BUDGET_FRACTION_PROJECT_MEMORY = 0.03;
const BUDGET_FRACTION_HISTORY = 0.30;
const BUDGET_FRACTION_INDEXED_RAG = 0.25;
const BUDGET_FRACTION_FLAT_ATT = 0.20;

const OFFICE_EXTENSIONS = ['docx', 'xlsx', 'pptx', 'pdf', 'rtf'];
const MAX_EXTERNAL_ATTACHMENT_CHARS = 200000;

export class FreeChatModeHandler implements ChatModeHandler {
    readonly mode: ChatMode = 'free';

    private attachments: (AttachmentEntry | IndexedAttachmentEntry)[] = [];
    private selectedModel = '';
    private globalMemory: string[] = [];
    private projectConfig: ProjectConfig | null = null;
    private embeddingService: IEmbeddingService | null = null;
    private projectService: ProjectService | null = null;

    private documentService: DocumentExtractionService | null = null;

    constructor(
        private readonly app: App,
        private readonly callbacks: FreeChatCallbacks = {},
    ) {}

    setEmbeddingService(service: IEmbeddingService | null): void {
        this.embeddingService = service;
    }

    getEmbeddingService(): IEmbeddingService | null {
        return this.embeddingService;
    }

    setProjectService(svc: ProjectService): void {
        this.projectService = svc;
    }

    setGlobalMemory(items: string[]): void {
        this.globalMemory = items;
    }

    addGlobalMemoryFact(fact: string): void {
        if (!this.globalMemory.includes(fact)) {
            this.globalMemory = [...this.globalMemory, fact];
        }
    }

    addProjectMemoryFact(fact: string): void {
        if (this.projectConfig && !this.projectConfig.memory.includes(fact)) {
            this.projectConfig = { ...this.projectConfig, memory: [...this.projectConfig.memory, fact] };
        }
    }

    setProjectContext(config: ProjectConfig | null): void {
        this.projectConfig = config;
    }

    getProjectName(): string | null {
        return this.projectConfig?.name ?? null;
    }

    clearProjectContext(): void {
        // Dispose and remove all project-mode indexed attachments
        for (const att of this.attachments) {
            const indexed = att as IndexedAttachmentEntry;
            if (indexed.indexMode === 'project' && indexed.indexService) {
                indexed.indexService.dispose();
            }
        }
        this.attachments = this.attachments.filter(
            a => (a as IndexedAttachmentEntry).indexMode !== 'project'
        );
        this.projectConfig = null;
    }

    /** The files being read for this chat. */
    private attaching: Promise<unknown> = Promise.resolve();
    /** Files that were asked for and could not be read: the AI is told, so it does not answer as if it had them. */
    private readonly unread = new Set<string>(); // by path
    private closed = false;

    isAvailable(_ctx: ModalContext): boolean {
        return true;
    }

    unavailableReason(t: Translations): string {
        return t.modals.unifiedChat.freeUnavailable;
    }

    getIntroMessage(t: Translations): string {
        return t.modals.unifiedChat.introFree;
    }

    getPlaceholder(t: Translations): string {
        return t.modals.unifiedChat.placeholderFree;
    }

    getAttachments(): readonly (AttachmentEntry | IndexedAttachmentEntry)[] {
        return this.attachments;
    }

    renderContextPanel(container: HTMLElement, ctx: ModalContext): void {
        container.empty();

        if (this.projectConfig) {
            const projectBadge = container.createDiv({ cls: 'ai-organiser-free-chat-project-badge' });
            const t = ctx.plugin.t.modals.unifiedChat;
            projectBadge.createSpan({ text: t.projectIndicator.replace('{name}', this.projectConfig.name) });
        }

        if (this.attachments.length === 0) return;

        const pillsContainer = container.createDiv({ cls: 'ai-organiser-free-chat-pills' });
        this.renderAttachmentPills(pillsContainer, ctx);
    }

    private renderAttachmentPills(container: HTMLElement, ctx: ModalContext): void {
        container.empty();
        for (const att of this.attachments) {
            const pill = container.createDiv({ cls: 'ai-organiser-free-chat-att-pill' });

            const toggle = pill.createEl('input', { attr: { type: 'checkbox' } });
            toggle.checked = att.included;
            toggle.addEventListener('change', () => {
                att.included = toggle.checked;
            });

            pill.createSpan({ text: att.name, cls: 'ai-organiser-free-chat-att-name' });

            const indexed = att as IndexedAttachmentEntry;
            if (indexed.indexState) {
                const t = ctx.plugin.t.modals.unifiedChat;
                const statusEl = pill.createSpan({ cls: 'ai-organiser-free-chat-att-indexed' });
                switch (indexed.indexState) {
                    case 'indexing':
                        statusEl.setText(t.indexingPillProgress.replace('{percent}', String(indexed.indexProgress)));
                        pill.addClass('is-indexing');
                        break;
                    case 'indexed':
                        if (indexed.indexService?.isPartial) {
                            statusEl.setText(t.indexingPillPartial
                                .replace('{actual}', String(indexed.chunkCount))
                                .replace('{total}', String(indexed.indexService?.totalChunks ?? indexed.chunkCount)));
                            statusEl.addClass('is-partial');
                        } else {
                            statusEl.setText(t.indexingPillIndexed.replace('{count}', String(indexed.chunkCount)));
                        }
                        pill.addClass('is-indexed');
                        break;
                    case 'error':
                        statusEl.setText(t.indexingPillFailed);
                        break;
                }
            } else if (att.truncated) {
                pill.createSpan({ cls: 'ai-organiser-free-chat-att-truncated', text: '(truncated)' });
            }

            const removeBtn = pill.createEl('button', { cls: 'ai-organiser-free-chat-att-remove', attr: { 'aria-label': 'Remove' } });
            removeBtn.textContent = '✕';
            removeBtn.addEventListener('click', () => {
                // Dispose index service if present
                if ((att as IndexedAttachmentEntry).indexService) {
                    (att as IndexedAttachmentEntry).indexService!.dispose();
                }
                this.attachments = this.attachments.filter(a => a !== att);
                this.renderAttachmentPills(container, ctx);
            });
        }
    }

    private resolveProviderAndModel(ctx: ModalContext): { provider: string; model: string } {
        const s = ctx.plugin.settings;
        if (s.serviceType === 'local') {
            return { provider: s.localServiceType ?? 'ollama', model: this.selectedModel || s.localModel || '' };
        }
        // Both callers size a budget from this; neither sends it.
        return { provider: s.cloudServiceType, model: this.selectedModel || mainCapabilityModel(s) };
    }

    async buildPrompt(query: string, history: string, ctx: ModalContext): Promise<SendResult> {
        await this.attaching;
        const { provider, model } = this.resolveProviderAndModel(ctx);
        const totalBudget = getMaxContentCharsForModel(provider, model);

        // Stable parts: identical across turns within a session (instructions,
        // memory, project context, attached files). Eligible for prompt
        // caching — repeat turns read at 0.1x instead of writing 1x.
        const stableParts: string[] = [];
        // Volatile parts: change per turn (conversation history grows,
        // RAG retrieval depends on query, user question). MUST sit after
        // the cacheable prefix or they would bust the cache hash.
        const volatileParts: string[] = [];
        let remaining = totalBudget;

        // ─── STABLE ──────────────────────────────────────────────────────
        // 1. Auto-memory instruction (emitted whenever memory can be stored)
        if (this.globalMemory.length > 0 || this.projectConfig) {
            const memInstruction = `<auto_memory_instruction>\nWhen you learn an important fact, preference, or decision during this conversation, output a [MEMORY: <fact>] marker on its own line.\n</auto_memory_instruction>`;
            stableParts.push(memInstruction);
            remaining -= memInstruction.length;
        }

        // Global memory
        if (this.globalMemory.length > 0) {
            const block = `<global_memory>\n${this.globalMemory.map(m => `- ${m}`).join('\n')}\n</global_memory>`;
            stableParts.push(block);
            remaining -= block.length;
        }

        // 2. Project context
        if (this.projectConfig) {
            if (this.projectConfig.instructions) {
                const instrBudget = Math.floor(totalBudget * BUDGET_FRACTION_PROJECT_INSTRUCTIONS);
                const truncated = this.projectConfig.instructions.slice(0, instrBudget);
                const block = `<project_instructions>\n${truncated}\n</project_instructions>`;
                stableParts.push(block);
                remaining -= block.length;
            }

            if (this.projectConfig.memory.length > 0) {
                const memBudget = Math.floor(totalBudget * BUDGET_FRACTION_PROJECT_MEMORY);
                let memText = this.projectConfig.memory.map(m => `- ${m}`).join('\n');
                memText = memText.slice(0, memBudget);
                const block = `<project_memory>\n${memText}\n</project_memory>`;
                stableParts.push(block);
                remaining -= block.length;
            }

            if (this.projectConfig.pinnedFiles.length > 0) {
                const pinnedBudget = Math.floor(totalBudget / 5);
                const pinnedContent = await this.projectService?.readPinnedFiles(this.projectConfig, pinnedBudget) ?? '';
                if (pinnedContent) {
                    const block = `<project_files>\n${pinnedContent}\n</project_files>`;
                    stableParts.push(block);
                    remaining -= block.length;
                }
            }
        }

        // 3. Flat attachments (non-indexed, included) — re-extract if text is missing (resumed session).
        // Moved ahead of conversation_history so the stable prefix stays contiguous.
        const flatAttsAll = this.attachments.filter(
            a => !(a as IndexedAttachmentEntry).indexService && a.included
        );
        for (const att of flatAttsAll) {
            if (!att.extractedText) {
                const reread = await this.tryReextractAttachment(att);
                if (!reread.ok) new Notice(this.attachmentMessage(ctx, att.name, reread.error));
            }
        }
        const flatAtts = flatAttsAll.filter(a => a.extractedText);
        if (flatAtts.length > 0 && remaining > 0) {
            const flatBudget = Math.floor(totalBudget * BUDGET_FRACTION_FLAT_ATT);
            const perDocBudget = Math.floor(flatBudget / flatAtts.length);
            const attBlocks = flatAtts.map(a => {
                const text = a.extractedText.slice(0, perDocBudget);
                return `--- ${a.name} ---\n${text}`;
            });
            const block = `<attachments>\n${attBlocks.join('\n\n')}\n</attachments>`;
            stableParts.push(block);
            remaining -= block.length;
        }

        // ─── VOLATILE ────────────────────────────────────────────────────
        // 4. Conversation history
        const historyBudget = Math.floor(totalBudget * BUDGET_FRACTION_HISTORY);
        if (history) {
            const truncatedHistory = history.slice(0, historyBudget);
            volatileParts.push(`<conversation_history>\n${truncatedHistory}\n</conversation_history>`);
            remaining -= truncatedHistory.length;
        }

        // 5. Indexed attachment RAG — retrieval depends on the query
        const indexedAtts = this.attachments.filter(
            a => (a as IndexedAttachmentEntry).indexState === 'indexed' && a.included
        ) as IndexedAttachmentEntry[];

        if (indexedAtts.length > 0 && remaining > 0) {
            const indexedBudget = Math.floor(totalBudget * BUDGET_FRACTION_INDEXED_RAG);
            const perDocBudget = Math.floor(indexedBudget / indexedAtts.length);
            const contexts: string[] = [];
            for (const att of indexedAtts) {
                if (att.indexService?.isReady) {
                    const retrieved = await att.indexService.queryRelevantChunks(query, {
                        topK: 5, maxChars: perDocBudget,
                    });
                    if (retrieved) contexts.push(`--- ${att.name} ---\n${retrieved}`);
                }
            }
            if (contexts.length > 0) {
                const block = `<attachment_context>\n${contexts.join('\n\n')}\n</attachment_context>`;
                volatileParts.push(block);
                remaining -= block.length;
            }
        }

        // 6. The query
        if (this.unread.size > 0) volatileParts.push(`<unread_files>\nThe user attached these files, but they could not be read: ${[...this.unread].join(', ')}. You do not have their content. Say so when the question needs it.\n</unread_files>`);
        volatileParts.push(`<question>\n${query}\n</question>`);

        const stable = stableParts.join('\n\n');
        const volatile = volatileParts.join('\n\n');

        // Split stable from volatile so the cloud service can apply
        // cache_control to the stable block (Claude only — others
        // concatenate transparently). Cloud service also falls back to
        // concatenation when the stable prefix is below Anthropic's
        // per-model minimum, so emitting it unconditionally is safe.
        if (stable.length > 0) {
            return { prompt: volatile, stablePrefix: stable };
        }
        return { prompt: volatile };
    }

    getActionDescriptors(_t: Translations): ActionDescriptor[] {
        return [
            {
                id: 'attach-file',
                labelKey: 'freeAttachPickerPlaceholder',
                tooltipKey: 'freeAttachPickerPlaceholder',
                isEnabled: true,
                requiresEditor: false,
            },
        ];
    }

    async handleAction(actionId: string, ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        if (actionId === 'attach-file') {
            await this.openAttachmentPicker(ctx, callbacks);
        }
    }

    onClear(): void {
        // Dispose all indexed attachment services
        for (const att of this.attachments) {
            if ((att as IndexedAttachmentEntry).indexService) {
                (att as IndexedAttachmentEntry).indexService!.dispose();
            }
        }
        this.attachments = [];
        this.unread.clear();
    }

    dispose(): void {
        this.closed = true;
        this.onClear();
    }

    // Serialization for persistence
    getSerializableState() {
        return {
            uiState: 'chat' as const,
            selectedModel: this.selectedModel,
            brandEnabled: false,
            approvedOutline: null,
            attachments: this.attachments.map(a => ({
                path: a.path,
                name: a.name,
                mtime: a.mtime,
                included: a.included,
            })),
        };
    }

    restoreState(state: { selectedModel: string; attachments?: Array<{ path: string; name: string; mtime: number; included: boolean }> }): void {
        this.selectedModel = state.selectedModel || '';
        // Rehydrate attachments with empty extractedText (re-extracted on next use)
        this.attachments = (state.attachments ?? []).map(a => ({
            ...a,
            extractedText: '',
            charCount: 0,
            truncated: false,
        }));
    }

    private async openAttachmentPicker(ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        // Try native file picker first (desktop Electron)
        const nativeFiles = await this.tryNativeFilePicker();
        if (nativeFiles !== null) {
            for (const filePath of nativeFiles) {
                await this.addExternalAttachment(filePath, ctx, callbacks);
            }
            return;
        }

        // Fallback: vault file picker
        this.openVaultFilePicker(ctx, callbacks);
    }

    private tryNativeFilePicker(): Promise<string[] | null> {
        return tryNativeFilePicker([
            { name: 'Documents', extensions: ['docx', 'xlsx', 'pptx', 'pdf', 'txt', 'rtf', 'md'] },
            { name: 'All Files', extensions: ['*'] },
        ]);
    }

    private async addExternalAttachment(filePath: string, ctx: ModalContext, callbacks: ActionCallbacks): Promise<void> {
        const fileName = filePath.split(/[\\/]/).pop() ?? 'unknown';
        try {
            const read = await this.readExternalAttachment(filePath);
            if (!read.ok) {
                callbacks.notify(this.attachmentMessage(ctx, fileName, read.error));
                return;
            }
            rememberPickedFile(this.app, filePath);
            const text = read.value;
            if (!text.trim()) {
                callbacks.notify(this.attachmentMessage(ctx, fileName, 'attachment-empty'));
                return;
            }

            // Dedup check
            if (this.attachments.some(a => a.name === fileName)) return;

            const maxChars = this.getMaxAttachmentChars(ctx);
            if (text.length > maxChars) {
                await this.handleLargeAttachment(fileName, filePath, text, Date.now(), ctx, callbacks);
            } else {
                this.attachments.push({
                    path: filePath, name: fileName,
                    extractedText: text, mtime: Date.now(),
                    included: true, charCount: text.length, truncated: false,
                });
                this.rerenderContext(ctx);
            }
        } catch (e) {
            logger.warn('Chat', `Attaching ${fileName} failed`, e);
            callbacks.notify(this.attachmentMessage(ctx, fileName, 'attachment-read-failed'));
        }
    }

    private openVaultFilePicker(ctx: ModalContext, callbacks: ActionCallbacks): void {
        openVaultFilePicker(this.app, {
            placeholder: ctx.plugin.t.modals.unifiedChat.freeAttachPickerPlaceholder,
            onChoose: (file: TFile) => { void this.attachVaultFile(file, ctx, callbacks); },
        });
    }

    /** Attach a file of the vault. When it cannot be read, the reason is shown and nothing is attached. A question asked meanwhile waits for it. */
    attachVaultFile(file: TFile, ctx: ModalContext, callbacks: Pick<ActionCallbacks, 'notify'>): Promise<void> {
        const done = this.readAndAttach(file, ctx, callbacks);
        this.attaching = Promise.all([this.attaching, done]);
        return done;
    }

    private async readAndAttach(file: TFile, ctx: ModalContext, callbacks: Pick<ActionCallbacks, 'notify'>): Promise<void> {
        if (this.attachments.some(a => a.path === file.path)) return;
        try {
            this.unread.add(file.path);
            const read = await this.readVaultAttachment(file);
            // Asked for twice: the first one that was read is enough
            if (this.closed || this.attachments.some(a => a.path === file.path)) { this.unread.delete(file.path); return; }
            if (!read.ok) {
                callbacks.notify(this.attachmentMessage(ctx, file.name, read.error));
                return;
            }
            const text = read.value;
            if (!text.trim()) {
                callbacks.notify(this.attachmentMessage(ctx, file.name, 'attachment-empty'));
                return;
            }
            this.unread.delete(file.path);
            if (text.length > this.getMaxAttachmentChars(ctx)) {
                await this.handleLargeAttachment(file.name, file.path, text, file.stat.mtime, ctx, callbacks);
            } else {
                this.attachments.push({
                    path: file.path, name: file.name,
                    extractedText: text, mtime: file.stat.mtime,
                    included: true, charCount: text.length, truncated: false,
                });
                this.rerenderContext(ctx);
            }
        } catch (e) {
            logger.warn('Chat', `Attaching ${file.name} failed`, e);
            callbacks.notify(this.attachmentMessage(ctx, file.name, 'attachment-read-failed'));
        }
    }

    /**
     * Try to bootstrap local ONNX embeddings when no service is configured.
     * Routes through `resolveLocalOnnxEmbeddingService()` — the ONLY
     * construction point for `LocalOnnxEmbeddingService` (npm-audit-
     * remediation plan, Cluster 4). Silently returns null if the user
     * hasn't consented (`settings.enableLocalOnnxEmbeddings`), same as any
     * other "not available yet" outcome here — this was a genuine consent
     * bypass before the fix (audit-caught): it constructed the vulnerable
     * service directly, with no gate at all.
     */
    private async tryAutoBootstrapEmbeddings(settings: AIOrganiserSettings): Promise<IEmbeddingService | null> {
        try {
            const result = await resolveLocalOnnxEmbeddingService(settings);
            if (!result.ok) return null;
            const svc = result.value;
            const test = await svc.generateEmbedding('test');
            if (test.success) {
                this.embeddingService = svc;
                new Notice('Built-in embeddings ready');
                return svc;
            }
        } catch {
            // silent — WASM unavailable or load failed
        }
        return null;
    }

    /** Show IndexingChoiceModal and act on the user's choice. */
    private async handleLargeAttachment(
        name: string,
        path: string,
        text: string,
        mtime: number,
        ctx: ModalContext,
        callbacks: Pick<ActionCallbacks, 'notify'>,
    ): Promise<void> {
        if (!this.embeddingService) {
            await this.tryAutoBootstrapEmbeddings(ctx.fullPlugin.settings);
        }

        const maxChars = this.getMaxAttachmentChars(ctx);
        const t = ctx.plugin.t.modals.unifiedChat;

        const modal = new IndexingChoiceModal(
            ctx.app, name, text.length, maxChars,
            this.embeddingService !== null,
            this.projectConfig !== null,
            t,
        );
        modal.open();
        const choice = await modal.waitForChoice();
        if (this.closed || this.attachments.some(a => a.path === path)) return;

        if (choice === 'project' || choice === 'temporary') {
            const entry: IndexedAttachmentEntry = {
                path, name,
                extractedText: text.slice(0, maxChars),
                mtime, included: true,
                charCount: text.length,
                truncated: false,
                indexService: null,
                indexMode: choice,
                chunkCount: 0,
                indexProgress: 0,
                indexState: 'pending',
            };
            this.attachments.push(entry);
            this.rerenderContext(ctx);
            await this.indexAttachment(entry, text, ctx, callbacks);
        } else if (choice === 'settings') {
            callbacks.notify(t.indexingNoEmbeddings);
            try {
                // @ts-ignore — Obsidian internal API
                ctx.fullPlugin.app.setting.open();
                // @ts-ignore
                ctx.fullPlugin.app.setting.openTabById(ctx.fullPlugin.manifest.id);
            } catch { /* no-op */ }
            this.attachments.push({
                path, name, extractedText: text.slice(0, maxChars),
                mtime, included: true, charCount: maxChars, truncated: true,
            });
            this.rerenderContext(ctx);
        } else {
            // 'truncate'
            this.attachments.push({
                path, name, extractedText: text.slice(0, maxChars),
                mtime, included: true, charCount: maxChars, truncated: true,
            });
            this.rerenderContext(ctx);
        }
    }

    /** Create an AttachmentIndexService, embed the document, and update pill state. */
    private async indexAttachment(
        entry: IndexedAttachmentEntry,
        fullText: string,
        ctx: ModalContext,
        callbacks: Pick<ActionCallbacks, 'notify'>,
    ): Promise<void> {
        if (!this.embeddingService) {
            entry.indexState = 'error';
            this.rerenderContext(ctx);
            return;
        }

        const svc = new AttachmentIndexService(this.embeddingService);
        entry.indexService = svc;
        entry.indexState = 'indexing';
        entry.indexProgress = 0;
        this.rerenderContext(ctx);

        const chunkCount = await svc.indexDocument(fullText, entry.name, (percent) => {
            entry.indexProgress = percent;
            this.rerenderContext(ctx);
        });

        if (chunkCount > 0) {
            entry.indexState = 'indexed';
            entry.chunkCount = chunkCount;
            if (svc.isPartial) {
                callbacks.notify(
                    ctx.plugin.t.modals.unifiedChat.indexingPillMobileCapped
                        .replace('{max}', String(chunkCount))
                );
            }
            if (entry.indexMode === 'project') {
                this.callbacks.onProjectIndexRequest?.({
                    fileName: entry.name,
                    extractedText: fullText,
                    chunkCount,
                });
            }
        } else {
            entry.indexState = 'error';
            entry.indexService = null;  // Release so flat-attachment path picks it up
            entry.extractedText = fullText.slice(0, this.getMaxAttachmentChars(ctx));
            entry.truncated = true;
            callbacks.notify(`${entry.name}: indexing failed, using truncated text`);
        }
        this.rerenderContext(ctx);
    }

    /**
     * Re-embed a previously indexed document (used when loading a project with persisted index).
     * Adds the document to the attachment list and kicks off indexing in the background.
     */
    async rehydrateIndexedDocument(
        doc: { name: string; path: string; extractedText: string; chunkCount: number },
        embeddingService: IEmbeddingService,
    ): Promise<void> {
        if (this.attachments.some(a => a.path === doc.path)) return;

        this.embeddingService = this.embeddingService ?? embeddingService;

        const entry: IndexedAttachmentEntry = {
            path: doc.path,
            name: doc.name,
            extractedText: doc.extractedText,
            mtime: 0,
            included: true,
            charCount: doc.extractedText.length,
            truncated: false,
            indexService: null,
            indexMode: 'project',
            chunkCount: 0,
            indexProgress: 0,
            indexState: 'indexing',
        };
        this.attachments.push(entry);

        const svc = new AttachmentIndexService(embeddingService);
        entry.indexService = svc;
        const chunkCount = await svc.indexDocument(doc.extractedText, doc.name, (percent) => {
            entry.indexProgress = percent;
        });
        entry.chunkCount = chunkCount > 0 ? chunkCount : doc.chunkCount;
        entry.indexState = chunkCount > 0 ? 'indexed' : 'error';
    }

    /** Fill an attachment's missing text. An error means the file was not read, not that it is empty. */
    private async tryReextractAttachment(att: AttachmentEntry): Promise<Result<void>> {
        const isAbsolutePath = /^[A-Za-z]:[/\\]/.test(att.path) || att.path.startsWith('/');
        let read: Result<string>;
        if (isAbsolutePath) {
            // A saved chat is a note: its paths can be somebody else's, so only a file chosen on this computer is read again
            read = wasPickedHere(this.app, att.path) ? await this.readExternalAttachment(att.path) : err('attachment-read-failed');
        } else {
            const file = this.app.vault.getAbstractFileByPath(att.path);
            read = file instanceof TFile ? await this.readVaultAttachment(file) : err('attachment-read-failed');
        }
        if (!read.ok) return err(read.error);
        att.extractedText = read.value;
        att.charCount = read.value.length;
        return ok(undefined);
    }

    private async readVaultAttachment(file: TFile): Promise<Result<string>> {
        try {
            if (file.extension === 'md') return ok(toModelText(await this.app.vault.read(file), file.path));
            this.documentService ??= new DocumentExtractionService(this.app);
            const result = await this.documentService.extractText(file);
            if (result.success) return ok(result.text ?? '');
            logger.warn('Chat', `Could not extract ${file.path}`, result.error);
        } catch (e) {
            logger.warn('Chat', `Could not read ${file.path}`, e);
        }
        return err('attachment-read-failed');
    }

    /** A file from the native picker (desktop only). A document that will not parse is a failure, never its raw bytes. */
    private async readExternalAttachment(filePath: string): Promise<Result<string>> {
        const fsMod = getFs();
        if (!fsMod) return err('attachment-read-failed');
        try {
            const buffer = await fsMod.promises.readFile(filePath);
            const ext = (filePath.split('.').pop() ?? '').toLowerCase();
            if (!OFFICE_EXTENSIONS.includes(ext)) {
                return ok(buffer.toString('utf-8').slice(0, MAX_EXTERNAL_ATTACHMENT_CHARS));
            }
            const ab: ArrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
            if (ext === 'pdf') {
                this.documentService ??= new DocumentExtractionService(this.app);
                const pdf = await this.documentService.extractPdfBytes(ab, MAX_EXTERNAL_ATTACHMENT_CHARS);
                return pdf.success ? ok((pdf.text ?? '').slice(0, MAX_EXTERNAL_ATTACHMENT_CHARS)) : err('attachment-read-failed');
            }
            const officeParser = await loadOfficeParser();
            if (!officeParser) return err('attachment-read-failed');
            const result = await officeParser.parseOffice(ab);
            return ok(result.toText().slice(0, MAX_EXTERNAL_ATTACHMENT_CHARS));
        } catch (e) {
            logger.warn('Chat', `Could not read ${filePath}`, e);
            return err('attachment-read-failed');
        }
    }

    private attachmentMessage(ctx: ModalContext, name: string, code: string): string {
        return `${name}: ${formatGuidance(describeError(ctx.plugin.t, code))}`;
    }

    private getMaxAttachmentChars(ctx: ModalContext): number {
        const { provider, model } = this.resolveProviderAndModel(ctx);
        const total = getMaxContentCharsForModel(provider, model);
        return Math.floor(total * BUDGET_FRACTION_FLAT_ATT);
    }

    private rerenderContext(ctx: ModalContext): void {
        // Find the context panel element in the modal and re-render
        const ctxEl = document.querySelector('.ai-organiser-chat-context') as HTMLElement | null; // eslint-disable-line @typescript-eslint/no-unnecessary-type-assertion -- narrow Element to HTMLElement for DOM manipulation
        if (ctxEl) {
            this.renderContextPanel(ctxEl, ctx);
        }
    }
}
