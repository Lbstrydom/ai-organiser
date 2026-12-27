/**
 * The window of one book or notebook from the Kindle Scribe: what is new, what an AI would see, Import, and afterwards the
 * older copies that can go to the bin. Opened from the waiting page and from the Kindle window.
 */
import { App, ButtonComponent, Modal, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { plural } from '../../utils/plural';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import type { ImportReport } from '../../services/scribe/scribeImport';
import type { WaitingSource } from '../../services/scribe/scribeRuntime';
import type { ReadAgain } from '../../services/scribe/scribeAi';

/** The older copies and the question whether to move them. Draws nothing when there are none. */
export function drawTidy(el: HTMLElement, plugin: AIOrganiserPlugin, redraw: (note: string) => void): void {
    const t = plugin.t.scribe;
    const files = plugin.scribe?.current().tidy ?? [];
    if (files.length === 0) return;
    el.createEl('p', { text: plural(t.tidyQuestion, files.length) });
    const list = el.createEl('ul');
    for (const file of files) list.createEl('li', { text: file.name });
    const label = el.createEl('label', { cls: 'ai-organiser-scribe-always' });
    const always = label.createEl('input', { type: 'checkbox' });
    always.checked = plugin.settings.kindleScribeAutoTidy;
    label.appendText(` ${t.tidyAlways}`);
    const button = new ButtonComponent(el.createDiv({ cls: 'ai-organiser-kindle-actions' })).setButtonText(t.tidyButton);
    button.onClick(() => {
        button.setDisabled(true);
        void (async () => {
            if (always.checked !== plugin.settings.kindleScribeAutoTidy) {
                plugin.settings.kindleScribeAutoTidy = always.checked;
                await plugin.saveSettings();
            }
            redraw(await tidyNow(plugin, files.map((f) => f.sha)));
        })();
    });
}

async function tidyNow(plugin: AIOrganiserPlugin, listed: readonly string[]): Promise<string> {
    const t = plugin.t.scribe;
    const done = await plugin.scribe?.tidy(listed);
    if (!done) return '';
    if (!done.ok) return formatGuidance(describeError(plugin.t, done.error));
    const left = done.value.left.length > 0 ? ` ${t.tidyLeft.replace('{names}', done.value.left.join(', '))}` : '';
    return plural(t.tidyDone, done.value.moved) + left;
}

export class ScribeImportModal extends Modal {
    private abort: AbortController | null = null;
    private closed = false;
    /** The note the person chose to add to; absent for a new one or their own. */
    private into: string | undefined;
    private chosen = false;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private sourceId: string | null) {
        super(app);
    }

    onOpen(): void {
        this.titleEl.setText(this.plugin.t.scribe.title);
        void this.start();
    }

    onClose(): void {
        this.closed = true;
        this.abort?.abort();
        this.contentEl.empty();
    }

    private source(): WaitingSource | undefined {
        return this.plugin.scribe?.current().sources.find((s) => s.sourceId === this.sourceId);
    }

    private async start(): Promise<void> {
        const source = this.source();
        if (!source) { this.drawDone(this.sourceId === null ? '' : this.plugin.t.scribe.nothingNew); return; }
        if (source.ask) { this.drawAsk(source); return; }
        if (!this.chosen) {
            const others = await this.plugin.scribe?.others(source) ?? [];
            if (this.closed) return;
            if (others.length > 0) { this.drawExisting(source, others); return; }
        }
        // Text only: the click that opened this window was the yes, so it imports at once.
        if (source.pictures === 0) { await this.run(source); return; }
        await this.drawConfirm(source);
    }

    private drawAsk(source: WaitingSource): void {
        const t = this.plugin.t.scribe;
        const el = this.contentEl;
        el.empty();
        el.createEl('h4', { text: source.title });
        el.createEl('p', { text: t.askSame });
        const row = el.createDiv({ cls: 'ai-organiser-kindle-actions' });
        for (const [label, same] of [[t.sameOne, true], [t.newOne, false]] as const) {
            new ButtonComponent(row).setButtonText(label).onClick(() => {
                // The files move to the notebook that was chosen; the window follows them.
                if (same && source.ask) this.sourceId = source.ask.otherId;
                void this.plugin.scribe?.answerSame(source, same).then(() => this.start());
            });
        }
    }

    private drawExisting(source: WaitingSource, paths: readonly string[]): void {
        const t = this.plugin.t.scribe;
        const el = this.contentEl;
        el.empty();
        el.createEl('h4', { text: source.title });
        el.createEl('p', { text: t.haveNote });
        const choose = (into?: string): void => { this.into = into; this.chosen = true; void this.start(); };
        for (const path of paths) {
            const row = el.createDiv({ cls: 'ai-organiser-scribe-folder' });
            row.createSpan({ text: path });
            new ButtonComponent(row).setButtonText(t.addToIt).onClick(() => choose(path));
        }
        new ButtonComponent(el.createDiv({ cls: 'ai-organiser-kindle-actions' })).setButtonText(t.newNote).onClick(() => choose());
    }

    private async drawConfirm(source: WaitingSource): Promise<void> {
        const t = this.plugin.t.scribe;
        const el = this.contentEl;
        el.empty();
        el.createEl('h4', { text: source.title });
        el.createEl('p', { text: this.summary(source) });
        const who = await this.plugin.scribe?.ai.who();
        if (this.closed || !who) return;
        el.createEl('p', { text: who.ready ? plural(t.willSend, source.pictures).replace('{company}', who.name) : who.need });
        if (source.incomplete) el.createEl('p', { text: t.incomplete, cls: 'setting-item-description' });
        const row = el.createDiv({ cls: 'ai-organiser-kindle-actions' });
        new ButtonComponent(row).setButtonText(t.cancel).onClick(() => this.close());
        const go = new ButtonComponent(row).setButtonText(source.fresh > 0 ? t.importButton : t.readAgain).setCta().setDisabled(!who.ready);
        go.onClick(() => {
            go.setDisabled(true);
            void this.plugin.scribe?.ai.consent().then((yes) => (this.closed ? undefined : yes ? this.run(source) : this.close()));
        });
    }

    private summary(source: WaitingSource): string {
        const t = this.plugin.t.scribe;
        return [
            source.fresh > 0 ? plural(source.kind === 'book' ? t.rowItems : t.rowPages, source.fresh) : '',
            source.unread > 0 ? plural(t.rowUnread, source.unread) : '',
        ].filter(Boolean).join(', ');
    }

    private async run(source: WaitingSource, again?: ReadAgain): Promise<void> {
        const t = this.plugin.t.scribe;
        const el = this.contentEl;
        el.empty();
        el.createEl('h4', { text: source.title });
        const status = el.createEl('p', { text: t.working });
        this.abort = new AbortController();
        new ButtonComponent(el.createDiv({ cls: 'ai-organiser-kindle-actions' })).setButtonText(t.cancel).onClick(() => this.abort?.abort());
        const result = await this.plugin.scribe?.run(source, this.abort.signal, (done, total) => {
            status.setText(t.reading.replace('{done}', String(done)).replace('{total}', String(total)));
        }, this.into, again);
        this.abort = null;
        if (this.closed || !result) return;
        if (!result.ok) { this.drawProblem(source, result.error); return; }
        let note = '';
        if (this.plugin.settings.kindleScribeAutoTidy && (this.plugin.scribe?.current().tidy.length ?? 0) > 0) note = await tidyNow(this.plugin, this.plugin.scribe?.current().tidy.map((f) => f.sha) ?? []);
        // Offered once, by name: the click is what sends anything to the second AI.
        const other = !again && result.value.declined.length > 0 ? await this.plugin.scribe?.ai.other() : null;
        if (this.closed) return;
        const offer = other ? { source, again: { ai: other, blocks: result.value.declined, pictures: result.value.declinedPictures, unreadElsewhere: result.value.unread > 0 } } : undefined;
        this.drawDone(note, result.value, offer);
    }

    private drawProblem(source: WaitingSource, code: string): void {
        const el = this.contentEl;
        el.empty();
        el.createEl('h4', { text: source.title });
        el.createEl('p', { text: formatGuidance(describeError(this.plugin.t, code)) });
        new ButtonComponent(el.createDiv({ cls: 'ai-organiser-kindle-actions' })).setButtonText(this.plugin.t.scribe.tryAgain)
            .onClick(() => { void this.start(); });
    }

    private drawDone(message: string, report?: ImportReport, offer?: { source: WaitingSource; again: ReadAgain }): void {
        const t = this.plugin.t.scribe;
        const el = this.contentEl;
        el.empty();
        if (report) {
            // A second try that was declined again added nothing: only the declined line is said.
            const made = report.added + (report.created ? 0 : report.updated);
            if (made > 0 || report.declinedPictures === 0) el.createEl('p', { text: plural(report.created ? t.doneNew : t.donePages, made) });
            if (report.unread > 0) el.createEl('p', { text: plural(t.doneUnread, report.unread) });
            if (report.declinedPictures > 0) {
                el.createEl('p', { text: plural(t.doneDeclined, report.declinedPictures) });
                if (!offer) el.createEl('p', { text: t.readLater, cls: 'setting-item-description' });
            }
            if (offer) this.drawOther(offer);
            if (report.incomplete) el.createEl('p', { text: t.incomplete, cls: 'setting-item-description' });
            new ButtonComponent(el.createDiv({ cls: 'ai-organiser-kindle-actions' })).setButtonText(t.openNote).setCta().onClick(() => {
                const file = this.app.vault.getAbstractFileByPath(report.notePath);
                this.close();
                if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
            });
        }
        if (message) el.createEl('p', { text: message });
        drawTidy(el, this.plugin, (note) => this.drawDone(note, report, offer));
    }

    private drawOther({ source, again }: { source: WaitingSource; again: ReadAgain }): void {
        const label = plural(this.plugin.t.scribe.readWith, again.pictures).replace('{name}', again.ai.name);
        const button = new ButtonComponent(this.contentEl.createDiv({ cls: 'ai-organiser-kindle-actions' })).setButtonText(label);
        button.onClick(() => {
            button.setDisabled(true);
            void again.ai.consent().then((yes) => {
                if (this.closed) return undefined;
                if (yes) return this.run(source, again);
                button.setDisabled(false);
                return undefined;
            });
        });
    }
}

export function openScribeWindow(plugin: AIOrganiserPlugin, sourceId: string | null): void {
    new ScribeImportModal(plugin.app, plugin, sourceId).open();
}
