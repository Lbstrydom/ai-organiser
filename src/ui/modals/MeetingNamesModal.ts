/**
 * Who was there: one window for every meeting that waits for names, and for a finished note. It holds only what the person has chosen so
 * far; every rule and every write is in `MeetingNamesService`. Closing it decides nothing. No number about a person is shown.
 */
import { App, Modal, Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import { MeetingNamesService, type AnswerValue, type AnswerView, type NamesRow, type NamesView, type NextStep, type PersonRef } from '../../services/meetingPipeline/people/meetingNamesService';
import type { Person } from '../../services/meetingPipeline/people/meetingPeople';
import type { MeetingId } from '../../services/meetingPipeline/people/peopleFile';
import { formatClock } from '../../services/meetingPipeline/transcriptFile';
import { listen } from '../utils/domUtils';
import { playSample, renderSampleButton, sampleUrl } from '../components/playSample';
import { confirmWithModal } from './ConfirmationModal';

const FIRST_PEOPLE = 12;
const MORE_PEOPLE = 24;
/** The rows this window can do something with; the others only say what they wait for. */
const ACTIONABLE: ReadonlySet<NamesRow['state']> = new Set(['waiting', 'answer-missing', 'two-answers', 'without-names', 'rewrite', 'note-missing']);

/** `add`: the button that makes a new person of what was typed */
interface Choice { key: string; name: string; ref: PersonRef; add?: true }
const chosen = (p: { id: string; name: string }): Choice => ({ key: `id:${p.id}`, name: p.name, ref: { id: p.id } });
const typed = (name: string): Choice => ({ key: `name:${name.trim().toLowerCase()}`, name: name.trim(), ref: { name: name.trim() } });

export class MeetingNamesModal extends Modal {
    private readonly cleanups: Array<() => void> = [];
    private parts: Array<() => void> = [];
    private closed = false;
    private busy = false;
    private queue: MeetingId[] = [];
    private at = 0;
    private done = 0;
    private view: NamesView | null = null;
    private error: string | null = null;
    private problem: string | null = null;
    private reload: number | null = null;

    // What the person has chosen for the meeting that is shown
    private slots = new Map<string, Choice>();
    private ticked = new Map<string, Choice>();
    private selected: string | null = null;
    private folder: string | null = null;
    private filter = '';
    private shown = FIRST_PEOPLE;
    /** The people in the order of this opening: it does not change under the pointer */
    private order: Person[] = [];
    private front: Choice[] = [];

    private body!: HTMLElement;
    private live!: HTMLElement;
    private audio!: HTMLAudioElement;
    private audioUrl: string | null = null;
    private peopleEl: HTMLElement | null = null;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly names: MeetingNamesService, private readonly only: MeetingId | null = null) { super(app); }

    private get t(): AIOrganiserPlugin['t']['meetingNames'] { return this.plugin.t.meetingNames; }
    private say(code: string): string { return formatGuidance(describeError(this.plugin.t, code)); }

    onOpen(): void {
        this.modalEl.addClass('ai-organiser-names');
        this.setTitle(this.t.title);
        this.live = this.contentEl.createDiv({ cls: 'ai-organiser-plaud-status', attr: { 'aria-live': 'polite', role: 'status' } });
        this.body = this.contentEl.createDiv();
        // Outside the part that is drawn again, so a sample goes on playing while a name is clicked.
        this.audio = this.contentEl.createEl('audio', { attr: { preload: 'none' } });
        this.cleanups.push(this.names.store.subscribe(() => this.reloadSoon()));
        this.queue = this.only !== null ? [this.only] : this.names.list().filter((r) => ACTIONABLE.has(r.state)).map((r) => r.meetingId);
        void this.show();
    }

    onClose(): void {
        this.closed = true;
        if (this.reload !== null) window.clearTimeout(this.reload);
        this.audio.pause();
        for (const c of [...this.parts.splice(0), ...this.cleanups.splice(0)]) c();
        this.contentEl.empty();
        if (this.done > 0) new Notice(plural(this.t.doneCount, this.done), 5000);
    }

    // ---- which meeting -----------------------------------------------------------------------------------------------------------

    private async show(): Promise<void> {
        this.view = null;
        this.error = null;
        this.problem = null;
        this.audio.pause();
        this.audioUrl = null;
        if (this.at >= this.queue.length) { this.render(); return; }
        this.body.empty();
        this.body.createEl('p', { text: this.t.opening });
        const r = await this.load(true);
        if (this.closed) return;
        if (r) this.begin(r);
        this.render();
        if (r) this.body.querySelector<HTMLElement>('[data-control="filter"]')?.focus();
    }

    /** `first`: there is nothing to show yet, so a failure is what the window shows. Later, what is there stays. */
    private async load(first = false): Promise<NamesView | null> {
        try {
            const r = await this.names.open(this.queue[this.at]);
            if (!r.ok) { if (first) this.error = r.error; return null; }
            return r.value;
        } catch (e) {
            logger.warn('MeetingPipeline', 'A meeting could not be opened for naming', e);
            if (first) this.error = 'unknown';
            return null;
        }
    }

    /** The same meeting again. With other speakers the names no longer belong to the labels; who was there still holds. */
    private take(v: NamesView): void {
        if (this.view === null || v.basis.speakersSha256 === this.view.basis.speakersSha256) { this.view = v; return; }
        const there = [...this.ticked.values()];
        this.begin(v);
        for (const c of there) this.ticked.set(c.key, c);
        this.front = [...this.ticked.values()];
        this.problem = 'meeting-names-transcript-changed';
    }

    /** Start with what was answered before; nothing else is filled in. */
    private begin(v: NamesView): void {
        this.view = v;
        this.slots = new Map();
        this.ticked = new Map();
        this.folder = v.folder;
        this.filter = '';
        this.shown = FIRST_PEOPLE;
        for (const p of v.current?.present ?? []) this.ticked.set(`id:${p.id}`, chosen(p));
        const people = this.names.people(v.folder);
        for (const l of v.current?.labels ?? []) {
            // Names that were only suggested before are not turned into people by opening the window.
            if (l.personId === undefined) continue;
            const c = chosen({ id: l.personId, name: l.name });
            this.slots.set(l.label, c);
            this.ticked.set(c.key, c);
        }
        this.order = people;
        this.front = [...this.ticked.values()];
        this.selected = this.nextEmpty();
        const file = v.audioPath === null ? null : this.app.vault.getAbstractFileByPath(v.audioPath);
        this.audioUrl = file instanceof TFile ? this.app.vault.getResourcePath(file) : null;
    }

    private nextEmpty(): string | null { return this.view?.speakers.find((s) => !this.slots.has(s.label))?.label ?? null; }

    /** Something arrived while the window is open: show it, and keep what the person has chosen. */
    private reloadSoon(): void {
        if (this.reload !== null || this.closed) return;
        this.reload = window.setTimeout(() => {
            this.reload = null;
            if (this.closed || this.busy || !this.view) return;
            const id = this.view.meetingId;
            void this.load().then((v) => {
                if (this.closed || this.busy || !this.view || this.view.meetingId !== id || !v) return;
                this.take(v);
                this.render();
            });
        }, 300);
    }

    private next(text?: string): void {
        this.at++;
        if (text !== undefined) this.live.setText(text);
        if (this.at >= this.queue.length && (this.only !== null || this.done > 0)) { this.close(); return; }
        void this.show();
    }

    // ---- what the person does ------------------------------------------------------------------------------------------------------

    private async act(work: () => Promise<void>): Promise<void> {
        if (this.busy || this.closed) return;
        this.busy = true;
        this.problem = null;
        this.body.setAttribute('aria-busy', 'true');
        for (const b of Array.from(this.body.querySelectorAll('button'))) b.disabled = true;
        try { await work(); } catch (e) {
            logger.warn('MeetingPipeline', 'A naming step failed', e);
            this.problem = 'unknown';
        } finally {
            this.busy = false;
            this.body.removeAttribute('aria-busy');
        }
        if (!this.closed && this.view) this.render();
    }

    private async answer(kind: 'named' | 'labels' | 'suggested', value: AnswerValue): Promise<void> {
        const v = this.view;
        if (!v) return;
        await this.act(async () => {
            const r = await this.names.answer(v.meetingId, kind, value, v.basis);
            await this.after(r.ok ? { ok: true, next: r.value.next } : { ok: false, code: r.error }, v);
        });
    }

    private async after(r: { ok: true; next: NextStep } | { ok: false; code: string }, v: NamesView): Promise<void> {
        if (!r.ok) {
            // The choices stay. Other speakers, or an answer from elsewhere: look again and show it.
            if (r.code === 'meeting-names-transcript-changed' || r.code === 'meeting-names-answer-changed') {
                const now = await this.load();
                if (now) this.take(now);
            }
            this.problem = r.code;
            return;
        }
        this.done++;
        if (r.next === 'rewrite-offered') this.rewrite(v.meetingId);
        this.view = null;
        this.next(this.t.saved[r.next]);
    }

    /** The summary of a finished note, made again in the background. */
    private rewrite(id: MeetingId): void {
        const { plugin, names, t } = this;
        new Notice(t.rewriting, 6000);
        void names.rewrite(id).then((r) => { new Notice(r.ok ? t.rewritten : formatGuidance(describeError(plugin.t, r.error)), 9000); });
    }

    private confirm(): void {
        void this.answer('named', { present: [...this.ticked.values()].map((c) => c.ref), labels: [...this.slots].map(([label, c]) => ({ label, person: c.ref })) });
    }

    private async skipAll(): Promise<void> {
        const rows = this.names.list().filter((r) => r.state === 'waiting');
        if (!(await confirmWithModal(this.plugin, this.t.skipAllTitle, plural(this.t.skipAllAsk, rows.length))) || this.closed) return;
        await this.act(async () => {
            const r = await this.names.skipAll(rows.map(({ meetingId, basis }) => ({ meetingId, basis })));
            if (!r.ok) { this.problem = r.error; return; }
            new Notice(r.value.changed === 0 ? plural(this.t.skippedAll, r.value.skipped)
                : this.t.skippedSome.replace('{done}', String(r.value.skipped)).replace('{all}', String(rows.length)).replace('{left}', String(r.value.changed)) + (r.value.stopped === undefined ? '' : ` ${this.say(r.value.stopped)}`), 8000);
            this.close();
        });
    }

    /** A click on a person: that speaker, and present. Without a chosen speaker: only present. */
    private pick({ key, name, ref }: Choice): void {
        const c: Choice = { key, name, ref };
        const label = this.selected;
        if (label !== null) {
            if (this.slots.get(label)?.key === c.key) { this.slots.delete(label); } else {
                this.slots.set(label, c);
                this.ticked.set(c.key, c);
                this.selected = this.nextEmpty();
            }
        } else if (this.ticked.has(c.key)) {
            this.ticked.delete(c.key);
            for (const [l, s] of [...this.slots]) if (s.key === c.key) this.slots.delete(l);
        } else this.ticked.set(c.key, c);
        if (![...this.front, ...this.order.map(chosen)].some((x) => x.key === c.key)) this.front = [...this.front, c];
        this.live.setText(label !== null && this.slots.has(label) ? `${label}: ${c.name}` : `${c.name}: ${this.ticked.has(c.key) ? this.t.present : this.t.notPresent}`);
        this.render();
    }

    // ---- drawing -------------------------------------------------------------------------------------------------------------------

    private render(): void {
        if (this.closed) return;
        const focus = (this.body.ownerDocument.activeElement as HTMLElement | null)?.dataset?.control ?? null;
        for (const c of this.parts.splice(0)) c();
        this.peopleEl = null;
        const el = this.body;
        el.empty();
        const left = this.queue.length;
        if (left > 1 && this.at < left) el.createEl('h3', { text: this.t.progress.replace('{at}', String(this.at + 1)).replace('{count}', String(left)) });
        this.drawHealth(el);
        if (this.at >= left) this.drawEmpty(el);
        else if (this.error !== null || !this.view) this.drawError(el, this.error ?? 'unknown');
        else this.drawMeeting(el, this.view);
        if (focus !== null) el.querySelector<HTMLElement>(`[data-control="${CSS.escape(focus)}"]`)?.focus();
    }

    private button(row: HTMLElement, text: string, control: string, onClick: () => void, cta = false): HTMLButtonElement {
        const b = row.createEl('button', { text, cls: cta ? 'mod-cta' : '', attr: { 'data-control': control, type: 'button' } });
        this.parts.push(listen(b, 'click', onClick));
        return b;
    }

    private drawHealth(el: HTMLElement): void {
        const h = this.names.health();
        if (h.readOnly) el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say('meeting-people-protected') });
        if (h.unreadable + h.missing.length > 0) el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say('meeting-people-unreadable') });
    }

    private drawEmpty(el: HTMLElement): void {
        el.createEl('p', { text: this.t.nothing });
        const quiet = this.names.list().filter((r) => !ACTIONABLE.has(r.state));
        if (quiet.length > 0) {
            const ul = el.createEl('ul');
            for (const r of quiet) ul.createEl('li', { text: `${r.title}: ${this.t.states[r.state]}` });
        }
        this.button(el.createDiv({ cls: 'ai-organiser-plaud-actions' }), this.t.close, 'close', () => this.close());
    }

    private drawError(el: HTMLElement, code: string): void {
        const id = this.queue[this.at];
        const row = this.names.list().find((r) => r.meetingId === id);
        if (row) el.createEl('p', { text: [row.title, row.recorded].filter((x) => x !== '').join(' · ') });
        el.createEl('p', { cls: 'ai-organiser-plaud-error', text: this.say(code) });
        const actions = el.createDiv({ cls: 'ai-organiser-plaud-actions' });
        if (code === 'meeting-names-note-missing' && row?.state === 'note-missing') {
            this.button(actions, this.t.remove, 'remove', () => { void this.act(async () => { const r = await this.names.discard(id); if (r.ok) { this.next(); } else { this.error = r.error; this.render(); } }); });
        }
        this.button(actions, this.at + 1 < this.queue.length ? this.t.later : this.t.close, 'later', () => this.next0());
    }

    /** Later: the next one, or the end. */
    private next0(): void { if (this.at + 1 >= this.queue.length) this.close(); else this.next(); }

    private drawMeeting(el: HTMLElement, v: NamesView): void {
        const t = this.t;
        const head = el.createDiv({ cls: 'ai-organiser-names-head' });
        head.createEl('strong', { text: v.title });
        if (v.recorded !== '') head.createSpan({ cls: 'ai-organiser-text-muted', text: ` · ${v.recorded}` });
        if (this.problem !== null) el.createEl('p', { cls: 'ai-organiser-plaud-error', text: this.say(this.problem), attr: { role: 'alert' } });
        if (v.missing) el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say('meeting-names-answer-missing') });
        if (v.differing.length > 0) this.drawDiffering(el, v);
        this.drawFolders(el, v);
        this.drawSpeakers(el, v);
        el.createEl('h4', { text: v.speakers.length > 0 ? t.peopleHeading : t.whoWasThere });
        this.drawFilter(el);
        this.peopleEl = el.createDiv({ cls: 'ai-organiser-names-people' });
        this.drawPeople();
        if (v.finished) el.createEl('p', { cls: 'setting-item-description', text: t.finishedActions });
        this.drawButtons(el, v);
        if (!v.here) el.createEl('p', { cls: 'setting-item-description', text: t.otherComputerWrites });
    }

    private drawDiffering(el: HTMLElement, v: NamesView): void {
        const t = this.t;
        el.createEl('h4', { text: t.twoAnswers });
        const box = el.createDiv({ cls: 'ai-organiser-names-answers' });
        v.differing.forEach((a, i) => {
            const card = box.createDiv({ cls: 'ai-organiser-names-answer' });
            for (const line of this.describe(a, v)) {
                const same = v.differing.every((o) => this.describe(o, v).includes(line));
                card.createDiv({ text: same ? line : `${line} (${t.differs})`, cls: same ? '' : 'ai-organiser-names-differs' });
            }
            const b = this.button(card, t.useThisOne, `use-answer-${i}`, () => { void this.act(async () => {
                const r = await this.names.useAnswer(v.meetingId, a.id, v.basis);
                await this.after(r.ok ? { ok: true, next: r.value.next } : { ok: false, code: r.error }, v);
            }); });
            b.disabled = v.readOnly;
        });
        el.createEl('p', { cls: 'setting-item-description', text: t.orChooseAgain });
    }

    private describe(a: AnswerView, v: NamesView): string[] {
        const spoke = new Set(a.labels.map((l) => l.name));
        const others = a.present.map((p) => p.name).filter((n) => !spoke.has(n)).sort();
        return [...v.speakers.map((s) => `${s.label}: ${a.labels.find((l) => l.label === s.label)?.name ?? s.label}`), ...(others.length > 0 ? [`${this.t.alsoThere}: ${others.join(', ')}`] : []), ...(a.kind === 'suggested' ? [this.t.wereSuggested] : [])];
    }

    private drawFolders(el: HTMLElement, v: NamesView): void {
        if (v.folders.length === 0) return;
        const t = this.t;
        const row = el.createDiv({ cls: 'ai-organiser-names-folders', attr: { role: 'group', 'aria-label': t.whichMeeting } });
        row.createSpan({ cls: 'setting-item-description', text: t.whichMeeting });
        const choose = (f: string | null): void => { this.folder = this.folder === f ? null : f; this.order = this.names.people(this.folder); this.front = [...this.ticked.values()]; this.shown = FIRST_PEOPLE; this.render(); };
        const first = v.folders.slice(0, MeetingNamesService.foldersShown);
        const name = (f: string): string => f.slice(f.lastIndexOf('/') + 1) || '/';
        first.forEach((f, i) => {
            const b = this.button(row, name(f), `folder-${i}`, () => choose(f));
            b.setAttribute('aria-pressed', String(this.folder === f));
            b.setAttribute('title', f);
        });
        const others = v.folders.slice(MeetingNamesService.foldersShown);
        if (others.length === 0) return;
        const select = row.createEl('select', { attr: { 'data-control': 'folder-other', 'aria-label': t.otherFolder } });
        select.createEl('option', { value: '', text: t.otherFolder });
        for (const f of others) select.createEl('option', { value: f, text: f });
        select.value = this.folder !== null && others.includes(this.folder) ? this.folder : '';
        this.parts.push(listen(select, 'change', () => { this.folder = null; choose(select.value === '' ? null : select.value); }));
    }

    private drawSpeakers(el: HTMLElement, v: NamesView): void {
        const t = this.t;
        if (v.speakers.length === 0) return;
        const list = el.createDiv({ attr: { role: 'radiogroup', 'aria-label': t.speakersHeading } });
        const radio = (row: HTMLElement, value: string | null, text: string): HTMLElement => {
            const label = row.createEl('label', { cls: 'ai-organiser-names-slot' });
            const input = label.createEl('input', { type: 'radio', attr: { name: 'ai-organiser-names-speaker', 'data-control': `speaker-${value ?? 'none'}` } });
            input.checked = this.selected === value;
            this.parts.push(listen(input, 'change', () => { this.selected = value; this.render(); }));
            label.createSpan({ text });
            return label;
        };
        for (const s of v.speakers) {
            const row = list.createDiv({ cls: `ai-organiser-names-speaker${this.selected === s.label ? ' is-selected' : ''}` });
            const line = row.createDiv({ cls: 'ai-organiser-names-line' });
            const slot = this.slots.get(s.label);
            const label = radio(line, s.label, s.label);
            label.createSpan({ cls: slot ? 'ai-organiser-names-filled' : 'ai-organiser-text-muted', text: slot?.name ?? t.noName, attr: { 'data-slot': s.label } });
            if (slot) this.button(line, t.clear, `clear-${s.label}`, () => { this.slots.delete(s.label); this.selected = s.label; this.render(); }).setAttribute('aria-label', `${t.clear} ${s.label}`);
            const url = this.audioUrl;
            const start = s.quotes[0]?.at;
            if (url !== null && start !== undefined) {
                this.parts.push(renderSampleButton(line, { tooltip: this.plugin.t.minutes.speakerPlayPreview, speaker: s.label, onPlay: () => { this.audio.src = sampleUrl(url, start * 1000); playSample(this.audio, start * 1000); } }));
            }
            for (const q of s.quotes) this.drawQuote(row, v, q.at, q.text);
            if (s.suggested && !slot) {
                const { name, quote, personId } = s.suggested;
                const hint = row.createDiv({ cls: 'ai-organiser-names-suggested' });
                hint.createSpan({ text: t.suggested.replace('{name}', () => name) });
                if (quote !== '') hint.createSpan({ cls: 'ai-organiser-text-muted', text: ` “${quote}” (${formatClock(s.suggested.at)})` });
                this.button(hint, t.use, `use-${s.label}`, () => { this.selected = s.label; this.pick(personId === undefined ? typed(name) : chosen({ id: personId, name })); }).setAttribute('aria-label', `${t.use} ${name}: ${s.label}`);
            }
        }
        const also = list.createDiv({ cls: `ai-organiser-names-speaker${this.selected === null ? ' is-selected' : ''}` });
        radio(also, null, t.alsoThere);
    }

    private drawQuote(row: HTMLElement, v: NamesView, at: number, text: string): void {
        const q = row.createDiv({ cls: 'ai-organiser-names-quote' });
        const link = q.createEl('a', { text: formatClock(at), attr: { href: '#', 'aria-label': `${this.t.openTranscript} ${formatClock(at)}` } });
        this.parts.push(listen(link, 'click', (e) => { e.preventDefault(); void this.openTranscript(v.transcriptPath, at); }));
        q.createSpan({ text: ` ${text}` });
    }

    /** In a window of its own, so the choices made here stay. */
    private async openTranscript(path: string, at: number): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) return;
        try {
            const line = (await this.app.vault.cachedRead(file)).split('\n').findIndex((l) => l.startsWith(`[${formatClock(at)}]`));
            await this.app.workspace.getLeaf('window').openFile(file, line >= 0 ? { eState: { line } } : {});
        } catch (e) {
            logger.warn('MeetingPipeline', 'The transcript could not be opened', e);
            new Notice(this.say('unknown'), 6000);
        }
    }

    private drawFilter(el: HTMLElement): void {
        const t = this.t;
        const input = el.createEl('input', { type: 'text', cls: 'ai-organiser-names-filter', attr: { placeholder: t.filter, 'aria-label': t.filter, 'data-control': 'filter', maxlength: '100' } });
        input.value = this.filter;
        this.parts.push(listen(input, 'input', () => { this.filter = input.value; this.drawPeople(); }));
        this.parts.push(listen(input, 'keydown', (e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); this.peopleEl?.querySelector<HTMLElement>('button')?.focus(); return; }
            if (e.key !== 'Enter' || e.isComposing) return;
            e.preventDefault();
            const first = this.filter.trim() === '' ? undefined : this.results()[0];
            if (first) { this.filter = ''; this.pick(first); this.body.querySelector<HTMLElement>('[data-control="filter"]')?.focus(); }
        }));
    }

    /** The people to show: those of this opening in their order, or what the filter finds, with Add at the end. */
    private results(): Choice[] {
        const wanted = this.filter.trim().toLowerCase();
        const all = this.order.map(chosen);
        if (wanted === '') {
            const front = new Set(this.front.map((c) => c.key));
            const rest = all.filter((c) => !front.has(c.key));
            return [...this.front, ...rest.slice(0, Math.max(0, this.shown - this.front.length))];
        }
        const kept = this.order.filter((p) => [p.name, ...p.aliases].some((n) => n.toLowerCase().includes(wanted))).map(chosen);
        const added = this.front.filter((c) => c.key.startsWith('name:') && c.name.toLowerCase().includes(wanted));
        const seen = this.seen().filter((c) => c.name.toLowerCase().includes(wanted) && !added.some((a) => a.key === c.key));
        const exact = [...this.order.map((p) => p.name), ...added.map((c) => c.name), ...seen.map((c) => c.name)].some((n) => n.toLowerCase() === wanted);
        return [...added, ...kept, ...seen, ...(exact ? [] : [{ ...typed(this.filter), add: true as const }])];
    }
    private seen(): Choice[] { return this.names.seenBefore().map(typed); }

    private drawPeople(): void {
        const el = this.peopleEl;
        if (!el) return;
        const t = this.t;
        el.empty();
        const filtering = this.filter.trim() !== '';
        const all = this.results();
        // Only so many matches, but always the button that adds what was typed.
        const found = filtering ? [...all.filter((c) => !c.add).slice(0, FIRST_PEOPLE + MORE_PEOPLE), ...all.filter((c) => c.add)] : all;
        const seen = new Set((filtering || this.order.length === 0 ? this.seen() : []).map((c) => c.key));
        const unconfirmed = filtering ? [] : [...this.seen().filter((c) => seen.has(c.key) && !found.some((f) => f.key === c.key))].slice(0, MORE_PEOPLE);
        const group = (into: HTMLElement, list: Choice[]): void => list.forEach((c) => {
            const b = into.createEl('button', { text: c.add ? t.add.replace('{name}', () => c.name) : c.name, cls: 'ai-organiser-names-person', attr: { type: 'button', 'data-control': `person-${c.key}` } });
            if (!c.add) b.setAttribute('aria-pressed', String(this.ticked.has(c.key)));
            b.addEventListener('click', () => { this.filter = ''; this.pick(c); });
        });
        const main = el.createDiv({ cls: 'ai-organiser-names-chips', attr: { role: 'group', 'aria-label': t.peopleHeading } });
        main.addEventListener('keydown', (e) => this.arrows(e, main));
        group(main, filtering ? found.filter((c) => !seen.has(c.key)) : found);
        const before = filtering ? found.filter((c) => seen.has(c.key)) : unconfirmed;
        if (before.length > 0) {
            el.createDiv({ cls: 'setting-item-description', text: t.seenBefore });
            const old = el.createDiv({ cls: 'ai-organiser-names-chips', attr: { role: 'group', 'aria-label': t.seenBefore } });
            old.addEventListener('keydown', (e) => this.arrows(e, old));
            group(old, before);
        }
        if (filtering || this.order.length <= this.shown) return;
        const more = main.createEl('button', { text: t.more, attr: { type: 'button', 'data-control': 'more' } });
        more.addEventListener('click', () => { this.shown += MORE_PEOPLE; this.drawPeople(); });
    }

    private arrows(e: KeyboardEvent, box: HTMLElement): void {
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (step === 0) return;
        const all = Array.from(box.querySelectorAll<HTMLElement>('button'));
        const at = all.indexOf(e.target as HTMLElement);
        if (at < 0) return;
        e.preventDefault();
        if (at + step < 0) this.body.querySelector<HTMLElement>('[data-control="filter"]')?.focus(); else all[Math.min(all.length - 1, at + step)].focus();
    }

    private drawButtons(el: HTMLElement, v: NamesView): void {
        const t = this.t;
        const off = (...bs: HTMLButtonElement[]): void => { for (const b of bs) b.disabled = v.readOnly; };
        const row = el.createDiv({ cls: 'ai-organiser-names-buttons' });
        off(this.button(row, t.confirm, 'confirm', () => this.confirm(), true));
        const more = el.createDiv({ cls: 'ai-organiser-names-choices' });
        const choice = (text: string, control: string, says: string, run: () => void): void => {
            const line = more.createDiv({ cls: 'ai-organiser-names-line' });
            off(this.button(line, text, control, run));
            line.createSpan({ cls: 'setting-item-description', text: says });
        };
        choice(t.skip, 'skip', v.speakers.length > 0 ? t.skipSays.replace('{labels}', v.speakers.map((s) => s.label).join(', ')) : t.skipNoLabels, () => { void this.answer('labels', { present: [], labels: [] }); });
        // Exactly the names listed here when it is pressed.
        const suggested = v.speakers.flatMap((s) => (s.suggested ? [{ label: s.label, name: s.suggested.name }] : []));
        if (suggested.length > 0) {
            choice(t.useSuggested, 'use-suggested', `${suggested.map((s) => `${s.label}: ${s.name}`).join(', ')}. ${t.suggestedSays}`, () => { void this.answer('suggested', { present: [], labels: suggested.map((s) => ({ label: s.label, person: { name: s.name } })) }); });
        } else if (v.canSuggest) {
            choice(t.askSuggest, 'suggest', t.askSuggestSays, () => { void this.act(async () => {
                const r = await this.names.suggest(v.meetingId);
                const now = await this.load();
                if (now) this.take(now);
                if (!r.ok) this.problem = r.error;
            }); });
        }
        const waiting = this.only === null ? this.names.list().filter((r) => r.state === 'waiting').length : 0;
        if (waiting > 1) choice(t.skipAll, 'skip-all', plural(t.skipAllSays, waiting), () => { void this.skipAll(); });
        if (this.names.list().some((r) => r.meetingId === v.meetingId && r.state === 'rewrite')) {
            choice(t.rewrite, 'rewrite', t.rewriteSays, () => { this.rewrite(v.meetingId); this.next0(); });
        }
        this.button(row, t.later, 'later', () => this.next0());
    }
}

/** Used by the surfaces that only need a button to open it. */
export function openMeetingNames(plugin: AIOrganiserPlugin, meetingId: MeetingId | null = null): void {
    const names = plugin.plaudImport?.names;
    if (names) new MeetingNamesModal(plugin.app, plugin, names, meetingId).open();
}
