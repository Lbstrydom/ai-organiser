/**
 * Translate Commands
 * Commands for translating note content and multi-source content
 */

import { setAsideDataBlocks } from '../utils/hiddenBlocks';
import { aiErrorText } from '../services/aiFailure';
import { actionIcon, actionName } from '../core/actionRegistry';
import { Editor, MarkdownView, Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { logger } from '../utils/logger';
import { TranslateModal } from '../ui/modals/TranslateModal';
import { MultiSourceModal, MultiSourceModalResult } from '../ui/modals/MultiSourceModal';
import { buildTranslatePrompt, insertContentIntoTranslatePrompt, buildTitleTranslationPrompt } from '../services/prompts/translatePrompts';
import { markNoteProcessed } from '../services/metadataPostOp';
import {
    stripTrailingSections,
    SourceReference,
    NoteSourceType,
    getTodayDate
} from '../utils/noteStructure';
import {
    applyNoteEdit,
    captureSnapshot,
    type EditSnapshot,
    type EditTarget,
} from '../services/noteEdit/applyNoteEdit';
import {
    NoteMutation,
    replaceMainContentText,
    insertBeforeTrailingSectionsText,
    cleanupSourcesText,
    addReferenceText,
} from '../services/noteEdit/noteMutation';
import { dropEmptyOwn } from '../utils/keptSection';
import { withTextBelow } from '../ui/resultWindow';
import { summarizeText, pluginContext } from '../services/llmFacade';
import { withStoppableProgress } from '../services/progress';
import { detectSourcesFromContent, hasAnySources } from '../utils/sourceDetection';
import { fetchArticle, chunkContent } from '../services/webContentService';
import { getTranslationChunkChars } from '../services/tokenLimits';
import { ensurePrivacyConsent } from '../services/privacyNotice';
import { PdfService, isPdfPageLimitError } from '../services/pdfService';
import { DocumentExtractionService } from '../services/documentExtractionService';
import { getYouTubeGeminiApiKey, getAudioTranscriptionApiKey } from '../services/apiKeyHelpers';
import { translatePdfWithLLM } from '../services/pdfTranslationService';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import {
    transcribeYouTubeWithGemini,
    summarizeYouTubeWithGemini
} from '../services/youtubeService';
import {
    transcribeAudioWithFullWorkflow,
    AudioWorkflowProgress,
    ResolvedTranscriptionConfig
} from '../services/audioTranscriptionService';
import { FIXED } from '../core/fixedValues';

/**
 * Processed source tracking for translate orchestrator
 */
interface TranslatedSource {
    type: 'web' | 'youtube' | 'note' | 'pdf' | 'document' | 'audio' | 'image';
    url?: string;
    title: string;
    date: string;
    success: boolean;
    translation?: string;
    error?: string;
    code?: TruncationCode;
}

type TruncationCode = 'translation-truncated';

/** Thrown when a translation stays cut off; its message says what to do. */
class TranslationTruncatedError extends Error {
    readonly code: TruncationCode = 'translation-truncated';
}

/** The code to record on a source that failed with `error`, if it failed for length. */
function truncationCode(error: unknown): { code?: TruncationCode } {
    return error instanceof TranslationTruncatedError ? { code: error.code } : {};
}

/** How often a cut-off chunk is halved before the translation is given up. */
const MAX_TRUNCATION_SPLITS = 3;

function truncatedMessage(plugin: AIOrganiserPlugin): string {
    return formatGuidance(describeError(plugin.t, 'translation-truncated'));
}

/**
 * Open TranslateModal for the current editor selection.
 * Called from the right-click context menu.
 */
export function translateSelectionFromMenu(plugin: AIOrganiserPlugin, editor: Editor): void {
    const selection = editor.getSelection();
    if (!selection || !selection.trim()) {
        new Notice(plugin.t.messages.noSelection || 'Please select text to translate');
        return;
    }

    const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
    const snapshot = view ? captureSnapshot(view) : null;
    if (!snapshot?.selection) {
        new Notice(plugin.t.messages.noSelection || 'Please select text to translate');
        return;
    }

    const modal = new TranslateModal(
        plugin.app,
        plugin.t,
        (result) => { void (async () => {
            await translateSelection(plugin, snapshot, result.targetLanguageName);
        })(); },
        true
    );
    modal.open();
}

export function registerTranslateCommands(plugin: AIOrganiserPlugin): void {
    // Command: Translate (smart dispatcher)
    // Uses callback (not editorCallback) so it works from CommandPickerModal via executeCommandById
    plugin.addCommand({
        id: 'smart-translate',
        name: actionName(plugin.t, 'smart-translate'),
        icon: actionIcon('smart-translate'),
        callback: () => {
            const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
            if (!view?.file) {
                new Notice(plugin.t.messages.openNote);
                return;
            }
            const editor = view.editor;
            const selection = editor.getSelection();
            const hasSelection = !!selection.trim();
            const content = editor.getValue();

            if (!content.trim()) {
                new Notice(plugin.t.messages.noContent);
                return;
            }

            // Capture the edit context at command start — the write seam re-verifies
            // this captured file/baseline at commit (data-loss safety).
            const snapshot = captureSnapshot(view);
            if (!snapshot) {
                new Notice(plugin.t.messages.openNote);
                return;
            }

            if (hasSelection) {
                if (!snapshot.selection) {
                    new Notice(plugin.t.messages.noSelection || 'Please select text to translate');
                    return;
                }
                // Selection present → simple TranslateModal → translateSelection
                const modal = new TranslateModal(
                    plugin.app,
                    plugin.t,
                    (result) => { void (async () => {
                        await translateSelection(plugin, snapshot, result.targetLanguageName);
                    })(); },
                    true
                );
                modal.open();
                return;
            }

            // No selection → check for multi-source content
            const detectedSources = detectSourcesFromContent(content, plugin.app);

            if (hasAnySources(detectedSources)) {
                // Sources detected → MultiSourceModal in translate mode
                const modal = new MultiSourceModal(
                    plugin.app,
                    plugin,
                    content,
                    (result: MultiSourceModalResult) => { void (async () => {
                        try {
                            await handleMultiSourceTranslate(plugin, snapshot, view, result);
                        } catch (e) {
                            logger.error('Summary', 'Error in handleMultiSourceTranslate:', e);
                            new Notice(plugin.t.messages.errorGeneric.replace('{error}', e instanceof Error ? e.message : 'Unknown error'));
                        }
                    })(); },
                    {
                        mode: 'translate',
                        hidePersona: true,
                        hideFocusContext: true,
                        showLanguageSelector: true,
                        ctaLabel: plugin.t.modals?.multiSource?.translateButton || 'Translate'
                    }
                );
                modal.open();
            } else {
                // No sources → simple TranslateModal → translateNote
                const modal = new TranslateModal(
                    plugin.app,
                    plugin.t,
                    (result) => { void (async () => {
                        await translateNote(
                            plugin,
                            snapshot,
                            content,
                            result.targetLanguageName,
                            plugin.t.messages.translatingFullNote,
                            result.insertAtCursor
                        );
                    })(); }
                );
                modal.open();
            }
        }
    });
}

/**
 * Translate entire note content
 */
async function translateNote(
    plugin: AIOrganiserPlugin,
    snapshot: EditSnapshot,
    content: string,
    targetLanguage: string,
    noticeMessage?: string,
    useInsertAtCursor = false
): Promise<void> {
    // The same part that is replaced afterwards. References and what is kept for later stay as they are
    content = stripTrailingSections(content);
    if (!content.trim()) {
        new Notice(plugin.t.messages.noContent);
        return;
    }
    const serviceType = plugin.settings.serviceType === 'cloud'
        ? plugin.settings.cloudServiceType
        : 'local';

    // Progress via ProgressReporter — gains the shared elapsed ticker +
    // status-bar broker + heartbeat (waiting-state-ux Cluster B). Inner catch
    // disposes (not fail) so it never double-toasts with the specific notice.
    const phaseText = noticeMessage || plugin.t.messages.translating;
    type TranslatePhase = 'progress';
    await withStoppableProgress<void, TranslatePhase>(
        {
            plugin,
            initialPhase: { key: 'progress', params: { text: phaseText } },
            resolvePhase: (p) => (typeof p.params?.text === 'string' ? p.params.text : ''),
        },
        async (reporter) => {
            try {
                const aside = setAsideDataBlocks(content);
                const answer = await translateSourceContent(plugin, aside.text, targetLanguage, serviceType, undefined, undefined, reporter.signal);
                const translated = answer && aside.back(answer);
                if (reporter.signal.aborted) return;

                if (!translated) {
                    reporter.dispose();
                    new Notice(`${plugin.t.messages.translationFailed}: ${aiErrorText('', 'no-answer')}`, 8000);
                    return;
                }

                let target: EditTarget;
                if (useInsertAtCursor) {
                    // Insert at the captured cursor anchor as a standalone block.
                    target = {
                        kind: 'composite',
                        filePath: snapshot.filePath,
                        baseline: snapshot.baseline,
                        recompute: new NoteMutation()
                            .insertBlockAtAnchor(snapshot.cursorAnchor, translated)
                            .tidyHeadings()
                            .build(),
                    };
                } else {
                    // Genuine whole-note rewrite — replace main content (preserving trailing
                    // sections), with a strict baseline gate (abort + preserve on concurrent edit).
                    target = {
                        kind: 'full-replace',
                        filePath: snapshot.filePath,
                        baseline: snapshot.baseline,
                        nextContent: dropEmptyOwn(replaceMainContentText(snapshot.baseline, translated)),
                    };
                }

                reporter.setCancellable(false); // the answer is here; the review window has its own way out
                const r = await applyNoteEdit(plugin, target, { review: true });
                if (r.ok) {
                    new Notice(withTextBelow(plugin.t, snapshot.baseline, plugin.t.messages.noteTranslatedSuccess), 5000);
                }
            } catch (error) {
                if (reporter.signal.aborted) return;
                reporter.dispose();
                const errorMessage = error instanceof Error ? error.message : plugin.t.messages.unknownError;
                new Notice(`${plugin.t.messages.translationFailed}: ${errorMessage}`, 5000);
            }
        },
    );
}

/**
 * Translate selected text
 */
async function translateSelection(
    plugin: AIOrganiserPlugin,
    snapshot: EditSnapshot,
    targetLanguage: string
): Promise<void> {
    if (!snapshot.selection) {
        new Notice(plugin.t.messages.noSelection || 'Please select text to translate');
        return;
    }

    const serviceType = plugin.settings.serviceType === 'cloud'
        ? plugin.settings.cloudServiceType
        : 'local';

    // Progress via ProgressReporter — shared elapsed ticker + status-bar broker
    // + heartbeat (waiting-state-ux Cluster B). Inner catch disposes (not fail)
    // so it never double-toasts with the specific notice.
    type TranslatePhase = 'progress';
    await withStoppableProgress<void, TranslatePhase>(
        {
            plugin,
            initialPhase: { key: 'progress', params: { text: plugin.t.messages.translating } },
            resolvePhase: (p) => (typeof p.params?.text === 'string' ? p.params.text : ''),
        },
        async (reporter) => {
            try {
                // snapshot.selection is non-null here (guarded above).
                const selection = snapshot.selection;
                if (!selection) return;
                const aside = setAsideDataBlocks(selection.selected);
                if (!aside.text.trim()) {
                    reporter.dispose();
                    new Notice(plugin.t.messages.noContent);
                    return;
                }
                const answer = await translateSourceContent(plugin, aside.text, targetLanguage, serviceType, undefined, undefined, reporter.signal);
                const translated = answer && aside.back(answer);
                if (reporter.signal.aborted) return;

                if (!translated) {
                    reporter.dispose();
                    new Notice(`${plugin.t.messages.translationFailed}: ${aiErrorText('', 'no-answer')}`, 8000);
                    return;
                }

                // Replace the captured selection (re-located by its anchors at commit), then
                // ensure structure — one composed, reviewed mutation.
                const target: EditTarget = {
                    kind: 'composite',
                    filePath: snapshot.filePath,
                    baseline: snapshot.baseline,
                    recompute: new NoteMutation()
                        .replaceSelection(selection, translated)
                        .tidyHeadings()
                        .build(),
                };
                reporter.setCancellable(false); // the answer is here; the review window has its own way out
                const r = await applyNoteEdit(plugin, target, { review: true });
                if (r.ok) {
                    new Notice(plugin.t.messages.selectionTranslatedSuccess, 3000);
                }
            } catch (error) {
                if (reporter.signal.aborted) return;
                reporter.dispose();
                const errorMessage = error instanceof Error ? error.message : plugin.t.messages.unknownError;
                new Notice(`${plugin.t.messages.translationFailed}: ${errorMessage}`, 5000);
            }
        },
    );
}

/**
 * Call LLM service for translation
 */
async function translateWithLLM(
    plugin: AIOrganiserPlugin,
    prompt: string,
    signal?: AbortSignal
): Promise<{ success: boolean; content?: string; error?: string; truncated?: boolean }> {
    // D3: hold the foreground gate so background indexing yields during translation.
    // Status bar is owned by each command's ProgressReporter (waiting-state-ux
    // Cluster B) — no nested busy indicator here (would fight the broker).
    return await plugin.withForeground(() => summarizeText(pluginContext(plugin), prompt, signal ? { signal } : undefined));
}

// ─── Multi-Source Translation ───────────────────────────────────────

/**
 * Handle multi-source translate result from MultiSourceModal
 * Orchestrates sequential extraction + translation of each source
 */
async function handleMultiSourceTranslate(
    plugin: AIOrganiserPlugin,
    snapshot: EditSnapshot,
    view: MarkdownView,
    result: MultiSourceModalResult
): Promise<void> {
    // `snapshot` is the captured write target (data-loss-safe commit); `view` is used
    // read-only for source extraction (note basename + relative path resolution).
    const targetLanguage = result.targetLanguageName || 'English';

    // Count total sources
    const totalSources =
        (result.summarizeNote ? 1 : 0) +
        result.sources.urls.length +
        result.sources.youtube.length +
        result.sources.pdfs.length +
        result.sources.documents.length +
        result.sources.audio.length +
        result.sources.images.length;

    if (totalSources === 0) {
        new Notice(plugin.t.messages.noSourcesSelected);
        return;
    }

    // Single-source optimization: note-only → use existing translateNote()
    if (totalSources === 1 && result.summarizeNote) {
        await translateNote(plugin, snapshot, snapshot.baseline, targetLanguage, plugin.t.messages.translatingFullNote);
        return;
    }

    // Resolve service type once
    const serviceType = plugin.settings.serviceType === 'cloud'
        ? plugin.settings.cloudServiceType
        : 'local';

    // Privacy consent once upfront (for external content)
    const hasExternalSources =
        result.sources.urls.length > 0 ||
        result.sources.youtube.length > 0 ||
        result.sources.pdfs.some(p => !p.isVaultFile) ||
        result.sources.documents.some(d => !d.isVaultFile);

    if (hasExternalSources) {
        const consentGiven = await ensurePrivacyConsent(plugin, serviceType);
        if (!consentGiven) {
            return;
        }
    }

    // Multi-source processing via ProgressReporter — gains the shared elapsed
    // ticker + status-bar broker + heartbeat (waiting-state-ux Cluster B). The
    // reporter spans the FULL operation (per-source work + final assembly) so
    // the status bar stays up until the command's real end; on any exit the
    // wrapper tears it down (succeed on return, fail on throw). Per-source
    // errors are isolated inside the loops, so a throw reaching the wrapper is a
    // genuinely unexpected failure.
    type TranslatePhase = 'progress';
    await withStoppableProgress<void, TranslatePhase>(
        {
            plugin,
            initialPhase: {
                key: 'progress',
                params: {
                    text: (plugin.t.messages.translatingMultipleSources || 'Translating {count} sources...')
                        .replace('{count}', String(totalSources)),
                },
            },
            resolvePhase: (p) => (typeof p.params?.text === 'string' ? p.params.text : ''),
        },
        async (reporter) => {
            const allSources: TranslatedSource[] = [];
            const today = getTodayDate();
            let processedCount = 0;

            const showProgress = (name: string): void => {
                reporter.signal.throwIfAborted();
                reporter.setPhase({
                    key: 'progress',
                    params: {
                        text: (plugin.t.messages.translatingSourceProgress || 'Translating {current}/{total}: {name}')
                            .replace('{current}', String(processedCount + 1))
                            .replace('{total}', String(totalSources))
                            .replace('{name}', name),
                    },
                });
            };

            /** Display name for a source — hostname for URLs, basename for paths. */
            const sourceDisplayName = (raw: string): string => {
                try {
                    const u = new URL(raw);
                    return u.hostname.replace(/^www\./, '');
                } catch {
                    return raw.split('/').pop() ?? raw;
                }
            };

            // ── Process note content first ──
            if (result.summarizeNote && view.file) {
                showProgress(view.file.basename);
                try {
                    // Use the content captured at command start to capture unsaved edits
                    // Strip References/Pending sections to prevent duplication via the main-content replace
                    const noteContent = stripTrailingSections(snapshot.baseline);
                    new Notice(plugin.t.messages.translatingFullNote || 'Translating note...', 5000);
                    const aside = setAsideDataBlocks(noteContent);
                    const answer = await translateSourceContent(plugin, aside.text, targetLanguage, serviceType, undefined, undefined, reporter.signal);
                    const translated = answer && aside.back(answer);
                    allSources.push({
                        type: 'note',
                        title: view.file.basename,
                        date: today,
                        success: !!translated,
                        translation: translated || undefined,
                        error: translated ? undefined : 'Failed to translate note content'
                    });
                } catch (e) {
                    logger.error('Summary', 'Failed to translate note:', e);
                    allSources.push({
                        type: 'note',
                        title: view.file.basename,
                        date: today,
                        success: false,
                        error: e instanceof Error ? e.message : 'Unknown error',
                        ...truncationCode(e)
                    });
                }
                processedCount++;
            }

            // ── Process URLs ──
            for (const url of result.sources.urls) {
                showProgress(sourceDisplayName(url));
                try {
                    const translated = await extractAndTranslateUrl(plugin, url, targetLanguage, serviceType, reporter.signal);
                    allSources.push(translated);
                } catch (e) {
                    logger.error('Summary', `Failed to translate URL ${url}:`, e);
                    allSources.push({
                        type: 'web',
                        url,
                        title: url,
                        date: today,
                        success: false,
                        error: e instanceof Error ? e.message : 'Network error',
                        ...truncationCode(e)
                    });
                }
                processedCount++;
            }

            // ── Process YouTube videos ──
            for (const url of result.sources.youtube) {
                showProgress(sourceDisplayName(url));
                try {
                    const translated = await extractAndTranslateYouTube(plugin, url, targetLanguage, serviceType, reporter.signal);
                    allSources.push(translated);
                } catch (e) {
                    logger.error('Summary', `Failed to translate YouTube ${url}:`, e);
                    allSources.push({
                        type: 'youtube',
                        url,
                        title: url,
                        date: today,
                        success: false,
                        error: e instanceof Error ? e.message : 'Could not process video',
                        ...truncationCode(e)
                    });
                }
                processedCount++;
            }

            // ── Process PDFs ──
            const pdfService = new PdfService(plugin.app);
            for (const pdf of result.sources.pdfs) {
                const pdfTitle = pdf.path.split('/').pop() || pdf.path;
                showProgress(pdfTitle);
                try {
                    const translated = await extractAndTranslatePdf(
                        plugin, pdfService, pdf.path, pdf.isVaultFile, targetLanguage, serviceType, view.file?.path, reporter.signal
                    );
                    allSources.push(translated);
                } catch (e) {
                    logger.error('Summary', 'Error translating PDF:', e);
                    allSources.push({
                        type: 'pdf',
                        url: pdf.path,
                        title: pdfTitle,
                        date: today,
                        success: false,
                        error: e instanceof Error ? e.message : 'Unknown error',
                        ...truncationCode(e)
                    });
                }
                processedCount++;
            }

            // ── Process Documents ──
            for (const doc of result.sources.documents) {
                const docTitle = doc.path.split('/').pop() || doc.path;
                showProgress(docTitle);
                try {
                    const translated = await extractAndTranslateDocument(
                        plugin, view, doc.path, doc.isVaultFile, targetLanguage, serviceType, reporter.signal
                    );
                    allSources.push(translated);
                } catch (e) {
                    logger.error('Summary', 'Error translating document:', e);
                    allSources.push({
                        type: 'document',
                        url: doc.path,
                        title: docTitle,
                        date: today,
                        success: false,
                        error: e instanceof Error ? e.message : 'Unknown error',
                        ...truncationCode(e)
                    });
                }
                processedCount++;
            }

            // ── Process Audio files ──
            const audioTranscriptionConfig = await getAudioTranscriptionApiKey(plugin);
            for (const audio of result.sources.audio) {
                const audioTitle = audio.path.split('/').pop() || audio.path;
                showProgress(audioTitle);
                try {
                    const translated = await extractAndTranslateAudio(
                        plugin, view, audio.path, audio.isVaultFile, targetLanguage, serviceType, audioTranscriptionConfig, reporter.signal
                    );
                    allSources.push(translated);
                } catch (e) {
                    logger.error('Summary', 'Error translating audio:', e);
                    allSources.push({
                        type: 'audio',
                        url: audio.path,
                        title: audioTitle,
                        date: today,
                        success: false,
                        error: e instanceof Error ? e.message : 'Unknown error',
                        ...truncationCode(e)
                    });
                }
                processedCount++;
            }

            // ── Process Images ──
            if (result.sources.images.length > 0) {
                const { VisionService } = await import('../services/visionService');
                const { extractImageText } = await import('../utils/digitiseUtils');
                const visionService = new VisionService(plugin);
                const canDigitise = visionService.canDigitise();

                for (const image of result.sources.images) {
                    const imageTitle = image.path.split('/').pop() || image.path;
                    showProgress(imageTitle);

                    if (!canDigitise.supported) {
                        allSources.push({ type: 'image', url: image.path, title: imageTitle, date: today, success: false, error: canDigitise.reason });
                        processedCount++;
                        continue;
                    }

                    try {
                        const extracted = await extractImageText(visionService, plugin.app, image.path, view.file?.path);
                        if ('error' in extracted) {
                            allSources.push({ type: 'image', url: image.path, title: imageTitle, date: today, success: false, error: extracted.error });
                            processedCount++;
                            continue;
                        }

                        const translation = await translateSourceContent(plugin, extracted.text, targetLanguage, serviceType, 'image', imageTitle, reporter.signal);
                        if (translation) {
                            allSources.push({ type: 'image', url: image.path, title: imageTitle, date: today, success: true, translation });
                        } else {
                            allSources.push({ type: 'image', url: image.path, title: imageTitle, date: today, success: false, error: 'Failed to translate digitised content' });
                        }
                    } catch (e) {
                        logger.error('Summary', 'Error translating image:', e);
                        allSources.push({ type: 'image', url: image.path, title: imageTitle, date: today, success: false, error: e instanceof Error ? e.message : 'Unknown error', ...truncationCode(e) });
                    }
                    processedCount++;
                }
            }

            // ── Assemble output ──
            reporter.signal.throwIfAborted();
            reporter.setCancellable(false);
            await assembleTranslatedOutput(plugin, snapshot, result, allSources, targetLanguage);
        },
    );
}

// ─── Source Extraction + Translation Functions ──────────────────────

/**
 * Translate one chunk. A cut-off reply is never kept: the chunk is halved and each half is
 * translated, and if that stays cut off this throws with what to do next. Null on any other failure.
 */
async function translateChunk(
    plugin: AIOrganiserPlugin,
    chunk: string,
    options: Parameters<typeof buildTranslatePrompt>[0],
    splitsLeft = MAX_TRUNCATION_SPLITS,
    signal?: AbortSignal
): Promise<string | null> {
    signal?.throwIfAborted();
    const prompt = insertContentIntoTranslatePrompt(buildTranslatePrompt(options), chunk);
    const response = await translateWithLLM(plugin, prompt, signal);
    if (!response.truncated) {
        // Say why: the caller shows the reason and what to do.
        if (!response.success && response.error) throw new Error(response.error);
        return response.success && response.content ? response.content : null;
    }

    const halves = splitsLeft > 0 ? chunkContent(chunk, Math.ceil(chunk.length / 2)) : [];
    if (halves.length < 2) throw new TranslationTruncatedError(truncatedMessage(plugin));

    const translated: string[] = [];
    for (const half of halves) {
        const part = await translateChunk(plugin, half, options, splitsLeft - 1, signal);
        if (!part) return null;
        translated.push(part);
    }
    return translated.join('\n\n');
}

/**
 * Translate text content with chunking support
 */
export async function translateSourceContent(
    plugin: AIOrganiserPlugin,
    text: string,
    targetLanguage: string,
    serviceType: string,
    sourceType?: string,
    sourceTitle?: string,
    signal?: AbortSignal
): Promise<string | null> {
    const maxChars = getTranslationChunkChars(serviceType);

    if (text.length > maxChars) {
        // Chunk and translate each piece
        const chunks = chunkContent(text, maxChars);
        const translatedChunks: string[] = [];
        for (let i = 0; i < chunks.length; i++) {
            const translated = await translateChunk(plugin, chunks[i], {
                targetLanguage, sourceType, sourceTitle,
                chunkIndex: i + 1,
                chunkTotal: chunks.length,
            }, undefined, signal);
            // If any chunk fails, return null
            if (!translated) return null;
            translatedChunks.push(translated);
        }
        return translatedChunks.join('\n\n');
    }

    return translateChunk(plugin, text, { targetLanguage, sourceType, sourceTitle }, undefined, signal);
}

/**
 * Result envelope for title translation. `fellBack: true` indicates the
 * original title was returned because the LLM call failed or returned an
 * unusable response. Callers normally just read `translatedTitle`; the
 * flag exists for tests and observability.
 */
export interface TitleTranslationResult {
    sourceId: string;
    originalTitle: string;
    translatedTitle: string;
    fellBack: boolean;
}

const TITLE_MAX_CHARS = 200;

/**
 * Translate a source title with caching + graceful fallback.
 *
 * - Empty / whitespace-only title → returns input unchanged, no LLM call
 * - Cache hit on `${sourceId}::${targetLanguage}` → returns cached value
 * - LLM success → trim, validate length ≤ TITLE_MAX_CHARS, cache, return
 * - LLM failure / over-length → returns original title with `fellBack: true`
 *
 * Side-call rather than envelope-on-body keeps the body translation pipeline
 * unchanged and degrades title gracefully when only the title call fails.
 */
export async function translateTitleSafely(
    plugin: AIOrganiserPlugin,
    sourceId: string,
    title: string,
    targetLanguage: string,
    cache: Map<string, TitleTranslationResult>,
): Promise<TitleTranslationResult> {
    const trimmed = title.trim();
    if (!trimmed) {
        return { sourceId, originalTitle: title, translatedTitle: title, fellBack: false };
    }

    const cacheKey = `${sourceId}::${targetLanguage}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    let result: TitleTranslationResult;
    try {
        const prompt = buildTitleTranslationPrompt(trimmed, targetLanguage);
        const response = await translateWithLLM(plugin, prompt);
        if (response.success && response.content) {
            const candidate = response.content.trim();
            if (candidate.length > 0 && candidate.length <= TITLE_MAX_CHARS) {
                result = { sourceId, originalTitle: title, translatedTitle: candidate, fellBack: false };
            } else {
                logger.debug('Translate', `title translation rejected (length ${candidate.length}) for ${sourceId}`);
                result = { sourceId, originalTitle: title, translatedTitle: title, fellBack: true };
            }
        } else {
            logger.debug('Translate', `title translation failed for ${sourceId}: ${response.error ?? 'no content'}`);
            result = { sourceId, originalTitle: title, translatedTitle: title, fellBack: true };
        }
    } catch (e) {
        logger.debug('Translate', `title translation threw for ${sourceId}: ${e instanceof Error ? e.message : String(e)}`);
        result = { sourceId, originalTitle: title, translatedTitle: title, fellBack: true };
    }

    cache.set(cacheKey, result);
    return result;
}

/**
 * Fetch web article and translate
 */
async function extractAndTranslateUrl(
    plugin: AIOrganiserPlugin,
    url: string,
    targetLanguage: string,
    serviceType: string,
    signal?: AbortSignal
): Promise<TranslatedSource> {
    const today = getTodayDate();

    new Notice(
        (plugin.t.messages.extractingForTranslation || 'Extracting content for translation...'),
        3000
    );

    const webResult = await fetchArticle(url);
    if (!webResult.success || !webResult.content) {
        return {
            type: 'web',
            url,
            title: url,
            date: today,
            success: false,
            error: webResult.error || 'Could not fetch page (may require login or JavaScript)'
        };
    }

    const title = webResult.content.title || url;
    const translated = await translateSourceContent(
        plugin, webResult.content.textContent, targetLanguage, serviceType, 'web article', title, signal
    );

    return {
        type: 'web',
        url,
        title,
        date: today,
        success: !!translated,
        translation: translated || undefined,
        error: translated ? undefined : 'Failed to translate web content'
    };
}

/**
 * Get YouTube transcript and translate
 * Uses Gemini for transcript extraction, then translates the text
 */
async function extractAndTranslateYouTube(
    plugin: AIOrganiserPlugin,
    url: string,
    targetLanguage: string,
    serviceType: string,
    signal?: AbortSignal
): Promise<TranslatedSource> {
    const today = getTodayDate();

    const geminiKey = await getYouTubeGeminiApiKey(plugin);
    if (!geminiKey) {
        return {
            type: 'youtube',
            url,
            title: url,
            date: today,
            success: false,
            error: 'Configure Gemini API key in Settings > Your AI to enable video processing'
        };
    }

    new Notice(plugin.t.messages.processingYouTubeWithGemini || 'Processing YouTube video...', 5000);

    // Use transcribeYouTubeWithGemini to get the transcript text (not a summary)
    const transcriptResult = await transcribeYouTubeWithGemini(
        url,
        geminiKey,
        FIXED.youtubeModel,
        plugin.settings.summarizeTimeoutSeconds * 1000
    );

    if (!transcriptResult.success || !transcriptResult.transcript) {
        // Fallback: try summarizeYouTubeWithGemini which can also get content
        // Build a translation prompt and let Gemini handle the full flow
        const promptTemplate = buildTranslatePrompt({ targetLanguage, sourceType: 'YouTube video' });
        const prompt = insertContentIntoTranslatePrompt(promptTemplate, 'Please translate the content of this video.');

        const geminiResult = await summarizeYouTubeWithGemini(
            url,
            geminiKey,
            prompt,
            FIXED.youtubeModel,
            plugin.settings.summarizeTimeoutSeconds * 1000
        );

        const title = geminiResult.videoInfo?.title || url;
        if (geminiResult.success && geminiResult.content) {
            return {
                type: 'youtube',
                url,
                title,
                date: today,
                success: true,
                translation: geminiResult.content
            };
        }

        return {
            type: 'youtube',
            url,
            title,
            date: today,
            success: false,
            error: geminiResult.error || transcriptResult.error || 'Failed to process YouTube video'
        };
    }

    // Got transcript - translate it
    const title = transcriptResult.videoInfo?.title || url;
    const translated = await translateSourceContent(
        plugin, transcriptResult.transcript, targetLanguage, serviceType, 'YouTube transcript', title, signal
    );

    return {
        type: 'youtube',
        url,
        title,
        date: today,
        success: !!translated,
        translation: translated || undefined,
        error: translated ? undefined : 'Failed to translate YouTube transcript'
    };
}

/**
 * Extract PDF content and translate (two-tier: text extraction → multimodal fallback)
 */
export async function extractAndTranslatePdf(
    plugin: AIOrganiserPlugin,
    pdfService: PdfService,
    pdfPath: string,
    isVaultFile: boolean,
    targetLanguage: string,
    serviceType: string,
    currentFilePath?: string,
    signal?: AbortSignal
): Promise<TranslatedSource> {
    const today = getTodayDate();
    const pdfTitle = pdfPath.split('/').pop() || pdfPath;

    new Notice(
        (plugin.t.messages.extractingForTranslation || 'Extracting content for translation...')
            .replace('{title}', pdfTitle),
        3000
    );

    // Tier 1: Try text extraction via DocumentExtractionService
    const documentService = new DocumentExtractionService(plugin.app);
    let extractedText: string | null = null;

    if (isVaultFile) {
        let file = plugin.app.metadataCache.getFirstLinkpathDest(pdfPath, currentFilePath || '');
        if (!file) {
            const directFile = plugin.app.vault.getAbstractFileByPath(pdfPath);
            if (directFile instanceof TFile) {
                file = directFile;
            }
        }
        if (file) {
            try {
                const result = await documentService.extractText(file);
                if (result.success && result.text && result.text.trim().length > 50) {
                    extractedText = result.text;
                }
            } catch {
                // Text extraction failed - will try multimodal
            }
        }
    }

    if (extractedText) {
        // Text-extractable PDF - translate via chunking
        const translated = await translateSourceContent(
            plugin, extractedText, targetLanguage, serviceType, 'PDF document', pdfTitle, signal
        );
        return {
            type: 'pdf',
            url: pdfPath,
            title: pdfTitle,
            date: today,
            success: !!translated,
            translation: translated || undefined,
            error: translated ? undefined : 'Failed to translate PDF text'
        };
    }

    // Tier 2: Multimodal PDF translation via base64
    let pdfResult;
    if (isVaultFile) {
        let file = plugin.app.metadataCache.getFirstLinkpathDest(pdfPath, currentFilePath || '');
        if (!file) {
            const directFile = plugin.app.vault.getAbstractFileByPath(pdfPath);
            if (directFile instanceof TFile) {
                file = directFile;
            }
        }
        if (!file || !(file instanceof TFile)) {
            return {
                type: 'pdf',
                url: pdfPath,
                title: pdfTitle,
                date: today,
                success: false,
                error: 'Could not find PDF file in vault'
            };
        }
        pdfResult = await pdfService.readPdfAsBase64(file);
    } else {
        pdfResult = await pdfService.readExternalPdfAsBase64(pdfPath);
    }

    if (!pdfResult.success || !pdfResult.content) {
        return {
            type: 'pdf',
            url: pdfPath,
            title: pdfTitle,
            date: today,
            success: false,
            error: pdfResult.error || 'Failed to read PDF'
        };
    }

    // Build translate prompt for multimodal
    const promptTemplate = buildTranslatePrompt({ targetLanguage, sourceType: 'PDF document', sourceTitle: pdfTitle });
    const prompt = insertContentIntoTranslatePrompt(promptTemplate, 'Please translate the content of this PDF document.');

    const response = await translatePdfWithLLM(plugin, pdfResult.content, prompt);

    const cutOff = response.code === 'translation-truncated';
    if ((!response.success || !response.content) && (cutOff || isPdfPageLimitError(response.error))) {
        const documentService = new DocumentExtractionService(plugin.app);
        let fallbackText: string | null = null;

        if (isVaultFile) {
            let file = plugin.app.metadataCache.getFirstLinkpathDest(pdfPath, currentFilePath || '');
            if (!file) {
                const directFile = plugin.app.vault.getAbstractFileByPath(pdfPath);
                if (directFile instanceof TFile) {
                    file = directFile;
                }
            }

            if (file instanceof TFile) {
                const extracted = await documentService.extractText(file);
                if (extracted.success && extracted.text && extracted.text.trim().length > 0) {
                    fallbackText = extracted.text;
                }
            }
        } else {
            const extracted = await documentService.extractFromUrl(pdfPath);
            if (extracted.success && extracted.text && extracted.text.trim().length > 0) {
                fallbackText = extracted.text;
            }
        }

        // A cut-off scan may hold a few stray characters of text; those are not the document.
        if (fallbackText && (!cutOff || fallbackText.trim().length > 50)) {
            new Notice(cutOff
                ? plugin.t.messages.pdfTranslationTooLongFallback
                : 'PDF exceeds multimodal page limit. Falling back to text extraction and chunked translation.', 5000);
            const translated = await translateSourceContent(
                plugin,
                fallbackText,
                targetLanguage,
                serviceType,
                'PDF document',
                pdfTitle, signal
            );

            return {
                type: 'pdf',
                url: pdfPath,
                title: pdfTitle,
                date: today,
                success: !!translated,
                translation: translated || undefined,
                error: translated ? undefined : 'Failed to translate PDF text fallback'
            };
        }
    }

    return {
        type: 'pdf',
        url: pdfPath,
        title: pdfTitle,
        date: today,
        success: response.success && !!response.content,
        translation: response.content || undefined,
        error: response.success
            ? undefined
            : cutOff ? truncatedMessage(plugin) : (response.error || 'Failed to translate PDF via multimodal'),
        code: response.code
    };
}

/**
 * Extract document text and translate (docx, xlsx, pptx, txt, rtf)
 */
async function extractAndTranslateDocument(
    plugin: AIOrganiserPlugin,
    view: MarkdownView,
    docPath: string,
    isVaultFile: boolean,
    targetLanguage: string,
    serviceType: string,
    signal?: AbortSignal
): Promise<TranslatedSource> {
    const today = getTodayDate();
    const docTitle = docPath.split('/').pop() || docPath;

    new Notice(
        (plugin.t.messages.extractingForTranslation || 'Extracting content for translation...')
            .replace('{title}', docTitle),
        3000
    );

    const documentService = new DocumentExtractionService(plugin.app);

    if (isVaultFile) {
        const currentFile = view.file;
        let file = plugin.app.metadataCache.getFirstLinkpathDest(docPath, currentFile?.path || '');
        if (!file) {
            const directFile = plugin.app.vault.getAbstractFileByPath(docPath);
            if (directFile instanceof TFile) {
                file = directFile;
            }
        }
        if (!file) {
            return {
                type: 'document',
                url: docPath,
                title: docTitle,
                date: today,
                success: false,
                error: 'Document file not found in vault'
            };
        }

        const result = await documentService.extractText(file);
        if (!result.success || !result.text) {
            return {
                type: 'document',
                url: docPath,
                title: docTitle,
                date: today,
                success: false,
                error: result.error || 'Failed to extract document text'
            };
        }

        const translated = await translateSourceContent(
            plugin, result.text, targetLanguage, serviceType, 'document', docTitle, signal
        );
        return {
            type: 'document',
            url: docPath,
            title: docTitle,
            date: today,
            success: !!translated,
            translation: translated || undefined,
            error: translated ? undefined : 'Failed to translate document'
        };
    }

    // External document
    const progressNotice = (status: string) => {
        new Notice(status, 2000);
    };
    const result = await documentService.extractFromUrl(docPath, progressNotice);
    if (!result.success || !result.text) {
        return {
            type: 'document',
            url: docPath,
            title: docTitle,
            date: today,
            success: false,
            error: result.error || 'Failed to extract document from URL'
        };
    }

    const translated = await translateSourceContent(
        plugin, result.text, targetLanguage, serviceType, 'document', docTitle, signal
    );
    return {
        type: 'document',
        url: docPath,
        title: docTitle,
        date: today,
        success: !!translated,
        translation: translated || undefined,
        error: translated ? undefined : 'Failed to translate document'
    };
}

/**
 * Transcribe audio and translate the transcript
 */
async function extractAndTranslateAudio(
    plugin: AIOrganiserPlugin,
    view: MarkdownView,
    audioPath: string,
    isVaultFile: boolean,
    targetLanguage: string,
    serviceType: string,
    audioConfig: ResolvedTranscriptionConfig | null,
    signal?: AbortSignal
): Promise<TranslatedSource> {
    const today = getTodayDate();
    const audioTitle = audioPath.split('/').pop() || audioPath;

    if (!audioConfig) {
        return {
            type: 'audio',
            url: audioPath,
            title: audioTitle,
            date: today,
            success: false,
            error: plugin.t.messages.audioTranscriptionKeyMissing ||
                'Audio transcription requires OpenAI or Groq API key. Configure in Settings > Your AI.'
        };
    }

    if (!isVaultFile) {
        return {
            type: 'audio',
            url: audioPath,
            title: audioTitle,
            date: today,
            success: false,
            error: 'External audio files not supported in multi-source mode'
        };
    }

    // Resolve audio file using link resolution
    const currentFile = view.file;
    let audioFile = plugin.app.metadataCache.getFirstLinkpathDest(audioPath, currentFile?.path || '');
    if (!audioFile) {
        const directFile = plugin.app.vault.getAbstractFileByPath(audioPath);
        if (directFile instanceof TFile) {
            audioFile = directFile;
        }
    }

    if (!(audioFile instanceof TFile)) {
        return {
            type: 'audio',
            url: audioPath,
            title: audioTitle,
            date: today,
            success: false,
            error: 'Could not find audio file in vault'
        };
    }

    // Transcribe using unified workflow
    new Notice(
        (plugin.t.messages.transcribingForTranslation || 'Transcribing audio for translation...'),
        3000
    );

    const transcriptionResult = await transcribeAudioWithFullWorkflow(
        plugin.app,
        audioFile,
        {
            provider: audioConfig.provider,
            apiKey: audioConfig.key,
            azureEndpoint: audioConfig.azureEndpoint,
            language: plugin.settings.summaryLanguage || undefined
        },
        (progress: AudioWorkflowProgress) => {
            if (progress.stage === 'compressing') {
                new Notice(plugin.t.messages.compressingAudio || 'Compressing audio...', 2000);
            } else if (progress.stage === 'transcribing') {
                if (progress.totalChunks && progress.totalChunks > 1) {
                    new Notice(`Transcribing chunk ${progress.currentChunk}/${progress.totalChunks}...`, 2000);
                } else {
                    new Notice(plugin.t.messages.transcribingAudio || 'Transcribing audio...', 2000);
                }
            }
        }
    );

    if (!transcriptionResult.success || !transcriptionResult.transcript) {
        return {
            type: 'audio',
            url: audioPath,
            title: audioTitle,
            date: today,
            success: false,
            error: transcriptionResult.error || 'Failed to transcribe audio'
        };
    }

    // Post-transcription cleanup: offer keep / compress / delete
    {
        const { offerPostTranscriptionCleanup } = await import('../services/audioCleanupService');
        await offerPostTranscriptionCleanup(plugin, { file: audioFile, transcriptionResult });
    }

    // Translate the transcript
    const translated = await translateSourceContent(
        plugin, transcriptionResult.transcript, targetLanguage, serviceType, 'audio transcript', audioTitle, signal
    );

    return {
        type: 'audio',
        url: audioPath,
        title: audioTitle,
        date: today,
        success: !!translated,
        translation: translated || undefined,
        error: translated ? undefined : 'Failed to translate audio transcript'
    };
}

// ─── Output Assembly ────────────────────────────────────────────────

/**
 * Assemble final note with translated content + references
 */
async function assembleTranslatedOutput(
    plugin: AIOrganiserPlugin,
    snapshot: EditSnapshot,
    result: MultiSourceModalResult,
    allSources: TranslatedSource[],
    targetLanguage: string
): Promise<void> {
    const successCount = allSources.filter(s => s.success).length;

    if (successCount === 0) {
        // All failed
        const errors = allSources.map(s => `${s.title}: ${s.error || 'Failed'}`).join('\n');
        new Notice(
            (plugin.t.messages.translationFailed || 'Translation failed') + ': ' +
            (allSources[0]?.error || 'No sources could be translated'),
            8000
        );
        logger.error('Summary', 'All translation sources failed:', errors);
        return;
    }

    // Separate note translation from external source translations
    const noteSource = allSources.find(s => s.type === 'note');
    const externalSources = allSources.filter(s => s.type !== 'note');

    // This rebuilds the whole note (note rewrite + appended sources + cleanup + refs),
    // so it composes ONE full-replace candidate from the captured baseline and routes
    // through the write seam (single review, capture-then-verify). Compose the steps
    // as pure transforms in the same order the legacy editor mutations ran.
    let next = snapshot.baseline;

    // Step 1: Replace note content if note was translated.
    if (noteSource?.success && noteSource.translation) {
        next = replaceMainContentText(next, noteSource.translation);
    }

    // Step 2: Append translated external source sections (title translation is async,
    // so it runs before composing the pure candidate).
    const successfulExternal = externalSources.filter(s => s.success && s.translation);
    if (successfulExternal.length > 0) {
        // Translate each source's title in parallel — cache + graceful fallback (FIX-03).
        // Prefix "Translated:" stays English (the persona's complaint was the title
        // being in source language; introducing per-language prefixes is scope creep).
        const titleCache = new Map<string, TitleTranslationResult>();
        const titleResults = await Promise.all(successfulExternal.map(s =>
            translateTitleSafely(plugin, s.url ?? s.title, s.title, targetLanguage, titleCache)
        ));
        let appendContent = '';
        for (let i = 0; i < successfulExternal.length; i++) {
            const source = successfulExternal[i];
            const heading = titleResults[i].translatedTitle;
            appendContent += `\n\n## Translated: ${heading}\n\n${source.translation}`;
        }
        next = insertBeforeTrailingSectionsText(next, appendContent);
    }

    // Step 3: Remove processed source URLs and vault wikilinks from note body
    // Build vault file paths list (reused for cleanup and references)
    // Only remove vault files that were successfully processed; images stay as visual embeds
    const successfulPaths = new Set(
        allSources.filter(s => s.success && s.url).map(s => s.url!)
    );
    const vaultFilePathsList = [
        ...result.sources.pdfs.filter(p => p.isVaultFile && successfulPaths.has(p.path)).map(p => p.path),
        ...result.sources.documents.filter(d => d.isVaultFile && successfulPaths.has(d.path)).map(d => d.path),
        ...result.sources.audio.filter(a => a.isVaultFile && successfulPaths.has(a.path)).map(a => a.path),
        // Images are NOT removed — they remain useful as visual embeds
    ];
    const vaultFilePaths = new Set<string>(vaultFilePathsList);

    const urlsToRemove = allSources
        .filter(s => s.url && s.type !== 'note' && s.success)
        .map(s => s.url as string);

    next = cleanupSourcesText(next, urlsToRemove, vaultFilePathsList);

    // Step 4: Add references for each successful source
    for (const source of allSources) {
        if (source.url && source.success && source.type !== 'note') {
            // Map TranslatedSource.type to NoteSourceType properly
            const refType: NoteSourceType =
                source.type === 'web' ? 'web' :
                source.type === 'youtube' ? 'youtube' :
                source.type === 'pdf' ? 'pdf' :
                source.type === 'audio' ? 'audio' :
                source.type === 'document' ? 'document' :
                source.type === 'image' ? 'image' :
                'note';

            const isInternal = vaultFilePaths.has(source.url);
            const link = source.url; // Raw path — formatSourceReference() adds [[]] for internal

            const sourceRef: SourceReference = {
                type: refType,
                title: source.title,
                link,
                date: source.date,
                isInternal
            };
            next = addReferenceText(next, sourceRef);
        }
    }

    // Step 5: no heading of ours without anything under it
    next = dropEmptyOwn(next);

    // Commit the composed note via the write seam (re-verifies the captured file).
    const writeResult = await applyNoteEdit(
        plugin,
        { kind: 'full-replace', filePath: snapshot.filePath, baseline: snapshot.baseline, nextContent: next },
        { review: true },
    );
    if (!writeResult.ok) {
        return; // Notice already surfaced by applyNoteEdit (e.g. baseline-changed).
    }

    // Step 6: Post-op metadata refresh (FIX-04 status flip + FIX-05 word_count)
    const file = plugin.app.vault.getAbstractFileByPath(snapshot.filePath);
    if (file instanceof TFile) {
        await markNoteProcessed(plugin, file, {}, { contentForWordCount: next });
    }

    // Step 7: Show completion notice
    const totalCount = allSources.length;
    if (successCount === totalCount) {
        new Notice(
            (plugin.t.messages.multiSourceTranslateComplete || 'Translation complete!'),
            3000
        );
    } else {
        new Notice(
            (plugin.t.messages.multiSourceTranslatePartial || '{success} of {total} sources translated')
                .replace('{success}', String(successCount))
                .replace('{total}', String(totalCount)),
            5000
        );
        // A source left out for length needs the user to act, so name it.
        const tooLong = allSources.filter(s => s.code === 'translation-truncated');
        if (tooLong.length > 0) {
            new Notice(`${tooLong.map(s => s.title).join(', ')}: ${truncatedMessage(plugin)}`, 10000);
        }
    }
}
