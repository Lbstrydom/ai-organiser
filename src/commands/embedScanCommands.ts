/**
 * Embed Scan Commands
 * Registers the find-embeds command with scope selection, progress UI, and cancel support.
 */

import { actionIcon, actionName } from '../core/actionRegistry';
import { MarkdownView, Notice } from 'obsidian';
import type AIOrganiserPlugin from '../main';
import { logger } from '../utils/logger';
import {
    scanNotes,
    getMarkdownFilesInFolder,
    getCanvasFilesInFolder,
    EmbedScanOptions,
} from '../services/embedScanService';
import { listAllReferrerFiles } from '../services/referrerSet';
import { EmbedScanResultsModal, resetEgressChoice } from '../ui/modals/EmbedScanResultsModal';
import { EmbedScanScopeModal, EmbedScanScope } from '../ui/modals/EmbedScanScopeModal';

export function registerEmbedScanCommands(plugin: AIOrganiserPlugin): void {
    const t = plugin.t;
    resetEgressChoice();

    plugin.addCommand({
        id: 'find-embeds',
        name: actionName(t, 'find-embeds'),
        icon: actionIcon('find-embeds'),
        callback: () => {
            const modal = new EmbedScanScopeModal(plugin.app, plugin, (scope) => {
                void executeScan(plugin, scope);
            });
            modal.open();
        }
    });
}

async function executeScan(plugin: AIOrganiserPlugin, scope: EmbedScanScope): Promise<void> {
    const t = plugin.t;
    const app = plugin.app;

    // Determine files to scan
    let files: import('obsidian').TFile[];
    const isVaultScope = scope === 'vault';

    switch (scope) {
        case 'note': {
            // A note or a canvas, matching what the scope dialog offers.
            const view = app.workspace.getActiveViewOfType(MarkdownView);
            const active = view?.file ?? app.workspace.getActiveFile();
            if (!active || (active.extension !== 'md' && active.extension !== 'canvas')) {
                new Notice(t.messages.pleaseOpenNote);
                return;
            }
            files = [active];
            break;
        }
        case 'folder': {
            const activeFile = app.workspace.getActiveFile();
            if (!activeFile?.parent) {
                new Notice(t.messages.pleaseOpenNote);
                return;
            }
            // Notes and canvases in the folder: a canvas can reference a file too.
            files = [...getMarkdownFilesInFolder(app, activeFile.parent), ...getCanvasFilesInFolder(activeFile.parent)];
            break;
        }
        case 'vault': {
            // Every note counts as a referrer, excluded folders included: the delete-time re-check reads
            // them all, so scanning fewer would list files as orphaned that it then refuses to trash.
            files = listAllReferrerFiles(app);
            break;
        }
    }

    if (files.length === 0) {
        new Notice(t.embedScan.noNotesToScan);
        return;
    }

    // Progress notice with cancel support
    const abortController = new AbortController();
    let progressNotice: Notice | null = null;

    const embedScan = t.embedScan;

    // For vault/folder scans, show progress
    if (files.length > 1) {
        progressNotice = new Notice('', 0); // Persistent notice
        const noticeEl = progressNotice.messageEl;
        if (noticeEl) {
            noticeEl.empty();
            const wrapper = noticeEl.createDiv({ cls: 'ai-organiser-embed-scan-progress' });
            wrapper.createDiv({ cls: 'ai-organiser-embed-scan-progress-text', text: embedScan.scanning });
            const progressBar = wrapper.createDiv({ cls: 'ai-organiser-embed-scan-progress-bar' });
            const progressFill = progressBar.createDiv({ cls: 'ai-organiser-embed-scan-progress-fill' });
            
            const cancelBtn = wrapper.createEl('button', {
                text: embedScan.cancelButton,
                cls: 'ai-organiser-embed-scan-cancel-btn'
            });
            cancelBtn.addEventListener('click', () => {
                abortController.abort();
                progressNotice?.hide();
                new Notice(embedScan.scanCancelled);
            });

            // Store reference for progress updates
            (progressNotice as Notice & { __progressFill?: HTMLElement }).__progressFill = progressFill;
            (progressNotice as Notice & { __progressText?: HTMLElement | null }).__progressText = wrapper.querySelector('.ai-organiser-embed-scan-progress-text');
        }
    }

    const options: EmbedScanOptions = {
        includeOrphans: isVaultScope,
        signal: abortController.signal,
        onProgress: (current, total, currentFile) => {
            if (progressNotice) {
                const pct = Math.round((current / total) * 100);
                const fill = (progressNotice as Notice & { __progressFill?: HTMLElement }).__progressFill as HTMLElement;
                const text = (progressNotice as Notice & { __progressText?: HTMLElement | null }).__progressText as HTMLElement;
                if (fill) {
                    fill.addClass('ai-organiser-dynamic-width');
                    fill.setCssProps({ '--dynamic-width': `${pct}%` });
                }
                if (text) text.textContent = embedScan.scanProgress
                    .replace('{current}', String(current))
                    .replace('{total}', String(total))
                    .replace('{file}', currentFile ?? '');
            }
        }
    };

    try {
        const result = await scanNotes(app, files, options);
        progressNotice?.hide();

        if (result.cancelled) return; // User cancelled

        if (result.targets.length === 0 && result.possiblyOrphaned.length === 0 && (result.coverageFailures ?? []).length === 0) {
            new Notice(embedScan.noEmbedsFound);
            return;
        }

        // Show results modal
        const modal = new EmbedScanResultsModal(app, t, result, {
            plugin,
            onRescan: () => { void executeScan(plugin, scope); },
        });
        modal.open();
    } catch (error) {
        progressNotice?.hide();
        logger.error('Core', 'Embed scan error:', error);
        new Notice(embedScan.scanError);
    }
}
