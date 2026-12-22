/**
 * Match template layouts: one row per kind of slide, each with the template's own layout names to choose from, a
 * plain-words note when a match is a guess, and a row error when a choice cannot work. Confirm is a transaction: the
 * caller re-reads the file and saves; the window closes only after the save resolved (plan §4).
 */
import { ButtonComponent, FuzzySuggestModal, Modal, Notice, Setting, setIcon, type App, type TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { Result } from '../../core/result';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { nameContainer } from '../utils/domUtils';
import { bindLayoutAs, compatibleLayouts } from '../../services/slideTemplate/templateDeriver';
import { isTemplatePath, type ScannedTemplate } from '../../services/slideTemplate/templateProfileService';
import {
    ARCHETYPE_IDS, ARCHETYPES, EMU_PER_IN, THEME_COLOR_SLOTS, checkBindings, findLayout, layoutLabel,
    type ArchetypeBinding, type ArchetypeId, type TemplateProfile,
} from '../../services/slideTemplate/templateTypes';

export interface SlideTemplateReviewOptions {
    scanned: ScannedTemplate;
    /** The bindings to start from: the confirmed ones for this file, else the derived proposal. */
    initial: TemplateProfile['bindings'];
    onConfirm: (bindings: TemplateProfile['bindings']) => Promise<Result<void>>;
}

export class SlideTemplateReviewModal extends Modal {
    private draft: Partial<Record<ArchetypeId, ArchetypeBinding>>;
    private rowsEl: HTMLElement | null = null;
    private messageEl: HTMLElement | null = null;
    private confirmButton: ButtonComponent | null = null;
    private saving = false;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly options: SlideTemplateReviewOptions) {
        super(app);
        this.draft = { ...options.initial };
    }

    private get t() { return this.plugin.t.settings.brand.template; }

    onOpen(): void {
        const { contentEl, titleEl } = this;
        this.modalEl.addClass('ai-organiser-template-review');
        titleEl.empty();
        setIcon(titleEl.createSpan({ cls: 'ai-organiser-template-review-icon' }), 'layout-template');
        titleEl.createSpan({ text: this.t.reviewTitle });
        contentEl.createEl('p', { text: this.t.reviewIntro, cls: 'setting-item-description' });
        this.renderSummary(contentEl.createDiv({ cls: 'ai-organiser-template-summary' }));
        this.rowsEl = contentEl.createDiv({ cls: 'ai-organiser-template-rows' });
        this.messageEl = contentEl.createDiv({ cls: 'ai-organiser-template-message', attr: { role: 'alert', 'aria-live': 'polite' } });
        const buttons = new Setting(contentEl);
        buttons.addButton((b) => b.setButtonText(this.t.cancel).onClick(() => this.close()));
        buttons.addButton((b) => {
            this.confirmButton = b;
            b.setButtonText(this.t.confirm).setCta().onClick(() => { void this.confirm(); });
        });
        this.renderRows();
        this.rowsEl.querySelector('select')?.focus();
    }

    onClose(): void {
        this.contentEl.empty();
    }

    private renderSummary(el: HTMLElement): void {
        const { inspection } = this.options.scanned;
        const inches = (emu: number): string => (Math.round((emu / EMU_PER_IN) * 100) / 100).toString();
        el.createDiv({ text: this.t.summarySize.replace('{w}', inches(inspection.slideSize.cx)).replace('{h}', inches(inspection.slideSize.cy)) });
        const contentPath = this.draft['content-slide']?.layoutPath;
        const layout = contentPath ? findLayout(inspection, contentPath) : undefined;
        const master = inspection.masters.find((m) => m.path === layout?.masterPath) ?? inspection.masters[0];
        const theme = master?.themePath ? inspection.themes[master.themePath] : undefined;
        if (theme?.majorFont || theme?.minorFont) {
            el.createDiv({ text: this.t.summaryFonts.replace('{major}', theme.majorFont ?? theme.minorFont ?? '').replace('{minor}', theme.minorFont ?? theme.majorFont ?? '') });
        }
        el.createDiv({ text: inspection.logo ? this.t.summaryLogo : this.t.summaryNoLogo });
        if (!theme) return;
        const swatches = el.createDiv({ cls: 'ai-organiser-template-swatches', attr: { role: 'group' } });
        nameContainer(swatches, this.t.coloursLabel);
        for (const slot of THEME_COLOR_SLOTS) {
            const hex = theme.colors[slot];
            if (!hex) continue;
            const item = swatches.createDiv({ cls: 'ai-organiser-template-swatch' });
            const chip = item.createSpan({ cls: 'ai-organiser-template-swatch-chip', attr: { 'aria-hidden': 'true' } });
            chip.setCssProps({ '--ai-organiser-swatch': `#${hex}` });
            item.createSpan({ text: `${slot} #${hex}` });
        }
    }

    private renderRows(): void {
        const el = this.rowsEl;
        if (!el) return;
        el.empty();
        const { inspection, derivation } = this.options.scanned;
        const issues = checkBindings(this.draft, inspection);
        for (const a of ARCHETYPE_IDS) {
            const required = ARCHETYPES[a].requiredForProfile;
            const name = required ? `${this.t.archetypes[a]} · ${this.t.needed}` : this.t.archetypes[a];
            const row = new Setting(el).setName(name);
            row.settingEl.addClass('ai-organiser-template-row');
            const current = this.draft[a];
            const rowIssues = issues[a] ?? [];
            if (rowIssues.length > 0) {
                row.descEl.addClass('ai-organiser-text-warning');
                row.setDesc(rowIssues.map((i) => this.t.issues[i]).join(' '));
            } else if (current) {
                const notes = derivation.review.filter((r) => r.archetype === a && r.layoutPath === current.layoutPath);
                if (notes.length > 0) row.setDesc(this.t.rowCheck.replace('{reason}', notes.map((n) => this.t.reasons[n.reason]).join(' ')));
                else if (derivation.bindings[a]?.layoutPath === current.layoutPath) row.setDesc(this.t.rowMatched);
            }
            row.addDropdown((dd) => {
                if (!required) dd.addOption('', this.t.notUsed);
                const options = compatibleLayouts(a, inspection);
                if (current && !options.some((l) => l.path === current.layoutPath)) dd.addOption(current.layoutPath, current.layoutName);
                for (const l of options) dd.addOption(l.path, layoutLabel(inspection, l));
                dd.setValue(current?.layoutPath ?? '');
                dd.selectEl.setAttr('aria-label', this.t.archetypes[a]);
                dd.onChange((path) => {
                    const layout = findLayout(inspection, path);
                    const bound = layout ? bindLayoutAs(a, layout) : null;
                    if (bound) this.draft[a] = bound;
                    else delete this.draft[a];
                    this.setMessage('');
                    this.renderRows();
                });
            });
        }
        this.updateConfirm(issues);
    }

    private canConfirm(issues: ReturnType<typeof checkBindings>): boolean {
        if (!this.draft['title-slide'] || !this.draft['content-slide']) return false;
        return ARCHETYPE_IDS.every((a) => !this.draft[a] || !issues[a]);
    }

    private updateConfirm(issues = checkBindings(this.draft, this.options.scanned.inspection)): void {
        this.confirmButton?.setDisabled(this.saving || !this.canConfirm(issues));
    }

    private setMessage(text: string): void {
        this.messageEl?.setText(text);
    }

    private async confirm(): Promise<void> {
        if (this.saving || !this.canConfirm(checkBindings(this.draft, this.options.scanned.inspection))) return;
        this.saving = true;
        this.confirmButton?.setButtonText(this.t.saving);
        this.updateConfirm();
        const result = await this.options.onConfirm({ ...this.draft });
        this.saving = false;
        this.confirmButton?.setButtonText(this.t.confirm);
        if (result.ok) {
            this.close();
            return;
        }
        this.updateConfirm();
        this.setMessage(result.error === 'slide-template-changed'
            ? this.t.changedDuringReview
            : result.error === 'save-failed' ? this.t.saveFailed : formatGuidance(describeError(this.plugin.t, result.error)));
    }
}

/** Choose the template file: the vault's .potx and .pptx files, newest first. */
export class SlideTemplateFileChooserModal extends FuzzySuggestModal<TFile> {
    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly onChoose: (file: TFile) => void) {
        super(app);
        this.setPlaceholder(plugin.t.settings.brand.template.chooserPlaceholder);
    }

    onOpen(): void {
        void super.onOpen();
        if (this.getItems().length === 0) {
            new Notice(this.plugin.t.settings.brand.template.chooserEmpty, 8000);
            this.close();
        }
    }

    getItems(): TFile[] {
        return this.app.vault.getFiles().filter((f) => isTemplatePath(f.path)).sort((a, b) => b.stat.mtime - a.stat.mtime);
    }

    getItemText(file: TFile): string { return file.path; }

    onChooseItem(file: TFile): void { this.onChoose(file); }
}
