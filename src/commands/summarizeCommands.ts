/**
 * Summarize Commands
 * Commands for URL and PDF summarization
 */

import { toModelText } from '../utils/excalidrawContent';
import { actionIcon, actionName } from '../core/actionRegistry';
import { MarkdownView, Notice, Platform, TFile, normalizePath } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { isFeatureEnabled } from '../services/featureService';
import { logger } from '../utils/logger';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { getPath } from '../utils/desktopRequire';
import { fetchArticle, openInBrowser, WebContent } from '../services/webContentService';
import { assessContent, isLongSource } from '../services/contentSizePolicy';
import { orchestrateChunked } from '../services/chunkingOrchestrator';
import { PdfService, PdfContent, isPdfPageLimitError, type PdfBytesResult } from '../services/pdfService';
import { summarizePdfInParts, incompleteCallout, WHOLE_PDF_MAX_BYTES, WHOLE_PDF_MAX_PAGES } from '../services/pdf/pdfSummaryReader';
import { loadPdfBytes } from '../services/pdf/pdfPageRenderer';
import { pdfCanvas } from '../services/pdf/pdfCanvas';
import { buildPdfPartInstructions, buildPdfOverviewPrompt } from '../services/prompts/pdfPartPrompts';
import { driveFileId, fileUrl, isWebAddress } from '../utils/pdfSource';
import type { GuidanceCode } from '../core/friendlyErrors';
import { loadPdfJs } from 'obsidian';
import type { ContentPart } from '../services/adapters/types';
import type { PdfProviderConfig } from '../services/pdfTranslationService';
import { buildSummaryPrompt, buildSummaryPromptParts, buildChunkCombinePrompt, insertContentIntoPrompt, insertSectionsIntoPrompt, SummaryPromptOptions } from '../services/prompts/summaryPrompts';
import { buildStructuredSummaryPrompt, insertContentIntoStructuredPrompt } from '../services/prompts/structuredPrompts';
import { parseStructuredResponse } from '../utils/responseParser';
import { createSummaryHook } from '../utils/frontmatterUtils';
import { markNoteProcessed } from '../services/metadataPostOp';
import { getTranscriptFullPath } from '../core/settings';
import { ensureFolderExists } from '../utils/minutesUtils';
import { isContentTooLarge, getMaxContentChars, truncateContent, truncateAtBoundary } from '../services/tokenLimits';
import { ensurePrivacyConsent, resetPrivacyNotice } from '../services/privacyNotice';
import { isPdfUrl } from '../utils/urlValidator';
import { UrlInputModal } from '../ui/modals/UrlInputModal';
import { PdfSelectModal } from '../ui/modals/PdfSelectModal';
import { YouTubeInputModal } from '../ui/modals/YouTubeInputModal';
import { AudioSelectModal, AudioSelectResult } from '../ui/modals/AudioSelectModal';
import { AudioRecorderModal } from '../ui/modals/AudioRecorderModal';
import { isRecordingSupported } from '../services/audioRecordingService';
import { ContentSizeModal, ContentSizeChoice } from '../ui/modals/ContentSizeModal';
import { getLanguageNameForPrompt } from '../services/languages';
import {
    isYouTubeUrl,
    getYouTubeUrl,
    YouTubeVideoInfo,
    summarizeYouTubeWithGemini,
    transcribeYouTubeWithGemini
} from '../services/youtubeService';
import {
    transcribeExternalAudio,
    transcribeAudioWithFullWorkflow,
    AudioWorkflowProgress,
    TranscriptionProvider
} from '../services/audioTranscriptionService';
import {
    SourceReference,
    getTodayDate,
    formatDuration
} from '../utils/noteStructure';
import { MultiSourceModal, MultiSourceModalResult } from '../ui/modals/MultiSourceModal';
import { DocumentExtractionService } from '../services/documentExtractionService';
import { summarizeText, pluginContext } from '../services/llmFacade';
import { withBusyIndicator } from '../utils/busyIndicator';
import type { CloudLLMService } from '../services/cloudService';
import { getYouTubeGeminiApiKey, getAudioTranscriptionApiKey, checkMainProviderConfigured } from '../services/apiKeyHelpers';
import { getPdfProviderConfig, pdfServiceFor, pdfUsesMainService } from '../services/pdfTranslationService';
import type { SummaryResultAction } from '../ui/modals/SummaryResultModal';
import {
    applyNoteEdit,
    holdNote,
    type NoteTarget,
} from '../services/noteEdit/applyNoteEdit';
import { saveResultNote } from '../services/resultNote';
import { NoteMutation } from '../services/noteEdit/noteMutation';
import { aiErrorText, aiFailureText, type AiFailure } from '../services/aiFailure';
import { MultiSourceOrchestrator } from '../services/multiSource/multiSourceOrchestrator';
import { SummaryInsertion, buildFailureChecklist } from '../services/multiSource/summaryInsertion';
import { offerUndo, showResultOrInsert as showResult, textOf } from '../ui/resultWindow';
import { inSummaryRun, summaryBusy, summaryProgress, summaryReady, summarySignal, summaryStopped } from '../services/summaryRun';
import { deriveCleanupTargets, addSourceReferences } from '../services/multiSource/sourceMetadataWriter';
import type { ResolvedSource } from '../services/multiSource/multiSourceTypes';

/** The result window, unless the person cancelled while it was being made. Showing it ends the run. */
function showResultOrInsert(...args: Parameters<typeof showResult>): ReturnType<typeof showResult> {
    if (summaryStopped()) return Promise.resolve(undefined);
    summaryReady();
    return showResult(...args);
}

/** A message of a summary; silent once the person has cancelled it. */
function say(text: string, timeout?: number): void {
    if (!summaryStopped()) new Notice(text, timeout);
}

/** What a caller can add to the summary of a text. */
export interface SummaryRun {
    signal?: AbortSignal;
    /** Shows a failure in the caller's window instead of a notice. */
    onFailure?: (text: string) => void;
    /** The label of the button that writes the summary. */
    insertLabel?: string;
    /** Put the summary at the end of this note, not at the cursor of an open one. */
    into?: TFile;
    /** The summary was written into that note. */
    onInserted?: () => void;
}

/** The summary of a text failed: say why and what to do, unless the person stopped it. */
function showSummaryFailure(plugin: AIOrganiserPlugin, run: SummaryRun, response: { error?: string; failure?: AiFailure }): void {
    if (run.signal?.aborted || summaryStopped()) return;
    // An error without a kind is a text of our own (cut off, a setting that is wrong), which already says what to do.
    const text = response.failure || !response.error ? aiFailureText(plugin.t, response.failure ?? 'no-answer') : response.error;
    if (run.onFailure) run.onFailure(text);
    else new Notice(text, 12_000);
}

/** Summarise one note with the usual style, open or not. Undefined: there was no summary to show. */
export async function summarizeNote(plugin: AIOrganiserPlugin, file: TFile, run: SummaryRun): Promise<SummaryResultAction | undefined> {
    // Not beside a running one: that one's Cancel would drop this one's result unseen
    if (summaryBusy()) {
        run.onFailure?.(plugin.t.messages.summaryAlreadyRunning);
        return undefined;
    }
    const content = toModelText(await plugin.app.vault.read(file), file.path);
    const personaPrompt = await plugin.configService.getSummaryPersonaPrompt(plugin.settings.defaultSummaryPersona);
    return handleTextSummarization(plugin, null, content, personaPrompt, undefined, { ...run, into: file });
}

/** What a summary command has written in its note. `theirs`: the person changed the note between two of the writes. */
interface Flow { before?: string; after?: string; theirs?: boolean }
const flows = new WeakMap<NoteTarget, Flow>();

/** One write of a summary command, with the note as it was just before and just after it. A write that failed leaves no trace. */
async function tracked<T>(plugin: AIOrganiserPlugin, into: NoteTarget, write: () => Promise<T>, landed: (r: T) => boolean = Boolean): Promise<T> {
    const flow = flows.get(into);
    if (!flow) return write();
    const before = await textOf(plugin, into);
    const result = await write();
    if (landed(result)) {
        if (flow.after !== undefined && flow.after !== before) flow.theirs = true;
        flow.before ??= before;
        flow.after = await textOf(plugin, into);
    }
    return result;
}

/** One summary command from its first request to its last write; then what it did is said once, with Undo. */
async function withUndo(plugin: AIOrganiserPlugin, into: NoteTarget, work: () => Promise<void>): Promise<void> {
    const flow: Flow = {};
    flows.set(into, flow);
    try {
        await work();
    } finally {
        flows.delete(into);
        if (flow.before !== undefined && flow.after !== undefined) {
            const said = plugin.app.workspace.getActiveFile() === into.file ? plugin.t.messages.summaryInserted : plugin.t.messages.summaryInsertedIn.replace('{note}', () => into.file.basename);
            // Undo would take what the person wrote in between with it, so it is not offered then
            if (flow.theirs) new Notice(said, 3000);
            else offerUndo(plugin, into, flow.before, flow.after, said);
        }
    }
}

/** Put a summary at its place in the held note, with its source under References. */
function insertSummary(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    output: string,
    source: SourceReference | null,
    showPreview: boolean,
    noticeMessage?: string
): Promise<SummaryResultAction | undefined> {
    const said = plugin.app.workspace.getActiveFile() !== into.file ? plugin.t.messages.summaryInsertedIn.replace('{note}', () => into.file.basename) : noticeMessage;
    return showResultOrInsert(plugin, output, () => tracked(plugin, into, async () => {
        const snap = into.snapshot();
        const mutation = new NoteMutation().insertBlockAtAnchor(snap.cursorAnchor, output);
        if (source) mutation.addReference(source);
        const recompute = mutation.tidyHeadings().build();
        return (await applyNoteEdit(plugin, { kind: 'composite', filePath: snap.filePath, baseline: snap.baseline, recompute }, { review: false })).ok;
        // Another note is in front by now: say where the summary went
        // In a command, the message with Undo says it when everything is written
    }), showPreview, flows.has(into) ? null : said, undefined, undefined, plugin.t.messages.goesAtCursor.replace('{note}', () => into.file.basename));
}

/**
 * Save transcript to a separate file in the configured transcript folder
 * Returns the path to the created file, or null if saving is disabled
 */
async function saveTranscriptToFile(
    plugin: AIOrganiserPlugin,
    transcript: string,
    sourceTitle: string,
    sourceType: 'audio' | 'youtube',
    metadata?: {
        sourcePath?: string;
        sourceUrl?: string;
        duration?: number;
        channelName?: string;
    }
): Promise<string | null> {
    // Check if transcript saving is enabled
    if (plugin.settings.saveTranscripts === 'none') {
        return null;
    }

    // Resolve full path via settings helper
    const folder = getTranscriptFullPath(plugin.settings);

    // Ensure folder hierarchy exists
    await ensureFolderExists(plugin.app.vault, folder);

    // Generate filename - sanitize the title for use as filename
    const sanitizedTitle = sourceTitle
        .replace(/[\\/:*?"<>|]/g, '-')  // Replace invalid filename chars
        .replace(/\s+/g, ' ')            // Normalize whitespace
        .trim()
        .substring(0, 100);              // Limit length

    const timestamp = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
    const fileName = `${sanitizedTitle} - ${timestamp}.md`;
    const filePath = normalizePath(`${folder}/${fileName}`);

    // Check if file already exists, add suffix if needed
    let finalPath = filePath;
    let counter = 1;
    while (plugin.app.vault.getAbstractFileByPath(finalPath)) {
        finalPath = normalizePath(`${folder}/${sanitizedTitle} - ${timestamp} (${counter}).md`);
        counter++;
    }

    // Build file content with metadata header
    let content = `# Transcript: ${sourceTitle}\n\n`;
    content += `> [!info] Metadata\n`;
    content += `> - **Type:** ${sourceType === 'youtube' ? 'YouTube Video' : 'Audio File'}\n`;
    content += `> - **Date:** ${getTodayDate()}\n`;

    if (metadata?.sourceUrl) {
        content += `> - **Source:** [${sourceTitle}](${metadata.sourceUrl})\n`;
    } else if (metadata?.sourcePath) {
        content += `> - **Source:** [[${metadata.sourcePath}]]\n`;
    }

    if (metadata?.duration) {
        content += `> - **Duration:** ${formatDuration(metadata.duration)}\n`;
    }

    if (metadata?.channelName) {
        content += `> - **Channel:** ${metadata.channelName}\n`;
    }

    content += `\n---\n\n`;
    content += `## Full Transcript\n\n`;
    content += transcript;

    // Create the file
    try {
        await plugin.app.vault.create(finalPath, content);
        return finalPath;
    } catch (error) {
        logger.error('Summary', 'Failed to save transcript:', error);
        return null;
    }
}

// getYouTubeGeminiApiKey, getAudioTranscriptionApiKey, getPdfProviderConfig
// are imported from shared modules (apiKeyHelpers.ts, pdfTranslationService.ts)

/**
 * Check if PDF summarization is available (either main provider or dedicated PDF provider)
 */
async function canSummarizePdf(plugin: AIOrganiserPlugin): Promise<boolean> {
    return (await getPdfProviderConfig(plugin)) !== null;
}

type SmartSummarizeTarget =
    | { type: 'url'; url: string }
    | { type: 'internal-pdf'; file: TFile }
    | { type: 'external-pdf'; path: string }
    | { type: 'selection-text'; text: string }
    | { type: 'none' };

/** Audio file info for both vault and external files */
interface AudioFileInfo {
    basename: string;
    path: string;
    isExternal?: boolean;
}

export function registerSummarizeCommands(plugin: AIOrganiserPlugin): void {
    const pdfService = new PdfService(plugin.app);

    // Reset privacy notice on plugin load
    resetPrivacyNotice();

    // Command: Summarize (smart dispatcher)
    // Uses callback (not editorCallback) so it works from CommandPickerModal via executeCommandById
    plugin.addCommand({
        id: 'smart-summarize',
        name: actionName(plugin.t, 'smart-summarize'),
        icon: actionIcon('smart-summarize'),
        callback: () => {
            void executeSmartSummarize(plugin, pdfService);
        }
    });

    // Record Audio command (standalone)
    plugin.addCommand({
        id: 'record-audio',
        name: actionName(plugin.t, 'record-audio'),
        icon: actionIcon('record-audio'),
        callback: () => {
            if (!isRecordingSupported()) {
                new Notice(plugin.t.recording?.notSupported || 'Audio recording not supported');
                return;
            }
            new AudioRecorderModal(plugin.app, plugin, { mode: 'standalone' }).open();
        }
    });
}

async function executeSmartSummarize(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService
): Promise<void> {
    // Refused before anything is chosen or typed
    if (summaryBusy()) {
        new Notice(summarySignal()?.aborted ? plugin.t.messages.summaryStillStopping : plugin.t.messages.summaryAlreadyRunning, 6000);
        return;
    }
    if (!plugin.settings.enableWebSummarization) {
        new Notice(plugin.t.messages.webSummarizationDisabled);
        return;
    }
    // Without an AI nothing here can work: set one up first, in the window that then offers the summary.
    if (await checkMainProviderConfigured(plugin)) {
        plugin.openWelcome();
        return;
    }

    const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.file) {
        new Notice(plugin.t.messages.openNote);
        return;
    }

    // Get current note content for source detection
    const noteContent = view.editor.getValue();

    // Open multi-source modal with auto-detected sources
    openMultiSourceModal(plugin, pdfService, holdNote(plugin.app, view), noteContent);
}

/**
 * Open the multi-source summarization modal with a single source pre-filled.
 * Used by QuickPeekModal "Full Summary" button — creates PdfService internally.
 */
export function openQuickPeekFullSummary(
    plugin: AIOrganiserPlugin,
    /** The note that was peeked in, not whichever is in front by now. */
    into: NoteTarget | null,
    sourceText: string
): void {
    openMultiSourceModal(plugin, new PdfService(plugin.app), into, sourceText);
}

/**
 * Open the multi-source summarization modal
 */
function openMultiSourceModal(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService,
    /** The note this is about, from here to the last write, whatever is opened meanwhile. */
    into: NoteTarget | null,
    noteContent: string
): void {
    if (!into) {
        new Notice(plugin.t.messages.openNote);
        return;
    }
    const modal = new MultiSourceModal(
        plugin.app,
        plugin,
        noteContent,
        (result: MultiSourceModalResult) => { void (async () => {
            try {
                await inSummaryRun(plugin, into.file.basename, () => withUndo(plugin, into, () => handleMultiSourceResult(plugin, pdfService, into, result)));
            } catch (e) {
                logger.error('Summary', 'Error in handleMultiSourceResult:', e);
                new Notice(plugin.t.messages.errorGeneric.replace('{error}', e instanceof Error ? e.message : 'Unknown error'));
            }
        })(); }
    );
    modal.open();
}

/**
 * Handle the result from multi-source modal
 * Routes to appropriate handlers based on selection
 */
async function handleMultiSourceResult(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService,
    into: NoteTarget,
    result: MultiSourceModalResult
): Promise<void> {
    logger.debug('Summary', 'handleMultiSourceResult called with:', {
        summarizeNote: result.summarizeNote,
        urls: result.sources.urls.length,
        youtube: result.sources.youtube.length,
        pdfs: result.sources.pdfs,
        documents: result.sources.documents.length,
        audio: result.sources.audio.length,
        personaId: result.personaId
    });

    // Capture the edit context at command start — the write seam re-verifies this
    // captured file/baseline at commit (data-loss safety) before the long pipeline.
    const snapshot = into.snapshot();

    // Use persona from modal result, fallback to settings default
    const personaId = result.personaId || plugin.settings.defaultSummaryPersona;
    const personaPrompt = await plugin.configService.getSummaryPersonaPrompt(personaId);

    // Count total sources to process
    const totalSources =
        (result.summarizeNote ? 1 : 0) +
        result.sources.urls.length +
        result.sources.youtube.length +
        result.sources.pdfs.length +
        result.sources.documents.length +
        result.sources.audio.length +
        result.sources.images.length;

    if (totalSources === 0) {
        say(plugin.t.messages.noSourcesSelected);
        return;
    }

    // For single source, use existing handlers directly
    if (totalSources === 1) {
        if (result.summarizeNote) {
            await summarizeCurrentNote(plugin, into, personaPrompt);
            return;
        }
        if (result.sources.urls.length === 1) {
            const url = result.sources.urls[0];
            try {
                const outcome = await handleUrlSummarization(plugin, pdfService, into, url, personaPrompt, result.focusContext, personaId);
                // Only strip the source URL from the note body if the summary
                // was actually inserted — preserves the user's content when the
                // LLM call fails, config is missing, or user discards the preview.
                if (outcome.success) {
                    await removeSourceFromEditor(plugin, into, url);
                }
            } catch (e) {
                logger.error('Summary', 'Error in handleUrlSummarization:', e);
                say(plugin.t.messages.errorGeneric.replace('{error}', e instanceof Error ? e.message : 'Unknown error'));
            }
            return;
        }
        if (result.sources.youtube.length === 1) {
            const url = result.sources.youtube[0];
            try {
                const inserted = await handleYouTubeSummarization(plugin, into, url, personaPrompt, result.focusContext, personaId);
                // The link leaves the text only when its summary is in the note
                if (inserted) await removeSourceFromEditor(plugin, into, url);
            } catch (e) {
                logger.error('Summary', 'Error in handleYouTubeSummarization:', e);
                say(plugin.t.messages.errorGeneric.replace('{error}', e instanceof Error ? e.message : 'Unknown error'));
            }
            return;
        }
        if (result.sources.pdfs.length === 1) {
            const pdf = result.sources.pdfs[0];
            if (pdf.isVaultFile) {
                // Use Obsidian's link resolution to handle short links (just filename)
                // getFirstLinkpathDest resolves links relative to the current file
                let file = plugin.app.metadataCache.getFirstLinkpathDest(pdf.path, into.file.path);

                // Fallback to direct path lookup if link resolution fails
                if (!file) {
                    const directFile = plugin.app.vault.getAbstractFileByPath(pdf.path);
                    if (directFile instanceof TFile) {
                        file = directFile;
                    }
                }

                if (file instanceof TFile) {
                    try {
                        await handlePdfSummarization(plugin, pdfService, into, { path: file.path, isVaultFile: true }, personaPrompt, result.focusContext, personaId);
                    } catch (e) {
                        logger.error('Summary', 'Error in handlePdfSummarization:', e);
                        say(plugin.t.messages.errorProcessingPdf.replace('{error}', e instanceof Error ? e.message : 'Unknown error'));
                    }
                } else {
                    say(plugin.t.messages.couldNotFindPdfFile.replace('{path}', pdf.path));
                }
            } else {
                try {
                    await handlePdfSummarization(plugin, pdfService, into, { path: pdf.path, isVaultFile: false }, personaPrompt, result.focusContext, personaId);
                } catch (e) {
                    logger.error('Summary', 'Error in handlePdfSummarization (outside the vault):', e);
                    say(plugin.t.messages.errorProcessingExternalPdf.replace('{error}', e instanceof Error ? e.message : 'Unknown error'));
                }
            }
            return;
        }
        if (result.sources.documents.length === 1) {
            const document = result.sources.documents[0];
            try {
                await handleDocumentSummarization(plugin, into, document, personaPrompt, result.focusContext, personaId);
            } catch (e) {
                logger.error('Summary', 'Error in handleDocumentSummarization:', e);
                say(plugin.t.messages.errorProcessingDocument.replace('{error}', e instanceof Error ? e.message : 'Unknown error'));
            }
            return;
        }
        // Single audio: fall through to multi-source path below
        // (the already-selected file is processed directly, no second picker)
    }

    // Flatten the grouped selection into an ordered, editor-free source list (note →
    // urls → youtube → pdfs → documents → audio → images) for the orchestrator. Order
    // matches the legacy per-source loops so the checklist + references are identical.
    const resolved: ResolvedSource[] = [];
    if (result.summarizeNote) resolved.push({ kind: 'note', file: into.file });
    for (const url of result.sources.urls) resolved.push({ kind: 'url', url });
    for (const url of result.sources.youtube) resolved.push({ kind: 'youtube', url });
    for (const pdf of result.sources.pdfs) resolved.push({ kind: 'pdf', path: pdf.path, isVaultFile: pdf.isVaultFile });
    for (const doc of result.sources.documents) resolved.push({ kind: 'document', path: doc.path, isVaultFile: doc.isVaultFile });
    for (const audio of result.sources.audio) resolved.push({ kind: 'audio', path: audio.path, isVaultFile: audio.isVaultFile });
    for (const image of result.sources.images) resolved.push({ kind: 'image', path: image.path });

    // Per-source processing is owned by MultiSourceOrchestrator (Cluster C decomposition).
    // The command adapter keeps the editor/snapshot/write seam; the orchestrator is
    // editor-free and returns an ordered BatchResult the collaborators format + persist.
    const orchestrator = new MultiSourceOrchestrator({
        app: plugin.app,
        plugin,
        summarizeContent: (content, persona, focus, isRaw, signal) => callSummarizeService(plugin, content, persona, focus, isRaw, signal),
        summarizePdf: (path, isVault, options) => summarizePdfWithFullWorkflow(plugin, pdfService, path, isVault, options),
        extractDocument: (document) => extractDocumentTextForMultiSource(plugin, into.file, document),
        notify: (message, timeoutMs) => { say(message, timeoutMs); },
        onAudioCleanup: async (file, transcriptionResult) => {
            const { offerPostTranscriptionCleanup } = await import('../services/audioCleanupService');
            await offerPostTranscriptionCleanup(plugin, { file, transcriptionResult });
        },
    });

    const today = new Date().toISOString().split('T')[0];
    const runResult = await orchestrator.run(resolved, {
        personaPrompt,
        focusContext: result.focusContext,
        currentFilePath: into.file.path,
        today,
        onProgress: (done, total) => {
            summaryProgress(
                plugin.t.messages.processingSourceXofY
                    .replace('{current}', String(done + 1))
                    .replace('{total}', String(total)),
            );
        },
        signal: summarySignal(),
    });

    if (summaryStopped()) return;

    if (!runResult.ok) {
        say(plugin.t.messages.errorGeneric.replace('{error}', 'Could not process sources'), 8000);
        return;
    }

    const outcomes = runResult.value.items;
    const allSources = outcomes.map(o => o.processed);
    const successes = outcomes.filter(o => o.processed.success);
    const summaryInsertion = new SummaryInsertion(
        (prompt, signal) => callSummarizeService(plugin, prompt, '', undefined, true, signal),
    );

    // If no summaries but we have sources, show the status checklist (or a single notice).
    if (successes.length === 0) {
        if (allSources.length > 1) {
            const failureOutput = buildFailureChecklist(outcomes);
            const { urlsToRemove, vaultFilePaths } = deriveCleanupTargets(outcomes, result.sources);

            const failureAction = await showResultOrInsert(plugin, failureOutput, () => tracked(plugin, into, async () => {
                // Append the failure checklist to the existing body (never wipe it — H7),
                // via the additive composite write seam (SummaryResultModal is the gate).
                const target = {
                    kind: 'composite' as const,
                    filePath: snapshot.filePath,
                    baseline: snapshot.baseline,
                    recompute: new NoteMutation()
                        .cleanupSources(urlsToRemove, vaultFilePaths)
                        .appendToEnd(failureOutput)
                        .build(),
                };
                const r = await applyNoteEdit(plugin, target, { review: false });
                return r.ok;
            }), true, null, undefined, undefined, plugin.t.messages.goesAtEnd.replace('{note}', () => into.file.basename));
            if (failureAction === 'discard') {
                say(plugin.t.messages.noContentCouldBeSummarized);
            }
        } else {
            const error = allSources[0]?.error || 'Unknown error';
            say(plugin.t.messages.errorGeneric.replace('{error}', error), 8000);
        }
        return;
    }

    // Build the combined summary (synthesis + checklist) via SummaryInsertion.
    const synthServiceType = plugin.settings.serviceType === 'cloud'
        ? plugin.settings.cloudServiceType
        : 'local';
    const maxSynthesisChars = getMaxContentChars(synthServiceType) - 2000; // prompt overhead
    const combinedOutput = await summaryInsertion.buildCombinedSummary({
        outcomes,
        focusContext: result.focusContext,
        personaPrompt,
        maxSynthesisChars,
    });

    // Compute cleanup targets + show preview; all editor mutations deferred to doInsert.
    const { urlsToRemove, vaultFilePaths } = deriveCleanupTargets(outcomes, result.sources);
    const vaultFilePathsSet = new Set<string>(vaultFilePaths);

    await showResultOrInsert(plugin, combinedOutput, () => tracked(plugin, into, async () => {
        // ADDITIVE (plan D2): strip processed source links, APPEND the summary section
        // (preserving the body), add references, ensure structure — one composite edit
        // with NO baseline gate (a benign concurrent keystroke never discards it — G2).
        const mutation = new NoteMutation()
            .cleanupSources(urlsToRemove, vaultFilePaths)
            .appendSection(combinedOutput);
        addSourceReferences(mutation, outcomes, vaultFilePathsSet);
        mutation.tidyHeadings();

        const r = await applyNoteEdit(
            plugin,
            { kind: 'composite', filePath: snapshot.filePath, baseline: snapshot.baseline, recompute: mutation.build() },
            { review: false },
        );
        return r.ok;
    }), true, null, undefined, undefined, plugin.t.messages.goesAtEnd.replace('{note}', () => into.file.basename));
}

/**
 * Remove a single source URL from the note (after processing, before moving it to
 * References). Routes through the write seam (additive cleanup, no review) so it
 * targets the editor's actual note and preserves cursor via the minimal-diff write.
 */
async function removeSourceFromEditor(plugin: AIOrganiserPlugin, into: NoteTarget, url: string): Promise<void> {
    const snapshot = into.snapshot();
    const target = {
        kind: 'composite' as const,
        filePath: snapshot.filePath,
        baseline: snapshot.baseline,
        recompute: new NoteMutation().cleanupSources([url]).build(),
    };
    const done = await tracked(plugin, into, () => applyNoteEdit(plugin, target, { review: false }), (r) => r.ok);
    // Best effort (the source was processed already), but a write that did not land is not silent.
    if (!done.ok) logger.warn('Summarize', `Could not remove the processed source from the note (${done.error})`);
}

/**
 * Call the summarize service to get a summary
 */
async function callSummarizeService(
    plugin: AIOrganiserPlugin,
    content: string,
    personaPrompt: string,
    focusContext?: string,
    isRawPrompt: boolean = false,
    signal?: AbortSignal
): Promise<string | null> {
    try {
        // Raw prompt (already built upstream — e.g. synthesis prompt): skip
        // quality-threshold auto-chunking. Caller controls prompt size.
        if (isRawPrompt) {
            // D3: hold the foreground gate so background indexing yields.
            // G1: thread the abort signal so an in-flight summarize can be cancelled.
            const response = await plugin.withForeground(() => withBusyIndicator(plugin, () => summarizeText(pluginContext(plugin), content, { signal: signal ?? summarySignal() })));
            return response.success ? response.content || null : null;
        }

        // Quality-threshold auto-chunking for individual sources (URL text,
        // YouTube transcript, PDF text fallback, audio transcript, extracted
        // doc text, note content). ONE check here covers all 6 multi-source
        // per-source handlers uniformly.
        const serviceType = plugin.settings.serviceType === 'cloud'
            ? plugin.settings.cloudServiceType
            : 'local';
        const qualityAssessment = assessContent(content, 'summarization', serviceType, plugin.settings);

        if (qualityAssessment.strategy !== 'direct') {
            // Route through orchestrator for hierarchical map-reduce.
            const summary = await summarizeContentInChunks(
                plugin, content, serviceType, personaPrompt, focusContext,
            );
            return summary || null;
        }

        const language = getLanguageNameForPrompt(plugin.settings.summaryLanguage);
        const promptOptions: SummaryPromptOptions = {
            length: plugin.settings.summaryLength,
            language,
            personaPrompt,
            longSource: isLongSource(content),
            userContext: focusContext,
        };
        const prompt = buildSummaryPrompt(promptOptions);
        const finalPrompt = insertContentIntoPrompt(prompt, content);

        const response = await plugin.withForeground(() => withBusyIndicator(plugin, () => summarizeText(pluginContext(plugin), finalPrompt, { signal: signal ?? summarySignal() })));
        return response.success ? response.content || null : null;
    } catch (e) {
        logger.error('Summary', 'Failed to summarize content:', e);
        return null;
    }
}

// buildSynthesisPrompt moved to src/services/multiSource/summaryInsertion.ts (Cluster C).
// Removed dead functions: handleSmartTarget, openSummarizeSourceModal (unused)

async function summarizeCurrentNote(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    personaPrompt: string
): Promise<void> {
    // As it stands in its editor, with what is not saved yet
    const content = toModelText(into.openText() ?? await plugin.app.vault.read(into.file), into.file.path);
    if (!content.trim()) {
        say(plugin.t.messages.noContent);
        return;
    }

    await handleTextSummarization(plugin, into, content, personaPrompt);
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- exported helper retained for future reuse
async function openUrlSummarizeModal(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService,
    into: NoteTarget
): Promise<void> {
    const personas = await plugin.configService.getSummaryPersonas();
    const modal = new UrlInputModal(
        plugin.app,
        plugin.t,
        plugin.settings.defaultSummaryPersona,
        personas,
        plugin.settings.enableStudyCompanion,
        (result) => { void (async () => {
            const personaPrompt = await plugin.configService.getSummaryPersonaPrompt(result.personaId);
            await handleUrlSummarization(plugin, pdfService, into, result.url, personaPrompt, result.context, result.personaId);
        })(); }
    );
    modal.open();
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- exported helper retained for future reuse
async function openPdfSummarizeModal(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService,
    into: NoteTarget,
    view: MarkdownView
): Promise<void> {
    if (!(await canSummarizePdf(plugin))) {
        say(plugin.t.settings.pdf?.noProviderConfigured || plugin.t.messages.pdfNotSupported);
        return;
    }

    const defaultPersona = plugin.settings.defaultSummaryPersona;
    const personas = await plugin.configService.getSummaryPersonas();
    const currentFile = view.file;

    const embeddedPdfs: TFile[] = [];
    if (currentFile) {
        const content = await plugin.app.vault.read(currentFile);
        const pdfLinks = findEmbeddedPdfLinks(content);
        logger.debug('Summary', 'Current file:', currentFile.path);
        logger.debug('Summary', 'Found PDF links in note:', pdfLinks);
        for (const linkPath of pdfLinks) {
            const resolved = plugin.app.metadataCache.getFirstLinkpathDest(linkPath, currentFile.path);
            logger.debug('Summary', `Resolving link: ${linkPath} -> resolved: ${resolved?.path || 'null'}`);
            if (resolved instanceof TFile && resolved.extension === 'pdf') {
                embeddedPdfs.push(resolved);
            }
        }
        logger.debug('Summary', 'Embedded PDFs found:', embeddedPdfs.map(f => f.path));
    }

    let pdfs = pdfService.getPdfsInAttachments();
    if (pdfs.length === 0) {
        pdfs = pdfService.getAllPdfs();
    }

    if (pdfs.length === 0 && embeddedPdfs.length === 0) {
        say(plugin.t.messages.noPdfsFound);
        return;
    }

    const embeddedPaths = new Set(embeddedPdfs.map(f => f.path));
    const otherPdfs = pdfs.filter(f => !embeddedPaths.has(f.path));
    const orderedPdfs = [...embeddedPdfs, ...otherPdfs];

    const modal = new PdfSelectModal(
        plugin.app,
        plugin.t,
        orderedPdfs,
        defaultPersona,
        personas,
        plugin.settings.enableStudyCompanion,
        (result) => { void (async () => {
            if (result.file) {
                const personaPrompt = await plugin.configService.getSummaryPersonaPrompt(result.personaId);
                await handlePdfSummarization(plugin, pdfService, into, { path: result.file.path, isVaultFile: true }, personaPrompt, result.context, result.personaId);
            }
        })(); },
        (result) => { void (async () => {
            const personaPrompt = await plugin.configService.getSummaryPersonaPrompt(result.personaId);
            await handlePdfSummarization(plugin, pdfService, into, { path: result.externalPath, isVaultFile: false }, personaPrompt, result.context, result.personaId);
        })(); }
    );
    modal.open();
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- exported helper retained for future reuse
async function openYouTubeSummarizeModal(
    plugin: AIOrganiserPlugin,
    into: NoteTarget
): Promise<void> {
    const personas = await plugin.configService.getSummaryPersonas();
    const modal = new YouTubeInputModal(
        plugin.app,
        plugin.t,
        plugin.settings.defaultSummaryPersona,
        personas,
        plugin.settings.enableStudyCompanion,
        (result) => { void (async () => {
            const personaPrompt = await plugin.configService.getSummaryPersonaPrompt(result.personaId);
            await handleYouTubeSummarization(plugin, into, result.url, personaPrompt, result.context, result.personaId);
        })(); }
    );
    modal.open();
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- exported helper retained for future reuse
async function openAudioSummarizeModal(
    plugin: AIOrganiserPlugin,
    into: NoteTarget
): Promise<void> {
    // Use the new helper that checks dedicated key, main provider, and provider settings
    const transcriptionConfig = await getAudioTranscriptionApiKey(plugin);

    if (!transcriptionConfig) {
        say(await transcriptionUnavailableMessage(
            plugin,
            plugin.t.settings.audioTranscription?.noKeyWarning ||
            'Audio transcription requires OpenAI or Groq API key. Configure in Settings > Your AI.'
        ));
        return;
    }

    const personas = await plugin.configService.getSummaryPersonas();
    const modal = new AudioSelectModal(
        plugin.app,
        plugin.t,
        plugin.settings.defaultSummaryPersona,
        personas,
        plugin.settings.enableStudyCompanion,
        (result: AudioSelectResult) => { void (async () => {
            await handleAudioSummarization(plugin, into, result, transcriptionConfig.provider, transcriptionConfig.key, transcriptionConfig.azureEndpoint);
        })(); }
    );
    modal.open();
}

// Removed dead functions: detectTargetFromFrontmatter, normalizeFrontmatterValue (unused)

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- exported helper retained for future reuse
function detectTargetFromText(
    plugin: AIOrganiserPlugin,
    text: string,
    currentFile: TFile,
    allowText: boolean
): SmartSummarizeTarget {
    const trimmed = text.trim();
    if (!trimmed) {
        return { type: 'none' };
    }

    const externalPdfPath = extractExternalPdfPath(trimmed);
    if (externalPdfPath) {
        return { type: 'external-pdf', path: externalPdfPath };
    }

    const internalPdf = extractInternalPdfFile(plugin, trimmed, currentFile);
    if (internalPdf) {
        return { type: 'internal-pdf', file: internalPdf };
    }

    const url = extractUrl(trimmed);
    if (url) {
        return { type: 'url', url };
    }

    if (allowText) {
        return { type: 'selection-text', text: trimmed };
    }

    return { type: 'none' };
}

function extractInternalPdfFile(
    plugin: AIOrganiserPlugin,
    text: string,
    currentFile: TFile
): TFile | null {
    const wikiLinkRegex = /!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]|\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
    const matches = [...text.matchAll(wikiLinkRegex)];

    for (const match of matches) {
        const rawPath = match[1] || match[2];
        if (!rawPath) continue;
        const trimmedPath = rawPath.trim();
        if (!trimmedPath.toLowerCase().endsWith('.pdf')) {
            continue;
        }
        const resolved = plugin.app.metadataCache.getFirstLinkpathDest(trimmedPath, currentFile.path);
        if (resolved instanceof TFile && resolved.extension === 'pdf') {
            return resolved;
        }
    }

    if (text.toLowerCase().endsWith('.pdf')) {
        const resolved = plugin.app.metadataCache.getFirstLinkpathDest(text, currentFile.path);
        if (resolved instanceof TFile && resolved.extension === 'pdf') {
            return resolved;
        }
    }

    return null;
}

/**
 * Find all embedded PDF links in note content
 * Returns array of link paths (without resolved TFiles)
 */
function findEmbeddedPdfLinks(content: string): string[] {
    const pdfLinks: string[] = [];
    // Match both ![[file.pdf]] and [[file.pdf]] patterns
    const wikiLinkRegex = /!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]|\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
    const matches = [...content.matchAll(wikiLinkRegex)];

    for (const match of matches) {
        const rawPath = match[1] || match[2];
        if (!rawPath) continue;
        const trimmedPath = rawPath.trim();
        if (trimmedPath.toLowerCase().endsWith('.pdf')) {
            pdfLinks.push(trimmedPath);
        }
    }

    return pdfLinks;
}

function extractExternalPdfPath(text: string): string | null {
    const fileUrlMatch = text.match(/file:\/\/\/[^\s)\]]+/i);
    if (fileUrlMatch && fileUrlMatch[0].toLowerCase().includes('.pdf')) {
        return trimTrailingPunctuation(fileUrlMatch[0]);
    }

    const windowsPathMatch = text.match(/[a-zA-Z]:[\\/][^\s)\]]+\.pdf/i);
    if (windowsPathMatch) {
        return trimTrailingPunctuation(windowsPathMatch[0]);
    }

    const unixPathRegex = /\/[^\s)\]]+\.pdf/gi;
    for (const match of text.matchAll(unixPathRegex)) {
        const prefix = text.slice(0, match.index);
        if (prefix.endsWith('http:') || prefix.endsWith('https:')) {
            continue;
        }
        return trimTrailingPunctuation(match[0]);
    }

    return null;
}

function extractUrl(text: string): string | null {
    const markdownLinkMatch = text.match(/\[[^\]]+\]\((https?:\/\/[^)]+)\)/i);
    if (markdownLinkMatch) {
        return trimTrailingPunctuation(markdownLinkMatch[1]);
    }

    const urlMatch = text.match(/https?:\/\/[^\s)\]]+/i);
    if (urlMatch) {
        return trimTrailingPunctuation(urlMatch[0]);
    }

    return null;
}

function trimTrailingPunctuation(value: string): string {
    return value.replace(/[.,;:!?]+$/, '');
}

/**
 * Handle URL summarization with privacy notice, content size handling, and chunking
 */
async function handleUrlSummarization(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService,
    into: NoteTarget,
    url: string,
    personaPrompt: string,
    userContext?: string,
    personaId?: string
): Promise<{ success: boolean }> {
    // Preflight: abort before any destructive action if the LLM isn't configured.
    // Without this, summarizeAndInsert returns a soft failure and the caller still
    // strips the source URL from the note body — user sees an empty note and a
    // brief toast that's easy to miss.
    const configError = await checkMainProviderConfigured(plugin);
    if (configError) {
        say(configError, 10_000);
        return { success: false };
    }

    const serviceType = plugin.settings.serviceType === 'cloud'
        ? plugin.settings.cloudServiceType
        : 'local';

    // Privacy notice gating (centralized)
    {
        const proceed = await ensurePrivacyConsent(plugin, serviceType);
        if (!proceed) return { success: false };
    }

    // A PDF, or a file shared from Google Drive: read from where it is, nothing saved in the vault
    const asPdf = async (): Promise<{ success: boolean }> => {
        if (!(await canSummarizePdf(plugin))) {
            say(plugin.t.settings.pdf?.noProviderConfigured || plugin.t.messages.pdfNotSupported, 10_000);
            return { success: false };
        }
        return { success: await handlePdfSummarization(plugin, pdfService, into, { path: url, isVaultFile: false }, personaPrompt, userContext, personaId) };
    };
    if (isPdfUrl(url) || driveFileId(url)) {
        return asPdf();
    }

    say(plugin.t.messages.fetchingUrl);

    const result = await fetchArticle(url);
    // Cancelled while the page was read: no browser is opened and nothing is asked
    if (summaryStopped()) return { success: false };

    logger.debug('Summary', 'URL fetch result:', {
        success: result.success,
        error: result.error,
        hasContent: !!result.content,
        contentLength: result.content?.content?.length || 0,
        textContentLength: result.content?.textContent?.length || 0,
        title: result.content?.title
    });

    if (result.success && result.content) {
        // Show progress - summarization can take a while for large content
        const contentSize = result.content.textContent?.length || 0;
        const sizeDesc = contentSize > 15000 ? 'large article' : contentSize > 5000 ? 'article' : 'content';
        summaryProgress(plugin.t.messages.summarizingName.replace('{name}', () => `${sizeDesc} (${Math.round(contentSize / 1000)}k chars)`));

        // Check content size against limits
        const content = result.content.content; // Markdown content
        const maxChars = getMaxContentChars(serviceType);

        logger.debug('Summary', 'Content to summarize:', {
            length: content.length,
            preview: content.substring(0, 500)
        });

        if (isContentTooLarge(content, serviceType)) {
            // Exceeds provider HARD limit — still need user choice because
            // truncate vs chunk is a genuine cost/time trade-off.
            const choice = await showContentSizeModal(plugin, content.length, maxChars);

            if (choice === 'cancel') {
                return { success: false };
            } else if (choice === 'truncate') {
                const truncatedContent = truncateContent(content, serviceType);
                const res = await summarizeAndInsert(plugin, into, truncatedContent, result.content, personaPrompt, userContext, personaId);
                say(plugin.t.messages.contentTruncated);
                return res;
            } else if (choice === 'chunk') {
                return await summarizeInChunks(plugin, into, content, result.content, serviceType, personaPrompt, userContext);
            }
            return { success: false };
        }

        // Quality-threshold auto-chunking — content fits under the hard
        // limit but exceeds the quality threshold, so one-shot summaries
        // would lose middle-of-content detail. Auto-chunk transparently.
        const qualityAssessment = assessContent(content, 'summarization', serviceType, plugin.settings);
        if (qualityAssessment.strategy !== 'direct') {
            return await summarizeInChunks(plugin, into, content, result.content, serviceType, personaPrompt, userContext);
        }

        return await summarizeAndInsert(plugin, into, content, result.content, personaPrompt, userContext, personaId);
    } else if (result.isPdfUrl) {
        return asPdf();
    } else if (result.requiresPdfFallback) {
        // Offer PDF fallback
        say(plugin.t.messages.fetchFailed + ' ' + plugin.t.messages.openingBrowser);
        openInBrowser(url);

        // Show instructions for longer time
        say(plugin.t.messages.pdfInstructions, 10000);
        return { success: false };
    } else {
        say(`Error: ${result.error}`);
        return { success: false };
    }
}

/**
 * Handle plain text summarization (selection)
 */
async function handleTextSummarization(
    plugin: AIOrganiserPlugin,
    into: NoteTarget | null,
    text: string,
    personaPrompt: string,
    userContext?: string,
    run: SummaryRun = {}
): Promise<SummaryResultAction | undefined> {
    const serviceType = plugin.settings.serviceType === 'cloud'
        ? plugin.settings.cloudServiceType
        : 'local';

    // Privacy notice gating (centralized)
    {
        const proceed = await ensurePrivacyConsent(plugin, serviceType);
        if (!proceed || run.signal?.aborted) return undefined;
    }

    const maxChars = getMaxContentChars(serviceType);

    if (isContentTooLarge(text, serviceType)) {
        const choice = await showContentSizeModal(plugin, text.length, maxChars);

        if (choice === 'cancel' || run.signal?.aborted) {
            return undefined;
        } else if (choice === 'truncate') {
            const truncatedContent = truncateContent(text, serviceType);
            const action = await summarizePlainTextAndInsert(plugin, into, truncatedContent, personaPrompt, userContext, run);
            if (!run.signal?.aborted) say(plugin.t.messages.contentTruncated);
            return action;
        } else if (choice === 'chunk') {
            return summarizePlainTextInChunks(plugin, into, text, serviceType, personaPrompt, userContext, run);
        }
        return undefined;
    }

    // Quality-threshold auto-chunking — selection or note body that fits
    // under the hard limit but exceeds the quality threshold (~40K chars).
    const qualityAssessment = assessContent(text, 'summarization', serviceType, plugin.settings);
    if (qualityAssessment.strategy !== 'direct') {
        return summarizePlainTextInChunks(plugin, into, text, serviceType, personaPrompt, userContext, run);
    }

    return summarizePlainTextAndInsert(plugin, into, text, personaPrompt, userContext, run);
}

const mainService = (plugin: AIOrganiserPlugin): string => (plugin.settings.serviceType === 'cloud' ? plugin.settings.cloudServiceType : 'local');

/** Asks for consent, reads the PDF and has it summarised. Null when there is no summary; the person has been told why. */
async function readAndSummarizePdf(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService,
    pdf: { path: string; isVaultFile: boolean },
    personaPrompt: string,
    userContext?: string
): Promise<{ summary: string; body: string; pdfContent: PdfContent } | null> {
    // The company that reads the PDF, which need not be the one of the main AI
    const reader = (await getPdfProviderConfig(plugin))?.provider ?? mainService(plugin);
    if (!(await ensurePrivacyConsent(plugin, reader))) return null;

    say(plugin.t.messages.readingPdf);
    const result = await withBusyIndicator(plugin, () => summarizePdfWithFullWorkflow(plugin, pdfService, pdf.path, pdf.isVaultFile, { personaPrompt, userContext }));
    if (summaryStopped()) return null;
    if (!result.success || !result.summary || !result.pdfContent) {
        say(result.error || 'Failed to summarize PDF', 20_000);
        return null;
    }
    return { summary: `${result.notice ?? ''}${result.summary}`, body: result.summary, pdfContent: result.pdfContent };
}

/** The PDF that was clicked, summarised. No note is part of this, so the summary goes to a note of its own, once the person says so. */
export async function summarizePdfFile(plugin: AIOrganiserPlugin, pdf: TFile): Promise<void> {
    if (!(await canSummarizePdf(plugin))) {
        say(plugin.t.settings.pdf?.noProviderConfigured || plugin.t.messages.pdfNotSupported);
        return;
    }
    const personaPrompt = await plugin.configService.getSummaryPersonaPrompt(plugin.settings.defaultSummaryPersona);
    await inSummaryRun(plugin, pdf.basename, async () => {
        const done = await readAndSummarizePdf(plugin, new PdfService(plugin.app), { path: pdf.path, isVaultFile: true }, personaPrompt);
        if (!done) return;
        await showResultOrInsert(plugin, done.summary, () => saveResultNote(plugin, pdf, plugin.t.messages.summaryNoteName.replace('{name}', () => pdf.basename), done.summary), true, null, undefined, plugin.t.modals.summaryResult.saveAsNote);
    });
}

/**
 * Handle PDF summarization
 */
async function handlePdfSummarization(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService,
    into: NoteTarget,
    pdf: { path: string; isVaultFile: boolean },
    personaPrompt: string,
    userContext?: string,
    personaId?: string
): Promise<boolean> {
    const result = await readAndSummarizePdf(plugin, pdfService, pdf, personaPrompt, userContext);
    if (!result) return false;

    // Preview modal + metadata — outside busy indicator
    const action = await insertPdfSummary(into, result.summary, result.pdfContent, plugin, pdf.isVaultFile, true);

    // Only skip metadata if user actively chose NOT to insert (copy/discard)
    if (action && action !== 'cursor') return false;

    // The words are counted in the editor: what was just inserted may not be saved yet
    if (personaId) {
        await tracked(plugin, into, () => markNoteProcessed(plugin, into.file, {
            summary: createSummaryHook(result.body),
            source_url: result.pdfContent.filePath,
        }, { contentForWordCount: into.openText() }));
    }
    return true;
}

/**
 * Handle document summarization (docx/xlsx/pptx/txt/rtf)
 */
async function handleDocumentSummarization(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    document: { path: string; isVaultFile: boolean },
    personaPrompt: string,
    userContext?: string,
    _personaId?: string
): Promise<void> {
    const result = await extractDocumentTextForMultiSource(plugin, into.file, document);
    if (!result.success || !result.text) {
        say(result.error || 'Failed to extract document text');
        return;
    }

    const serviceType = plugin.settings.serviceType === 'cloud'
        ? plugin.settings.cloudServiceType
        : 'local';

    // Quality-threshold auto-chunking — Word/PowerPoint/Excel docs can
    // easily exceed 40K chars (a 20-page Word doc averages ~60K chars).
    const qualityAssessment = assessContent(result.text, 'document', serviceType, plugin.settings);
    if (qualityAssessment.strategy !== 'direct') {
        await summarizePlainTextInChunks(plugin, into, result.text, serviceType, personaPrompt, userContext);
        return;
    }

    await summarizePlainTextAndInsert(plugin, into, result.text, personaPrompt, userContext);
}

async function extractDocumentTextForMultiSource(
    plugin: AIOrganiserPlugin,
    currentFile: TFile,
    document: { path: string; isVaultFile: boolean }
): Promise<{ success: boolean; text?: string; error?: string }> {
    const documentService = new DocumentExtractionService(plugin.app);

    if (document.isVaultFile) {
        let file = plugin.app.metadataCache.getFirstLinkpathDest(document.path, currentFile.path);

        if (!file) {
            const directFile = plugin.app.vault.getAbstractFileByPath(document.path);
            if (directFile instanceof TFile) {
                file = directFile;
            }
        }

        if (!file) {
            return { success: false, error: 'Document file not found in vault' };
        }

        const result = await documentService.extractText(file);
        if (!result.success || !result.text) {
            return { success: false, error: result.error || 'Failed to extract document text' };
        }

        const text = await applyMultiSourceTruncation(plugin, result.text, file.basename);
        return { success: true, text };
    }

    const progressNotice = (status: string) => {
        const t = plugin.t.minutes;
        const message = status.startsWith('Downloading')
            ? (t?.downloadingDocument || status)
            : (t?.extractingText || status);
        say(message, 2000);
    };
    const result = await documentService.extractFromUrl(document.path, progressNotice);
    if (!result.success || !result.text) {
        return { success: false, error: result.error || 'Failed to extract document from URL' };
    }

    const title = document.path.split('/').pop() || document.path;
    const text = await applyMultiSourceTruncation(plugin, result.text, title);
    return { success: true, text };
}

async function applyMultiSourceTruncation(
    plugin: AIOrganiserPlugin,
    text: string,
    title: string
): Promise<string> {
    const maxChars = documentChars(plugin.settings.multiSourceMaxDocumentChars);
    const behavior = plugin.settings.multiSourceOversizedBehavior || 'full';

    if (text.length <= maxChars) return text;

    if (behavior === 'full') {
        return text;
    }

    if (behavior === 'truncate') {
        return truncateAtBoundary(text, maxChars, '\n\n[Truncated...]');
    }

    const confirmMessage = `Document "${title}" is ${text.length} chars (limit ${maxChars}). Use full content?`;
    const useFull = await plugin.showConfirmationDialog(confirmMessage);
    return useFull ? text : truncateAtBoundary(text, maxChars, '\n\n[Truncated...]');
}

/**
 * Handle audio file transcription and summarization
 */
async function handleAudioSummarization(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    result: AudioSelectResult,
    provider: TranscriptionProvider,
    apiKey: string,
    azureEndpoint?: string
): Promise<void> {
    const { file, externalPath, language, context, needsCompression } = result;
    const serviceType = plugin.settings.serviceType === 'cloud'
        ? plugin.settings.cloudServiceType
        : 'local';
    const mobileWarningThresholdMb = 10;

    // Privacy notice gating (centralized)
    {
        const proceed = await ensurePrivacyConsent(plugin, serviceType);
        if (!proceed) return;
    }

    let transcriptionResult;
    let audioName: string;
    let audioPath: string;

    // Handle external file (outside vault)
    if (externalPath) {
        if (Platform.isMobile) {
            say(plugin.t.messages.mobileExternalNotSupported);
            return;
        }
        const path = getPath();
        if (!path) {
            say(plugin.t.messages.mobileExternalNotSupported);
            return;
        }
        audioName = path.basename(externalPath, path.extname(externalPath));
        audioPath = externalPath;

        // External files: compression not yet supported, transcribe directly
        if (needsCompression) {
            say(plugin.t.messages.externalCompressionNotSupported ||
                'Compression for external files not yet supported. Please use a smaller file or compress it externally.');
            return;
        }

        say(plugin.t.messages.transcribingAudio || 'Transcribing audio...');

        transcriptionResult = await transcribeExternalAudio(externalPath, {
            provider,
            apiKey,
            azureEndpoint,
            language: language || plugin.settings.summaryLanguage || undefined,
            prompt: context || undefined
        });
    } else if (file) {
        // Mobile data warning for large files
        if (Platform.isMobile && file.stat?.size) {
            const sizeMb = Math.ceil(file.stat.size / (1024 * 1024));
            if (sizeMb >= mobileWarningThresholdMb) {
                const proceed = await plugin.showConfirmationDialog(
                    plugin.t.messages.mobileDataWarning.replace('{size}', String(sizeMb))
                );
                if (!proceed) {
                    return;
                }
            }
        }

        // Handle vault file
        audioName = file.basename;
        audioPath = file.path;

        // Use unified workflow that handles compression/chunking automatically
        transcriptionResult = await withBusyIndicator(plugin, () =>
            transcribeAudioWithFullWorkflow(
                plugin.app,
                file,
                {
                    provider,
                    apiKey,
                    azureEndpoint,
                    language: language || plugin.settings.summaryLanguage || undefined,
                    prompt: context || undefined
                },
                (progress: AudioWorkflowProgress) => {
                    logger.debug('Summary', 'Audio workflow progress:', progress);
                    // Show progress notices for key stages
                    if (progress.stage === 'checking') {
                        // Silent - no notice needed
                    } else if (progress.stage === 'compressing') {
                        if (progress.progress % 25 === 0 || progress.progress === 5) {
                            say(`Compressing: ${progress.progress}%`);
                        }
                    } else if (progress.stage === 'chunking') {
                        say(progress.message);
                    } else if (progress.stage === 'transcribing') {
                        if (progress.totalChunks && progress.totalChunks > 1) {
                            // Only show every 3rd chunk or first/last
                            if (progress.currentChunk === 1 ||
                                progress.currentChunk === progress.totalChunks ||
                                (progress.currentChunk && progress.currentChunk % 3 === 0)) {
                                say(`Transcribing chunk ${progress.currentChunk}/${progress.totalChunks} (${progress.progress}%)`);
                            }
                        } else {
                            say(plugin.t.messages.transcribingAudio || 'Transcribing audio...');
                        }
                    } else if (progress.stage === 'error') {
                        say(progress.message);
                    }
                }
            )
        );

        // Handle transcription failure
        if (!transcriptionResult.success) {
            say(
                (plugin.t.messages.transcriptionFailed || 'Transcription failed') +
                `: ${transcriptionResult.error || 'Unknown error'}`
            );
            return;
        }
    } else {
        say('No audio file selected');
        return;
    }

    logger.debug('Summary', 'Transcription result:', transcriptionResult);

    if (!transcriptionResult.success || !transcriptionResult.transcript) {
        say(
            (plugin.t.messages.transcriptionFailed || 'Transcription failed') +
            `: ${transcriptionResult.error || 'Unknown error'}`
        );
        return;
    }

    const transcript = transcriptionResult.transcript;

    logger.debug('Summary', 'Transcript received, length:', transcript.length);

    // Save transcript to file if enabled
    const transcriptPath = await saveTranscriptToFile(
        plugin,
        transcript,
        audioName,
        'audio',
        {
            sourcePath: audioPath,
            duration: transcriptionResult.duration
        }
    );

    if (transcriptPath) {
        logger.debug('Summary', 'Transcript saved to:', transcriptPath);
    }

    // Post-transcription cleanup: offer keep / compress / delete. Not when a transcript that should have been saved was not.
    if (file && !transcriptPath && plugin.settings.saveTranscripts !== 'none') {
        say(formatGuidance(describeError(plugin.t, 'transcript-not-saved')), 10000);
    } else if (file) {
        const { offerPostTranscriptionCleanup } = await import('../services/audioCleanupService');
        await offerPostTranscriptionCleanup(plugin, { file, transcriptionResult });
    }

    // Now summarize the transcript
    say(plugin.t.messages.summarizingTranscript || 'Summarizing transcript...');

    // Check content size against limits
    const maxChars = getMaxContentChars(serviceType);

    // Create a file-like object for external files to pass to summary functions
    const audioFileInfo = {
        basename: audioName,
        path: audioPath,
        isExternal: !!externalPath
    };

    if (isContentTooLarge(transcript, serviceType)) {
        // Exceeds provider HARD limit — keep user choice.
        const choice = await showContentSizeModal(plugin, transcript.length, maxChars);

        if (choice === 'cancel') {
            return;
        } else if (choice === 'truncate') {
            const truncatedContent = truncateContent(transcript, serviceType);
            await summarizeAudioAndInsert(plugin, into, truncatedContent, audioFileInfo, transcriptionResult.duration, undefined, transcriptPath);
            say(plugin.t.messages.contentTruncated);
        } else if (choice === 'chunk') {
            await summarizeAudioInChunks(plugin, into, transcript, audioFileInfo, serviceType, transcriptionResult.duration, transcriptPath);
        }
        return;
    }

    // Quality-threshold auto-chunking — long transcript under hard limit.
    const qualityAssessment = assessContent(transcript, 'summarization', serviceType, plugin.settings);
    if (qualityAssessment.strategy !== 'direct') {
        await summarizeAudioInChunks(plugin, into, transcript, audioFileInfo, serviceType, transcriptionResult.duration, transcriptPath);
        return;
    }

    await summarizeAudioAndInsert(plugin, into, transcript, audioFileInfo, transcriptionResult.duration, undefined, transcriptPath);
}

/**
 * Summarize audio transcript and insert into editor
 */
async function summarizeAudioAndInsert(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    transcript: string,
    file: AudioFileInfo,
    duration?: number,
    personaPrompt?: string,
    transcriptPath?: string | null
): Promise<void> {
    logger.debug('Summary', 'Transcript length:', transcript.length);
    logger.debug('Summary', 'Transcript preview:', transcript.substring(0, 500));

    // Get persona prompt if not provided
    const actualPersonaPrompt = personaPrompt || await plugin.configService.getSummaryPersonaPrompt(plugin.settings.defaultSummaryPersona);

    const promptOptions: SummaryPromptOptions = {
        length: plugin.settings.summaryLength,
        language: getLanguageNameForPrompt(plugin.settings.summaryLanguage),
        personaPrompt: actualPersonaPrompt,
        longSource: isLongSource(transcript),
    };

    const promptTemplate = buildSummaryPrompt(promptOptions);
    const prompt = insertContentIntoPrompt(promptTemplate, transcript);

    logger.debug('Summary', 'Summary prompt length:', prompt.length);

    try {
        const response = await withBusyIndicator(plugin, () => summarizeTextWithLLM(plugin, prompt));

        logger.debug('Summary', 'Summary response:', response);

        if (response.success && response.content) {
            await insertAudioSummary(into, response.content, file, duration, plugin, transcriptPath, true);
        } else {
            say(`Summarization failed: ${response.error || 'Unknown error'}`);
            await insertAudioSummary(into, `[Summarization failed: ${response.error || 'No content returned'}]`, file, duration, plugin, transcriptPath);
        }
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        say(`Error summarizing: ${errorMessage}`);
        await insertAudioSummary(into, `[Error: ${errorMessage}]`, file, duration, plugin, transcriptPath);
    }
}

/**
 * Shared chunked summarization: map phase (per-chunk) → reduce phase (combine).
 * Returns the combined summary string. Callers handle insertion and metadata.
 */
async function summarizeContentInChunks(
    plugin: AIOrganiserPlugin,
    content: string,
    provider: string,
    personaPrompt: string,
    userContext?: string,
    includeCompanion?: boolean,
    run: SummaryRun = {}
): Promise<string> {
    // Delegate to the universal chunking orchestrator so this inherits:
    //   - hierarchical reduce for > 4 chunks
    //   - rolling continuation context between map chunks
    //   - per-chunk error isolation (no "[Error summarizing section N]"
    //     markers embedded in final output — errors logged separately)
    //
    // The orchestrator does char-based chunking via the policy's
    // qualityChunkChars. Callers that want the old provider-hard-limit
    // behaviour can use `summarizeAsStrictlyTruncated()` (future).
    const assessment = assessContent(content, 'summarization', provider, plugin.settings);

    const chunkProgress = (done: number): void => summaryProgress(plugin.t.messages.summarizingChunk
        .replace('{current}', String(done))
        .replace('{total}', String(assessment.estimatedChunks)));
    chunkProgress(1);
    const stop = run.signal ?? summarySignal();

    if (assessment.warningMessage) {
        // Pre-flight advisory for very large content; non-blocking.
        say(assessment.warningMessage, 6000);
    }

    const mapLanguage = getLanguageNameForPrompt(plugin.settings.summaryLanguage);

    // Hold the foreground gate across the whole map-reduce so background indexing
    // yields, matching the single-call path's gating (M12/M21).
    const result = await plugin.withForeground(() => orchestrateChunked(
        content,
        assessment,
        plugin.llmService,
        {
            contentType: 'summarization',
            mapPromptBuilder: (chunk, chunkIndex, total, continuationContext) => {
                const promptOptions: SummaryPromptOptions = {
                    length: 'detailed',
                    language: mapLanguage,
                    personaPrompt,
                    userContext: continuationContext
                        ? `${userContext ?? ''}\n\nPrevious context: ${continuationContext}`.trim()
                        : userContext,
                    chunkIndex,
                    chunkTotal: total,
                };
                // Split so the persona head can ride as a cacheable prefix across chunks.
                const parts = buildSummaryPromptParts(promptOptions);
                return { stablePrefix: parts.stablePrefix, prompt: insertContentIntoPrompt(parts.prompt, chunk) };
            },
            reducePromptBuilder: (parts) => {
                const combineOptions: SummaryPromptOptions = {
                    length: plugin.settings.summaryLength,
                    language: mapLanguage,
                    personaPrompt,
                    userContext,
                    includeCompanion,
                };
                const tmpl = buildChunkCombinePrompt(combineOptions);
                return insertSectionsIntoPrompt(tmpl, parts);
            },
            mapOptions: assessment.mapModelOverride || stop ? { modelOverride: assessment.mapModelOverride, signal: stop } : undefined,
            reduceOptions: stop ? { signal: stop } : undefined,
            onProgress: (done, total) => summaryProgress(
                plugin.t.messages.summarizingChunk.replace('{current}', String(done)).replace('{total}', String(total)),
            ),
        },
    ));

    if (stop?.aborted) return '';

    if (!result.ok && result.errors && result.errors.length > 0) {
        logger.warn('Summarize', `Chunked summarization: ${result.errors.length} chunk(s) failed`, result.errors);
        // A summary without a part the AI service declined would pass for the whole.
        const declined = result.errors.find((e) => e.declined);
        if (declined) {
            showSummaryFailure(plugin, run, { error: declined.error });
            return '';
        }
        if (!result.summary) {
            // All chunks failed — surface error and return empty so caller
            // can handle via its Notice path.
            showSummaryFailure(plugin, run, result.errors[0]);
            return '';
        }
        // Partial success — show warning but return what we have.
        say(`Summary may be incomplete — ${result.errors.length} section(s) failed`, 6000);
    }

    return result.summary ?? '';
}

/**
 * Summarize audio transcript in chunks
 */
async function summarizeAudioInChunks(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    transcript: string,
    file: AudioFileInfo,
    provider: string,
    duration?: number,
    transcriptPath?: string | null
): Promise<void> {
    const personaPrompt = await plugin.configService.getSummaryPersonaPrompt(plugin.settings.defaultSummaryPersona);

    const { finalContent } = await withBusyIndicator(plugin, async () => {
        const result = await summarizeContentInChunks(plugin, transcript, provider, personaPrompt);
        return { finalContent: result };
    });

    // summarizeContentInChunks returns '' when all chunks failed — the
    // orchestrator already fired its Notice explaining the failure; we
    // should not insert a broken summary-plus-references block into the
    // note on top of that (audit finding M7 2026-04-23).
    if (!finalContent || !finalContent.trim()) return;

    await insertAudioSummary(into, finalContent, file, duration, plugin, transcriptPath, true);
}

/**
 * Insert audio summary into editor with metadata
 * Adds source to References section
 */
async function insertAudioSummary(
    into: NoteTarget,
    summary: string,
    file: AudioFileInfo,
    duration: number | undefined,
    plugin: AIOrganiserPlugin,
    transcriptPath?: string | null,
    showPreview: boolean = false
): Promise<SummaryResultAction | undefined> {
    let output = '';

    if (plugin.settings.includeSummaryMetadata) {
        output += `## Summary: ${file.basename}\n\n`;
    }

    output += summary;

    // Add transcript link if available
    if (transcriptPath) {
        output += `\n\n> [!note] Full Transcript\n> [[${transcriptPath}|View full transcript]]\n`;
    }

    return insertSummary(plugin, into, output, {
        type: 'audio',
        title: file.basename,
        link: file.path,
        date: getTodayDate(),
        duration: duration ? formatDuration(duration) : undefined,
        isInternal: true
    }, showPreview);
}

/**
 * Handle YouTube video summarization
 */
async function handleYouTubeSummarization(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    url: string,
    personaPrompt: string,
    userContext?: string,
    personaId?: string
): Promise<boolean> {
    // Validate YouTube URL
    if (!isYouTubeUrl(url)) {
        say(plugin.t.messages.invalidYouTubeUrl || 'Invalid YouTube URL');
        return false;
    }

    // Check for Gemini API key
    const geminiKey = await getYouTubeGeminiApiKey(plugin);
    if (!geminiKey) {
        say(plugin.t.settings.youtube?.noKeyWarning || 'Configure Gemini API key in Settings > Your AI to enable video processing');
        return false;
    }

    // Privacy notice for Gemini (centralized)
    {
        const proceed = await ensurePrivacyConsent(plugin, 'gemini');
        if (!proceed) return false;
    }

    // Each of the two calls takes 30 s to 3 min; the run's notice says which one is on
    summaryProgress('YouTube — Gemini summarizing video…');

    // Build prompt for YouTube summarization
    const promptOptions: SummaryPromptOptions = {
        length: plugin.settings.summaryLength,
        language: getLanguageNameForPrompt(plugin.settings.summaryLanguage),
        personaPrompt: personaPrompt,
        userContext: userContext,
    };
    const prompt = buildSummaryPrompt(promptOptions);

    try {
        const result = await summarizeYouTubeWithGemini(
            url,
            geminiKey,
            prompt,
            FIXED.youtubeModel,
            plugin.settings.summarizeTimeoutSeconds * 1000
        );

        if (summaryStopped()) return false;
        if (!result.success || !result.content) {
            say(result.error || 'Failed to process YouTube video');
            return false;
        }

        const videoInfo = result.videoInfo;
        const summary = result.content;

        // Generate and save transcript using Gemini (more reliable than caption scraping)
        let transcriptPath: string | null = null;
        if (plugin.settings.saveTranscripts !== 'none') {
            summaryProgress('YouTube — gemini transcribing audio…');
            try {
                logger.debug('Summary', 'Generating YouTube transcript with Gemini for:', url);
                const transcriptResult = await transcribeYouTubeWithGemini(
                    url,
                    geminiKey,
                    FIXED.youtubeModel,
                    plugin.settings.summarizeTimeoutSeconds * 1000
                );
                if (summaryStopped()) return false;
                if (transcriptResult.success && transcriptResult.transcript) {
                    transcriptPath = await saveTranscriptToFile(
                        plugin,
                        transcriptResult.transcript,
                        videoInfo?.title || 'YouTube Video',
                        'youtube',
                        {
                            sourceUrl: url,
                            channelName: videoInfo?.channelName
                        }
                    );
                    if (transcriptPath) {
                        logger.debug('Summary', 'YouTube transcript saved to:', transcriptPath);
                    } else {
                        logger.warn('Summary', 'saveTranscriptToFile returned null - check folder permissions');
                    }
                } else {
                    logger.warn('Summary', 'YouTube transcript generation failed:', transcriptResult.error || 'Unknown reason');
                }
            } catch (transcriptError) {
                logger.warn('Summary', 'Could not generate YouTube transcript:', transcriptError);
                // Continue without transcript - Gemini's summary is still valid
            }
        }

        // Insert summary into editor with transcript link if available.
        // Only proceed with metadata updates when the user actually inserted
        // the summary — choosing Copy or Discard from the preview modal
        // shouldn't trigger mutations (H5 audit finding 2026-04-23).
        const insertAction = await insertYouTubeSummary(into, summary, videoInfo, plugin, transcriptPath, true);
        if (insertAction !== 'cursor') return false;

        // The words are counted in the editor: what was just inserted may not be saved yet
        if (personaId && videoInfo) {
            await tracked(plugin, into, () => markNoteProcessed(plugin, into.file, {
                summary: createSummaryHook(summary),
                source_url: url,
            }, { contentForWordCount: into.openText() }));
        }

        say(`YouTube video summarized: ${videoInfo?.title?.substring(0, 40) || 'video'}...`);
        return true;

    } catch (error) {
        logger.error('Summary', 'YouTube Gemini error:', error);
        say(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
        return false;
    }
}

/**
 * Summarize YouTube transcript and insert into editor
 */
// Removed dead functions: summarizeYouTubeAndInsert, summarizeYouTubeInChunks (unused)

/**
 * Insert YouTube summary into editor with metadata
 * Adds source to References section
 */
async function insertYouTubeSummary(
    into: NoteTarget,
    summary: string,
    videoInfo: YouTubeVideoInfo | undefined,
    plugin: AIOrganiserPlugin,
    transcriptPath?: string | null,
    showPreview = false
): Promise<SummaryResultAction | undefined> {
    let output = '';

    if (plugin.settings.includeSummaryMetadata && videoInfo) {
        output += `## Summary: ${videoInfo.title}\n\n`;
    }

    output += summary;

    // Add transcript link if available
    if (transcriptPath) {
        output += `\n\n> [!note] Full Transcript\n> [[${transcriptPath}|View full transcript]]\n`;
    }

    return insertSummary(plugin, into, output, videoInfo ? {
        type: 'youtube',
        title: videoInfo.title,
        link: getYouTubeUrl(videoInfo.videoId),
        author: videoInfo.channelName,
        date: getTodayDate(),
        isInternal: false
    } : null, showPreview);
}

// Privacy notice gating is centralized via ensurePrivacyConsent()

/**
 * Show content size modal and wait for choice
 */
async function showContentSizeModal(
    plugin: AIOrganiserPlugin,
    contentLength: number,
    maxLength: number
): Promise<ContentSizeChoice> {
    return new Promise((resolve) => {
        const modal = new ContentSizeModal(plugin.app, plugin.t, contentLength, maxLength, (choice) => {
            resolve(choice);
        });
        modal.open();
    });
}

/** The person reads the preview next: an answer that stops in the middle looks finished. */
function tellIfCutOff(plugin: AIOrganiserPlugin, response: { truncated?: boolean }): void {
    if (response.truncated) say(plugin.t.messages.summaryCutOff, 10000);
}

/**
 * Summarize content and insert into editor
 */
async function summarizeAndInsert(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    content: string,
    webContent: WebContent,
    personaPrompt: string,
    userContext?: string,
    _personaId?: string
): Promise<{ success: boolean }> {
    logger.debug('Summary', 'summarizeAndInsert called:', {
        contentLength: content?.length || 0,
        contentEmpty: !content || content.trim().length === 0,
        contentPreview: content?.substring(0, 300) || 'EMPTY',
        webContentUrl: webContent?.url,
        enableStructuredMetadata: plugin.settings.enableStructuredMetadata
    });

    // Use structured output if enabled, otherwise use traditional prompts
    if (plugin.settings.enableStructuredMetadata) {
        const promptOptions = {
            length: plugin.settings.summaryLength,
            language: getLanguageNameForPrompt(plugin.settings.summaryLanguage),
            personaPrompt: personaPrompt,
            longSource: isLongSource(content),
            userContext: userContext,
        };

        const promptTemplate = buildStructuredSummaryPrompt(promptOptions);
        const prompt = insertContentIntoStructuredPrompt(promptTemplate, content);

        logger.debug('Summary', 'Structured prompt:', {
            promptLength: prompt.length,
            hasContentPlaceholder: prompt.includes('{{CONTENT}}'),
            contentSectionStart: prompt.indexOf('<content>'),
            promptPreview: prompt.substring(prompt.indexOf('<content>'), prompt.indexOf('<content>') + 500)
        });

        try {
            const response = await withBusyIndicator(plugin, () => summarizeTextWithLLM(plugin, prompt));

            if (response.success && response.content) {
                tellIfCutOff(plugin, response);
                const structured = parseStructuredResponse(response.content);

                if (structured && !looksLikeRawJson(structured.body_content)) {
                    // Insert body content — only update metadata if user chose to insert
                    const action = await insertWebSummary(into, structured.body_content, webContent, plugin, true);

                    if (action !== 'cursor') return { success: false };

                    // The words are counted in the editor: what was just inserted may not be saved yet
                    await tracked(plugin, into, () => markNoteProcessed(plugin, into.file, {
                        summary: structured.summary_hook,
                        source_url: webContent.url,
                    }, { contentForWordCount: into.openText() }));
                    return { success: true };
                } else {
                    // Structured parsing failed or returned raw JSON as body_content.
                    // Fall back: extract markdown from the response content directly.
                    logger.warn('Summary', 'Structured response parsing fell to fallback — inserting raw content as markdown.');
                    const markdownContent = stripJsonWrapperIfPresent(response.content);
                    const action = await insertWebSummary(into, markdownContent, webContent, plugin, true);
                    return { success: action === 'cursor' };
                }
            } else {
                say(`Summarization failed: ${response.error || 'Unknown error'}`);
                return { success: false };
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            say(`Error summarizing content: ${errorMessage}`);
            return { success: false };
        }
    } else {
        // Traditional summarization without structured metadata
        const promptOptions: SummaryPromptOptions = {
            length: plugin.settings.summaryLength,
            language: getLanguageNameForPrompt(plugin.settings.summaryLanguage),
            personaPrompt: personaPrompt,
            longSource: isLongSource(content),
            userContext: userContext,
        };

        const promptTemplate = buildSummaryPrompt(promptOptions);
        const prompt = insertContentIntoPrompt(promptTemplate, content);

        try {
            const response = await withBusyIndicator(plugin, () => summarizeTextWithLLM(plugin, prompt));

            if (response.success && response.content) {
                tellIfCutOff(plugin, response);
                const action = await insertWebSummary(into, response.content, webContent, plugin, true);
                return { success: action === 'cursor' };
            } else {
                say(`Summarization failed: ${response.error || 'Unknown error'}`);
                return { success: false };
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            say(`Error summarizing content: ${errorMessage}`);
            return { success: false };
        }
    }
}

/**
 * Summarize content in chunks using map-reduce approach
 */
async function summarizeInChunks(
    plugin: AIOrganiserPlugin,
    into: NoteTarget,
    content: string,
    webContent: WebContent,
    provider: string,
    personaPrompt: string,
    userContext?: string
): Promise<{ success: boolean }> {
    const { finalContent } = await withBusyIndicator(plugin, async () => {
        const result = await summarizeContentInChunks(plugin, content, provider, personaPrompt, userContext);
        return { finalContent: result };
    });

    // Every part failed, and the message is shown already
    if (!finalContent.trim()) return { success: false };
    const action = await insertWebSummary(into, finalContent, webContent, plugin, true);
    return { success: action === 'cursor' };
}

/**
 * Summarize plain text and insert into editor
 */
async function summarizePlainTextAndInsert(
    plugin: AIOrganiserPlugin,
    into: NoteTarget | null,
    content: string,
    personaPrompt: string,
    userContext?: string,
    run: SummaryRun = {}
): Promise<SummaryResultAction | undefined> {
    const promptOptions: SummaryPromptOptions = {
        length: plugin.settings.summaryLength,
        language: getLanguageNameForPrompt(plugin.settings.summaryLanguage),
        personaPrompt: personaPrompt,
        longSource: isLongSource(content),
        userContext: userContext,
    };

    const promptTemplate = buildSummaryPrompt(promptOptions);
    const prompt = insertContentIntoPrompt(promptTemplate, content);
    const title = plugin.t.messages.summaryHeading;

    const response = await withBusyIndicator(plugin, () => summarizeTextWithLLM(plugin, prompt, false, run.signal));
    if (run.signal?.aborted) return undefined;
    tellIfCutOff(plugin, response);
    if (response.success && response.content?.trim()) return insertTextSummary(into, response.content, plugin, title, true, undefined, run);
    showSummaryFailure(plugin, run, response);
    return undefined;
}

/**
 * Summarize plain text in chunks using map-reduce approach
 */
async function summarizePlainTextInChunks(
    plugin: AIOrganiserPlugin,
    into: NoteTarget | null,
    content: string,
    provider: string,
    personaPrompt: string,
    userContext?: string,
    run: SummaryRun = {}
): Promise<SummaryResultAction | undefined> {
    const title = plugin.t.messages.summaryHeading;
    const combinedNotice = plugin.t.messages.summaryCombinedFromSections;

    const { finalContent } = await withBusyIndicator(plugin, async () => {
        const result = await summarizeContentInChunks(plugin, content, provider, personaPrompt, userContext, undefined, run);
        return { finalContent: result };
    });

    // Stopped, or every part failed, which was said already: no empty window.
    if (run.signal?.aborted || !finalContent.trim()) return undefined;
    return insertTextSummary(into, finalContent, plugin, title, true, combinedNotice, run);
}

/**
 * Detect whether body_content looks like raw JSON rather than parsed markdown.
 * This catches the case where parseStructuredResponse fell to the fallback
 * and set the entire JSON text (including code fences) as body_content.
 */
function looksLikeRawJson(text: string): boolean {
    const trimmed = text.trim();
    // Check for JSON object/code fence containing JSON keys
    return (trimmed.startsWith('```') && trimmed.includes('"body_content"'))
        || (trimmed.startsWith('{') && trimmed.includes('"body_content"') && trimmed.includes('"summary_hook"'));
}

/**
 * Best-effort extraction of readable content from an LLM response that
 * should have been structured JSON but couldn't be parsed.
 * Tries to extract body_content value; falls back to stripping JSON wrapper.
 */
function stripJsonWrapperIfPresent(text: string): string {
    // Try to extract body_content value using character-walking
    const bodyContent = extractBodyContentFromRawJson(text);
    if (bodyContent) return bodyContent;

    // Last resort: strip code fence and return as-is
    return text
        .replace(/^```(?:json)?\s*\r?\n/, '')
        .replace(/\r?\n```\s*$/, '')
        .trim();
}

/**
 * Walk the raw JSON text character-by-character to extract the body_content value.
 * Works even when JSON.parse fails (e.g., unescaped quotes, literal newlines).
 */
function extractBodyContentFromRawJson(text: string): string | null {
    const keyPattern = /"body_content"\s*:\s*"/;
    const keyMatch = keyPattern.exec(text);
    if (!keyMatch) return null;

    const valueStart = keyMatch.index + keyMatch[0].length;
    let result = '';
    let escape = false;

    for (let i = valueStart; i < text.length; i++) {
        const ch = text[i];
        if (escape) {
            switch (ch) {
                case 'n': result += '\n'; break;
                case 'r': result += '\r'; break;
                case 't': result += '\t'; break;
                case '"': result += '"'; break;
                case '\\': result += '\\'; break;
                case '/': result += '/'; break;
                default: result += ch; break;
            }
            escape = false;
            continue;
        }
        if (ch === '\\') { escape = true; continue; }
        if (ch === '"') {
            // End of string value — return what we have
            return result.trim();
        }
        result += ch;
    }
    return result.trim() || null; // Unterminated string: return what we got
}

/**
 * Call LLM service to summarize text with optional RAG context
 */
async function summarizeTextWithLLM(
    plugin: AIOrganiserPlugin,
    prompt: string,
    useRAG: boolean = false,
    signal?: AbortSignal
): Promise<{ success: boolean; content?: string; error?: string; failure?: AiFailure; truncated?: boolean }> {
    try {
        // Add RAG context if enabled
        let finalPrompt = prompt;
        let ragSources: string[] = [];

        if (useRAG && plugin.vectorStore && isFeatureEnabled(plugin.settings, 'semantic-search')) {
            try {
                // Import RAGService
                const { RAGService } = await import('../services/ragService');
                const ragService = new RAGService(
                    plugin.vectorStore,
                    plugin.settings,
                    plugin.embeddingService
                );

                // Extract main query from prompt (first sentence)
                const queryMatch = prompt.match(/^([^.!?]+[.!?])/);
                const query = queryMatch ? queryMatch[1] : prompt.substring(0, 100);

                // Get related context
                const context = await ragService.retrieveContext(query, undefined, {
                    maxChunks: 3,
                    minSimilarity: 0.7
                });

                if (context.totalChunks > 0) {
                    // Build enhanced prompt with context
                    finalPrompt = ragService.buildRAGPrompt(
                        prompt,
                        context,
                        'You are a summarization assistant that incorporates relevant background knowledge from the user\'s vault.'
                    );
                    ragSources = context.sources;
                }
            } catch (ragError) {
                // RAG is best-effort — continue with the regular summary, but make the
                // failure observable through the central logger (M17).
                logger.warn('Summary', 'RAG summarization failed, continuing without context', ragError);
            }
        }

        // D3: hold the foreground gate so background indexing yields.
        const stop = signal ?? summarySignal();
        const response = await plugin.withForeground(() => summarizeText(pluginContext(plugin), finalPrompt, stop ? { signal: stop } : undefined));

        // Append sources if RAG was used
        if (useRAG && ragSources.length > 0 && response.success && response.content) {
            const { RAGService } = await import('../services/ragService');
            const ragService = new RAGService(
                plugin.vectorStore!,
                plugin.settings,
                plugin.embeddingService
            );
            const sourcesSection = ragService.formatSources(ragSources);
            response.content = response.content + '\n' + sourcesSection;
        }

        return response;
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        return { success: false, error: errorMessage };
    }
}

type PdfSend = (parts: ContentPart[], maxTokens: number) => ReturnType<CloudLLMService['sendMultimodal']>;

/** Runs `work` with a way to send to the company that reads PDFs, which need not be the one of the main AI. */
async function withPdfReader<T>(plugin: AIOrganiserPlugin, config: PdfProviderConfig, work: (send: PdfSend) => Promise<T>): Promise<T> {
    const main = pdfUsesMainService(plugin.settings, config);
    const service = main ? plugin.llmService as CloudLLMService : await pdfServiceFor(plugin.app, config);
    const signal = summarySignal();
    try {
        return await work((parts, maxTokens) => service.sendMultimodal(parts, { maxTokens, signal }));
    } finally {
        // A service made for this run: disposing clears its timeouts (H13/M5).
        if (!main) await service.dispose();
    }
}

async function summarizePdfByTextFallback(
    plugin: AIOrganiserPlugin,
    pdfPath: string,
    isVaultFile: boolean,
    options: PdfSummarizationOptions
): Promise<{ success: boolean; summary?: string; error?: string }> {
    const documentService = new DocumentExtractionService(plugin.app);

    let extractedText: string | undefined;

    if (isVaultFile) {
        let file = plugin.app.metadataCache.getFirstLinkpathDest(
            pdfPath,
            options.currentFilePath || ''
        );

        if (!file) {
            const directFile = plugin.app.vault.getAbstractFileByPath(pdfPath);
            if (directFile instanceof TFile) {
                file = directFile;
            }
        }

        if (!file || !(file instanceof TFile)) {
            return {
                success: false,
                error: 'Could not find PDF file in vault for text fallback'
            };
        }

        const extracted = await documentService.extractText(file);
        if (!extracted.success || !extracted.text) {
            return {
                success: false,
                error: extracted.error || 'Failed to extract PDF text for fallback'
            };
        }
        extractedText = extracted.text;
    } else {
        const extracted = await documentService.extractFromUrl(pdfPath);
        if (!extracted.success || !extracted.text) {
            return {
                success: false,
                error: extracted.error || 'Failed to extract external PDF text for fallback'
            };
        }
        extractedText = extracted.text;
    }

    const pdfConfig = await getPdfProviderConfig(plugin);
    const provider = pdfConfig?.provider ||
        (plugin.settings.serviceType === 'cloud' ? plugin.settings.cloudServiceType : 'claude');

    const summary = await summarizeContentInChunks(
        plugin,
        extractedText,
        provider,
        options.personaPrompt,
        options.userContext
    );

    if (!summary || !summary.trim()) {
        return {
            success: false,
            error: 'Text fallback produced empty summary'
        };
    }

    return {
        success: true,
        summary
    };
}

// ============================================================================
// UNIFIED PDF SUMMARIZATION WORKFLOW
// ============================================================================

/**
 * Result from unified PDF summarization
 */
// PdfSummarizationResult / PdfSummarizationOptions now live in ./summarizeTypes
// (extracted to break the import cycle with src/services/multiSource/**). Imported +
// re-exported here for backward compatibility with existing import sites.
import type { PdfSummarizationResult, PdfSummarizationOptions } from './summarizeTypes';
import { transcriptionUnavailableMessage } from '../services/azure/resolveAzureCapability';
import { documentChars, FIXED } from '../core/fixedValues';
export type { PdfSummarizationResult, PdfSummarizationOptions };

/**
 * Unified PDF summarization workflow that handles both vault and external PDFs.
 *
 * This function encapsulates the complete PDF summarization workflow:
 * 1. Resolves vault file paths using Obsidian's link resolution
 * 2. Reads the PDF (vault or external)
 * 3. Builds the summary prompt
 * 4. Calls the LLM service
 * 5. Returns the summary text
 *
 * Use this function for any PDF summarization to ensure consistent handling.
 *
 * @param plugin Plugin instance
 * @param pdfService PDF service for reading files
 * @param pdfPath Path to the PDF (vault path or external file path)
 * @param isVaultFile Whether the PDF is in the vault
 * @param options Summarization options
 * @returns Summarization result with summary text
 */
export async function summarizePdfWithFullWorkflow(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService,
    pdfPath: string,
    isVaultFile: boolean,
    options: PdfSummarizationOptions
): Promise<PdfSummarizationResult> {
    const signal = summarySignal();
    // Cancel ends the run at once; what was already sent may still be charged, and the person is told so.
    const billed = (): void => { new Notice(plugin.t.messages.pdfCancelled, 10_000); };
    signal?.addEventListener('abort', billed, { once: true });
    try {
        return await summarizePdf(plugin, pdfService, pdfPath, isVaultFile, options);
    } catch (error) {
        if (signal?.aborted) return { success: false, error: plugin.t.messages.operationCancelled };
        logger.error('Summary', 'Failed to summarise the PDF:', error);
        return { success: false, error: aiErrorText(error) };
    } finally {
        signal?.removeEventListener('abort', billed);
    }
}

function findVaultPdf(plugin: AIOrganiserPlugin, path: string, from: string): TFile | null {
    const linked = plugin.app.metadataCache.getFirstLinkpathDest(path, from) ?? plugin.app.vault.getAbstractFileByPath(path);
    return linked instanceof TFile ? linked : null;
}

/** A short PDF goes whole, in one request. A long or large one is read in parts, so that every page reaches the summary. */
async function summarizePdf(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService,
    pdfPath: string,
    isVaultFile: boolean,
    options: PdfSummarizationOptions
): Promise<PdfSummarizationResult> {
    const failed = (code: GuidanceCode): PdfSummarizationResult => ({ success: false, error: formatGuidance(describeError(plugin.t, code)) });

    let read: PdfBytesResult;
    if (isVaultFile) {
        const file = findVaultPdf(plugin, pdfPath, options.currentFilePath || '');
        if (!file) return failed('pdf-not-found');
        read = await pdfService.readVaultPdfBytes(file);
    } else {
        read = await pdfService.readOutsidePdfBytes(pdfPath, summarySignal());
    }
    if (!read.ok) return failed(read.error);
    if (summaryStopped()) return { success: false, error: plugin.t.messages.operationCancelled };

    const pdfConfig = await getPdfProviderConfig(plugin);
    if (!pdfConfig) return { success: false, error: plugin.t.settings.pdf?.noProviderConfigured || plugin.t.messages.pdfNotSupported };

    const { bytes, fileName, filePath } = read.value;
    const small = bytes.byteLength <= WHOLE_PDF_MAX_BYTES;
    // Encoded before pdf.js takes the bytes over.
    const whole = small ? pdfService.toContent(read.value) : null;
    const info: PdfContent = whole ?? { fileName, filePath, base64Data: '', mimeType: 'application/pdf', sizeBytes: bytes.byteLength };

    const opened = await loadPdfBytes(new Uint8Array(bytes), { loadPdfJs, createCanvas: pdfCanvas });
    const pages = opened.ok ? opened.value : null;
    try {
        // Cancel may have been pressed while a large file was being opened
        if (summaryStopped()) return { success: false, error: plugin.t.messages.operationCancelled };
        const promptOptions: SummaryPromptOptions = {
            length: plugin.settings.summaryLength,
            language: getLanguageNameForPrompt(plugin.settings.summaryLanguage),
            personaPrompt: options.personaPrompt,
            userContext: options.userContext,
            ownRemarks: true,
        };
        const prompt = buildSummaryPrompt(promptOptions);

        if (whole && (!pages || pages.numPages <= WHOLE_PDF_MAX_PAGES)) {
            const response = await withBusyIndicator(plugin, () => withPdfReader(plugin, pdfConfig, send => send([
                { type: 'document', data: whole.base64Data, mediaType: 'application/pdf' },
                { type: 'text', text: prompt },
            ], 4096)));
            // A cut-off answer about several pages is read again in parts.
            const cutOff = response.truncated === true && pages !== null && pages.numPages > 1;
            if (!cutOff) {
                if (response.success && response.content) {
                    // Cut off and not readable in parts (one page, or pdf.js cannot open it): said, never passed as complete
                    const notice = response.truncated
                        ? `> [!warning] ${plugin.t.messages.pdfCutOff}\n\n`
                        : undefined;
                    return { success: true, summary: response.content, notice, pdfContent: info };
                }
                if (!isPdfPageLimitError(response.error)) return { success: false, error: response.error || 'Failed to generate summary' };

                say(plugin.t.messages.pdfPageLimitFallback, 8000);
                // The words go to the main AI
                if (!(await ensurePrivacyConsent(plugin, mainService(plugin)))) return { success: false, error: plugin.t.messages.operationCancelled };
                const fallback = await withBusyIndicator(plugin, () => summarizePdfByTextFallback(plugin, pdfPath, isVaultFile, options));
                return fallback.success && fallback.summary
                    ? { success: true, summary: fallback.summary, pdfContent: info }
                    : { success: false, error: fallback.error || response.error || 'Failed to summarize PDF' };
            }
        }
        if (!pages) return failed('pdf-cannot-split');

        const result = await withBusyIndicator(plugin, () => plugin.withForeground(() => withPdfReader(plugin, pdfConfig, send => summarizePdfInParts({
            pages,
            send,
            partPrompt: (from, to, total) => insertContentIntoPrompt(prompt, buildPdfPartInstructions(from, to, total)),
            overviewPrompt: texts => buildPdfOverviewPrompt(texts, promptOptions.language, promptOptions.userContext),
            folds: { page: plugin.t.messages.pdfSectionPage, pages: plugin.t.messages.pdfSectionPages, detailsBelow: plugin.t.messages.pdfDetailsBelow },
            onProgress: (from, to, total) => summaryProgress(plugin.t.messages.readingPdfPages
                .replace('{from}', String(from)).replace('{to}', String(to)).replace('{total}', String(total))),
            signal: summarySignal(),
            unreadableReason: plugin.t.messages.pdfPageUnreadable,
        }))));
        if (!result.ok) return { success: false, error: `${formatGuidance(describeError(plugin.t, 'pdf-no-pages-read'))} ${result.error}` };

        const notice = incompleteCallout({
            title: plugin.t.messages.pdfIncompleteTitle,
            missingLine: plugin.t.messages.pdfMissingPages,
            cutShortLine: plugin.t.messages.pdfCutShortPages,
        }, result.value);
        // Said only when it is true: with pages missing, the notice on top names them
        const how = result.value.missing.length ? '' : `\n\n*${plugin.t.messages.pdfReadInParts.replace('{total}', String(pages.numPages))}*`;
        return { success: true, summary: `${result.value.text}${how}`, notice, pdfContent: info };
    } finally {
        pages?.dispose();
    }
}

/**
 * Insert web summary into editor
 * Adds source to References section
 */
async function insertWebSummary(
    into: NoteTarget,
    summary: string,
    webContent: WebContent,
    plugin: AIOrganiserPlugin,
    showPreview = false
): Promise<SummaryResultAction | undefined> {
    let output = '';

    if (plugin.settings.includeSummaryMetadata) {
        output += `## ${webContent.title}\n\n`;
    }

    output += summary;

    // Add inline references for external links (kept in summary for context)
    const externalLinks = getExternalLinks(webContent.links || [], webContent.url);
    if (externalLinks.length > 0 && externalLinks.length <= 20) {
        output += '\n\n### Related Links\n\n';
        for (const link of externalLinks.slice(0, 15)) {
            const rawText = link.text.length > 60
                ? link.text.substring(0, 57) + '...'
                : link.text;
            output += `- [${escapeMarkdownLinkText(rawText)}](${link.href})\n`;
        }
    }

    let sourceName = webContent.siteName || 'Source';
    try {
        sourceName = webContent.siteName || new URL(webContent.url).hostname;
    } catch {
        // Keep default
    }

    return insertSummary(plugin, into, output, {
        type: 'web',
        title: webContent.title || sourceName,
        link: webContent.url,
        author: webContent.byline || undefined,
        date: webContent.fetchedAt.toISOString().split('T')[0],
        isInternal: false
    }, showPreview);
}

/**
 * Insert plain text summary into editor
 */
function insertTextSummary(
    into: NoteTarget | null,
    summary: string,
    plugin: AIOrganiserPlugin,
    title: string,
    showPreview: boolean = false,
    noticeMessage?: string,
    run: SummaryRun = {}
): Promise<SummaryResultAction | undefined> {
    let output = '';

    if (plugin.settings.includeSummaryMetadata) {
        output += `## ${title}\n\n`;
    }

    output += summary;

    const { into: end } = run;
    if (end) {
        return showResultOrInsert(plugin, output, async () => {
            if (run.signal?.aborted) return false;
            const recompute = new NoteMutation().appendSection(output).tidyHeadings().build();
            const { ok } = await applyNoteEdit(plugin, { kind: 'composite', filePath: end.path, baseline: '', recompute }, { review: false });
            if (ok) run.onInserted?.();
            return ok;
        }, showPreview, noticeMessage, undefined, run.insertLabel);
    }
    return into ? insertSummary(plugin, into, output, null, showPreview, noticeMessage) : Promise.resolve(undefined);
}

/**
 * Filter links to only external (different domain) links
 */
function getExternalLinks(links: { text: string; href: string }[], sourceUrl: string): { text: string; href: string }[] {
    let sourceHost = '';
    try {
        sourceHost = new URL(sourceUrl).hostname;
    } catch {
        return [];
    }

    return links.filter(link => {
        try {
            const url = new URL(link.href);
            // Only http(s) links — drop javascript:/data:/vbscript: etc. that
            // would otherwise be inserted verbatim into a clickable markdown link.
            if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
            return url.hostname !== sourceHost;
        } catch {
            return false;
        }
    });
}

/** Escape markdown link-syntax chars in display text so a crafted link label
 *  (e.g. `x](javascript:alert(1))[y`) can't break out of `[text](href)`. */
function escapeMarkdownLinkText(text: string): string {
    return text.replace(/[[\]]/g, '\\$&');
}

/**
 * Insert PDF summary into editor
 * Adds source to References section
 */
function insertPdfSummary(
    into: NoteTarget,
    summary: string,
    pdfContent: PdfContent,
    plugin: AIOrganiserPlugin,
    isInternal: boolean,
    showPreview: boolean = false
): Promise<SummaryResultAction | undefined> {
    let output = '';

    if (plugin.settings.includeSummaryMetadata) {
        output += `## Summary: ${pdfContent.fileName}\n\n`;
    }

    output += summary;

    return insertSummary(plugin, into, output, {
        type: 'pdf',
        title: pdfContent.fileName,
        link: !isInternal && !isWebAddress(pdfContent.filePath) ? fileUrl(pdfContent.filePath) : pdfContent.filePath,
        date: getTodayDate(),
        isInternal: isInternal
    }, showPreview);
}

// Old offerAudioCompression removed — replaced by shared audioCleanupService.ts
