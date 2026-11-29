/**
 * Review one capture. Separate consequences, each its own control:
 *   1. Add suggestions - one labelled section and two properties in the original (nothing else).
 *   2. Create note     - a NEW note in a folder you pick, with a link back.
 *   3. Run sweep       - the existing inbox sweep, with its own confirmation and review.
 *   4. Inbox           - move the originals to the archive (offered with Create note, ticked), or mark them processed.
 * Machine text (a transcript or text read from an image) must be accepted before 2 and 3 are offered:
 * recognition errors are seen first. A note with no audio and no image has nothing to check: Create note is
 * offered at once and writes nothing into it. There is no task extraction here; the sweep owns tasks.
 */
import { App, ButtonComponent, Modal, Notice } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { CaptureController } from '../../services/captureInbox/captureController';
import { getEntry, hasSpokenText, isPlainCapture, suggestionOf } from '../../services/captureInbox/captureJournal';
import { spokenTasks } from '../../services/captureInbox/spokenTasks';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { listen } from '../utils/domUtils';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import { endSentence } from '../../services/captureInbox/providerErrorText';
import { CAPTURE_TAGGING_FAILED, type CaptureEntry, type CaptureProposal } from '../../services/captureInbox/captureTypes';

const parseTags = (text: string): string[] => text.split(/[,\n]+/).map((t) => t.trim().replace(/^#/, '')).filter(Boolean);

export class CaptureReviewModal extends Modal {
    private cleanups: (() => void)[] = [];
    private edits: { text: string | null; tasks: string | null; title: string | null; tags: string | null; folder: string | null | undefined } = { text: null, tasks: null, title: null, tags: null, folder: undefined };
    private unsubscribe: (() => void) | null = null;
    private busy = false;
    /** "Move originals to the archive", offered with Create note. null = untouched: ticked, unless the sweep still has tasks to read */
    private archiveChoice: boolean | null = null;
    /** Open tasks the sweep has not processed, as last counted; null = the note could not be checked */
    private pending: number | null = 0;
    /** The capture's own id: the journal id is a path, which moving to the archive changes */
    private uid: string | null = null;
    private id: string;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly ctl: CaptureController, id: string) {
        super(app);
        this.id = id;
    }

    onOpen(): void {
        this.containerEl.addClass('ai-organiser-modal-container');
        this.contentEl.addClass('ai-organiser-capture-review');
        this.unsubscribe = this.ctl.store.subscribe(() => { if (!this.busy) this.draw(); });
        this.draw();
    }

    private entry(): CaptureEntry | undefined {
        const journal = this.ctl.store.get();
        const found = getEntry(journal, this.id) ?? (this.uid ? Object.values(journal.entries).find((e) => e.uid === this.uid) : undefined);
        if (found) {
            this.id = found.id;
            this.uid = found.uid ?? null;
        }
        return found;
    }

    private async moveOriginals(): Promise<void> {
        const moved = await this.ctl.archive(this.id);
        if (moved) this.id = moved;
    }

    private run(work: () => Promise<unknown>): void {
        if (this.busy) return;
        this.busy = true;
        void work().finally(() => { this.busy = false; this.draw(); });
    }

    private draw(): void {
        for (const cleanup of this.cleanups) cleanup();
        this.cleanups = [];
        const { contentEl } = this;
        contentEl.empty();
        const t = this.plugin.t.captureInbox;
        const entry = this.entry();
        if (!entry) { this.close(); return; }

        contentEl.createEl('h2', { text: `${t.reviewTitle}: ${entry.companionPath ?? entry.id}`.slice(0, 120) });
        const source = entry.source ? t.sourceLabels[entry.source] : '';
        if (source) contentEl.createEl('p', { text: t.reviewSource.replace('{source}', source), cls: 'ai-organiser-capture-source' });

        const message = contentEl.createDiv({ cls: 'ai-organiser-capture-message', attr: { role: 'status' } });
        if (entry.state === 'failed') {
            const detail = [entry.errorText ? endSentence(entry.errorText) : '', entry.attempts > 0 ? plural('{attempts} attempt[s] made.', entry.attempts, 'attempts') : ''].filter(Boolean).join(' ');
            message.setText(t.failedLine.replace('{stage}', entry.failedStage ?? '').replace('{detail}', detail).trim());
            if (entry.failedStage) contentEl.createEl('p', { text: t.failedHelp[entry.failedStage] });
            this.button(contentEl, t.rowRetry, () => this.run(() => this.ctl.retry(this.id)));
            this.footer(contentEl);
            return;
        }
        if (entry.state === 'waiting_for_stable' && entry.needsConfirm) {
            contentEl.createEl('p', { text: t.changedBanner, cls: 'ai-organiser-capture-warning' });
            this.button(contentEl, t.processAgain, () => this.run(() => this.ctl.processAgain(this.id)));
            this.footer(contentEl);
            return;
        }
        if (entry.state !== 'awaiting_review' && entry.state !== 'accepted' && entry.state !== 'organised') {
            message.setText(t.stateLabels[entry.state].replace('{stage}', entry.failedStage ?? ''));
            this.footer(contentEl);
            return;
        }

        const accepted = entry.state === 'accepted' || entry.state === 'organised';
        const hasMachineText = !!entry.text && entry.text.trim() !== '';
        // Nothing was read for the user to check: Create note needs no Accept.
        const plain = entry.state === 'awaiting_review' && isPlainCapture(entry);

        // 1. Text
        contentEl.createEl('h3', { text: t.reviewHeadingText });
        if (entry.noteText) {
            contentEl.createEl('label', { text: t.noteTextLabel, attr: { for: 'ai-organiser-capture-note' } });
            const note = contentEl.createEl('textarea', { cls: 'ai-organiser-capture-text', attr: { id: 'ai-organiser-capture-note', readonly: 'true', rows: '4' } });
            note.value = entry.noteText;
        }
        let machine: HTMLTextAreaElement | null = null;
        if (hasMachineText) {
            contentEl.createEl('label', { text: t.machineTextLabel, attr: { for: 'ai-organiser-capture-machine' } });
            machine = contentEl.createEl('textarea', { cls: 'ai-organiser-capture-text', attr: { id: 'ai-organiser-capture-machine', rows: '8' } });
            machine.value = this.edits.text ?? entry.text ?? '';
            if (accepted) machine.setAttribute('readonly', 'true');
            else this.cleanups.push(listen(machine, 'input', () => {
                this.edits.text = machine?.value ?? null;
                // The task list follows the transcript until the list itself is edited.
                if (taskArea && this.edits.tasks === null) taskArea.value = spokenTasks(machine?.value ?? '').join('\n');
            }));
        }
        let taskArea: HTMLTextAreaElement | null = null;
        if (hasSpokenText(entry) && (!accepted || entry.tasks !== undefined)) {
            contentEl.createEl('label', { text: t.tasksLabel, attr: { for: 'ai-organiser-capture-tasks' } });
            taskArea = contentEl.createEl('textarea', { cls: 'ai-organiser-capture-text', attr: { id: 'ai-organiser-capture-tasks', rows: '3' } });
            taskArea.value = accepted ? (entry.tasks ?? []).join('\n') : this.edits.tasks ?? spokenTasks(this.edits.text ?? entry.text ?? '').join('\n');
            if (accepted) taskArea.readOnly = true;
            else this.cleanups.push(listen(taskArea, 'input', () => { this.edits.tasks = taskArea?.value ?? null; }));
            contentEl.createDiv({ cls: 'ai-organiser-capture-reason', text: t.tasksExplain });
        }
        const audioCount = (entry.attachments ?? []).filter((a) => a.kind === 'audio').length;
        if (entry.source === 'note-text' && audioCount > 0 && !accepted) {
            contentEl.createEl('p', { text: t.audioNotTranscribed });
            this.button(contentEl, t.transcribeAnyway, () => this.run(() => this.ctl.transcribeAnyway(this.id)));
        }
        // A note created without Accept has nothing left to add: the button is gone, not greyed.
        if (!entry.unwritten) {
            const acceptRow = contentEl.createDiv({ cls: 'ai-organiser-capture-actions' });
            const acceptBtn = this.button(acceptRow, t.acceptText, () => this.run(async () => {
                const tasks = taskArea ? taskArea.value.split('\n').filter((l) => l.trim() !== '') : undefined;
                const ok = await this.ctl.accept(this.id, { machineText: this.edits.text ?? undefined, proposal: this.proposal(entry), tasks });
                if (ok) new Notice(t.acceptedNotice, 4000);
            }), !plain);
            if (accepted) acceptBtn.setDisabled(true);
            contentEl.createDiv({ cls: 'ai-organiser-capture-reason', text: plain ? t.acceptOptionalExplain : t.acceptExplain });
        }

        // 2. Organise
        // Later consequences wait for Accept when there is machine text to check: nothing is written to your note as a side effect of another button.
        const needsAccept = !accepted && !plain;
        contentEl.createEl('h3', { text: t.reviewHeadingOrganise });
        // A failed tagging step is said plainly, with what to do, and nothing is presented as its proposal: the fields
        // are for the person to fill in, or Retry asks again.
        const taggingFailed = !!entry.taggingFailed && !accepted;
        const suggestion = suggestionOf(entry);
        if (taggingFailed) {
            contentEl.createEl('p', { text: guidanceMessage(this.plugin, CAPTURE_TAGGING_FAILED), cls: 'ai-organiser-capture-warning', attr: { role: 'alert' } });
            const retry = this.button(contentEl, t.retrySuggestions, () => this.run(async () => {
                retry.setDisabled(true);
                retry.setButtonText(t.retryingSuggestions);
                await this.ctl.retrySuggestions(this.id);
            }));
        }
        this.field(contentEl, t.titleLabel, 'ai-organiser-capture-title', this.edits.title ?? suggestion?.title ?? '', (v) => { this.edits.title = v; });
        this.field(contentEl, t.tagsLabel, 'ai-organiser-capture-tags', this.edits.tags ?? (suggestion?.tags ?? []).join(', '), (v) => { this.edits.tags = v; });
        const folders = this.ctl.folderOptions();
        const offered = new Set(folders);
        // A folder that is no longer offered (kept out or protected since) counts as no folder: the select shows none, and so does the button.
        const folderNow = (): string | null => {
            const chosen = this.edits.folder !== undefined ? this.edits.folder : suggestion?.folder ?? null;
            return chosen !== null && offered.has(chosen) ? chosen : null;
        };
        const currentFolder = folderNow();
        contentEl.createEl('label', { text: t.folderLabel, attr: { for: 'ai-organiser-capture-folder' } });
        const select = contentEl.createEl('select', { attr: { id: 'ai-organiser-capture-folder' } });
        select.createEl('option', { text: taggingFailed ? t.noFolderChosen : t.noFolder, attr: { value: '' } });
        // Only folders that are allowed NOW are offered (a stored proposal that has since been kept out is dropped).
        for (const folder of new Set(folders)) {
            const option = select.createEl('option', { text: folder, attr: { value: folder } });
            if (folder === currentFolder) option.selected = true;
        }
        this.cleanups.push(listen(select, 'change', () => { this.edits.folder = select.value === '' ? null : select.value; }));
        const createBtn = this.button(contentEl, t.createNote.replace('{folder}', currentFolder ?? '…'), () => this.run(async () => {
            const path = await this.ctl.organise(this.id, { title: this.edits.title ?? undefined, tags: this.edits.tags === null ? undefined : parseTags(this.edits.tags), folder: folderNow() });
            if (!path) return;
            new Notice(t.organisedNotice.replace('{path}', path), 5000);
            // Untouched, the box means "yes" only while no task would be taken from the sweep: counted again here, so a quick click is safe.
            if (this.archiveChoice ?? ((await this.ctl.pendingTasks(this.id)) === 0)) await this.moveOriginals();
        }), plain);
        contentEl.createDiv({ cls: 'ai-organiser-capture-reason', text: t.createExplain });
        const archiveExplain = t.archiveExplain.replace('{folder}', this.ctl.archiveFolder());
        if (entry.state !== 'organised') {
            const row = contentEl.createEl('label', { cls: 'ai-organiser-capture-checkrow', attr: { for: 'ai-organiser-capture-archive' } });
            const box = row.createEl('input', { type: 'checkbox', attr: { id: 'ai-organiser-capture-archive' } });
            box.checked = this.archiveChoice ?? this.pending === 0;
            row.createSpan({ text: t.archiveToggle });
            this.cleanups.push(listen(box, 'change', () => { this.archiveChoice = box.checked; }));
            contentEl.createDiv({ cls: 'ai-organiser-capture-reason', text: archiveExplain });
            this.warnPendingTasks(contentEl, t.archiveTasksWarning, () => { box.checked = this.archiveChoice ?? this.pending === 0; });
        }
        const noFolderNote = contentEl.createDiv({ cls: 'ai-organiser-capture-reason', text: t.noFolderToCreate });
        // Nothing can be created without a folder: say so instead of failing after the click.
        const syncCreate = (): void => {
            const folder = folderNow();
            const blocked = needsAccept || entry.state === 'organised' || !folder;
            createBtn.setDisabled(blocked);
            createBtn.setButtonText(t.createNote.replace('{folder}', folder ?? '…'));
            noFolderNote.toggle(!needsAccept && entry.state !== 'organised' && !folder);
        };
        syncCreate();
        this.cleanups.push(listen(select, 'change', syncCreate));
        if (needsAccept) contentEl.createDiv({ cls: 'ai-organiser-capture-reason', text: t.needsAcceptFirst });
        const createdPath = entry.organise?.createdPath;
        if (entry.state === 'organised' && createdPath) {
            contentEl.createDiv({ cls: 'ai-organiser-capture-reason', text: t.createdLine.replace('{path}', createdPath) });
            this.button(contentEl, t.openNewNote, () => this.ctl.openNote(createdPath));
        }

        // 3. Tasks (the existing inbox sweep)
        contentEl.createEl('h3', { text: t.reviewHeadingTasks });
        contentEl.createEl('p', { text: t.sweepExplain });
        if (!this.ctl.sweepAvailable()) {
            const on = this.ctl.sweepFeatureOn();
            contentEl.createEl('p', { text: on ? t.sweepNotSetUp : t.sweepOff, cls: 'ai-organiser-capture-reason' });
            if (on) this.button(contentEl, t.sweepSetupButton, () => { this.close(); this.ctl.openSweepSetup(); });
        } else {
            const sweepCap = Math.max(this.plugin.settings.sweepMaxChars, 20_000);
            if (`${entry.noteText ?? ''}${entry.text ?? ''}`.length > sweepCap) contentEl.createEl('p', { text: t.sweepLongWarning, cls: 'ai-organiser-capture-warning' });
            const sweepBtn = this.button(contentEl, t.runSweep, () => { this.close(); void this.ctl.runSweep(); });
            // A capture is held out of the sweep until it is accepted, organised or skipped.
            if (!accepted) {
                sweepBtn.setDisabled(true);
                contentEl.createDiv({ cls: 'ai-organiser-capture-reason', text: plain ? t.sweepHeldPlain : t.needsAcceptFirst });
            }
        }

        // 4. Inbox: nothing is deleted. After Create note the originals may move to the archive; before that, or instead,
        // the user may mark the capture processed (previewed, undoable). A note nothing was written to only leaves the queue.
        if (accepted) {
            contentEl.createEl('h3', { text: t.reviewHeadingInbox });
            if (entry.archivedAt !== undefined) {
                contentEl.createEl('p', { text: t.archivedLine });
            } else {
                if (entry.state === 'organised') {
                    contentEl.createEl('p', { text: archiveExplain });
                    this.warnPendingTasks(contentEl, t.archiveTasksWarningNow);
                    this.button(contentEl, t.archiveNow, () => this.run(() => this.moveOriginals()));
                }
                const unwritten = !!entry.unwritten;
                if (entry.processedAt !== undefined) {
                    contentEl.createEl('p', { text: unwritten ? t.dequeuedLine : t.processedLine });
                    this.button(contentEl, unwritten ? t.dequeueUndo : t.undoProcessed, () => this.run(async () => {
                        if ((await this.ctl.unmarkProcessed(this.id)) && !unwritten) new Notice(t.unmarkedNotice, 4000);
                    }));
                } else {
                    contentEl.createEl('p', { text: unwritten ? t.dequeueExplain : t.inboxExplain });
                    this.button(contentEl, unwritten ? t.dequeue : t.markProcessed, () => this.run(async () => {
                        if (await this.ctl.markProcessed(this.id)) new Notice(unwritten ? t.dequeuedNotice : t.markedProcessedNotice, 4000);
                    }));
                }
            }
        }

        this.footer(contentEl, !accepted);
    }

    /** A plain warning, filled in once the note has been read, when archiving would take open tasks out of the sweep. */
    private warnPendingTasks(parent: HTMLElement, text: string, onCount?: () => void): void {
        const warning = parent.createDiv({ cls: 'ai-organiser-capture-warning', attr: { role: 'status' } });
        const show = (): void => {
            const n = this.pending;
            warning.setText(n === null ? this.plugin.t.captureInbox.archiveTasksUnknown : n > 0 ? plural(text, n, 'count') : '');
            onCount?.();
        };
        show();
        // A count that fails is unknown, never "none".
        void this.ctl.pendingTasks(this.id)
            .catch((e: unknown) => { logger.warn('CaptureInbox', 'Could not count open tasks', e); return null; })
            .then((n) => { this.pending = n; show(); });
    }

    private proposal(entry: CaptureEntry): CaptureProposal {
        const suggestion = suggestionOf(entry);
        return {
            title: this.edits.title ?? suggestion?.title ?? '',
            tags: this.edits.tags === null ? suggestion?.tags ?? [] : parseTags(this.edits.tags),
            folder: this.edits.folder !== undefined ? this.edits.folder : suggestion?.folder ?? null,
        };
    }

    private field(parent: HTMLElement, label: string, id: string, value: string, onChange: (v: string) => void): HTMLInputElement {
        parent.createEl('label', { text: label, attr: { for: id } });
        const input = parent.createEl('input', { type: 'text', attr: { id } });
        input.value = value;
        this.cleanups.push(listen(input, 'input', () => onChange(input.value)));
        return input;
    }

    private button(parent: HTMLElement, text: string, onClick: () => void, cta = false): ButtonComponent {
        const btn = new ButtonComponent(parent).setButtonText(text).onClick(onClick);
        if (cta) btn.setCta();
        return btn;
    }

    private footer(parent: HTMLElement, showSkip = true): void {
        const t = this.plugin.t.captureInbox;
        const row = parent.createDiv('ai-organiser-modal-buttons');
        if (showSkip) this.button(row, t.skip, () => this.run(async () => { await this.ctl.skip(this.id); new Notice(t.skippedNotice, 3000); this.close(); }));
        this.button(row, t.close, () => this.close());
    }

    onClose(): void {
        this.unsubscribe?.();
        this.unsubscribe = null;
        for (const cleanup of this.cleanups) cleanup();
        this.cleanups = [];
        this.contentEl.empty();
    }
}

/** Show a friendly message for a guidance code. */
export function guidanceMessage(plugin: AIOrganiserPlugin, code: string): string {
    return formatGuidance(describeError(plugin.t, code));
}
