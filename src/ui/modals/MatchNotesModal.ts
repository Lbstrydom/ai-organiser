/**
 * The notes of a day and the meetings they were made in, on one list: the clear pairs are filled in, the others are asked about, and one
 * button adds them all. Each note says what became of it and can be taken back. Nothing is sent from here: what comes next (the speakers'
 * names, the summary) has its own window and its own press.
 */
import { Modal, TFile, type App } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import type { Joined } from '../../services/meetingPipeline/join/joinNote';
import { noteJoiner } from '../../services/meetingPipeline/join/joinPorts';
import { readDay, type DayMeeting, type DayNote, type MatchDay } from '../../services/meetingPipeline/join/matchNotes';
import { answerForMeeting } from '../../services/meetingPipeline/join/placeholderAnswer';
import { updateWaits } from '../../services/meetingPipeline/join/pendingUpdate';
import { titleWithoutDay } from '../../utils/dateInTitle';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import { isoDay, pad2 } from '../../utils/smallHelpers';
import { joinedSays, noteSays, undoneSays } from '../components/joinWords';
import { listen } from '../utils/domUtils';
import { openMeetingDocuments } from './MeetingDocumentsModal';
import { openMeetingNames } from './MeetingNamesModal';

const LATER = '';
const NOT_A_MEETING = '-';
/** States of a meeting in which its speakers are still to be named before the summary. */
const UNNAMED: readonly string[] = ['waiting', 'two-answers', 'answer-missing'];

interface Row {
    note: DayNote;
    /** A meeting's id, "not for a meeting" or "decide later" */
    choice: string;
    said?: string;
    joined?: Joined;
    released?: true;
}

export class MatchNotesModal extends Modal {
    private cleanups: Array<() => void> = [];
    private day: MatchDay | null = null;
    private rows: Row[] = [];
    /** The joins of this window in order: only the last one of a meeting can be taken back */
    private order: Row[] = [];
    /** What the meetings notes were added to wait for */
    private next = new Map<string, 'names' | 'update' | 'summary'>();
    private busy = false;
    private failed = false;
    private closed = false;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin) { super(app); }

    private get t(): AIOrganiserPlugin['t']['matchNotes'] { return this.plugin.t.matchNotes; }

    onOpen(): void {
        this.modalEl.addClass('ai-organiser-match-notes');
        this.setTitle(this.t.title);
        this.render();
        void this.load();
    }

    onClose(): void {
        this.closed = true;
        this.release();
        this.contentEl.empty();
        this.plugin.waitingStore?.request({ immediate: true });
    }

    private release(): void { for (const c of this.cleanups.splice(0)) c(); }
    private say(code: string): string { return formatGuidance(describeError(this.plugin.t, code)); }

    private async load(): Promise<void> {
        try {
            const day = await readDay(this.plugin);
            this.day = day;
            this.rows = day.notes.map((note) => ({ note, choice: note.sure && note.meetingId !== null ? note.meetingId : LATER }));
        } catch (e) {
            logger.warn('MeetingPipeline', 'The notes and meetings of the day could not be read', e);
            this.failed = true;
        }
        this.render();
    }

    private meeting(id: string): DayMeeting | undefined { return this.day?.meetings.find((m) => m.meetingId === id); }

    private nameOf(m: DayMeeting): string {
        const at = m.start === null ? '' : `${pad2(new Date(m.start).getHours())}:${pad2(new Date(m.start).getMinutes())}`;
        return [m.day === isoDay(new Date()) ? '' : m.day, at, titleWithoutDay(m.title, m.day)].filter(Boolean).join(' ');
    }

    private render(): void {
        if (this.closed) return;
        const active = this.contentEl.ownerDocument.activeElement as HTMLElement | null;
        const held = active && this.contentEl.contains(active) ? active.dataset.ctl : undefined;
        const place = this.contentEl.scrollTop;
        this.release();
        const el = this.contentEl;
        el.empty();
        const t = this.t;
        if (!this.day) { el.createEl('p', { text: this.failed ? t.notRead : t.looking, attr: { role: 'status' } }); return; }
        if (this.rows.length === 0) el.createEl('p', { text: t.none });
        // A row stays in the part it began in, so nothing moves away under the person's hand
        this.part(el, t.clear, this.rows.filter((r) => r.note.sure));
        this.part(el, t.check, this.rows.filter((r) => !r.note.sure));
        if (this.day.without.length > 0) el.createEl('p', { cls: 'setting-item-description', text: t.without.replace('{meetings}', () => this.day!.without.map((m) => this.nameOf(m)).join(', ')) });
        this.foot(el);
        this.contentEl.scrollTop = place;
        if (held !== undefined) this.contentEl.querySelector<HTMLElement>(`[data-ctl="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    }

    private part(el: HTMLElement, heading: string, rows: readonly Row[]): void {
        if (rows.length === 0) return;
        el.createEl('h4', { text: heading });
        for (const r of rows) this.row(el.createDiv({ cls: 'ai-organiser-match-row' }), r);
    }

    private hint(n: DayNote): string {
        if (n.sure) return '';
        const m = n.meetingId === null ? undefined : this.meeting(n.meetingId);
        return n.twoCalls ? this.t.twoCalls : m ? this.t.perhaps.replace('{meeting}', () => this.nameOf(m)) : '';
    }

    private row(el: HTMLElement, r: Row): void {
        const t = this.t;
        const what = el.createDiv({ cls: 'ai-organiser-match-note' });
        const open = what.createEl('button', { text: r.note.title, cls: 'ai-organiser-match-open', attr: { type: 'button', 'aria-label': t.openNote.replace('{title}', () => r.note.title), 'data-ctl': `open-${r.note.path}` } });
        open.disabled = r.joined?.trashed === true;
        this.cleanups.push(listen(open, 'click', () => { void this.app.workspace.openLinkText(r.note.path, '', 'tab'); }));
        what.createDiv({ cls: 'setting-item-description', text: [noteSays(this.plugin.t, r.note), r.joined || r.released ? '' : this.hint(r.note)].filter(Boolean).join('. ') });
        if (!r.joined && !r.released) this.choice(el, r);
        if (r.said !== undefined) el.createDiv({ cls: 'ai-organiser-match-said', text: r.said, attr: { role: 'status' } });
        if (r.joined && this.order.filter((o) => o.joined?.meeting.meetingId === r.joined?.meeting.meetingId).pop() === r) {
            this.button(el, this.plugin.t.meetingJoin.undo, `undo-${r.note.path}`, () => { void this.undo(r); });
        }
    }

    private choice(el: HTMLElement, r: Row): void {
        const t = this.t;
        const select = el.createEl('select', { cls: 'dropdown', attr: { 'aria-label': t.belongsTo.replace('{title}', () => r.note.title), 'data-ctl': `choice-${r.note.path}` } });
        const add = (value: string, text: string): void => { select.createEl('option', { value, text }); };
        const meetings = this.day?.meetings ?? [];
        add(LATER, t.later);
        for (const m of [...meetings.filter((x) => x.meetingId === r.note.meetingId), ...meetings.filter((x) => x.meetingId !== r.note.meetingId)]) add(m.meetingId, this.nameOf(m));
        add(NOT_A_MEETING, t.notForMeeting);
        select.value = r.choice;
        select.disabled = this.busy;
        this.cleanups.push(listen(select, 'change', () => { r.choice = select.value; r.said = undefined; this.render(); }));
    }

    private button(el: HTMLElement, text: string, ctl: string, run: () => void, primary = false): HTMLButtonElement {
        const b = el.createEl('button', { text, cls: primary ? 'mod-cta' : '', attr: { type: 'button', 'data-ctl': ctl } });
        b.disabled = this.busy;
        this.cleanups.push(listen(b, 'click', run));
        return b;
    }

    private foot(el: HTMLElement): void {
        const t = this.t;
        const open = this.rows.filter((r) => !r.joined && !r.released && r.choice !== LATER);
        const joins = open.filter((r) => r.choice !== NOT_A_MEETING).length;
        if (joins > 0) el.createEl('p', { cls: 'setting-item-description', text: t.whatHappens });
        const foot = el.createDiv({ cls: 'ai-organiser-meeting-docs-buttons' });
        if (this.busy) foot.createSpan({ text: t.adding, attr: { role: 'status' } });
        else if (open.length > 0) this.button(foot, joins > 0 ? plural(t.add, joins) : t.save, 'add', () => { void this.run(open); }, true);
        this.nextSteps(foot, open.length === 0);
        this.button(foot, t.close, 'close', () => this.close()).disabled = false;
    }

    /** The one thing each meeting still needs: its speakers' names, or its note made again. A summary that comes by itself needs nothing. */
    private nextSteps(foot: HTMLElement, first: boolean): void {
        if ([...this.next.values()].includes('names')) this.button(foot, this.t.nameSpeakers, 'names', () => { this.close(); openMeetingNames(this.plugin); }, first);
        for (const [id, step] of this.next) {
            const m = this.meeting(id);
            if (step !== 'update' || !m) continue;
            this.button(foot, this.t.update.replace('{meeting}', () => titleWithoutDay(m.title, m.day)), `update-${id}`, () => openMeetingDocuments(this.plugin, m.path, { closed: () => { void this.look(id).then(() => this.render()); } }));
        }
    }

    private async run(rows: readonly Row[]): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        this.render();
        // One after another, and closing the window stops after the note under way: every note is either in its meeting or still in the inbox
        for (const r of rows) {
            if (this.closed) break;
            try { await (r.choice === NOT_A_MEETING ? this.letGo(r) : this.join(r, r.choice)); } catch (e) {
                logger.warn('MeetingPipeline', 'A note could not be dealt with', e);
                r.said = this.say('meeting-join-failed');
            }
            this.render();
        }
        this.busy = false;
        this.render();
    }

    private async letGo(r: Row): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(r.note.path);
        if (!(file instanceof TFile)) { r.said = this.plugin.t.process.noteMissing; return; }
        const done = await answerForMeeting(this.plugin, file, false);
        r.said = done.ok ? this.plugin.t.meetingJoin.released : this.say(done.error);
        if (done.ok) r.released = true;
    }

    private async join(r: Row, meetingId: string): Promise<void> {
        const runtime = this.plugin.plaudImport;
        const m = this.meeting(meetingId);
        if (!runtime || !m) { r.said = this.say('meeting-join-no-meeting'); return; }
        const done = await noteJoiner(this.plugin, runtime).join(m.path, r.note.path);
        if (!done.ok) { r.said = this.say(done.error); return; }
        r.joined = done.value;
        this.order.push(r);
        const written = await this.look(meetingId).catch(() => false);
        r.said = joinedSays(this.plugin.t, done.value, written).join(' ');
    }

    /** What the meeting waits for now; whether its summary is written. */
    private async look(meetingId: string): Promise<boolean> {
        const file = this.app.vault.getFileByPath(this.meeting(meetingId)?.path ?? '');
        const written = file !== null && updateWaits(await this.app.vault.read(file));
        const state = this.plugin.plaudImport?.names.list().find((n) => n.meetingId === meetingId)?.state;
        if (this.order.some((r) => r.joined?.meeting.meetingId === meetingId)) this.next.set(meetingId, state !== undefined && UNNAMED.includes(state) ? 'names' : written ? 'update' : 'summary');
        else this.next.delete(meetingId);
        return written;
    }

    private async undo(r: Row): Promise<void> {
        const runtime = this.plugin.plaudImport;
        if (this.busy || !runtime || !r.joined) return;
        const id = r.joined.meeting.meetingId;
        this.busy = true;
        this.render();
        const back = await noteJoiner(this.plugin, runtime).undo(r.joined);
        r.said = back.ok ? undoneSays(this.plugin.t, back.value) : this.say(back.error);
        if (back.ok) {
            r.joined = undefined;
            r.choice = LATER;
            r.note = { ...r.note, path: back.value.path };
            this.order = this.order.filter((o) => o !== r);
            await this.look(id).catch(() => false);
        }
        this.busy = false;
        this.render();
    }
}
