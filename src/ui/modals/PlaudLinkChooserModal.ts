/**
 * Which inbox note does this recording belong to? The one or two best matches by date and title, and any other inbox note. The person
 * always chooses; a note that cannot be linked is listed with its reason instead of being offered. Choosing opens the usual review of
 * the exact change to the note, so nothing is written from here.
 */
import { isMeetingInboxFile } from '../../core/inboxScope';
import { App, ButtonComponent, FuzzySuggestModal, Modal, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { isInsideOrEqual, normalisePath } from '../../core/protectedPaths';
import { captureEligibilityFor } from '../../services/captureInbox/captureDepsFactory';
import { suggestNotes, type LinkCandidate, type SuggestionReason } from '../../services/plaudImport/linkSuggest';
import type { PlaudRecording } from '../../services/plaudImport/plaudTypes';
import { listen } from '../utils/domUtils';
import { notPeopleFile } from '../../core/peopleFiles';

const DATE_KEYS = ['date', 'created', 'recorded'] as const;

/** The inbox notes as candidates for the suggestion. */
export function inboxCandidates(plugin: AIOrganiserPlugin): LinkCandidate[] {
    const inbox = plugin.settings.sweepInboxFolders.map(normalisePath).filter((f) => f !== '');
    return plugin.app.vault.getMarkdownFiles()
        .filter((f) => notPeopleFile(f) && !isMeetingInboxFile(plugin.settings, f.path) && inbox.some((i) => isInsideOrEqual(normalisePath(f.path), i)))
        .map((f) => {
            const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined;
            const raw = DATE_KEYS.map((k) => fm?.[k]).find((v) => typeof v === 'string' || v instanceof Date);
            const propertyDate = raw instanceof Date ? raw.toISOString().slice(0, 10) : typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
            return { path: f.path, name: f.basename, propertyDate, ctime: f.stat.ctime, mtime: f.stat.mtime };
        });
}

class InboxNotePicker extends FuzzySuggestModal<TFile> {
    constructor(app: App, private readonly files: TFile[], placeholder: string, private readonly onPick: (file: TFile) => void) {
        super(app);
        this.setPlaceholder(placeholder);
    }
    getItems(): TFile[] {
        return this.files;
    }
    getItemText(file: TFile): string {
        return file.path;
    }
    onChooseItem(file: TFile): void {
        this.onPick(file);
    }
}

export class PlaudLinkChooserModal extends Modal {
    private cleanups: Array<() => void> = [];
    private closed = false;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly rec: PlaudRecording, private readonly onChoose: (path: string) => void | Promise<void>) {
        super(app);
    }

    onOpen(): void {
        void this.draw();
    }

    onClose(): void {
        this.closed = true;
        for (const c of this.cleanups) c();
        this.cleanups = [];
        this.contentEl.empty();
    }

    private reasonText(r: SuggestionReason): string {
        const t = this.plugin.t.plaudImport;
        return r === 'same-day' ? t.reasonSameDay : r === 'next-day' ? t.reasonNextDay : t.reasonSimilar;
    }

    /** The reason a note cannot be linked, or null when it can. */
    private async refusal(path: string): Promise<string | null> {
        const file = this.plugin.app.vault.getFileByPath(path);
        if (!file) return 'plaud-note-unreadable';
        let text: string;
        try {
            text = await this.plugin.app.vault.read(file);
        } catch {
            return 'plaud-note-unreadable';
        }
        const verdict = await captureEligibilityFor(this.plugin).full(path, text);
        return verdict.ok ? null : verdict.error;
    }

    private async draw(): Promise<void> {
        const t = this.plugin.t.plaudImport;
        const { contentEl } = this;
        this.setTitle(t.chooserTitle);
        contentEl.empty();
        contentEl.createEl('p', { cls: 'setting-item-description', text: `${this.rec.title} (${this.rec.recorded}, ${this.rec.duration}). ${t.chooserIntro}` });
        const suggestions = suggestNotes(this.rec, inboxCandidates(this.plugin));
        if (suggestions.length === 0) contentEl.createEl('p', { text: t.noSimilar });
        else {
            contentEl.createEl('h4', { text: t.suggestedHeading });
            const list = contentEl.createEl('ul', { cls: 'ai-organiser-plaud-list' });
            for (const s of suggestions) {
                const li = list.createEl('li');
                const row = li.createDiv({ cls: 'ai-organiser-plaud-row' });
                const text = row.createDiv({ cls: 'ai-organiser-plaud-text' });
                text.createEl('strong', { text: s.path });
                text.createDiv({ cls: 'setting-item-description', text: s.reasons.map((r) => this.reasonText(r)).join(' · ') });
                const refusal = await this.refusal(s.path);
                if (this.closed) return;
                if (refusal) text.createDiv({ cls: 'ai-organiser-plaud-error', text: t.cannotLink.replace('{reason}', formatGuidance(describeError(this.plugin.t, refusal))) });
                const btn = new ButtonComponent(row.createDiv({ cls: 'ai-organiser-plaud-row-actions' })).setButtonText(`${this.plugin.t.plaudImport.linkTo}`).onClick(() => this.choose(s.path));
                btn.buttonEl.setAttribute('aria-label', `${t.linkTo} ${s.path}`);
                btn.setDisabled(refusal !== null);
            }
        }
        const other = new ButtonComponent(contentEl.createDiv({ cls: 'ai-organiser-plaud-actions' })).setButtonText(t.chooseAnother);
        this.cleanups.push(listen(other.buttonEl, 'click', () => this.pickOther()));
        new ButtonComponent(contentEl.createDiv({ cls: 'ai-organiser-plaud-actions' })).setButtonText(t.close).onClick(() => this.close());
    }

    private choose(path: string): void {
        this.close();
        void this.onChoose(path);
    }

    private pickOther(): void {
        const inbox = new Set(inboxCandidates(this.plugin).map((c) => c.path));
        const files = this.plugin.app.vault.getMarkdownFiles().filter((f) => inbox.has(f.path));
        new InboxNotePicker(this.app, files, this.plugin.t.plaudImport.chooserPlaceholder, (file) => this.choose(file.path)).open();
    }
}
