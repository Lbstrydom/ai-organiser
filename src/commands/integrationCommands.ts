/**
 * Integration Commands
 * Commands for adding content to Pending Integration and integrating it into notes
 */

import { REPLACED_IDS, actionName } from '../core/actionRegistry';
import { notPeopleFile } from '../core/peopleFiles';
import { KeepForLaterModal } from '../ui/modals/KeepForLaterModal';
import { Editor, Notice, Modal, App, Setting, TextAreaComponent, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { logger } from '../utils/logger';
import type { Translations } from '../i18n';
import {
    PendingSource,
    NoteSourceType,
    getTodayDate,
    extractSourcesFromPending
} from '../utils/noteStructure';
import { AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, PlacementStrategy, FormatStrategy, DetailStrategy, DEFAULT_PLACEMENT_STRATEGY, DEFAULT_FORMAT_STRATEGY, DEFAULT_DETAIL_STRATEGY } from '../core/constants';
import { getPlacementInstructions, getFormatInstructions, getDetailInstructions } from '../services/prompts/integrationPrompts';
import { holdNote, noteOfFile } from '../services/noteEdit/applyNoteEdit';
import { frontmatterText, mainContentText, pendingText } from '../services/noteEdit/noteMutation';
import { entriesOf } from '../utils/keptSection';
import { textOf, writeResult } from '../ui/resultWindow';
import { showReviewOrApply } from '../utils/reviewEditsHelper';
import { markNoteProcessed } from '../services/metadataPostOp';
import { detectEmbeddedContent, DetectedContent } from '../utils/embeddedContentDetector';
import { DocumentExtractionService } from '../services/documentExtractionService';
import { ContentExtractionService, ExtractionResult, AudioTranscriptionConfig, PdfExtractionConfig } from '../services/contentExtractionService';
import { PersonaSelectModal, createPersonaButton } from '../ui/modals/PersonaSelectModal';
import type { Persona } from '../services/configurationService';
import { summarizeText, pluginContext } from '../services/llmFacade';
import { withProgress } from '../services/progress';
import { showErrorNotice } from '../utils/executeWithNotice';
import { getYouTubeGeminiApiKey, getAudioTranscriptionApiKey, getAuditProviderConfig } from '../services/apiKeyHelpers';
import { getPdfProviderConfig } from '../services/pdfTranslationService';
import { plural } from '../utils/plural';
import { ensurePrivacyConsent } from '../services/privacyNotice';
import { getMaxContentChars, truncateAtBoundary } from '../services/tokenLimits';
import { validateIntegrationOutput } from '../services/validators/integrationValidator';
import { auditIntegrationWithLLM } from '../services/validators/integrationAuditor';
import { FIXED } from '../core/fixedValues';

/** The "Keep for later" window for the note in front, or the one that is given, with what is marked in it filled in. */
export function keepForLater(plugin: AIOrganiserPlugin, view: { file: TFile | null; editor?: Editor } | null = plugin.app.workspace.activeEditor): void {
    const front = plugin.app.workspace.getActiveFile();
    const into = holdNote(plugin.app, view) ?? (front?.extension === 'md' && notPeopleFile(front) ? noteOfFile(front) : null);
    new KeepForLaterModal(plugin, into, view?.editor?.getSelection().trim() ?? '').open();
}

export function registerIntegrationCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'add-to-pending-integration',
        name: actionName(plugin.t, 'add-to-pending-integration'),
        icon: 'bookmark-plus',
        callback: () => keepForLater(plugin)
    });
    // The former ids stay registered, so a hotkey on one still works; they are not offered beside the one that took their place
    for (const [id, now] of Object.entries(REPLACED_IDS)) {
        plugin.addCommand({
            id,
            name: actionName(plugin.t, now),
            checkCallback: (checking) => {
                if (!checking) (plugin.app as unknown as { commands: { executeCommandById(id: string): boolean } }).commands.executeCommandById(`ai-organiser:${now}`);
                return !checking;
            }
        });
    }

    // Command: Integrate pending content
    plugin.addCommand({
        id: 'integrate-pending-content',
        name: actionName(plugin.t, 'integrate-pending-content'),
        icon: 'git-merge',
        editorCallback: async (editor: Editor, ctx) => {
            // Held before the first wait: what the AI writes belongs to this note, not to the one that is open by then
            const into = holdNote(plugin.app, { file: ctx.file, editor });

            if (!into || !pendingText(into.snapshot().baseline)) {
                new Notice(plugin.t.messages.noPendingContentToIntegrate);
                return;
            }

            // Load personas and show confirmation modal with persona selection
            const personas = await plugin.configService.getPersonas();
            const defaultPersona = await plugin.configService.getDefaultPersona();

            const modal = new IntegrationConfirmModal(
                plugin.app,
                personas,
                defaultPersona,
                plugin.t,
                (selectedPersona, placement, format, detail, autoTag) => { void (async () => {
                    const asked = await textOf(plugin, into);
                    const mainContent = mainContentText(asked);
                    const pendingContent = pendingText(asked);
                    // Guard: callout/merge require main content
                    if ((placement === 'callout' || placement === 'merge') && !mainContent.trim()) {
                        new Notice(plugin.t.messages.noMainContentToIntegrateInto);
                        return;
                    }

                    // Persistent progress via ProgressReporter — gains the shared
                    // elapsed ticker + status-bar broker + heartbeat (waiting-state-ux
                    // Cluster B). The reporter owns teardown on every exit path; the
                    // inner catch disposes (not fail) so it never double-toasts with
                    // the existing showErrorNotice.
                    const tp = plugin.t.progress;
                    type IntegrationPhase = 'progress';
                    await withProgress<void, IntegrationPhase>(
                        {
                            plugin,
                            initialPhase: {
                                key: 'progress',
                                params: {
                                    text: tp.integration.resolving
                                        .replace('{current}', '0')
                                        .replace('{total}', '?'),
                                },
                            },
                            resolvePhase: (p) => (typeof p.params?.text === 'string' ? p.params.text : ''),
                        },
                        async (reporter) => {
                            try {
                                // Get persona prompt
                                const personaPrompt = await plugin.configService.getPersonaPrompt(selectedPersona.id);

                                // Resolve embedded content (includes privacy consent)
                                const resolutionResult = await resolveAllPendingContent(
                                    plugin,
                                    pendingContent,
                                    into.file,
                                    (message, current, total) => {
                                        reporter.setPhase({
                                            key: 'progress',
                                            params: {
                                                text: tp.integration.resolving
                                                    .replace('{current}', String(current))
                                                    .replace('{total}', String(total))
                                                    + ` — ${message}`,
                                            },
                                        });
                                    }
                                );

                                reporter.setPhase({ key: 'progress', params: { text: tp.integration.merging } });

                                if (resolutionResult.errors.includes(plugin.t.messages.operationCancelled)) {
                                    new Notice(plugin.t.messages.operationCancelled);
                                    return;
                                }

                                if (resolutionResult.resolvedCount > 0) {
                                    new Notice(
                                        plugin.t.messages.integrationResolutionComplete
                                            .replace('{count}', String(resolutionResult.resolvedCount))
                                    );
                                }

                                let enrichedPending = resolutionResult.enrichedContent;

                                // Apply truncation budget based on provider limits
                                const serviceType = plugin.settings.serviceType === 'cloud'
                                    ? plugin.settings.cloudServiceType
                                    : 'local';
                                const truncationResult = truncatePendingContentForIntegration(
                                    enrichedPending,
                                    mainContent,
                                    placement,
                                    serviceType
                                );
                                enrichedPending = truncationResult.content;
                                if (truncationResult.wasTruncated) {
                                    new Notice(plugin.t.messages.integrationContentTruncated);
                                }

                                // Build the integration prompt with strategy params
                                const prompt = buildIntegrationPrompt(mainContent, enrichedPending, plugin, personaPrompt, placement, format, detail);

                                // Call the LLM service
                                const response = await callLLMForIntegration(plugin, prompt);

                                if (!response.success || !response.content) {
                                    const errorMessage = response.error || plugin.t.messages.noResponseFromLlm;
                                    showErrorNotice(plugin.t.messages.integratingContentFailed.replace('{error}', errorMessage));
                                    return;
                                }

                                // Validate LLM output before insertion (Phase 3 deterministic validation)
                                const validation = validateIntegrationOutput(response.content, {
                                    placement,
                                    format,
                                    originalContent: mainContent,
                                    pendingContent: enrichedPending
                                });
                                const contentToInsert = validation.data;

                                if (validation.issues.length > 0) {
                                    logger.debug('Integration', 'Integration validation:', validation.issues);
                                }

                                const warnings = validation.issues.filter(i => i.severity === 'warning');
                                if (warnings.length > 0) {
                                    new Notice(plugin.t.messages.integrationValidationWarnings.replace('{count}', String(warnings.length)), 4000);
                                }

                                // Phase 6: Optional LLM audit for merge/callout (DD-5: fail-open)
                                if (plugin.settings.enableLLMAudit && plugin.llmService
                                    && (placement === 'merge' || placement === 'callout')) {
                                    try {
                                        const providerConfig = await getAuditProviderConfig(plugin);
                                        const audit = await auditIntegrationWithLLM(
                                            contentToInsert, mainContent, enrichedPending,
                                            placement, format,
                                            plugin.llmService,
                                            providerConfig,
                                            { app: plugin.app }
                                        );
                                        if (!audit.approved) {
                                            new Notice(plural(plugin.t.messages.auditFlaggedIntegration, audit.issues.length), 6000);
                                        }
                                        if (audit.issues.length > 0) {
                                            logger.debug('Integration', 'Integration audit:', audit.issues);
                                        }
                                    } catch {
                                        logger.debug('Integration', 'Integration audit skipped (error)');
                                    }
                                }

                                // The sources used go to References, and what was used leaves the Pending section
                                const sources = extractSourcesFromPending(pendingContent);
                                const used = entriesOf(asked).map((e) => e.raw);
                                const said = plugin.t.messages.contentIntegratedSuccessfully;
                                let written = false;
                                if (placement === 'cursor') {
                                    written = await writeResult(plugin, into, contentToInsert, (m, snap) => m.insertBlock(snap, contentToInsert).settlePending(used, sources), said);
                                } else if (placement === 'append') {
                                    written = await writeResult(plugin, into, contentToInsert, (m) => m.appendSection(`\n\n${contentToInsert}\n`).settlePending(used, sources), said);
                                } else {
                                    // callout or merge — rewrite main content, with diff review. The note keeps its properties when the AI left them out
                                    const properties = frontmatterText(contentToInsert) ? '' : frontmatterText(mainContent);
                                    const rewritten = properties ? `${properties.trimEnd()}\n${contentToInsert}` : contentToInsert;
                                    await showReviewOrApply(plugin, mainContent, rewritten, async () => {
                                        written = await writeResult(plugin, into, contentToInsert, (m) => m.replaceMain(mainContent, rewritten).settlePending(used, sources), said);
                                    });
                                }

                                // Post-processing only when content was actually applied
                                if (written) {
                                    // Editor buffer is the source of truth — vault may not be flushed yet.
                                    const now = await textOf(plugin, into);
                                    // Post-op metadata refresh (FIX-04 status, FIX-05 word_count).
                                    await markNoteProcessed(plugin, into.file, {}, { contentForWordCount: now });
                                    if (autoTag) await plugin.analyzeAndTagNote(into.file, now);
                                }
                            } catch (error) {
                                // Dispose (silent teardown) — NOT fail() — so we don't
                                // double-toast with the specific error notice below.
                                reporter.dispose();
                                const errorMessage = error instanceof Error ? error.message : 'Unknown error';
                                showErrorNotice(plugin.t.messages.integratingContentFailed.replace('{error}', errorMessage));
                            }
                        },
                    );
                })(); }
            );
            modal.open();
        }
    });
}

export interface ContentResolutionResult {
    enrichedContent: string;
    resolvedCount: number;
    failedCount: number;
    errors: string[];
}

export async function resolveAllPendingContent(
    plugin: AIOrganiserPlugin,
    pendingContent: string,
    activeFile: TFile | undefined,
    onProgress?: (message: string, current: number, total: number) => void
): Promise<ContentResolutionResult> {
    const detection = detectEmbeddedContent(plugin.app, pendingContent, activeFile);
    const resolvableTypes = new Set(['web-link', 'youtube', 'pdf', 'document', 'audio', 'internal-link']);
    const resolvableItems = detection.items.filter(item => resolvableTypes.has(item.type));

    const serviceType = plugin.settings.serviceType === 'cloud'
        ? plugin.settings.cloudServiceType
        : 'local';

    const providersToConsent: string[] = [];
    if (serviceType !== 'local') {
        providersToConsent.push(serviceType);
    }

    const hasYouTubeItems = resolvableItems.some(item => item.type === 'youtube');
    const hasAudioItems = resolvableItems.some(item => item.type === 'audio');
    const hasPdfItems = resolvableItems.some(item => item.type === 'pdf');

    const youtubeGeminiKey = hasYouTubeItems ? await getYouTubeGeminiApiKey(plugin) : null;
    if (hasYouTubeItems && youtubeGeminiKey) {
        providersToConsent.push('gemini');
    }

    const audioTranscriptionConfig = hasAudioItems ? await getAudioTranscriptionApiKey(plugin) : null;
    if (hasAudioItems && audioTranscriptionConfig) {
        providersToConsent.push(audioTranscriptionConfig.provider);
    }

    // Check for PDF-capable provider (Claude/Gemini multimodal)
    const pdfProviderConfig = hasPdfItems ? await getPdfProviderConfig(plugin) : null;
    if (hasPdfItems && pdfProviderConfig) {
        providersToConsent.push(pdfProviderConfig.provider);
    }

    const uniqueProviders = [...new Set(providersToConsent)];
    for (const provider of uniqueProviders) {
        const consentGiven = await ensurePrivacyConsent(plugin, provider);
        if (!consentGiven) {
            return {
                enrichedContent: pendingContent,
                resolvedCount: 0,
                failedCount: 0,
                errors: [plugin.t.messages.operationCancelled]
            };
        }
    }

    if (resolvableItems.length === 0) {
        return {
            enrichedContent: pendingContent,
            resolvedCount: 0,
            failedCount: 0,
            errors: []
        };
    }

    const errors: string[] = [];
    let itemsToResolve = [...resolvableItems];

    if (hasAudioItems && !audioTranscriptionConfig) {
        new Notice(plugin.t.messages.integrationAudioKeyMissing);
        errors.push(plugin.t.messages.integrationAudioKeyMissing);
        itemsToResolve = itemsToResolve.filter(item => item.type !== 'audio');
    }

    const youtubeConfig = youtubeGeminiKey
        ? {
            apiKey: youtubeGeminiKey,
            model: FIXED.youtubeModel,
            timeoutMs: plugin.settings.summarizeTimeoutSeconds * 1000
        }
        : undefined;

    const audioConfig: AudioTranscriptionConfig | undefined = audioTranscriptionConfig
        ? {
            provider: audioTranscriptionConfig.provider,
            apiKey: audioTranscriptionConfig.key,
            azureEndpoint: audioTranscriptionConfig.azureEndpoint
        }
        : undefined;

    // Configure multimodal PDF extraction if available
    const pdfConfig: PdfExtractionConfig | undefined = pdfProviderConfig
        ? {
            provider: pdfProviderConfig.provider,
            apiKey: pdfProviderConfig.apiKey,
            model: pdfProviderConfig.model,
            endpoint: pdfProviderConfig.endpoint,
            capabilityModel: pdfProviderConfig.capabilityModel,
            azureClaudeAuthHeader: pdfProviderConfig.azureClaudeAuthHeader,
            language: plugin.settings.summaryLanguage !== 'auto'
                ? plugin.settings.summaryLanguage
                : undefined
        }
        : undefined;

    const contentExtractionService = new ContentExtractionService(plugin.app, plugin.pdfService, plugin.documentExtractionService, youtubeConfig);
    contentExtractionService.setYouTubeGeminiConfig(youtubeConfig);
    contentExtractionService.setAudioTranscriptionConfig(audioConfig);
    contentExtractionService.setPdfExtractionConfig(pdfConfig);

    // textOnly=false when PDF config is available (enables multimodal extraction)
    const extractionResult = await contentExtractionService.extractContent(
        itemsToResolve,
        (current, total, item) => onProgress?.(item, current, total),
        !pdfConfig  // textOnly = true only when no multimodal PDF config
    );

    const enrichedContent = buildEnrichedContent(pendingContent, extractionResult);
    const resolvedCount = extractionResult.items.filter(item => item.success && item.content).length;
    const failedCount = extractionResult.items.filter(item => !item.success).length;

    return {
        enrichedContent,
        resolvedCount,
        failedCount,
        errors: [...errors, ...extractionResult.errors]
    };
}

function buildEnrichedContent(pendingContent: string, extractionResult: ExtractionResult): string {
    const lines = pendingContent.split('\n');

    const successItems = extractionResult.items
        .filter(item => item.success && item.content)
        .sort((a, b) => b.source.lineNumber - a.source.lineNumber);

    for (const item of successItems) {
        const lineIdx = item.source.lineNumber - 1;
        if (lineIdx < 0 || lineIdx >= lines.length) {
            continue;
        }

        const line = lines[lineIdx];
        const originalText = item.source.originalText;
        const pos = line.indexOf(originalText);
        if (pos === -1) {
            continue;
        }

        const replacement = `\n### Content: ${item.source.displayName}\n\n${item.content}\n`;
        lines[lineIdx] = line.slice(0, pos) + replacement + line.slice(pos + originalText.length);
    }

    return lines.join('\n');
}

export function truncatePendingContentForIntegration(
    pendingContent: string,
    mainContent: string,
    placement: PlacementStrategy,
    serviceType: string
): { content: string; wasTruncated: boolean; availableForPending: number } {
    const maxTotal = getMaxContentChars(serviceType);
    const promptOverhead = 2000;
    const mainContentChars = (placement === 'callout' || placement === 'merge')
        ? mainContent.length
        : 0;
    const availableForPending = maxTotal - mainContentChars - promptOverhead;

    if (availableForPending > 0 && pendingContent.length > availableForPending) {
        return {
            content: truncateAtBoundary(pendingContent, availableForPending, '\n\n[Pending content truncated...]'),
            wasTruncated: true,
            availableForPending
        };
    }

    return {
        content: pendingContent,
        wasTruncated: false,
        availableForPending
    };
}

/**
 * Call LLM service for content integration
 */
async function callLLMForIntegration(
    plugin: AIOrganiserPlugin,
    prompt: string
): Promise<{ success: boolean; content?: string; error?: string }> {
    // Status bar is owned by the command's ProgressReporter (waiting-state-ux
    // Cluster B) — no nested busy indicator here (would fight the broker).
    return await summarizeText(pluginContext(plugin), prompt);
}

/**
 * Build the prompt for integrating pending content
 */
export function buildIntegrationPrompt(
    mainContent: string,
    pendingContent: string,
    plugin: AIOrganiserPlugin,
    personaPrompt?: string,
    placement: PlacementStrategy = DEFAULT_PLACEMENT_STRATEGY,
    format: FormatStrategy = DEFAULT_FORMAT_STRATEGY,
    detail: DetailStrategy = DEFAULT_DETAIL_STRATEGY
): string {
    const language = plugin.settings.summaryLanguage || 'English';
    const personaSection = personaPrompt ? `\n${personaPrompt}\n` : '';
    const placementInstructions = getPlacementInstructions(placement);
    const formatInstructions = getFormatInstructions(format);
    const detailInstructions = getDetailInstructions(detail);

    const needsMainContent = placement === 'callout' || placement === 'merge';

    const mainContentSection = needsMainContent ? `
<main_content>
${mainContent}
</main_content>
` : '';

    return `<task>
You are helping to integrate new content into an existing note.

${placementInstructions}
</task>
${personaSection}
<requirements>
- Output ONLY the content - no explanations or meta-commentary
- Keep the same writing style as the main content
- ${formatInstructions}
- ${detailInstructions}
- If there are conflicting facts, include both with appropriate context
- Output in ${language}
</requirements>
${mainContentSection}
<pending_content_to_integrate>
${pendingContent}
</pending_content_to_integrate>

<output_format>
Return ONLY the integrated note content. Do not include:
- Any introductory text like "Here is the integrated content"
- The "## References" or "## Kept for later" sections (these are managed separately)
- Any markdown code fences around the output
</output_format>`;
}

/**
 * Modal for confirming integration with persona selection
 */
class IntegrationConfirmModal extends Modal {
    private personas: Persona[];
    private selectedPersona: Persona;
    private onConfirm: (persona: Persona, placement: PlacementStrategy, format: FormatStrategy, detail: DetailStrategy, autoTag: boolean) => void;
    private personaButtonEl: HTMLElement | null = null;
    private t: Translations;
    private selectedPlacement: PlacementStrategy = DEFAULT_PLACEMENT_STRATEGY;
    private selectedFormat: FormatStrategy = DEFAULT_FORMAT_STRATEGY;
    private selectedDetail: DetailStrategy = DEFAULT_DETAIL_STRATEGY;
    private autoTag = false;

    constructor(
        app: App,
        personas: Persona[],
        defaultPersona: Persona,
        t: Translations,
        onConfirm: (persona: Persona, placement: PlacementStrategy, format: FormatStrategy, detail: DetailStrategy, autoTag: boolean) => void
    ) {
        super(app);
        this.personas = personas;
        this.selectedPersona = defaultPersona;
        this.t = t;
        this.onConfirm = onConfirm;
    }

    onOpen() {
        const { contentEl } = this;
        const ic = this.t.modals.integrationConfirm;
        contentEl.empty();

        contentEl.createEl('h2', { text: ic.title });
        contentEl.createEl('p', {
            text: ic.description,
            cls: 'setting-item-description'
        });

        // Persona selector row
        if (this.personas.length > 1) {
            const personaRow = contentEl.createEl('div', { cls: 'ai-organiser-persona-selector-row' });
            personaRow.createEl('span', {
                text: ic.personaLabel,
                cls: 'ai-organiser-persona-selector-label'
            });

            this.personaButtonEl = createPersonaButton(
                personaRow,
                this.selectedPersona,
                () => this.openPersonaSelector()
            );
        }

        // Placement dropdown
        const placementSetting = new Setting(contentEl)
            .setName(ic.placementLabel)
            .setDesc(ic.placementDesc)
            .addDropdown(dd => dd
                .addOption('cursor', ic.placementCursor)
                .addOption('append', ic.placementAppend)
                .addOption('callout', ic.placementCallout)
                .addOption('merge', ic.placementMerge)
                .setValue(this.selectedPlacement)
                .onChange((value: string) => {
                    this.selectedPlacement = value as PlacementStrategy;
                    // Show merge warning dynamically
                    if (value === 'merge') {
                        placementSetting.setDesc(ic.placementMergeWarn);
                    } else {
                        placementSetting.setDesc(ic.placementDesc);
                    }
                }));

        // Format dropdown
        new Setting(contentEl)
            .setName(ic.formatLabel)
            .setDesc(ic.formatDesc)
            .addDropdown(dd => dd
                .addOption('prose', ic.formatProse)
                .addOption('bullets', ic.formatBullets)
                .addOption('tasks', ic.formatTasks)
                .addOption('table', ic.formatTable)
                .setValue(this.selectedFormat)
                .onChange((value: string) => {
                    this.selectedFormat = value as FormatStrategy;
                }));

        // Detail level dropdown
        new Setting(contentEl)
            .setName(ic.detailLabel)
            .setDesc(ic.detailDesc)
            .addDropdown(dd => dd
                .addOption('full', ic.detailFull)
                .addOption('concise', ic.detailConcise)
                .addOption('summary', ic.detailSummary)
                .setValue(this.selectedDetail)
                .onChange((value: string) => {
                    this.selectedDetail = value as DetailStrategy;
                }));

        // Auto-tag toggle
        new Setting(contentEl)
            .setName(ic.autoTagLabel)
            .setDesc(ic.autoTagDesc)
            .addToggle(toggle => toggle
                .setValue(this.autoTag)
                .onChange(value => {
                    this.autoTag = value;
                }));

        // Buttons
        new Setting(contentEl)
            .addButton(btn => btn
                .setButtonText(this.t.modals.cancel)
                .onClick(() => this.close()))
            .addButton(btn => btn
                .setButtonText(ic.confirmButton)
                .setCta()
                .onClick(() => {
                    this.close();
                    this.onConfirm(this.selectedPersona, this.selectedPlacement, this.selectedFormat, this.selectedDetail, this.autoTag);
                }));
    }

    private openPersonaSelector() {
        const modal = new PersonaSelectModal(
            this.app,
            this.t,
            this.personas,
            this.selectedPersona.id,
            (persona) => {
                this.selectedPersona = persona;
                this.updatePersonaButton();
            }
        );
        modal.open();
    }

    private updatePersonaButton() {
        if (this.personaButtonEl) {
            const label = this.personaButtonEl.querySelector('.ai-organiser-persona-button-label');
            if (label) {
                label.textContent = this.selectedPersona.name;
            }
        }
    }

    onClose() {
        this.contentEl.empty();
    }
}
