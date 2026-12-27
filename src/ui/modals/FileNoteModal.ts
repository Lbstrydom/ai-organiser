import { markJob } from '../components/jobNotice';
import { App, Modal, Notice, TFile, setIcon } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { fileNote, undoMove, type FileRequest, type Receipt } from '../../services/filing/fileNote';
import { planFiling, type FilingPlan } from '../../services/filing/filingChoices';
import { planInputFor, standingFor, type Standing } from '../../services/filing/filingContext';
import { changedCount, firstFailure } from '../../services/filing/laterNote';
import { setLaterAndPark, undoLater } from '../../services/filing/laterFolder';
import { otherFolders } from '../../services/filing/otherFolders';
import { breadcrumbs, buildFolderTree, childrenOf, nameWithin, validLevel, type FolderTree } from '../../services/filing/folderTree';
import { planNewFolder } from '../../services/filing/newFolder';
import { buildPathIndex, fileIntoNewFolder, newFolderRulesFor, removeCreatedFolders, type CreatedFolder, type PathIndex } from '../../services/filing/newFolderFiling';
import { err, ok } from '../../core/result';
import { readLive } from '../../services/filing/liveText';
import { buildSnapshot } from '../../services/inboxSweep/noteSnapshot';
import { refreshProcessViews } from '../views/processRefresh';
import { addedNotice, addedText, chooseNote, takeBack } from '../addToNoteFlow';
import { doneNotice } from '../components/doneNotice';
import { cleanAfterFiling, type CleanedUp } from '../recordingCleanupFlow';
import { KEEP_PROPERTY } from '../../services/meetingPipeline/recordingCleanup/cleanup';
import { setKeepRecording } from '../../services/meetingPipeline/recordingCleanup/keepMark';
import { addRefusal, addToNote, undoAdd, type Added } from '../../services/filing/addToNote';
import { startsWithDate } from '../../utils/dateInTitle';
import { listen } from '../utils/domUtils';
import { renderLaterChoices } from '../components/LaterChoices';
import { weeklyRhythmOn } from '../../services/rhythm/rhythmGate';
import { describeDay, describeShortDay } from '../../services/rhythm/bringBackOn';
import { isSetAside, writtenDay } from '../../services/filing/laterDate';
import { logger } from '../../utils/logger';
import { nameContainer } from '../utils/domUtils';
import type { Dismissed } from '../../services/meetingPipeline/meetingActionsService';
import { MeetingActionsReviewModal } from './MeetingActionsReviewModal';
import type { EditedSpelling } from '../../services/meetingPipeline/editedSpellings';
import { meetingIdentityOf } from '../../services/meetingPipeline/meetingClaim';
import { plural } from '../../utils/plural';
import { mergeSuggestions, type Suggestion } from '../../services/filing/suggestFolders';
import { similarNotesFor, voteFolders, type FolderVote } from '../../services/filing/similarFolders';
import { filingAiOn, filingTargets, refusalDetail, suggestFolderWithAi, type AiFolders } from '../../services/filing/aiFolderSuggest';

/** The AI's answer belongs to the browsed level it was asked at (`level`); at any other level it is not shown. */
type AiState = { state: 'idle' } | { state: 'asking' } | { state: 'done'; result: AiFolders; level: string | null } | { state: 'failed'; error: string; detail: string | null };

export interface FileNoteOptions {
    /** Opened from the waiting page: the notice offers Next */
    next?: () => void;
    /** Whether there is a note to go on to (the notice offers Next only then). Absent = yes */
    hasNext?: () => boolean;
    /** A link to this note was just put into another one: its folder is offered first */
    added?: Added;
}

const MAX_LISTED = 8;
const leaf = (folder: string): string => folder.slice(folder.lastIndexOf('/') + 1) || folder;

/**
 * The filing window for one note: suggested folders with the reason, the archive, Later, Other folder, and Trash (only with no action
 * undecided, and only after asking). Every choice starts at once and the window is locked while it runs, so one window is one operation.
 */
export class FileNoteModal extends Modal {
    private cleanups: Array<() => void> = [];
    private keepBox: HTMLInputElement | null = null;
    private keepWas = false;
    private keepChoice: boolean | null = null;
    /** What the folder browser's current render owns (listeners, buttons): run and cleared before each redraw, so navigation never piles up in `cleanups`. */
    private browserCleanups: Array<() => void> = [];
    private browserButtons: HTMLButtonElement[] = [];
    /** Where focus goes once the browser has redrawn after a chevron or crumb click */
    private focusAfter: { kind: 'first' } | { kind: 'ask' } | { kind: 'name' } | { kind: 'row'; folder: string | null } | null = null;
    private busy = false;
    private plan: FilingPlan | null = null;
    private status: HTMLElement | null = null;
    private buttons: HTMLButtonElement[] = [];
    private path: string;
    private closed = false;
    private pathIndex: PathIndex | null = null;
    /** The folder the browser is open on (null: the top), kept while the person types a search and clears it */
    private browseAt: string | null = null;
    /** Whether the folder browser is unfolded (set when the window draws: folded unless nothing else is offered), kept while the person types a search */
    private browseOpen = false;
    private browseOpenSet = false;
    private standing: Standing | null = null;
    private standingHost: HTMLElement | null = null;
    private input: ReturnType<typeof planInputFor> | null = null;
    /** Actions cleared with "Nothing to track here" in this window, for Undo; the note's mark waits while they can come back. */
    private cleared: Dismissed[] | null = null;
    private held = false;
    /** A clear still running: letting go of the mark waits for it, so a window closed meanwhile does not release between its read and its write. */
    private clearing: Promise<void> | null = null;
    /** Spellings the person corrected in the note, offered to be remembered (none until the note was compared) */
    private spellings: EditedSpelling[] = [];
    private spellingsHost: HTMLElement | null = null;
    /** Each spelling's save, kept on the window so a redraw (after Nothing to track here or Undo) shows it, not a fresh button */
    private spellingState = new Map<EditedSpelling, 'saving' | 'failed' | 'done'>();
    // "Ask AI" (only with the setting on): similar notes' folders, and the AI's answer for the browsed level
    private votes: FolderVote[] = [];
    private targets: string[] | null = null;
    private suggestHost: HTMLElement | null = null;
    private askButton: HTMLButtonElement | null = null;
    private aiStatus: HTMLElement | null = null;
    private ai: AiState = { state: 'idle' };
    /** What the person typed in a level's New folder box: a redraw keeps it, and an AI proposal never replaces it */
    private typedNames = new Map<string, string>();
    /** Redraws the browse area (set by the folder search) */
    private redrawBrowse: (() => void) | null = null;
    /** The request token: a new level, a new request or a closed window moves it, so a slow answer for an old level paints nothing */
    private aiSeq = 0;
    private aiAbort: AbortController | null = null;
    /** The link this window (or the capture review) put into another note, until the note is filed or it is taken back */
    private added: Added | null = null;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, path: string, private readonly opts: FileNoteOptions = {}) {
        super(app);
        this.path = path;
        this.added = opts.added ?? null;
    }

    onOpen(): void {
        const file = this.app.vault.getAbstractFileByPath(this.path);
        const t = this.plugin.t.filing;
        this.titleEl.setText(t.windowTitle);
        markJob(this.titleEl, 'fileNote');
        if (!(file instanceof TFile)) { this.contentEl.createDiv({ text: formatGuidance(describeError(this.plugin.t, 'filing-gone')) }); return; }
        this.input = planInputFor(this.plugin, file);
        this.planBeside();
        this.draw(file);
        if (filingAiOn(this.plugin.settings)) void this.loadSimilar(file).catch((e: unknown) => logger.warn('Filing', 'Could not find similar notes', e));
        void this.compareSpellings(file).catch((e: unknown) => logger.warn('Filing', 'Could not compare the spellings', e));
        void standingFor(this.plugin, file).then((s) => { this.standing = s; this.drawStanding(); }, (e: unknown) => { logger.warn('Filing', 'Could not read what the meeting has open', e); this.standing = { undecided: 0, sentTasks: false, unknown: true }; this.drawStanding(); });
    }

    /** The choices, with the folder of the note this one was added to first when it may be offered. */
    private planBeside(): void {
        if (!this.input) return;
        const folder = this.added?.target.parent?.path;
        const beside = folder && otherFolders(this.plugin).includes(folder) ? folder : undefined;
        this.input = { ...this.input, beside };
        this.plan = planFiling(this.input);
    }

    onClose(): void {
        this.closed = true;
        // Closed without filing: the link stands, and can still be taken back
        if (this.added && !this.added.receipt.undone) addedNotice(this.plugin, this.added);
        this.aiAbort?.abort();
        void this.settle();
        this.clearBrowser();
        for (const c of this.cleanups.splice(0)) c();
        this.buttons = [];
        this.contentEl.empty();
    }

    private button(parent: HTMLElement, label: string, onClick: () => void, cls = ''): HTMLButtonElement {
        const b = parent.createEl('button', { text: label, cls });
        this.cleanups.push(listen(b, 'click', () => { if (!this.busy) onClick(); }));
        this.buttons.push(b);
        return b;
    }

    /** A button owned by the browser's current render (see `browserCleanups`) */
    private browserButton(parent: HTMLElement, label: string, onClick: () => void, cls = ''): HTMLButtonElement {
        const b = parent.createEl('button', { text: label, cls });
        this.browserCleanups.push(listen(b, 'click', () => { if (!this.busy) onClick(); }));
        this.buttons.push(b);
        this.browserButtons.push(b);
        return b;
    }

    private clearBrowser(): void {
        for (const c of this.browserCleanups.splice(0)) c();
        const gone = new Set(this.browserButtons.splice(0));
        if (gone.size > 0) this.buttons = this.buttons.filter((b) => !gone.has(b));
    }

    private lock(on: boolean): void {
        this.busy = on;
        for (const b of this.buttons) b.disabled = on;
        this.status?.setText(on ? this.plugin.t.filing.working : '');
        this.syncAi();
    }

    private draw(file: TFile): void {
        const t = this.plugin.t.filing;
        const plan = this.plan!;
        const el = this.contentEl;
        el.empty();
        this.buttons = [];
        this.askButton = null;
        el.createDiv({ text: file.basename, cls: 'ai-organiser-filing-title' });
        this.status = el.createDiv({ cls: 'setting-item-description', attr: { role: 'status', 'aria-live': 'polite' } });
        this.drawAdded(file, el);
        this.standingHost = el.createDiv();
        this.drawStanding();
        this.spellingsHost = null;
        this.drawSpellings();
        if (plan.waitedSince && !startsWithDate(file.basename, plan.waitedSince)) el.createDiv({ text: t.waited.replace('{date}', describeShortDay(plan.waitedSince, Date.now())), cls: 'setting-item-description' });
        // With the weekly rhythm on a date still ahead survives filing: say so, so the person knows the note will come back.
        const ahead = weeklyRhythmOn(this.plugin.settings) && this.input && isSetAside(this.input.later, this.input.now) ? writtenDay(this.input.later) : null;
        if (ahead) el.createDiv({ text: this.plugin.t.rhythm.keptByFiling.replace('{date}', describeDay(ahead)), cls: 'setting-item-description' });
        if (plan.chooseFoldersHint) el.createDiv({ text: t.noFolders, cls: 'setting-item-description' });

        // The filing choices under their own heading, so they never read as part of the section above
        el.createEl("h4", { text: t.whereHeading });
        const archiveButton = (parent: HTMLElement): void => {
            if (plan.archive) this.button(parent, t.archive, () => { void this.moveTo(file, plan.archive!); }, plan.archiveFirst ? 'mod-cta' : '');
        };
        if (plan.archiveFirst) archiveButton(el.createDiv({ cls: 'ai-organiser-filing-row' }));

        // With "Ask AI" on, the suggested folders live in their own host so the similar notes can arrive later; the AI itself is in the browse area.
        if (filingAiOn(this.plugin.settings)) { this.suggestHost = el.createDiv(); this.drawSuggested(file); }
        else this.suggestionList(file, el, plan.suggestions);

        // Suggestions, then the other-folder search, then the archive (first only when the note has waited long: `archiveFirst`)
        if (plan.archiveFirst) el.createDiv({ cls: 'ai-organiser-filing-row' });
        // Folded unless nothing else is offered (or Ask AI is on, which lives in it): then the browser is the main way to file
        if (!this.browseOpenSet) { this.browseOpen = (plan.suggestions.length === 0 && !plan.archive) || filingAiOn(this.plugin.settings); this.browseOpenSet = true; }
        this.folderSearch(file, el.createDiv({ cls: 'ai-organiser-filing-search' }));
        if (!plan.archiveFirst) archiveButton(el.createDiv({ cls: 'ai-organiser-filing-row' }));
        if (plan.chooseFoldersHint) this.button(el.createDiv({ cls: 'ai-organiser-filing-row' }), t.chooseFolders, () => { this.close(); this.openFolderSetup(); });

        this.drawAddTo(file, el);
        this.drawKeepBox(file, el);

        // Later is not a place for the note but a day it comes back: its own heading and line, between the folder choices and Trash.
        el.createEl('h4', { text: t.notYetHeading });
        renderLaterChoices(el, {
            text: { later: t.later, tomorrow: t.laterTomorrow, nextWeek: t.laterNextWeek, pick: t.laterPick, pickLabel: t.laterPickLabel, pickConfirm: t.laterPickConfirm },
            choices: plan.later,
            button: (parent, label, onClick, cls) => this.button(parent, label, onClick, cls),
            onPick: (day) => { void this.later(file, day); },
        });

        // Set apart: Trash is the one choice that does not keep the note, and must not read as the search box's button
        const danger = el.createDiv({ cls: 'ai-organiser-filing-row ai-organiser-filing-danger' });
        if (plan.trashOffered) this.button(danger, t.trash, () => { void this.askTrash(file); }, 'mod-warning');
        else danger.createDiv({ text: t.trashUndecided, cls: 'setting-item-description' });
    }

    /** "Keep the recording", for the rare exception: only for a meeting whose recording the clean-up would look at. */
    private drawKeepBox(file: TFile, el: HTMLElement): void {
        this.keepBox = null;
        if (this.plugin.settings.recordingCleanup === 'off') return;
        const entries = this.plugin.plaudImport?.processing.entries?.() ?? [];
        if (entries.length === 0) return;
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
        const entry = entries.find((e) => e.meetingId === fm?.['aio-meeting-id']);
        if (!entry || entry.source || entry.kind !== 'meeting' || !this.app.vault.getAbstractFileByPath(entry.audioPath)) return;
        const label = el.createEl('label', { cls: 'ai-organiser-filing-row' });
        const box = label.createEl('input', { type: 'checkbox' });
        const marked = fm?.[KEEP_PROPERTY];
        this.keepWas = marked !== undefined && marked !== false && marked !== 'false';
        // A redraw of the window keeps what was ticked
        box.checked = this.keepChoice ?? this.keepWas;
        this.cleanups.push(listen(box, 'change', () => { this.keepChoice = box.checked; }));
        label.createSpan({ text: this.plugin.t.recordingCleanup.keepTick });
        this.keepBox = box;
    }

    private drawAdded(file: TFile, el: HTMLElement): void {
        if (!this.added) return;
        const row = el.createDiv({ cls: 'ai-organiser-filing-row' });
        row.createSpan({ text: addedText(this.plugin, this.added) });
        if (!this.added.had) this.button(row, this.plugin.t.filing.undo, () => { void this.undoAdded(file); });
    }

    private drawAddTo(file: TFile, el: HTMLElement): void {
        if (this.added || addRefusal(this.plugin, file) !== null) return;
        const t = this.plugin.t.filing;
        el.createEl('h4', { text: t.addHeading });
        el.createDiv({ text: t.addExplain, cls: 'setting-item-description' });
        this.button(el.createDiv({ cls: 'ai-organiser-filing-row' }), t.addButton, () => chooseNote(this.plugin, file, (target) => { if (!this.busy && !this.closed) void this.addTo(file, target); }));
    }

    private async addTo(file: TFile, target: TFile): Promise<void> {
        await this.run(() => addToNote(this.plugin, file, target), (added) => {
            if (added.kind === 'text' || this.closed) {
                this.finish();
                addedNotice(this.plugin, added, this.nextIfAny());
                return;
            }
            // A long note stays a note: now where it goes, the other note's folder first
            this.added = added;
            this.redraw(file);
        });
    }

    private async undoAdded(file: TFile): Promise<void> {
        const { added } = this;
        if (!added) return;
        await this.run(() => undoAdd(this.plugin, added), () => {
            this.added = null;
            this.redraw(file);
            this.say(this.plugin.t.filing.addUndone);
        });
    }

    private redraw(file: TFile): void {
        this.busy = false;
        if (this.closed) return;
        this.planBeside();
        this.draw(file);
    }

    /** The suggested folders as one named list, the first one the main button. Nothing when there is none. */
    private suggestionList(file: TFile, host: HTMLElement, suggestions: readonly Suggestion[]): void {
        const t = this.plugin.t.filing;
        if (suggestions.length === 0) return;
        host.createDiv({ text: t.suggestedHeading, cls: 'setting-item-description' });
        const list = host.createEl('ul', { cls: 'ai-organiser-action-rows' });
        nameContainer(list, t.suggestedHeading);
        suggestions.forEach((s, i) => {
            const why = s.reason === 'beside' ? t.reasonBeside.replace('{note}', () => this.added?.target.basename ?? '') : s.reason === 'project' ? t.reasonProject : s.reason === 'earlier' ? t.reasonEarlier : s.reason === 'similar' ? t.reasonSimilar.replace('{count}', String(s.count ?? 0)) : t.reasonTitle;
            this.suggestionRow(list, leaf(s.folder), `${s.folder} · ${why}`, t.fileHere, t.fileHereIn.replace('{folder}', s.folder), s.folder, () => { void this.moveTo(file, s.folder); }, i === 0 ? 'mod-cta' : '');
        });
    }

    private suggestionRow(list: HTMLElement, title: string, detail: string, label: string, aria: string, folder: string, onClick: () => void, cls = ''): HTMLButtonElement {
        const row = list.createEl('li', { cls: 'ai-organiser-action-row' });
        const text = row.createDiv({ cls: 'ai-organiser-action-row-text' });
        text.createDiv({ text: title, cls: 'ai-organiser-action-row-title' });
        text.createDiv({ text: detail, cls: 'setting-item-description' });
        const b = this.button(row.createDiv({ cls: 'ai-organiser-action-row-buttons' }), label, onClick, cls);
        b.setAttribute('aria-label', aria);
        if (filingAiOn(this.plugin.settings)) { b.dataset.folder = folder; b.disabled = this.busy; }
        return b;
    }

    /** The folders a suggestion may name (read once per window) */
    private aiTargets(): string[] {
        this.targets ??= filingTargets(this.plugin);
        return this.targets;
    }

    /** Folders of similar notes, from the index alone: nothing is sent. Drawn when they arrive; nothing when the note is not indexed. */
    private async loadSimilar(file: TFile): Promise<void> {
        if (!this.plugin.settings.enableSemanticSearch || !this.plugin.vectorStore) return;
        const allowed = new Set(this.aiTargets());
        const near = await similarNotesFor(this.plugin.vectorStore, file.path, allowed);
        // A closed window, a filing that started, or a note that moved meanwhile: these rows would describe the old place.
        if (this.closed || this.busy || this.app.vault.getAbstractFileByPath(this.path) !== file) return;
        this.votes = voteFolders(near, allowed);
        if (this.votes.length > 0) this.drawSuggested(file);
    }

    /** Redraw a host and put the focus back on the same folder's button when it was inside, else on `fallback`. */
    private keepingFocus(host: HTMLElement, render: () => void, fallback: () => HTMLElement | null): void {
        const active = activeDocument.activeElement;
        const had = active !== null && host.contains(active);
        const folder = had ? active.getAttribute('data-folder') : null;
        render();
        if (!had) return;
        const same = folder !== null ? Array.from(host.querySelectorAll<HTMLElement>('button')).find((b) => b.dataset.folder === folder) : undefined;
        (same ?? fallback())?.focus();
    }

    private drawSuggested(file: TFile): void {
        const host = this.suggestHost;
        if (!host || !this.plan) return;
        this.keepingFocus(host, () => { host.empty(); this.suggestionList(file, host, mergeSuggestions(this.plan!.suggestions, this.votes)); }, () => this.askButton);
    }

    /** The AI controls' state: the button off while asking or filing, the status line. Never redraws them. */
    private syncAi(): void {
        if (!this.askButton) return;
        const t = this.plugin.t.filing;
        this.askButton.disabled = this.busy || this.ai.state === 'asking';
        const text = this.ai.state === 'asking' ? t.aiAsking : this.ai.state === 'failed' ? `${formatGuidance(describeError(this.plugin.t, this.ai.error))}${this.ai.detail ? ` (${this.ai.detail})` : ''}` : '';
        this.aiStatus?.setText(text);
    }

    /** Another level (or a closed window) ends the request for the old one: its answer is dropped and the AI is ready to ask again. */
    private resetAi(): void {
        this.aiAbort?.abort();
        this.aiAbort = null;
        this.aiSeq++;
        this.ai = { state: 'idle' };
    }

    /** Ask the AI about the level the person is browsing. Existing folders there are marked; a new folder only prefills the box. */
    private async askAi(file: TFile): Promise<void> {
        if (this.ai.state === 'asking' || !filingAiOn(this.plugin.settings)) return;
        const level = this.browseAt;
        const seq = ++this.aiSeq;
        const ctl = new AbortController();
        this.aiAbort = ctl;
        this.ai = { state: 'asking' };
        this.syncAi();
        const r = await suggestFolderWithAi(this.plugin, { path: file.path, scope: level, signal: ctl.signal });
        // Another level, a newer request, a closed window or a filing that started meanwhile: this answer is not shown.
        if (this.closed || seq !== this.aiSeq || this.browseAt !== level) return;
        this.aiAbort = null;
        let detail: string | null = null;
        if (!r.ok && !this.busy) detail = await this.refusalNamed(file, r.error);
        if (this.closed || seq !== this.aiSeq || this.browseAt !== level) return;
        this.ai = this.busy ? { state: 'idle' } : r.ok ? { state: 'done', result: r.value, level } : { state: 'failed', error: r.error, detail };
        this.focusAfter = this.focusAfterAnswer();
        this.redrawBrowse?.();
        this.syncAi();
    }

    /**
     * Where focus belongs once an answer redraws the browser: back in the name box if the person is typing there, to Ask AI if focus was in
     * the browser or nowhere, and left alone anywhere else (the search box, a filing button).
     */
    private focusAfterAnswer(): { kind: 'ask' } | { kind: 'name' } | null {
        const active = activeDocument.activeElement;
        if (active === null || active === activeDocument.body) return { kind: 'ask' };
        if (active.classList.contains('ai-organiser-filing-new-name')) return { kind: 'name' };
        return active.closest('.ai-organiser-filing-browser') ? { kind: 'ask' } : null;
    }

    /** The excluded folder or tag that stopped the note, said only where it is safe (never a word or a property value) */
    private async refusalNamed(file: TFile, code: string): Promise<string | null> {
        if (code !== 'filing-ai-out-folder' && code !== 'filing-ai-out-tag') return null;
        try { return refusalDetail(this.plugin, file.path, await readLive(this.plugin, file), code); } catch { return null; }
    }

    private folderSearch(file: TFile, host: HTMLElement): void {
        const t = this.plugin.t.filing;
        host.createEl('h4', { text: t.otherFolder });
        const line = host.createDiv({ cls: 'ai-organiser-filing-search-line' });
        const input = line.createEl('input', { type: 'text', attr: { placeholder: t.otherFolderPlaceholder, 'aria-label': t.otherFolder } });
        const toggle = this.button(line, '', () => { if (input.value.trim() !== '') { input.value = ''; this.browseOpen = false; } this.browseOpen = !this.browseOpen; if (this.browseOpen && input.value.trim() === '') this.focusAfter = { kind: 'first' }; show(); if (!this.browseOpen) toggle.focus(); }, 'ai-organiser-filing-search-toggle');
        const browser = host.createDiv({ cls: 'ai-organiser-filing-browser' });
        const list = host.createEl('ul', { cls: 'ai-organiser-action-rows ai-organiser-filing-search-list' });
        const all = otherFolders(this.plugin);
        const tree = buildFolderTree(all);
        const show = (): void => {
            this.redrawBrowse = show;
            list.empty();
            toggle.empty();
            setIcon(toggle, this.browseOpen ? 'chevron-down' : 'chevron-right');
            toggle.createSpan({ text: t.browseFolders });
            toggle.setAttribute('aria-expanded', String(this.browseOpen));
            const q = input.value.trim().toLowerCase();
            // Nothing typed: the browser (when unfolded), at the level it was left on. Text typed: the matching folders by full path, and no browser.
            if (q === '' && this.browseOpen) { list.hidden = true; browser.hidden = false; this.drawBrowser(file, browser, tree, show); return; }
            this.clearBrowser();
            browser.empty();
            browser.hidden = true;
            this.focusAfter = null;
            if (q === '') { list.hidden = true; return; }
            list.hidden = false;
            const hits = all.filter((f) => f.toLowerCase().includes(q)).slice(0, MAX_LISTED);
            for (const folder of hits) {
                const li = list.createEl('li', { cls: 'ai-organiser-action-row' });
                li.createDiv({ text: folder, cls: 'ai-organiser-action-row-title' });
                this.button(li.createDiv({ cls: 'ai-organiser-action-row-buttons' }), t.fileHere, () => { void this.moveTo(file, folder); }).setAttribute('aria-label', t.fileHereIn.replace('{folder}', folder));
            }
            if (hits.length === 0) this.newFolderRow(file, list, input.value);
        };
        this.cleanups.push(listen(input, 'input', show));
        show();
    }

    /** One level of the folder tree: the way back (crumbs), File here for the folder itself, one row per child folder, and New folder here. */
    private drawBrowser(file: TFile, host: HTMLElement, tree: FolderTree, redraw: () => void): void {
        const t = this.plugin.t.filing;
        this.clearBrowser();
        host.empty();
        const at = validLevel(tree, this.browseAt);
        this.browseAt = at;
        this.askButton = null;
        const go = (level: string | null): void => {
            const from = this.browseAt;
            if (level !== this.browseAt) this.resetAi();
            const down = level !== null && (from === null || level.startsWith(`${from}/`));
            // Down: the new level's first row. Up: the row of the folder came from (its ancestor directly under the new level), else the first row.
            const under = (l: string | null): string | null => {
                if (from === null) return null;
                const prefix = l === null ? '' : `${l}/`;
                if (!from.startsWith(prefix)) return null;
                const next = from.slice(prefix.length).split('/')[0];
                return `${prefix}${next}`;
            };
            this.focusAfter = down ? { kind: 'first' } : { kind: 'row', folder: under(level) };
            this.browseAt = level;
            redraw();
        };
        const firstButtons = new Map<string, HTMLButtonElement>();
        let firstRow: HTMLButtonElement | null = null;

        const nav = host.createEl('nav', { cls: 'ai-organiser-filing-crumbs', attr: { 'aria-label': t.browsePath } });
        const crumb = (label: string, level: string | null, current: boolean): void => {
            const b = this.browserButton(nav, label, () => go(level), 'ai-organiser-filing-crumb');
            if (current) b.setAttribute('aria-current', 'location');
        };
        crumb(t.browseTop, null, at === null);
        for (const c of breadcrumbs(tree, at)) {
            nav.createSpan({ text: '/', cls: 'ai-organiser-filing-crumb-sep', attr: { 'aria-hidden': 'true' } });
            crumb(c.label, c.path, c.path === at);
        }

        // Ask AI: one button, scoped to the level shown. Its answer marks folders in the list below and may fill the new folder box.
        const ai = filingAiOn(this.plugin.settings);
        if (ai) {
            const aiRow = host.createDiv({ cls: 'ai-organiser-filing-ai-row' });
            this.askButton = this.browserButton(aiRow, '', () => { void this.askAi(file); });
            setIcon(this.askButton, 'sparkles');
            this.askButton.createSpan({ text: t.aiAsk });
            this.askButton.setAttribute('aria-label', t.aiAskIn.replace('{folder}', () => at ?? t.browseTop));
            this.aiStatus = aiRow.createDiv({ cls: 'setting-item-description', attr: { role: 'status', 'aria-live': 'polite' } });
            this.syncAi();
        }
        const answer = this.ai.state === 'done' && this.ai.level === at ? this.ai.result : null;
        const picked = new Map((answer?.picks ?? []).map((p) => [p.folder, p]));
        // A folder of the same name elsewhere is a second choice beside a new folder: listed, and said to be that, not an AI pick
        const elsewhere = answer?.newFolder ? answer.elsewhere : undefined;

        const rows = host.createEl('ul', { cls: 'ai-organiser-action-rows ai-organiser-filing-browse-rows' });
        const row = (name: string, folder: string, opens: boolean, here: boolean): void => {
            const pick = picked.get(folder);
            const li = rows.createEl('li', { cls: 'ai-organiser-action-row ai-organiser-filing-browse-row' });
            const text = li.createDiv({ cls: 'ai-organiser-filing-browse-name' });
            text.createDiv({ text: name, cls: 'ai-organiser-action-row-title' });
            if (pick) {
                const mark = text.createDiv({ cls: 'setting-item-description' });
                mark.createSpan({ text: t.aiPick, cls: 'ai-organiser-filing-ai-mark' });
                const why = pick.how === 'exists' && pick.why ? t.aiAlreadyHere.replace('{why}', () => pick.why) : pick.why;
                if (why) mark.createSpan({ text: ` · ${why}` });
            }
            if (elsewhere?.folder === folder) text.createDiv({ text: (elsewhere.project ? t.aiElsewhereProject : t.aiElsewhere).replace('{folder}', () => folder), cls: 'setting-item-description' });
            const buttons = li.createDiv({ cls: 'ai-organiser-action-row-buttons' });
            if (opens) {
                const open = this.browserButton(buttons, '', () => go(folder), 'ai-organiser-filing-open');
                setIcon(open, 'chevron-right');
                open.setAttribute('aria-label', t.browseOpen.replace('{folder}', name));
                firstButtons.set(folder, open);
                firstRow ??= open;
            }
            const label = here ? t.fileHereIn.replace('{folder}', name) : t.fileHere;
            const fileBtn = this.browserButton(buttons, label, () => { void this.moveTo(file, folder); });
            fileBtn.setAttribute('aria-label', t.fileHereIn.replace('{folder}', folder));
            if (!firstButtons.has(folder)) firstButtons.set(folder, fileBtn);
            firstRow ??= fileBtn;
        };
        const kids = childrenOf(tree, at);
        // AI picks deeper than this level's own rows come first, with their whole path (they cannot be seen otherwise); then the folder itself,
        // then the sub-folders with the AI's picks ahead of the rest
        const shown = new Set<string>([...kids, ...(at !== null ? [at] : [])]);
        for (const p of picked.keys()) if (!shown.has(p)) row(p, p, false, false);
        if (elsewhere && !shown.has(elsewhere.folder) && !picked.has(elsewhere.folder)) row(elsewhere.folder, elsewhere.folder, false, false);
        // The folder itself: it is always offered, since a level is only ever reached through offered folders
        if (at !== null) row(nameWithin(at, tree.parent.get(at) ?? null), at, false, true);
        const ordered = [...kids.filter((k) => picked.has(k)), ...kids.filter((k) => !picked.has(k))];
        for (const k of ordered) row(nameWithin(k, at), k, tree.children.has(k), false);
        if (answer && answer.picks.length === 0 && !answer.newFolder) host.createDiv({ text: t.aiNone, cls: 'setting-item-description' });
        if (at === null && kids.length === 0) host.createDiv({ text: t.browseEmpty, cls: 'setting-item-description' });
        if (at !== null) this.newFolderHere(file, host, at, answer?.newFolder ?? null);
        const want = this.focusAfter;
        this.focusAfter = null;
        if (want?.kind === 'ask') this.askButton?.focus();
        else if (want?.kind === 'name') host.querySelector<HTMLInputElement>('.ai-organiser-filing-new-name')?.focus();
        else if (want) (want.kind === 'row' && want.folder !== null ? firstButtons.get(want.folder) ?? firstRow : firstRow)?.focus();
    }

    /** A name only: the path is the open folder plus the name, planned by the same rules as a typed path. */
    private newFolderHere(file: TFile, host: HTMLElement, at: string, proposal: { typed: string; why: string } | null): void {
        const t = this.plugin.t.filing;
        const box = host.createDiv({ cls: 'ai-organiser-filing-new-here' });
        box.createEl('h5', { text: t.newFolderHere });
        const line = box.createDiv({ cls: 'ai-organiser-filing-new-here-line' });
        const name = line.createEl('input', { type: 'text', cls: 'ai-organiser-filing-new-name', attr: { placeholder: t.newFolderName, 'aria-label': t.newFolderName } });
        // An AI proposal only fills the box, for the person to edit or ignore; nothing is created until Create and file here
        // An emptied box is the person's choice too: it stays empty
        name.value = this.typedNames.get(at) ?? (proposal ? proposal.typed.slice(proposal.typed.lastIndexOf('/') + 1) : '');
        // The caption speaks of the suggested name, so only while the box holds it
        if (proposal && name.value === proposal.typed.slice(proposal.typed.lastIndexOf('/') + 1)) {
            box.createDiv({ text: proposal.why ? t.aiPrefilled.replace('{why}', () => proposal.why) : t.aiPick, cls: 'setting-item-description' });
        }
        const say = box.createDiv({ cls: 'setting-item-description', attr: { role: 'status' } });
        const submit = (): void => {
            this.pathIndex ??= buildPathIndex(this.plugin);
            const typed = `${at}/${name.value.trim()}`;
            const planned = planNewFolder(typed, newFolderRulesFor(this.plugin, this.pathIndex));
            if (!planned.ok) { say.setText(formatGuidance(describeError(this.plugin.t, planned.reason))); return; }
            say.setText('');
            void this.moveTo(file, planned.plan.path, typed);
        };
        this.browserButton(line, t.createAndFile, submit, 'mod-cta');
        this.browserCleanups.push(listen(name, 'input', () => { this.typedNames.set(at, name.value); say.setText(''); }));
        this.browserCleanups.push(listen(name, 'keydown', (e) => {
            if (e.key !== 'Enter' || this.busy) return;
            e.preventDefault();
            submit();
        }));
    }

    /** Nothing in the list matches what was typed: offer the folder it would make, or say why it cannot be made. */
    private newFolderRow(file: TFile, list: HTMLElement, typed: string): void {
        const t = this.plugin.t.filing;
        // The vault is read once per window, on the first text that matches nothing, never per keystroke
        this.pathIndex ??= buildPathIndex(this.plugin);
        const planned = planNewFolder(typed, newFolderRulesFor(this.plugin, this.pathIndex));
        if (!planned.ok && planned.reason === 'new-folder-empty') { list.createEl('li', { text: t.noFolderMatches, cls: 'setting-item-description' }); return; }
        const li = list.createEl('li', { cls: 'ai-organiser-action-row ai-organiser-filing-new' });
        const text = li.createDiv({ cls: 'ai-organiser-action-row-text' });
        text.createDiv({ text: t.newFolder, cls: 'ai-organiser-action-row-title' });
        if (!planned.ok) { text.createDiv({ text: formatGuidance(describeError(this.plugin.t, planned.reason)), cls: 'setting-item-description', attr: { role: 'status' } }); return; }
        const { plan } = planned;
        const where = text.createDiv({ cls: 'ai-organiser-filing-new-path setting-item-description' });
        where.createSpan({ text: plan.existing });
        where.createSpan({ text: '/' });
        where.createSpan({ text: plan.fresh, cls: 'ai-organiser-filing-new-part' });
        this.button(li.createDiv({ cls: 'ai-organiser-action-row-buttons' }), t.createAndFile, () => { void this.moveTo(file, plan.path, typed); }, 'mod-cta').setAttribute('aria-label', t.createAndFileIn.replace('{folder}', plan.path));
    }

    /** What the meeting still has open, said once the note has been read: unreviewed actions, and Google Tasks links that a move breaks. */
    private drawStanding(): void {
        const host = this.standingHost;
        const s = this.standing;
        if (!host || !s) return;
        const t = this.plugin.t.filing;
        host.empty();
        if (s.unknown) host.createDiv({ text: this.plugin.t.filing.standingUnknown, cls: 'setting-item-description' });
        if (s.undecided > 0) host.createDiv({ text: s.undecided === 1 ? t.undecidedOne : t.undecidedMany.replace('{count}', String(s.undecided)), cls: 'setting-item-description' });
        const file = this.app.vault.getAbstractFileByPath(this.path);
        const actions = this.plugin.meetingActions;
        if (actions && file instanceof TFile) {
            // A meeting that is done or tracked elsewhere is cleared here, with Undo while the window is open, or reviewed in its own window.
            if (this.cleared) {
                const row = host.createDiv({ cls: 'ai-organiser-filing-row' });
                row.createSpan({ text: t.clearedHere, cls: 'setting-item-description' });
                this.button(row, t.undo, () => { void this.undoClear(file); });
            }
            if (s.undecided > 0) {
                const row = host.createDiv({ cls: 'ai-organiser-filing-row' });
                this.button(row, this.plugin.t.meetingPipeline.nothingToTrack, () => { void this.clear(file); }).setAttribute('title', this.plugin.t.meetingPipeline.nothingToTrackHint);
                this.button(row, t.reviewThem, () => { this.close(); new MeetingActionsReviewModal(this.app, this.plugin, actions, this.path).open(); });
            }
        }
        if (s.sentTasks) host.createDiv({ text: t.oldLinks, cls: 'setting-item-description' });
    }

    /** The meeting's id and who was at it, for the people whose names are never corrected everywhere */
    private meetingOf(file: TFile): { id: string; there: string[] } | null {
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
        const identity = fm ? meetingIdentityOf(fm) : null;
        const names = this.plugin.plaudImport?.names;
        return identity && names ? { id: identity.meetingId, there: names.presentNames(identity.meetingId) } : null;
    }

    /** Only spellings that may be corrected everywhere: not part of somebody's name, and not already in the list */
    private async compareSpellings(file: TFile): Promise<void> {
        const runtime = this.plugin.plaudImport;
        if (!runtime?.processing) return;
        const meeting = this.meetingOf(file);
        if (!meeting) return;
        const found = await runtime.processing.editedSpellings(this.path);
        if (this.closed || found.length === 0) return;
        const rows = runtime.names.rememberable(found, new Set(found.map((f) => f.from)), meeting.there).rows;
        const free = new Set(rows.filter((r) => r.state === 'free').map((r) => r.from.toLowerCase()));
        this.spellings = found.filter((f) => free.has(f.from.toLowerCase()));
        this.drawSpellings();
    }

    private drawSpellings(): void {
        // The section exists only when there is something in it: with nothing corrected the window is as it was.
        if (this.spellings.length === 0 || !this.standingHost) return;
        if (!this.spellingsHost) { this.spellingsHost = activeDocument.createElement('div'); this.standingHost.after(this.spellingsHost); }
        const host = this.spellingsHost;
        const t = this.plugin.t.filing;
        host.empty();
        host.createEl('h4', { text: t.spellingsHeading });
        host.createDiv({ text: t.spellingsSays, cls: 'setting-item-description' });
        const list = host.createEl('ul', { cls: 'ai-organiser-action-rows ai-organiser-filing-search-list' });
        nameContainer(list, t.spellingsHeading);
        // One click per spelling: the button is the choice, so nothing is chosen until it is clicked
        for (const s of this.spellings) {
            const state = this.spellingState.get(s);
            const row = list.createEl('li', { cls: 'ai-organiser-action-row ai-organiser-spelling-row' });
            if (state === 'done') {
                row.createSpan({ text: t.spellingRemembered.replace('{from}', () => s.from).replace('{to}', () => s.to), cls: 'setting-item-description', attr: { role: 'status' } });
                continue;
            }
            // Not one of the filing buttons: a filing choice that unlocks the window must not re-enable it mid-save
            const button = row.createEl('button', { text: t.spellingAlways.replace('{from}', () => s.from).replace('{to}', () => s.to) });
            button.disabled = state === 'saving';
            row.createSpan({ text: state === 'failed' ? t.spellingsNotRemembered : plural(t.spellingPlaces, s.count), cls: 'setting-item-description', attr: { role: 'status', 'aria-live': 'polite' } });
            this.cleanups.push(listen(button, 'click', () => { void this.rememberSpelling(s); }));
        }
    }

    /** While it saves the button cannot be clicked twice. A failure keeps the button for another try. */
    private async rememberSpelling(spelling: EditedSpelling): Promise<void> {
        if (this.spellingState.get(spelling) === 'saving' || this.spellingState.get(spelling) === 'done') return;
        const file = this.app.vault.getAbstractFileByPath(this.path);
        const names = this.plugin.plaudImport?.names;
        const meeting = file instanceof TFile ? this.meetingOf(file) : null;
        // A note moved or no longer a meeting since the window opened: say so, like any failed save
        if (!names || !meeting) { this.spellingState.set(spelling, 'failed'); this.drawSpellings(); return; }
        this.spellingState.set(spelling, 'saving');
        this.drawSpellings();
        const done = await names.remember([spelling], new Set([spelling.from]), meeting.there).catch((e: unknown) => {
            logger.warn('Filing', 'Could not remember the spelling', e);
            return { ok: false as const, error: 'unknown' };
        });
        this.spellingState.set(spelling, done.ok ? 'done' : 'failed');
        if (!this.closed) this.drawSpellings();
    }

    private async clear(file: TFile): Promise<void> {
        const actions = this.plugin.meetingActions;
        if (!actions) return;
        this.lock(true);
        try {
            if (!this.held) { actions.holdReviewed(this.path); this.held = true; }
            const running = actions.clearMeeting(this.path);
            this.clearing = running.then(() => undefined, () => undefined);
            const done = await running;
            this.clearing = null;
            if (!done.ok) { this.lock(false); this.say(formatGuidance(describeError(this.plugin.t, done.error))); return; }
            this.cleared = [...(this.cleared ?? []), ...done.value];
            await this.reread(file);
        } catch (e) {
            logger.error('Filing', 'Could not clear the meeting', e);
            this.lock(false);
            this.say(formatGuidance(describeError(this.plugin.t, 'filing-failed')));
        }
    }

    private async undoClear(file: TFile): Promise<void> {
        const actions = this.plugin.meetingActions;
        if (!actions || !this.cleared) return;
        this.lock(true);
        try {
            const back = await actions.undoDismissed(this.cleared);
            if (!back.ok) { this.lock(false); this.say(formatGuidance(describeError(this.plugin.t, back.error))); return; }
            this.cleared = null;
            await this.reread(file);
        } catch (e) {
            logger.error('Filing', 'Could not undo the clear', e);
            this.lock(false);
            this.say(formatGuidance(describeError(this.plugin.t, 'filing-failed')));
        }
    }

    /** After a clear or its Undo: what is open now, and Trash once nothing waits (the note's own mark follows when the window lets go of it). */
    private async reread(file: TFile): Promise<void> {
        this.standing = await standingFor(this.plugin, file);
        if (this.input) this.plan = planFiling(this.input);
        if (this.plan && this.cleared && this.standing.undecided === 0 && !this.standing.unknown) this.plan = { ...this.plan, trashOffered: true };
        this.busy = false;
        if (!this.closed) this.draw(file);
        refreshProcessViews(this.app);
    }

    /**
     * Lets go of the note's mark: from here a cleared meeting is final. Writing `reviewed` is best effort, as in the review window: a note
     * still marked pending can be moved or set aside, the trash refuses it with guidance, and the next review pass marks it.
     */
    private async settle(): Promise<void> {
        if (this.clearing) await this.clearing;
        if (!this.held) return;
        this.held = false;
        this.cleared = null;
        const r = await this.plugin.meetingActions?.releaseReviewed([this.path]);
        if (r && !r.ok) logger.warn('Filing', 'Could not mark the meeting reviewed (' + r.error + ')');
        refreshProcessViews(this.app);
    }

    /** The plugin's own settings page, where the folders are chosen (never an unrelated page of Obsidian's settings). */
    private openFolderSetup(): void {
        const setting = (this.app as App & { setting?: { open(): void; openTabById(id: string): void } }).setting;
        setting?.open();
        const id = this.plugin.manifest?.id;
        if (id) setting?.openTabById(id);
    }

    private nextIfAny(): (() => void) | undefined {
        const { next, hasNext } = this.opts;
        return next && (hasNext?.() ?? true) ? next : undefined;
    }

    private async run<T>(job: () => Promise<{ ok: true; value: T } | { ok: false; error: string }>, success: (value: T) => void): Promise<void> {
        this.lock(true);
        try {
            const r = await job();
            if (r.ok) { success(r.value); return; }
            this.lock(false);
            this.say(formatGuidance(describeError(this.plugin.t, r.error)));
        } catch (e) {
            logger.error('Filing', 'The filing window failed', e);
            this.lock(false);
            this.say(formatGuidance(describeError(this.plugin.t, 'filing-failed')));
        }
    }

    /** New folders that could not be removed again: named, so the person can delete them. */
    private sayLeft(left: readonly string[]): void {
        if (left.length > 0) new Notice(this.plugin.t.filing.folderLeft.replace('{folder}', () => left.join(', ')), 10000);
    }

    /** A failure goes to the window; a window already closed would show it to nobody, so it comes as a notice instead. */
    private say(text: string): void {
        if (this.closed) new Notice(text, 10000); else this.status?.setText(text);
    }

    private finish(): void {
        refreshProcessViews(this.app);
        this.close();
    }

    /** With `newFolderTyped` the folders are made first (only the missing levels), and an Undo removes the ones made while they are still empty. */
    private async moveTo(file: TFile, folder: string, newFolderTyped?: string): Promise<void> {
        const t = this.plugin.t.filing;
        const req: FileRequest = { path: file.path, to: { type: 'move', folder } };
        let created: CreatedFolder[] = [];
        const file1 = async () => {
            if (newFolderTyped === undefined) return fileNote(this.plugin, req);
            const report = { left: [] as string[] };
            const r = await fileIntoNewFolder(this.plugin, newFolderTyped, file.path, report);
            if (!r.ok) { this.sayLeft(report.left); return r; }
            created = r.value.created;
            return ok(r.value.filed);
        };
        const keeping = this.keepBox?.checked === true;
        const marked = async (): ReturnType<typeof file1> => {
            if (this.keepBox && keeping !== this.keepWas && !(await setKeepRecording(this.plugin, file, keeping))) return err('filing-failed');
            return file1();
        };
        await this.run(() => (this.held ? this.settle().then(marked) : marked()), (filed) => {
            // From here its Undo takes both back
            const { added } = this;
            this.added = null;
            this.finish();
            if (filed.kind !== 'moved') return;
            const receipt: Receipt = filed.receipt;
            let cleaned: CleanedUp | null = null;
            const undo = async (): Promise<void> => {
                const u = await undoMove(this.plugin, receipt);
                // Each step says for itself: a recording that cannot come back does not stop the move from being undone
                const back = await cleaned?.undo?.(receipt.file.path);
                if (back) new Notice(back, 12000);
                // Only the folders this filing made, and only while empty: a folder with anything in it stays.
                if (created.length > 0) this.sayLeft((await removeCreatedFolders(this.plugin, created)).left);
                // A step that can work in a moment (the note is busy, its date could not be written) is offered again; a name that is taken is not.
                if (!u.ok && u.error !== 'filing-undo-unavailable') doneNotice(formatGuidance(describeError(this.plugin.t, u.error)), undo, t.undo, undefined, t.next);
                else if (u.ok && added && !added.had) await takeBack(this.plugin, added, t.undone);
                // The note stays where it is; its link can still go
                else if (!u.ok && added && !added.had) doneNotice(formatGuidance(describeError(this.plugin.t, u.error)), () => takeBack(this.plugin, added, t.addUndone), t.addRemoveLink, undefined, t.next);
                else new Notice(u.ok ? t.undone : formatGuidance(describeError(this.plugin.t, u.error)), 6000);
                refreshProcessViews(this.app);
            };
            const said = added ? t.filedLinked.replace('{folder}', () => folder).replace('{note}', () => added.target.basename) : t.filedIn.replace('{folder}', folder);
            const next = this.nextIfAny();
            const tell = (): void => doneNotice(cleaned ? `${said} ${cleaned.text}` : said, undo, t.undo, next, t.next, 'fileNote');
            // Only a meeting with its recording is looked at (never with the switch off), so every other filing says its notice at once
            if (!this.keepBox || keeping) tell();
            else void cleanAfterFiling(this.plugin, receipt.to).then((c) => { cleaned = c; tell(); });
        });
    }

    private async later(file: TFile, day: string): Promise<void> {
        const t = this.plugin.t.filing;
        await this.run(() => (this.held ? this.settle().then(() => setLaterAndPark(this.plugin, file.path, day)) : setLaterAndPark(this.plugin, file.path, day)), (receipt) => {
            this.finish();
            const undo = async (): Promise<void> => {
                const back = await undoLater(this.plugin, receipt);
                // "Put back." only when a note really changed: zero changed is not an undo.
                const failed = firstFailure(back);
                // A protected or deleted note, or one with a newer date or a taken name, stays that way: no second Undo that can only fail again.
                if (failed !== null && failed !== 'filing-protected' && failed !== 'protected-path' && failed !== 'filing-gone' && failed !== 'filing-undo-newer-date' && failed !== 'filing-undo-unavailable' && failed !== 'later-undo-taken') doneNotice(formatGuidance(describeError(this.plugin.t, failed)), undo, t.undo, undefined, t.next);
                else new Notice(failed === null && changedCount(back) > 0 ? t.undone : formatGuidance(describeError(this.plugin.t, failed ?? 'filing-undo-unavailable')), 6000);
                refreshProcessViews(this.app);
            };
            const date = describeShortDay(day, Date.now());
            doneNotice(receipt.parkRefused ? `${t.filedLaterStayed.replace('{date}', date)} ${describeError(this.plugin.t, receipt.parkRefused).message}` : t.filedLater.replace('{date}', date), undo, t.undo, this.nextIfAny(), t.next, 'fileNote');
        });
    }

    /** Asks first; the hash is taken when the question is shown and rechecked when the person says yes. */
    private async askTrash(file: TFile): Promise<void> {
        const t = this.plugin.t.filing;
        this.lock(true);
        let hash: string;
        try {
            // The note's mark is written before its hash is taken, so the trash does not find it changed.
            await this.settle();
            hash = (await buildSnapshot(file.path, await readLive(this.plugin, file), '')).contentHash;
        } catch {
            this.lock(false);
            this.say(formatGuidance(describeError(this.plugin.t, 'filing-failed')));
            return;
        }
        this.lock(false);
        const el = this.contentEl;
        el.empty();
        this.buttons = [];
        el.createDiv({ text: t.trashAsk, attr: { role: 'alert' } });
        this.status = el.createDiv({ cls: 'setting-item-description', attr: { role: 'status', 'aria-live': 'polite' } });
        const row = el.createDiv({ cls: 'ai-organiser-filing-row' });
        const confirm = this.button(row, t.trashConfirm, () => {
            void this.run(() => fileNote(this.plugin, { path: file.path, to: { type: 'trash', expectedHash: hash } }), () => {
                // A link to a note in the trash leads nowhere
                const { added } = this;
                this.added = null;
                if (added && !added.had) void undoAdd(this.plugin, added).then((r) => { if (!r.ok) new Notice(formatGuidance(describeError(this.plugin.t, r.error)), 12000); });
                this.finish();
                doneNotice(t.trashed, null, '', this.nextIfAny(), t.next, 'fileNote');
            });
        }, 'mod-warning');
        const cancel = this.button(row, t.cancel, () => this.draw(file));
        // Cancel takes the focus: a second Enter must not trash the note.
        void confirm;
        cancel.focus();
    }
}
