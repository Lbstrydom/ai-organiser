/**
 * Resource Results Modal
 * Lists search results (YouTube videos, articles); the user ticks the ones to
 * keep and adds them to the note as links under a `## Resources` section.
 */

import { Modal, Notice, TFile, setIcon } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { ResourceSearchResult } from '../../services/resourceSearchService';
import { applyNoteEdit } from '../../services/noteEdit/applyNoteEdit';
import { addResourcesToContent, formatResourceMarkdown, newResourceLinks } from '../../utils/resourceLinks';
import { logger } from '../../utils/logger';

export class ResourceResultsModal extends Modal {
    private plugin: AIOrganiserPlugin;
    private results: ResourceSearchResult[];
    private notePath: string;
    private selected = new Set<ResourceSearchResult>();
    private addButton: HTMLButtonElement | null = null;
    private adding = false;

    constructor(plugin: AIOrganiserPlugin, results: ResourceSearchResult[], notePath: string) {
        super(plugin.app);
        this.plugin = plugin;
        this.results = results;
        this.notePath = notePath;
    }

    private get tr() {
        return this.plugin.t.modals.resourceResults;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('ai-organiser-resource-results-modal');
        this.selected.clear();

        contentEl.createEl('h2', { text: this.tr.title });
        contentEl.createEl('p', {
            text: this.tr.description,
            cls: 'ai-organiser-resource-results-description'
        });

        const youtubeResults = this.results.filter(r => r.source === 'youtube');
        const webResults = this.results.filter(r => r.source === 'web');
        if (youtubeResults.length > 0) this.renderSection(contentEl, this.tr.youtubeSection, 'youtube', youtubeResults);
        if (webResults.length > 0) this.renderSection(contentEl, this.tr.webSection, 'globe', webResults);

        const instructions = contentEl.createEl('div', { cls: 'ai-organiser-resource-results-instructions' });
        instructions.createEl('p', { text: this.tr.instructions });

        const buttonContainer = contentEl.createEl('div', { cls: 'ai-organiser-resource-results-buttons' });
        const closeButton = buttonContainer.createEl('button', { text: this.tr.closeButton });
        closeButton.addEventListener('click', () => this.close());
        this.addButton = buttonContainer.createEl('button', { cls: 'mod-cta' });
        this.addButton.addEventListener('click', () => { void this.addSelectedToNote(); });
        this.updateAddButton();
    }

    private renderSection(container: HTMLElement, title: string, icon: string, results: ResourceSearchResult[]) {
        const section = container.createEl('div', { cls: 'ai-organiser-resource-results-section' });
        const header = section.createEl('div', { cls: 'ai-organiser-resource-results-section-header' });
        const iconEl = header.createEl('span', { cls: 'ai-organiser-resource-results-section-icon' });
        setIcon(iconEl, icon);
        header.createEl('span', { text: title });

        const list = section.createEl('div', { cls: 'ai-organiser-resource-results-list' });
        for (const result of results) this.renderItem(list, result);
    }

    private renderItem(list: HTMLElement, result: ResourceSearchResult) {
        const item = list.createEl('div', { cls: 'ai-organiser-resource-results-item' });

        const checkbox = item.createEl('input', {
            cls: 'ai-organiser-resource-results-check',
            type: 'checkbox',
            attr: { 'aria-label': this.tr.selectResource.replace('{title}', result.title) }
        });
        const toggle = (on: boolean) => {
            checkbox.checked = on;
            if (on) this.selected.add(result); else this.selected.delete(result);
            item.toggleClass('is-selected', on);
            this.updateAddButton();
        };
        checkbox.addEventListener('change', () => toggle(checkbox.checked));
        checkbox.addEventListener('click', (e) => e.stopPropagation());

        // Row click toggles, except on the title link, copy button or checkbox itself.
        item.addEventListener('click', (e) => {
            const target = e.target as HTMLElement | null;
            if (target?.closest('a, button, input')) return;
            toggle(!checkbox.checked);
        });

        if (result.source === 'youtube' && result.thumbnail) {
            const thumbContainer = item.createEl('div', { cls: 'ai-organiser-resource-results-thumb' });
            // Not draggable or selectable, so a copy or drag never carries the picture.
            const thumb = thumbContainer.createEl('img', {
                attr: { src: result.thumbnail, alt: '', draggable: 'false' }
            });
            thumb.draggable = false;
            thumb.addEventListener('dragstart', (e) => e.preventDefault());
            thumb.addEventListener('error', () => thumbContainer.remove());
        }

        const info = item.createEl('div', { cls: 'ai-organiser-resource-results-info' });
        info.createEl('a', {
            text: result.title,
            cls: 'ai-organiser-resource-results-title',
            attr: { href: result.url, target: '_blank', rel: 'noopener noreferrer', draggable: 'false' }
        });
        if (result.description) {
            info.createEl('p', { text: result.description, cls: 'ai-organiser-resource-results-desc' });
        }

        const urlRow = info.createEl('div', { cls: 'ai-organiser-resource-results-url-row' });
        urlRow.createEl('span', { text: this.truncateUrl(result.url), cls: 'ai-organiser-resource-results-url' });
        const copyButton = urlRow.createEl('button', {
            cls: 'ai-organiser-resource-results-copy',
            attr: { 'aria-label': this.tr.copyLink, type: 'button' }
        });
        setIcon(copyButton, 'copy');
        copyButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            void this.copyLink(result, copyButton);
        });
    }

    /** Copies `[title](url)` as text. */
    async copyLink(result: ResourceSearchResult, button?: HTMLElement): Promise<void> {
        try {
            await navigator.clipboard.writeText(formatResourceMarkdown(result));
        } catch (error) {
            logger.warn('ResourceResults', `Copy failed: ${error instanceof Error ? error.message : String(error)}`);
            new Notice(this.tr.copyFailed, 6000);
            return;
        }
        if (!button) return;
        setIcon(button, 'check');
        window.setTimeout(() => setIcon(button, 'copy'), 2000);
    }

    private updateAddButton() {
        if (!this.addButton) return;
        const n = this.selected.size;
        this.addButton.empty();
        const icon = this.addButton.createEl('span', { cls: 'ai-organiser-resource-results-add-icon' });
        setIcon(icon, 'list-plus');
        this.addButton.createEl('span', { text: n > 0 ? this.tr.addToNote.replace('{count}', String(n)) : this.tr.addToNoteNone });
        this.addButton.disabled = n === 0 || this.adding;
    }

    /** Adds the ticked results to the note's Resources section, then closes. */
    async addSelectedToNote(): Promise<void> {
        if (this.adding || this.selected.size === 0) return;
        const file = this.plugin.app.vault.getAbstractFileByPath(this.notePath);
        if (!(file instanceof TFile)) {
            new Notice(this.plugin.t.messages.noteDeletedEditCancelled);
            return;
        }
        this.adding = true;
        this.updateAddButton();
        try {
            const baseline = await this.plugin.app.vault.read(file);
            // Keep the order shown in the window.
            const chosen = this.results.filter(r => this.selected.has(r));
            const links = chosen.map(r => ({ title: r.title, url: r.url, source: r.source }));
            const fresh = newResourceLinks(baseline, links);
            if (fresh.length === 0) {
                new Notice(this.tr.alreadyInNote, 5000);
                return;
            }
            const written = await applyNoteEdit(this.plugin, {
                kind: 'composite',
                filePath: file.path,
                baseline,
                recompute: (current) => addResourcesToContent(current, links),
            });
            if (written.ok) {
                new Notice(this.tr.addedToNote.replace('{count}', String(fresh.length)), 4000);
                this.close();
            }
        } catch (error) {
            logger.error('ResourceResults', `Could not add resources: ${error instanceof Error ? error.message : String(error)}`);
            new Notice(this.plugin.t.messages.couldNotWriteNote, 6000);
        } finally {
            this.adding = false;
            this.updateAddButton();
        }
    }

    private truncateUrl(url: string): string {
        try {
            const urlObj = new URL(url);
            let display = urlObj.hostname + urlObj.pathname;
            if (display.length > 50) display = display.substring(0, 47) + '...';
            return display;
        } catch {
            return url.substring(0, 50);
        }
    }

    onClose() {
        this.contentEl.empty();
    }
}
