/**
 * Review Edits Modal
 * Shows an inline diff view (green/red lines) before any write command modifies the active note.
 * User reviews changes then accepts, copies, or rejects the result.
 */

import { App, Component, Modal, Setting } from 'obsidian';
import { mainFirstOnPhone } from '../utils/domUtils';
import type AIOrganiserPlugin from '../../main';
import type { DiffLine, DiffStats } from '../../utils/mermaidDiff';
import { buildDiffDisplay } from '../../utils/diffDisplay';
import { drawChangeResult, type ResultOptions } from '../components/ChangeResultView';
import { announceReviewOpened } from '../reviewEvents';

export type ReviewAction = 'accept' | 'copy' | 'reject';

export class ReviewEditsModal extends Modal {
    private plugin: AIOrganiserPlugin;
    private diff: DiffLine[];
    private stats: DiffStats;
    private newContent: string;
    private onAction: (action: ReviewAction) => void;
    private actionFired = false;
    private note?: string;
    /** Given: the window shows the new note and what changed, and the comparison only when asked for */
    private readonly result?: ResultOptions;
    private component: Component | null = null;

    constructor(
        app: App,
        plugin: AIOrganiserPlugin,
        diff: DiffLine[],
        stats: DiffStats,
        newContent: string,
        onAction: (action: ReviewAction) => void,
        note?: string,
        result?: ResultOptions
    ) {
        super(app);
        this.plugin = plugin;
        this.diff = diff;
        this.stats = stats;
        this.newContent = newContent;
        this.onAction = onAction;
        this.note = note;
        this.result = result;
    }

    onOpen(): void {
        const { contentEl } = this;
        const t = this.plugin.t.modals.reviewEdits;
        announceReviewOpened();
        contentEl.empty();
        contentEl.addClass('ai-organiser-modal-content');
        contentEl.addClass('ai-organiser-review-edits-modal');

        const title = contentEl.createEl('h2', { text: this.result ? t.resultTitle : t.title });
        if (this.result) {
            contentEl.createEl('p', { text: t.resultNothingYet });
            // Obsidian focuses the first control, which is the new note further down: the window must open at what the person could lose
            title.setAttribute('tabindex', '-1');
            window.setTimeout(() => title.focus(), 0);
        }
        // A caller's sentence on what the edit changes beyond what the diff makes obvious (absent: nothing is shown).
        if (this.note) contentEl.createEl('p', { cls: 'ai-organiser-review-edits-note', text: this.note });

        if (this.result) this.drawResult(this.result);
        else this.drawComparison(contentEl);
        this.drawButtons();
    }

    private drawResult(result: ResultOptions): void {
        const t = this.plugin.t.modals.reviewEdits;
        this.component = new Component();
        this.component.load();
        drawChangeResult(this.contentEl.createDiv({ cls: 'ai-organiser-result' }), this.app, this.component, this.diff, this.newContent, result, t);
        const compare = this.contentEl.createEl('button', { text: t.resultCompare, attr: { type: 'button', 'aria-expanded': 'false' } });
        const box = this.contentEl.createDiv({ cls: 'ai-organiser-result-comparison' });
        compare.addEventListener('click', () => {
            const open = box.childElementCount === 0;
            if (open) this.drawComparison(box); else box.empty();
            compare.setText(open ? t.resultCompareHide : t.resultCompare);
            compare.setAttribute('aria-expanded', String(open));
        });
    }

    private drawComparison(contentEl: HTMLElement): void {
        const t = this.plugin.t.modals.reviewEdits;
        // What is shown leaves out the plugin's own marker lines and folds long unchanged stretches; what is written is untouched.
        const display = buildDiffDisplay(this.diff);
        this.stats = display.stats;
        if (display.onlyMarkers) contentEl.createEl('p', { cls: 'ai-organiser-review-edits-note', text: t.onlyMarkers });

        // Stats bar — color-coded chips
        const statsEl = contentEl.createDiv({ cls: 'ai-organiser-diff-stats' });
        if (this.stats.added > 0) {
            statsEl.createSpan({ cls: 'ai-organiser-diff-stat-chip ai-organiser-diff-stat-added',
                text: t.statsAdded.replace('{n}', String(this.stats.added)) });
        }
        if (this.stats.removed > 0) {
            statsEl.createSpan({ cls: 'ai-organiser-diff-stat-chip ai-organiser-diff-stat-removed',
                text: t.statsRemoved.replace('{n}', String(this.stats.removed)) });
        }
        if (this.stats.unchanged > 0) {
            statsEl.createSpan({ cls: 'ai-organiser-diff-stat-chip ai-organiser-diff-stat-unchanged',
                text: t.statsUnchanged.replace('{n}', String(this.stats.unchanged)) });
        }

        // Scrollable diff view
        const diffContainer = contentEl.createDiv({ cls: 'ai-organiser-diff-container' });
        const pre = diffContainer.createEl('pre', { cls: 'ai-organiser-diff-pre' });

        const MAX_RENDERED_LINES = 500;
        const visibleRows = display.rows.slice(0, MAX_RENDERED_LINES);
        let firstChange: HTMLElement | null = null;
        for (const row of visibleRows) {
            if (row.kind === 'fold') {
                pre.createEl('div', { cls: 'ai-organiser-diff-line ai-organiser-diff-line-unchanged ai-organiser-diff-fold', text: `  ${t.foldedLines.replace('{n}', String(row.n))}` });
                continue;
            }
            const line = row.line;
            const lineEl = pre.createEl('div', {
                cls: `ai-organiser-diff-line ai-organiser-diff-line-${line.type}`,
            });
            const prefix = line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ' ';
            lineEl.createSpan({ cls: 'ai-organiser-diff-prefix', text: prefix });
            lineEl.createSpan({ cls: 'ai-organiser-diff-content', text: line.content });
            if (firstChange === null && line.type !== 'unchanged') firstChange = lineEl;
        }
        // Opens at the first real change, not at the top of the properties.
        const first = firstChange;
        if (first && typeof first.scrollIntoView === 'function') window.setTimeout(() => first.scrollIntoView({ block: 'center' }), 0);
        if (display.rows.length > MAX_RENDERED_LINES) {
            pre.createEl('div', {
                cls: 'ai-organiser-diff-line ai-organiser-diff-line-unchanged',
                text: `  … ${display.rows.length - MAX_RENDERED_LINES} more lines (accept or reject to apply all changes)`,
            });
        }

    }

    private drawButtons(): void {
        const t = this.plugin.t.modals.reviewEdits;
        let reject!: HTMLElement;
        new Setting(this.contentEl)
            .addButton(btn => {
                reject = btn.buttonEl;
                btn.setButtonText(this.result ? t.resultKeep : t.reject).onClick(() => this.fireAction('reject'));
            })
            .addButton(btn => btn
                .setButtonText(t.copy)
                .onClick(() => this.fireAction('copy')))
            .addButton(btn => {
                btn.setButtonText(this.result ? t.resultAccept : t.accept)
                    .setCta()
                    .onClick(() => this.fireAction('accept'));
                // Enter keeps the new text: it never throws it away. A result window starts at its title instead (see onOpen)
                if (!this.result) window.setTimeout(() => btn.buttonEl?.focus({ preventScroll: true }), 50);
            });
        mainFirstOnPhone(reject);
    }

    private fireAction(action: ReviewAction): void {
        this.actionFired = true;
        this.close();
        this.onAction(action);
    }

    onClose(): void {
        this.component?.unload();
        this.component = null;
        this.contentEl.empty();
        if (!this.actionFired) {
            this.actionFired = true;
            this.onAction('reject');
        }
    }

    /** Expose for testing */
    getNewContent(): string {
        return this.newContent;
    }

    /** Test helper — triggers the same path as a button click */
    simulateAction(action: ReviewAction): void {
        this.fireAction(action);
    }
}
