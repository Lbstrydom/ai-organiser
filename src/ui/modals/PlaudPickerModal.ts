/**
 * Pick new Plaud recordings. Nothing is written until a button is chosen: Import writes the raw transcript of the ticked rows, Ignore
 * takes one or every ticked row off the list for good and changes nothing in Plaud (Show ignored brings it back), Link to note opens a chooser and then the usual review of the one change to the
 * note. The window holds no sequencing: it asks the service and draws the per-recording outcomes it gets back.
 */
import { describeShortDay } from '../../services/rhythm/bringBackOn';
import { newestFirst, recordingLines } from './plaudRowText';
import { App, ButtonComponent, Modal, Notice, TFile } from 'obsidian';
import { focusFallbackId } from './plaudFocus';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import type { PlaudRuntime } from '../../services/plaudImport/plaudRuntime';
import type { HandledRow, HiddenRow, ImportOutcome, ListResult } from '../../services/plaudImport/plaudService';
import { guessRecordingKind, type ImportKind, type PlaudRecording, type RecordingKind } from '../../services/plaudImport/plaudTypes';
import type { PendingImport, PendingLink } from '../../services/plaudImport/plaudLedger';
import { isUnderWay, isWaitingForNames, type JournalEntry } from '../../services/meetingPipeline/processingJournal';
import { openMeetingNames } from './MeetingNamesModal';
import { plural } from '../../utils/plural';
import { isEmptyInvite, type Invite } from '../../services/meetingPipeline/people/inviteStore';
import { MeetingPresentModal } from './MeetingPresentModal';
import type { Choice } from '../components/PeopleChips';
import { isAudioTarget } from '../../services/plaudImport/plaudBlock';
import { listen } from '../utils/domUtils';
import { openExistingNote } from '../utils/openExistingNote';
import { PlaudLinkChooserModal } from './PlaudLinkChooserModal';
import { PlaudAutoProcessConsentModal } from './PlaudAutoProcessConsentModal';

const PAGE = 100;
/** How often the window asks again while another Plaud operation runs (the check at start, an import from a closed window) */
const BUSY_RETRY_MS = 1000;

type Outcome = { kind: 'imported' | 'linked'; path: string; notice?: string; say?: string } | { kind: 'error'; code: string } | { kind: 'note'; text: string };

interface Row {
    rec: PlaudRecording;
    ticked: boolean;
    busy: 'importing' | 'linking' | null;
    outcome: Outcome | null;
    /** Feedback only (a declined link): it does not make the recording handled */
    note?: string;
    /** Meeting or voice note: guessed from the length until the person changes it (only used while automatic processing is on) */
    kind: ImportKind;
    /** Who was there, as far as the person said so before the import */
    present?: Choice[];
    /** Who is on the invite, as pasted */
    invite?: Invite;
}

type View =
    | { status: 'loading'; waiting?: boolean }
    | { status: 'error'; code: string }
    | { status: 'ready'; list: ListResult };

export class PlaudPickerModal extends Modal {
    private view: View = { status: 'loading' };
    private rows: Row[] = [];
    private showHidden = false;
    private shown = PAGE;
    private busy = false;
    private cleanups: Array<() => void> = [];
    /** Of the recordings under way, which are drawn again at every step */
    private processingCleanups: Array<() => void> = [];
    /** Draws the state of each imported row again, in place, at every step of its processing */
    private rowStates: Array<() => void> = [];
    private live: HTMLElement | null = null;
    private closed = false;
    private statusEl: HTMLElement | null = null;
    private unsubscribe: (() => void) | null = null;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly runtime: PlaudRuntime) {
        super(app);
    }

    onOpen(): void {
        this.contentEl.addClass('ai-organiser-plaud-picker');
        this.setTitle(this.plugin.t.plaudImport.pickerTitle);
        this.render();
        // The sticky status of the last check follows the runtime without redrawing the list.
        this.unsubscribe = this.runtime.subscribe(() => { this.drawStatus(); this.redrawProcessing(); });
        void this.load();
    }

    onClose(): void {
        this.unsubscribe?.();
        this.unsubscribe = null;
        // Work still running is not cancelled (a write that has begun finishes), but nothing is drawn after the window is gone.
        this.closed = true;
        this.dispose();
        this.contentEl.empty();
    }

    private dispose(): void {
        for (const c of [...this.cleanups, ...this.processingCleanups.splice(0)]) c();
        this.cleanups = [];
        this.rowStates = [];
    }

    private async load(): Promise<void> {
        this.view = { status: 'loading' };
        this.render();
        const ready = await this.runtime.prepare();
        if (this.closed) return;
        if (!ready.ok) { this.view = { status: 'error', code: ready.error }; this.render(); return; }
        let listed = await this.runtime.service.listNew();
        // Not an error for the person: the other operation ends by itself, so the window waits for it. Closing the window stops the wait.
        while (!listed.ok && listed.error === 'plaud-busy' && !this.closed) {
            if (this.view.status !== 'loading' || !this.view.waiting) { this.view = { status: 'loading', waiting: true }; this.render(); }
            await new Promise((resolve) => window.setTimeout(resolve, BUSY_RETRY_MS));
            if (!this.closed) listed = await this.runtime.service.listNew();
        }
        if (this.closed) return;
        if (!listed.ok) { this.view = { status: 'error', code: listed.error }; this.render(); return; }
        const kept = new Map(this.rows.filter((r) => r.outcome !== null).map((r) => [r.rec.id, r]));
        // Rows already dealt with in this window keep their result until the window closes; the rest come from the list.
        const previous = new Map(this.rows.map((r) => [r.rec.id, r]));
        this.rows = [...kept.values(), ...newestFirst(listed.value.rows.filter((r) => !kept.has(r.id))).map((rec): Row => ({ rec, ticked: false, busy: null, outcome: null, kind: previous.get(rec.id)?.kind ?? { kind: guessRecordingKind(rec.duration), source: 'guessed' }, present: previous.get(rec.id)?.present, invite: previous.get(rec.id)?.invite }))];
        this.runtime.recordNew(listed.value.rows.length);
        this.view = { status: 'ready', list: listed.value };
        this.render();
    }

    // ---- drawing ---------------------------------------------------------------------------------------------------------------

    private render(): void {
        if (this.closed) return;
        const t = this.plugin.t.plaudImport;
        const focus = this.focusKey();
        this.dispose();
        const el = this.contentEl;
        el.empty();
        this.live = el.createDiv({ cls: 'ai-organiser-plaud-status', attr: { 'aria-live': 'polite', role: 'status' } });

        if (this.view.status === 'loading') {
            el.createEl('p', { text: this.view.waiting ? t.loadingWaits : t.loading });
        } else if (this.view.status === 'error') {
            el.createEl('p', { cls: 'ai-organiser-plaud-error', text: formatGuidance(describeError(this.plugin.t, this.view.code)) });
            const row = el.createDiv({ cls: 'ai-organiser-plaud-actions' });
            this.button(row, t.tryAgain, () => void this.load(), 'again');
        } else {
            this.drawReady(el, this.view.list);
        }
        this.restoreFocus(focus);
    }

    private drawReady(el: HTMLElement, list: ListResult): void {
        const t = this.plugin.t.plaudImport;
        const head = el.createDiv({ cls: 'ai-organiser-plaud-checkbar' });
        this.statusEl = head.createDiv({ cls: 'setting-item-description ai-organiser-plaud-checkstatus' });
        this.drawStatus();
        const mp = this.plugin.t.meetingPipeline;
        const check = this.button(head, this.busy ? mp.checkNowBusy : mp.checkNow, () => void this.load(), 'check-now');
        check.setDisabled(this.busy);
        el.createEl('p', { cls: 'setting-item-description', text: t.windowLine.replace('{date}', describeShortDay(list.since, Date.now())) });
        if (this.plugin.settings.plaudImportAs === 'audio' || this.plugin.settings.plaudImportAs === 'auto') el.createEl('p', { cls: 'setting-item-description', text: this.plugin.settings.plaudAutoProcess ? t.audioModeAutoLine : t.audioModeLine });
        if (list.cut) el.createEl('p', { cls: 'setting-item-description', text: t.windowCut });
        if (list.duplicates.length > 0) el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: t.importedTwice });

        for (const c of list.check) this.drawCheck(el, c.id, c.pending);

        const visible = this.rows.filter((r) => r.outcome !== null || !this.isHidden(r.rec.id, list));
        if (visible.length === 0) el.createEl('p', { text: t.empty.replace('{date}', describeShortDay(list.since, Date.now())) });
        const shownRows = visible.slice(0, this.shown);
        this.drawSelectAll(el, shownRows.filter((r) => this.canTick(r)));
        const listEl = el.createEl('ul', { cls: 'ai-organiser-plaud-list' });
        for (const row of shownRows) this.drawRow(listEl.createEl('li'), row);
        if (visible.length > this.shown) this.button(el, t.showMore, () => { this.shown += PAGE; this.render(); }, 'more');

        // What to do with the ticked recordings sits right under them, not after the sections below
        const ticked = this.rows.filter((r) => this.selectable(r));
        const actions = el.createDiv({ cls: 'ai-organiser-plaud-actions' });
        const importBtn = this.button(actions, t.importN.replace('{count}', String(ticked.length)), () => void this.importTicked(), 'import', true);
        importBtn.setDisabled(this.busy || ticked.length === 0);
        this.button(actions, t.hideN.replace('{count}', String(ticked.length)), () => void this.hideRows(ticked), 'hide-ticked').setDisabled(this.busy || ticked.length === 0);

        if (visible.length > 0) el.createEl('p', { cls: 'setting-item-description', text: t.ignoreLine });
        if (list.hidden.length > 0) {
            const toggle = el.createEl('label', { cls: 'ai-organiser-plaud-toggle' });
            const box = toggle.createEl('input', { type: 'checkbox', attr: { 'data-control': 'show-hidden' } });
            box.checked = this.showHidden;
            toggle.createSpan({ text: ` ${t.showHidden}` });
            this.cleanups.push(listen(box, 'change', () => { this.showHidden = box.checked; this.render(); }));
            if (this.showHidden) {
                el.createEl('h4', { text: t.hiddenHeading.replace('{count}', String(list.hidden.length)) });
                const hiddenEl = el.createEl('ul', { cls: 'ai-organiser-plaud-list' });
                for (const h of list.hidden) this.drawHidden(hiddenEl.createEl('li'), h);
            }
        }

        this.drawProcessing(el);
        this.drawHandled(el, list.handled);

        const footer = el.createDiv({ cls: 'ai-organiser-plaud-actions' });
        this.button(footer, t.close, () => this.close(), 'close');
    }

    /** A row whose checkbox can be changed now: not busy, and untouched or failed before. Exactly the rows an import would accept. */
    private canTick(r: Row): boolean {
        return !this.busy && (r.outcome === null || r.outcome.kind === 'error');
    }

    /** One tri-state checkbox over the rows that can be ticked now; it never touches a row the import would refuse. */
    private drawSelectAll(el: HTMLElement, eligible: Row[]): void {
        if (eligible.length === 0) return;
        const t = this.plugin.t.plaudImport;
        const count = eligible.filter((r) => r.ticked).length;
        const all = count === eligible.length;
        const some = count > 0 && !all;
        const label = el.createEl('label', { cls: 'ai-organiser-plaud-selectall' });
        const box = label.createEl('input', { type: 'checkbox', attr: { 'data-control': 'select-all', 'aria-checked': some ? 'mixed' : String(all) } });
        box.checked = all;
        box.indeterminate = some;
        label.createSpan({ text: t.selectAll });
        this.cleanups.push(listen(box, 'change', () => { for (const r of eligible) r.ticked = !all; this.render(); }));
    }

    /** Ticked, and either untouched or failed before (a failed row can be tried again). */
    private selectable(r: Row): boolean {
        return r.ticked && (r.outcome === null || r.outcome.kind === 'error');
    }

    private isHidden(id: string, list: ListResult): boolean {
        return list.hidden.some((h) => h.id === id);
    }

    private drawRow(li: HTMLElement, row: Row): void {
        const t = this.plugin.t.plaudImport;
        const id = row.rec.id;
        const head = li.createDiv({ cls: 'ai-organiser-plaud-row' });
        const box = head.createEl('input', { type: 'checkbox', attr: { 'data-plaud-id': id, 'data-control': 'select', 'aria-label': t.selectRow.replace('{title}', row.rec.title) } });
        box.checked = row.ticked;
        box.disabled = this.busy || row.outcome !== null && row.outcome.kind !== 'error';
        this.cleanups.push(listen(box, 'change', () => { row.ticked = box.checked; this.render(); }));
        const text = head.createDiv({ cls: 'ai-organiser-plaud-text' });
        const lines = recordingLines(row.rec);
        text.createEl('strong', { text: lines.first });
        text.createDiv({ cls: 'setting-item-description', text: lines.second });
        if (this.runtime.processingOn() && row.outcome === null) this.drawType(head, row);
        if (this.canName(row)) this.drawPresent(head, text, row);
        const o = row.outcome;
        if (row.note && o === null) text.createDiv({ cls: 'setting-item-description', text: row.note });
        if (row.busy) text.createDiv({ cls: 'setting-item-description', text: row.busy === 'importing' ? t.importing : t.linking });
        if (o?.kind === 'error') text.createDiv({ cls: 'ai-organiser-plaud-error', text: formatGuidance(describeError(this.plugin.t, o.code)) });
        if (o?.kind === 'note') text.createDiv({ cls: 'setting-item-description', text: o.text });
        if (o && (o.kind === 'imported' || o.kind === 'linked')) {
            const done = text.createDiv({ cls: 'setting-item-description' });
            const fill = (): void => this.fillRowState(done, id, o.kind === 'linked', o.path);
            this.rowStates.push(fill);
            fill();
            if (o.kind === 'imported' && o.say) text.createDiv({ cls: 'setting-item-description', text: o.say });
            if (o.notice) text.createDiv({ cls: 'ai-organiser-plaud-warning', text: formatGuidance(describeError(this.plugin.t, o.notice)) });
        }
        if (o === null || o.kind === 'error' || o.kind === 'note') {
            const actions = head.createDiv({ cls: 'ai-organiser-plaud-row-actions' });
            this.button(actions, t.linkTo, () => void this.linkRow(row), 'link', false, id, t.linkTo);
            this.button(actions, t.hide, () => void this.hideRows([row]), 'hide', false, id, `${t.hide} ${row.rec.title}`);
        }
    }

    /** The Meeting / Voice note chooser of one row. A choice is final: the plugin never changes a kind the person set. */
    private drawType(head: HTMLElement, row: Row): void {
        const mp = this.plugin.t.meetingPipeline;
        const wrap = head.createDiv({ cls: 'ai-organiser-plaud-type' });
        wrap.createSpan({ cls: 'setting-item-description', text: mp.typeLabel });
        const select = wrap.createEl('select', { attr: { 'data-plaud-id': row.rec.id, 'data-control': 'kind', 'aria-label': mp.typeAria.replace('{title}', row.rec.title) } });
        select.createEl('option', { value: 'meeting', text: mp.typeMeeting });
        select.createEl('option', { value: 'voice', text: mp.typeVoice });
        select.value = row.kind.kind;
        select.disabled = this.busy;
        this.cleanups.push(listen(select, 'change', () => { row.kind = { kind: select.value as RecordingKind, source: 'chosen' }; if (this.runtime.names.on()) this.render(); }));
    }

    /** "Who was there?" is asked only of a ticked meeting that this plugin will transcribe, and only while that setting is on. */
    private canName(row: Row): boolean {
        return row.ticked && row.kind.kind === 'meeting' && this.selectable(row) && this.runtime.processingOn() && this.plugin.settings.plaudImportAs !== 'transcript' && this.runtime.names.on();
    }

    private drawPresent(head: HTMLElement, text: HTMLElement, row: Row): void {
        const t = this.plugin.t.meetingNames;
        const present = row.present ?? [];
        if (present.length > 0) text.createDiv({ cls: 'setting-item-description', text: `${t.whoWasThere} ${present.map((c) => c.name).join(', ')}` });
        const invited = row.invite?.invited.length ?? 0;
        if (invited > 0) text.createDiv({ cls: 'setting-item-description', text: plural(t.inviteCount, invited) });
        const b = this.button(head.createDiv({ cls: 'ai-organiser-plaud-row-actions' }), t.whoWasThere, () => {
            new MeetingPresentModal(this.app, this.plugin, this.runtime.names, row.rec.title, present, (chosen, invite) => {
                row.present = chosen;
                row.invite = isEmptyInvite(invite) ? undefined : invite;
                this.render();
                // The button that had the focus before the small window was drawn again.
                if (!this.closed) this.restoreFocus({ id: row.rec.id, control: 'present', order: this.rowOrder() });
            }, row.invite).open();
        }, 'present', false, row.rec.id, `${t.whoWasThere} ${row.rec.title}`);
        b.setDisabled(this.busy);
    }

    /** Recordings the pipeline owns and has not finished: where each is, what failed, and the two things the person can do about it. */
    private processingEl: HTMLElement | null = null;

    private drawProcessing(el: HTMLElement): void {
        this.processingEl = el.createDiv();
        this.fillProcessing(this.processingEl);
    }

    /** Background stage changes update the processing rows in place, without redrawing the list the person is choosing from. */
    private redrawProcessing(): void {
        if (this.closed || !this.processingEl) return;
        for (const c of this.processingCleanups.splice(0)) c();
        this.processingEl.empty();
        this.fillProcessing(this.processingEl);
        for (const fill of this.rowStates) fill();
    }

    private journalEntry(id: string): JournalEntry | undefined {
        return this.runtime.processing.entries().find((e) => e.plaudId === id);
    }

    /** What an imported recording is doing now. The note is offered only when there is something in it to read. */
    private fillRowState(el: HTMLElement, id: string, linked: boolean, path: string): void {
        const t = this.plugin.t.plaudImport;
        const entry = linked ? undefined : this.journalEntry(id);
        const focused = el.ownerDocument.activeElement !== null && el.contains(el.ownerDocument.activeElement);
        el.empty();
        const finished = !entry || entry.stage === 'written' || entry.stage === 'released';
        if (!finished) { el.setText(this.stageText(entry)); return; }
        el.createSpan({ text: `${linked ? t.rowLinked : entry?.stage === 'written' ? t.rowReady : t.rowImported} · ` });
        const link = el.createEl('a', { text: t.openNote, attr: { href: '#', 'data-plaud-id': id, 'data-control': 'open' } });
        // The element goes with its row, so its listener needs no cleanup of its own.
        link.addEventListener('click', (e) => { e.preventDefault(); this.openNote(id, path); });
        if (focused) link.focus();
        if (entry) el.createSpan({ text: ` · ${this.audioText(entry.audioPath)}` });
    }

    /** Whether the recording itself is in the vault now, so the person can judge whether Plaud still needs to keep it. Looked up, never assumed. */
    private audioText(path: string | undefined): string {
        const t = this.plugin.t.plaudImport;
        if (!path) return t.audioNone;
        const file = this.app.vault.getAbstractFileByPath(path);
        return file instanceof TFile && file.stat.size > 0 ? t.audioSaved : t.audioMissing;
    }

    /** The note's path now: the journal follows the rename that comes with the summary, a path remembered by this window does not. */
    private openNote(id: string, path: string): void {
        void openExistingNote(this.app, this.journalEntry(id)?.notePath ?? path, this.plugin.t.plaudImport.noteMoved);
    }

    private stageText(e: JournalEntry): string {
        const mp = this.plugin.t.meetingPipeline;
        if (isWaitingForNames(e)) return this.plugin.t.meetingNames.states.waiting;
        const stageLabel: Record<string, string> = {
            importing: mp.processingStageImporting, queued: mp.processingStageQueued, transcribing: mp.processingStageTranscribing, transcribed: mp.processingStageTranscribed,
            generating: mp.processingStageGenerating, generated: mp.processingStageGenerated, writing: mp.processingStageWriting, 'kept-out': mp.processingStageKeptOut,
        };
        return e.stage === 'failed' ? mp.processingStageFailed.replace('{stage}', stageLabel[e.failedStage ?? 'queued'] ?? '') : stageLabel[e.stage] ?? e.stage;
    }

    /** Meetings that wait for names, or whose names need a look: above the others, with their own button. */
    private fillNames(el: HTMLElement): void {
        const rows = this.runtime.names.isStarted() ? this.runtime.names.list() : [];
        if (rows.length === 0) return;
        const t = this.plugin.t.meetingNames;
        el.createEl('h4', { text: t.groupHeading.replace('{count}', String(rows.length)) });
        const ul = el.createEl('ul', { cls: 'ai-organiser-plaud-list' });
        for (const r of rows) {
            const li = ul.createEl('li', { cls: 'ai-organiser-plaud-row' });
            const text = li.createDiv({ cls: 'ai-organiser-plaud-text' });
            text.createEl('span', { text: r.title });
            text.createDiv({ cls: 'setting-item-description', text: [r.recorded, t.states[r.state]].filter((x) => x !== '').join(' · ') });
            const actions = li.createDiv({ cls: 'ai-organiser-plaud-row-actions' });
            if (r.state !== 'no-transcript') this.button(actions, t.nameThem, () => { openMeetingNames(this.plugin, r.meetingId); }, 'name', false, r.meetingId, `${t.nameThem}: ${r.title}`);
            const path = r.notePath;
            if (path === null) continue;
            const link = actions.createEl('a', { text: this.plugin.t.meetingPipeline.processingOpenNote, attr: { href: '#' } });
            this.processingCleanups.push(listen(link, 'click', (ev) => { ev.preventDefault(); this.openNote('', path); }));
        }
    }

    private fillProcessing(el: HTMLElement): void {
        this.fillNames(el);
        const proc = this.runtime.processing;
        const working = this.rows.some((r) => r.busy === 'importing') || (proc.enabled() && !proc.pausedCode && proc.entries().some(isUnderWay));
        if (working) el.createEl('p', { cls: 'setting-item-description', text: this.plugin.t.meetingPipeline.processingCanClose });
        const entries = proc.entries().filter((e) => e.stage !== 'written' && e.stage !== 'released' && !isWaitingForNames(e)).sort((a, b) => b.at.localeCompare(a.at));
        if (entries.length === 0) return;
        const mp = this.plugin.t.meetingPipeline;
        el.createEl('h4', { text: mp.processingHeading.replace('{count}', String(entries.length)) });
        if (!proc.enabled()) el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: mp.processingAutoOff });
        if (proc.pausedCode) {
            el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: formatGuidance(describeError(this.plugin.t, proc.pausedCode)) });
            this.button(el, mp.consentStaleConfirm, () => { new PlaudAutoProcessConsentModal(this.app, this.plugin, true, () => this.render()).open(); }, 'confirm-again');
        }
        const ul = el.createEl('ul', { cls: 'ai-organiser-plaud-list' });
        for (const e of entries) {
            const li = ul.createEl('li', { cls: 'ai-organiser-plaud-row' });
            const text = li.createDiv({ cls: 'ai-organiser-plaud-text' });
            text.createEl('span', { text: e.notePath.slice(e.notePath.lastIndexOf('/') + 1).replace(/\.md$/i, '') });
            const line = text.createDiv({ cls: 'setting-item-description' });
            line.setText(this.stageText(e));
            if (e.split) text.createDiv({ cls: 'setting-item-description', text: mp.processingCut.replace('{count}', String(e.split.partCount)) });
            if (e.stage === 'failed' && e.code) text.createDiv({ cls: 'ai-organiser-plaud-error', text: formatGuidance(describeError(this.plugin.t, e.code)) });
            const actions = li.createDiv({ cls: 'ai-organiser-plaud-row-actions' });
            if (e.stage === 'failed' || e.stage === 'kept-out') {
                const retry = this.button(actions, mp.processingRetry, () => { void proc.retry(e.plaudId).then(() => this.render()); }, 'retry', false, e.plaudId);
                if (!proc.enabled()) { retry.setDisabled(true); retry.buttonEl.setAttribute('title', mp.processingRetryNeedsOn); }
            }
            if (e.stage === 'failed' && e.split) {
                const again = this.button(actions, mp.processingRestart, () => { void proc.restartTranscription(e.plaudId).then((r) => { if (!r.ok) new Notice(formatGuidance(describeError(this.plugin.t, r.error)), 8000); this.render(); }); }, 'restart', false, e.plaudId);
                again.buttonEl.setAttribute('title', mp.processingRestartHint);
                if (!proc.enabled()) again.setDisabled(true);
            }
            if (e.stage === 'failed' || e.stage === 'kept-out') {
                this.button(actions, mp.processingHandOff, () => { void proc.handToCaptureInbox(e.plaudId).then((r) => { if (!r.ok) new Notice(formatGuidance(describeError(this.plugin.t, r.error)), 8000); this.render(); }); }, 'hand-off', false, e.plaudId);
            }
            const link = actions.createEl('a', { text: mp.processingOpenNote, attr: { href: '#' } });
            this.processingCleanups.push(listen(link, 'click', (ev) => { ev.preventDefault(); this.openNote(e.plaudId, e.notePath); }));
        }
    }

    /** What already happened to a recording the CLI still lists: shown greyed, with no checkbox, so the list explains itself. */
    private drawHandled(el: HTMLElement, handled: HandledRow[]): void {
        if (handled.length === 0) return;
        const mp = this.plugin.t.meetingPipeline;
        const details = el.createEl('details', { cls: 'ai-organiser-plaud-handled' });
        details.createEl('summary', { text: mp.handledHeading.replace('{count}', String(handled.length)) });
        details.createEl('p', { cls: 'setting-item-description', text: this.plugin.t.plaudImport.audioLine });
        const ul = details.createEl('ul', { cls: 'ai-organiser-plaud-list' });
        for (const h of handled) {
            const li = ul.createEl('li', { cls: 'ai-organiser-plaud-row ai-organiser-plaud-row-handled' });
            const text = li.createDiv({ cls: 'ai-organiser-plaud-text' });
            text.createEl('span', { text: h.entry.title });
            const line = text.createDiv({ cls: 'setting-item-description' });
            line.createSpan({ text: `${h.entry.recorded} · ${h.entry.duration} · ${h.entry.state === 'linked' ? mp.handledLinked : mp.handledImported} · ${this.audioText(h.entry.audio ?? (h.entry.sidecar && isAudioTarget(h.entry.sidecar) ? h.entry.sidecar : undefined))}` });
            const path = h.entry.path;
            if (path) {
                line.createSpan({ text: ' · ' });
                const link = line.createEl('a', { text: this.plugin.t.plaudImport.openNote, attr: { href: '#' } });
                this.cleanups.push(listen(link, 'click', (e) => { e.preventDefault(); this.openNote(h.id, path); }));
            }
        }
    }

    /** The one sticky line about the last check: when, how many, or why it failed. Never a notice. */
    private drawStatus(): void {
        const el = this.statusEl;
        if (!el || this.closed) return;
        const mp = this.plugin.t.meetingPipeline;
        const st = this.runtime.checkStatus();
        const time = st.at === null ? '' : new Date(st.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        if (st.state === 'checking') el.setText(mp.checkChecking);
        else if (st.state === 'offline') el.setText(mp.checkOffline);
        else if (st.code !== null) el.setText(mp.checkFailed.replace('{time}', time).replace('{reason}', formatGuidance(describeError(this.plugin.t, st.code))));
        else if (st.at === null) el.setText(mp.checkNever);
        else el.setText(mp.checkOk.replace('{time}', time).replace('{count}', String(st.newCount ?? 0)));
    }

    private drawHidden(li: HTMLElement, h: HiddenRow): void {
        const t = this.plugin.t.plaudImport;
        const head = li.createDiv({ cls: 'ai-organiser-plaud-row' });
        const text = head.createDiv({ cls: 'ai-organiser-plaud-text' });
        text.createEl('strong', { text: h.entry.title });
        text.createDiv({ cls: 'setting-item-description', text: `${h.entry.recorded} · ${h.entry.duration}` });
        const actions = head.createDiv({ cls: 'ai-organiser-plaud-row-actions' });
        this.button(actions, t.unhide, () => void this.unhide(h.id), 'unhide', false, h.id, `${t.unhide} ${h.entry.title}`);
    }

    private drawCheck(el: HTMLElement, id: string, pending: PendingImport | PendingLink): void {
        const t = this.plugin.t.plaudImport;
        const box = el.createDiv({ cls: 'ai-organiser-plaud-check' });
        box.createEl('strong', { text: `${t.checkThis}: ${pending.title}` });
        box.createDiv({ text: t.checkLine.replace('{path}', pending.kind === 'import' ? pending.path : pending.sidecar) });
        const actions = box.createDiv({ cls: 'ai-organiser-plaud-actions' });
        const settle = (action: 'is-import' | 'forget' | 'keep-file'): void => {
            void this.runtime.service.resolvePending(id, action).then((r) => {
                if (!r.ok) new Notice(formatGuidance(describeError(this.plugin.t, r.error)), 8000);
                return this.load();
            });
        };
        if (pending.kind === 'import') this.button(actions, t.isImport, () => settle('is-import'), 'is-import', false, id);
        else this.button(actions, t.keepFile, () => settle('keep-file'), 'keep-file', false, id);
        this.button(actions, t.forgetIt, () => settle('forget'), 'forget', false, id);
    }

    private button(parent: HTMLElement, label: string, onClick: () => void, control: string, cta = false, id?: string, aria?: string): ButtonComponent {
        const b = new ButtonComponent(parent).setButtonText(label).onClick(onClick);
        if (cta) b.setCta();
        b.buttonEl.dataset.control = control;
        if (id !== undefined) b.buttonEl.dataset.plaudId = id;
        if (aria !== undefined) b.buttonEl.setAttribute('aria-label', aria);
        return b;
    }

    // ---- focus and announcements -----------------------------------------------------------------------------------------------

    private focusKey(): { id: string; control: string; order: string[] } | null {
        const a = this.contentEl.ownerDocument.activeElement;
        if (!(a instanceof HTMLElement) || !this.contentEl.contains(a) || !a.dataset.control) return null;
        return { id: a.dataset.plaudId ?? '', control: a.dataset.control, order: this.rowOrder() };
    }

    /** The ids of the rows with a checkbox, in display order. */
    private rowOrder(): string[] {
        return Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-control="select"]')).map((n) => n.dataset.plaudId ?? '');
    }

    /** The same control if it survived; else the checkbox of the next row (or the previous one), else the primary button. */
    private restoreFocus(key: { id: string; control: string; order: string[] } | null): void {
        if (!key) return;
        const all = Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-control]'));
        const same = all.find((n) => (n.dataset.plaudId ?? '') === key.id && n.dataset.control === key.control);
        const nextId = same ? null : focusFallbackId(key.order, this.rowOrder(), key.id);
        const nextRow = nextId === null ? undefined : all.find((n) => n.dataset.control === 'select' && (n.dataset.plaudId ?? '') === nextId);
        const fallback = nextRow ?? all.find((n) => n.dataset.control === 'import') ?? all.find((n) => n.dataset.control === 'select') ?? all[0];
        (same ?? fallback)?.focus();
    }

    private announce(text: string): void {
        this.live?.setText(text);
    }

    // ---- actions ---------------------------------------------------------------------------------------------------------------

    private setBusy(value: boolean): void {
        this.busy = value;
        this.render();
    }

    private async importTicked(): Promise<void> {
        const t = this.plugin.t.plaudImport;
        const todo = this.rows.filter((r) => this.selectable(r));
        if (this.busy || todo.length === 0) return;
        for (const r of todo) { r.busy = 'importing'; r.outcome = null; r.note = undefined; }
        this.setBusy(true);
        const kinds = this.runtime.processingOn() ? Object.fromEntries(todo.map((r) => [r.rec.id, r.kind])) : undefined;
        const present = todo.filter((r) => r.kind.kind === 'meeting' && this.runtime.names.on()).flatMap((r) => (r.present && r.present.length > 0 ? [[r.rec.id, r.present.map((c) => c.ref)] as const] : []));
        const invites = todo.filter((r) => r.kind.kind === 'meeting' && this.runtime.names.on()).flatMap((r) => (r.invite ? [[r.rec.id, r.invite] as const] : []));
        const res = await this.runtime.service.importMany(todo.map((r) => r.rec), kinds ? { kinds, ...(present.length > 0 ? { present: Object.fromEntries(present) } : {}), ...(invites.length > 0 ? { invites: Object.fromEntries(invites) } : {}) } : {});
        for (const r of todo) r.busy = null;
        if (!res.ok) {
            this.setBusy(false);
            new Notice(formatGuidance(describeError(this.plugin.t, res.error)), 8000);
            return;
        }
        const byId = new Map<string, ImportOutcome>(res.value.items.map((i) => [i.id, i]));
        let done = 0;
        for (const r of todo) {
            const o = byId.get(r.rec.id);
            if (!o) continue;
            if (o.status === 'imported' && o.path) { r.outcome = { kind: 'imported', path: o.path, ...(o.notice ? { notice: o.notice } : {}), ...(o.presentUnused ? { say: this.plugin.t.meetingNames.presentUnused } : {}) }; r.ticked = false; done++; }
            else if (o.status === 'already-handled') { r.outcome = { kind: 'note', text: t.rowImported }; r.ticked = false; }
            else if (o.status === 'failed') r.outcome = { kind: 'error', code: o.code ?? 'plaud-import-failed' };
            else r.outcome = { kind: 'note', text: o.code ? formatGuidance(describeError(this.plugin.t, o.code)) : t.notAttempted };
            if (r.outcome.kind === 'note' && o.status === 'not-attempted') { r.outcome = { kind: 'error', code: o.code ?? 'plaud-cancelled' }; }
        }
        this.busy = false;
        this.runtime.recordNew(this.rows.filter((r) => r.outcome === null || r.outcome.kind === 'error').length);
        this.render();
        // A failure says what to do next where the person is looking, not only in a row that may be scrolled out of view.
        const failed = todo.map((r) => r.outcome).find((o): o is { kind: 'error'; code: string } => o?.kind === 'error');
        const failureText = failed ? formatGuidance(describeError(this.plugin.t, failed.code)) : '';
        this.announce(done === 0 && failureText ? failureText : t.announceDone.replace('{done}', String(done)).replace('{total}', String(todo.length)));
        if (done > 0) new Notice(t.noticeImported.replace('{count}', String(done)), 6000);
        else if (failureText) new Notice(failureText, 8000);
    }

    private async hideRows(rows: readonly Row[]): Promise<void> {
        if (this.busy || rows.length === 0) return;
        // Nothing else can start on these rows while the record is written.
        this.setBusy(true);
        const res = await this.runtime.service.declineMany(rows.map((r) => r.rec));
        this.setBusy(false);
        if (!res.ok) { new Notice(formatGuidance(describeError(this.plugin.t, res.error)), 8000); return; }
        this.rows = this.rows.filter((r) => !rows.includes(r));
        await this.load();
    }

    private async unhide(id: string): Promise<void> {
        const res = await this.runtime.service.restore(id);
        if (!res.ok) { new Notice(formatGuidance(describeError(this.plugin.t, res.error)), 8000); return; }
        await this.load();
    }

    private linkRow(row: Row): Promise<void> {
        if (this.busy) return Promise.resolve();
        return new Promise((resolve) => {
            new PlaudLinkChooserModal(this.app, this.plugin, row.rec, async (path) => {
                const t = this.plugin.t.plaudImport;
                row.busy = 'linking';
                this.setBusy(true);
                const res = await this.runtime.service.linkOne(row.rec, path);
                row.busy = null;
                if (res.ok) {
                    row.outcome = { kind: 'linked', path: res.value.path, ...(res.value.notice ? { notice: res.value.notice } : {}) };
                    row.ticked = false;
                    new Notice(t.noticeLinked.replace('{name}', path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '')), 6000);
                } else if (res.error === 'rejected') row.note = t.declined;
                else row.outcome = { kind: 'error', code: res.error };
                this.busy = false;
                this.render();
                resolve();
            }).open();
        });
    }
}
