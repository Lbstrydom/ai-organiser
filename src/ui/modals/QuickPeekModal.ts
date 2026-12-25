/**
 * QuickPeekModal
 * Phase-based modal: detecting → extracting → triaging → done
 * Shows a triage card per embedded source with actions.
 */

import { ButtonComponent, Editor, Modal, Notice, setIcon } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { DetectedContent } from '../../utils/embeddedContentDetector';
import type { QuickPeekSource } from '../../services/quickPeekService';
import { QuickPeekService } from '../../services/quickPeekService';
import { ensurePrivacyConsent } from '../../services/privacyNotice';
import { openInBrowser } from '../../services/webContentService';
import { holdEditorNote, type NoteTarget } from '../../services/noteEdit/applyNoteEdit';
import { cleanupSourcesText, quickPeekText } from '../../services/noteEdit/noteMutation';
import { copyText, writeInto, writeResult } from '../resultWindow';
import { openQuickPeekFullSummary } from '../../commands/summarizeCommands';

type Phase = 'detecting' | 'extracting' | 'triaging' | 'done';

const CONTENT_TYPE_ICON: Record<string, string> = {
    'web-link': 'globe',
    youtube: 'youtube',
    pdf: 'file-text',
    document: 'file-spreadsheet',
    audio: 'music'
};

export class QuickPeekModal extends Modal {
    private phase: Phase = 'detecting';
    private sources: QuickPeekSource[] = [];
    private progressCurrent = 0;
    private progressTotal = 0;
    private progressLabel = '';
    private abortController: AbortController | null = null;
    /** The note whose sources are shown. */
    private readonly into: NoteTarget | null;

    constructor(
        private readonly plugin: AIOrganiserPlugin,
        private readonly items: DetectedContent[],
        private readonly editor: Editor
    ) {
        super(plugin.app);
        this.into = holdEditorNote(plugin.app, editor);
    }

    onOpen(): void {
        this.abortController = new AbortController();
        this.modalEl.addClass('ai-organiser-quick-peek-modal');
        // Single-source fast path: skip 'detecting' label — go straight to extracting
        if (this.items.length === 1) this.phase = 'extracting';
        this.render();
        void this.runPipeline();
    }

    onClose(): void {
        this.abortController?.abort();
        this.abortController = null;
    }

    // ── Pipeline ──────────────────────────────────────────────────────────

    private async runPipeline(): Promise<void> {
        const effectiveProvider = this.plugin.settings.quickPeekProvider === 'main'
            ? (this.plugin.settings.serviceType === 'cloud' ? this.plugin.settings.cloudServiceType : 'local')
            : this.plugin.settings.quickPeekProvider;

        const proceed = await ensurePrivacyConsent(this.plugin, effectiveProvider);
        if (!proceed || this.abortController?.signal.aborted) {
            this.close();
            return;
        }

        // Results-view-from-the-start: the sources grid is rendered immediately
        // with "loading…" placeholder cards. Each triage result replaces its
        // placeholder as it arrives (parallel, so they come back roughly together
        // but ordering varies). Replaces the old all-or-nothing "show progress
        // bar → then show all cards at once" pattern flagged by Pat session.
        this.phase = 'done';
        this.sources = this.items.map((item) => ({
            detected: item,
            triageSummary: null,
            extractionError: null,
            llmFailed: false,
            pending: true,
        }));
        this.progressTotal = this.items.length;
        this.progressCurrent = 0;
        this.render();

        const service = new QuickPeekService(this.app, this.plugin);
        const result = await service.triageSources(
            this.items,
            (current, _total, item) => {
                this.progressCurrent = current;
                this.progressLabel = item.displayName;
                this.render();
            },
            this.abortController?.signal,
            (index, source) => {
                // Per-source completion: swap the placeholder in-place so the
                // card UI updates as each triage finishes, not only at the end.
                this.sources[index] = source;
                this.render();
            }
        );

        if (this.abortController?.signal.aborted) return;

        this.sources = result.sources;
        this.progressCurrent = this.progressTotal;
        this.render();
    }

    // ── Rendering ─────────────────────────────────────────────────────────

    private render(): void {
        this.contentEl.empty();

        // Title
        this.titleEl.setText('Quick peek');

        if (this.phase !== 'done') {
            this.renderProgress();
        } else {
            this.renderResults();
        }
    }

    private renderProgress(): void {
        const t = this.plugin.t;
        const phaseLabels: Record<Phase, string> = {
            detecting: t.messages.quickPeekDetecting,
            extracting: t.messages.quickPeekExtracting,
            triaging: t.messages.quickPeekTriaging,
            done: t.messages.quickPeekComplete
        };

        const wrap = this.contentEl.createDiv({ cls: 'ai-organiser-quick-peek-progress' });
        wrap.createEl('p', { text: phaseLabels[this.phase], cls: 'ai-organiser-quick-peek-phase-label' });

        if (this.progressTotal > 0) {
            const bar = wrap.createDiv({ cls: 'ai-organiser-quick-peek-bar-wrap' });
            const fill = bar.createDiv({ cls: 'ai-organiser-quick-peek-bar-fill ai-organiser-dynamic-width' });
            fill.setCssProps({ '--dynamic-width': `${Math.round((this.progressCurrent / this.progressTotal) * 100)}%` });
            wrap.createEl('p', {
                text: `${this.progressCurrent} / ${this.progressTotal}${this.progressLabel ? ` — ${this.progressLabel}` : ''}`,
                cls: 'ai-organiser-quick-peek-progress-text'
            });
        }
    }

    private renderResults(): void {
        const t = this.plugin.t;
        if (this.sources.length === 0) {
            this.contentEl.createEl('p', { text: t.commands.quickPeekNoSources });
            return;
        }

        // Header with N/M counter so the user always knows scale + progress.
        // Replaces the earlier "no-counter, no-context" state flagged by Pat session.
        const totalPending = this.sources.filter(s => s.pending).length;
        const totalDone = this.sources.length - totalPending;
        const allDone = totalPending === 0;
        const suffix = this.progressLabel ? ` — ${this.progressLabel}` : '';
        const counterText = allDone
            ? `${totalDone} of ${this.sources.length} sources triaged`
            : `${totalDone} / ${this.sources.length} done${suffix}`;
        this.contentEl.createEl('p', {
            text: counterText,
            cls: 'ai-organiser-quick-peek-header-counter'
        });

        const cards = this.contentEl.createDiv({ cls: 'ai-organiser-quick-peek-cards' });
        for (const source of this.sources) {
            this.renderCard(cards, source);
        }

        // Insert All Peeks footer action — only once everything is done.
        if (allDone) {
            const footer = this.contentEl.createDiv({ cls: 'ai-organiser-quick-peek-footer' });
            new ButtonComponent(footer)
                .setButtonText(t.commands.quickPeek + ' — Insert All')
                .setCta()
                .onClick(() => {
                    void this.insertAllPeeks();
                });
        }
    }

    private renderCard(container: HTMLElement, source: QuickPeekSource): void {
        const t = this.plugin.t;
        const card = container.createDiv({ cls: 'ai-organiser-quick-peek-card' });

        // Card header: icon + display name
        const header = card.createDiv({ cls: 'ai-organiser-quick-peek-card-header' });
        const iconEl = header.createSpan({ cls: 'ai-organiser-quick-peek-card-icon' });
        const icon = CONTENT_TYPE_ICON[source.detected.type] ?? 'file';
        setIcon(iconEl, icon);
        header.createSpan({ text: source.detected.displayName, cls: 'ai-organiser-quick-peek-card-title' });

        // Summary or error, with a pending placeholder while triage runs.
        const body = card.createDiv({ cls: 'ai-organiser-quick-peek-card-body' });
        if (source.pending) {
            body.createEl('p', { text: 'Triaging…', cls: 'ai-organiser-quick-peek-pending' });
        } else if (source.triageSummary) {
            if (source.llmFailed) {
                body.createEl('p', { text: '⚠ ' + source.triageSummary, cls: 'ai-organiser-quick-peek-excerpt' });
            } else {
                body.createEl('p', { text: source.triageSummary, cls: 'ai-organiser-quick-peek-summary' });
            }
        } else if (source.extractionError) {
            body.createEl('p', { text: '⚠ ' + source.extractionError, cls: 'ai-organiser-quick-peek-error' });
            const hint = this.getExtractionFailureHint(source);
            if (hint) body.createEl('p', { text: hint, cls: 'ai-organiser-quick-peek-error-hint' });
        }

        // Actions — skip for pending cards, they'd be clickable before triage
        // has returned anything useful.
        if (source.pending) return;

        const actions = card.createDiv({ cls: 'ai-organiser-quick-peek-card-actions' });

        // Full Summary button — opens MultiSourceModal with this source pre-filled and a working summarize callback
        new ButtonComponent(actions)
            .setButtonText(t.modals.multiSource.summarizeButton)
            .onClick(() => {
                openQuickPeekFullSummary(this.plugin, this.into, source.detected.originalText);
                this.close();
            });

        // Open button
        new ButtonComponent(actions)
            .setButtonText('Open')
            .onClick(() => {
                this.openSource(source.detected);
            });

        // Remove from Note button
        new ButtonComponent(actions)
            .setButtonText('Remove from note')
            .onClick(() => {
                void this.removeFromNote(source, card);
            });
    }

    /**
     * Return an actionable hint (or null) for sources that failed to extract
     * because of likely config gaps. Raises the opaque "⚠ Extraction failed"
     * error from Pat session into something the user can act on. Keep these
     * short — the error itself is already displayed above.
     */
    private getExtractionFailureHint(source: QuickPeekSource): string | null {
        const type = source.detected.type;
        const settings = this.plugin.settings;

        if (type === 'youtube') {
            const hasYoutubeKey = !!(settings.providerSettings?.gemini?.apiKey
                || settings.youtubeGeminiApiKey
                || settings.cloudServiceType === 'gemini');
            if (!hasYoutubeKey) {
                return 'Tip: YouTube captions aren\'t always available. Configure a Gemini key in Settings → Specialist providers for reliable transcription.';
            }
            return null;
        }

        if (type === 'audio') {
            const hasAudioKey = !!(settings.providerSettings?.openai?.apiKey
                || settings.providerSettings?.groq?.apiKey);
            if (!hasAudioKey) {
                return 'Tip: audio transcription needs an OpenAI or Groq key. Configure one in Settings → Audio transcription.';
            }
            return null;
        }

        return null;
    }

    // ── Actions ───────────────────────────────────────────────────────────

    private openSource(detected: DetectedContent): void {
        if (detected.isExternal) {
            openInBrowser(detected.url);
        } else {
            void this.app.workspace.openLinkText(detected.url, '');
        }
    }

    private async removeFromNote(source: QuickPeekSource, cardEl: HTMLElement): Promise<void> {
        const { into } = this;
        if (!into) {
            new Notice(this.plugin.t.messages.openNote);
            return;
        }
        // Split external URLs from vault file paths — removeProcessedSources handles each differently
        const urls = source.detected.isExternal ? [source.detected.url] : [];
        const vaultFiles = source.detected.isExternal ? [] : [source.detected.url];
        let before = '';
        let after = '';
        const taken = await writeInto(this.plugin, into, (m) => m.transform((c) => { before = c; after = cleanupSourcesText(c, urls, vaultFiles); return after; }));
        if (!taken) return;

        // Prune from sources so Insert All Peeks doesn't re-insert removed items
        this.sources = this.sources.filter(s => s !== source);

        // Remove card from modal
        cardEl.remove();

        // 5s undo notice
        const notice = new Notice('Source removed. Click to undo.', 5000);
        notice.messageEl.addEventListener('click', () => {
            // Only while the note is as this left it: what was typed since is not thrown away
            void writeInto(this.plugin, into, (m) => m.swapWhole(after, before));
            notice.hide();
        });
    }

    private async insertAllPeeks(): Promise<void> {
        const t = this.plugin.t;
        const lines: string[] = ['## Quick Peek', ''];
        for (const source of this.sources) {
            lines.push(`### ${source.detected.displayName}`);
            lines.push(`> ${source.detected.url}`);
            lines.push('');
            if (source.triageSummary) {
                lines.push(source.triageSummary);
            } else if (source.extractionError) {
                lines.push(`_⚠ ${source.extractionError}_`);
            }
            lines.push('');
        }

        const text = lines.join('\n');
        // Without a note to put it in the text is copied; the window stays when that fails too
        if (!this.into) {
            if (await copyText(this.plugin, text)) this.close();
            return;
        }
        this.close();
        await writeResult(this.plugin, this.into, text, (m) => m.transform((c) => quickPeekText(c, text)), t.messages.quickPeekInserted);
    }
}
