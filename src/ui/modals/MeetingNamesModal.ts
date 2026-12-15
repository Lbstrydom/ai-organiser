/**
 * Who was there: one window for every meeting that waits for names, and for a finished note. It holds only what the person has chosen so
 * far; every rule and every write is in `MeetingNamesService`. Closing it decides nothing. No number about a person is shown.
 */
import { App, Modal, Notice, TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import { MeetingNamesService, type AnswerValue, type AnswerView, type NamesRow, type NamesView, type NextStep } from '../../services/meetingPipeline/people/meetingNamesService';
import type { ActionPlan, RelabelRequest, SpeakerNames } from '../../services/meetingPipeline/people/relabelActions';
import { ACTIONS_CHANGED } from '../../services/meetingPipeline/meetingActionsService';
import { sameNameKey } from '../../services/meetingPipeline/people/meetingPeople';
import type { MeetingId } from '../../services/meetingPipeline/people/peopleFile';
import { formatClock } from '../../services/meetingPipeline/transcriptFile';
import { listen } from '../utils/domUtils';
import { PeopleChips, chosen, typed, type Choice } from '../components/PeopleChips';
import { noticeWithAction } from '../../utils/noticeUtils';
import { playSample, renderSampleButton, sampleUrl } from '../components/playSample';
import { confirmWithModal } from './ConfirmationModal';

/** The rows this window can do something with; the others only say what they wait for. */
const ACTIONABLE: ReadonlySet<NamesRow['state']> = new Set(['waiting', 'answer-missing', 'two-answers', 'without-names', 'rewrite', 'note-missing']);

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
    private readonly people: PeopleChips;
    /** Whose actions stand under a heading, and whose an action of two speakers is, as far as the person said so */
    private headings = new Map<string, string>();
    private actionOf = new Map<string, string>();

    private body!: HTMLElement;
    private live!: HTMLElement;
    private audio!: HTMLAudioElement;
    private audioUrl: string | null = null;

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly names: MeetingNamesService, private readonly only: MeetingId | null = null) {
        super(app);
        this.people = new PeopleChips(names, plugin.t.meetingNames, (k) => this.ticked.has(k), (c) => this.pick(c));
    }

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
        if (r) this.people.focus();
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
        this.people.sort(this.folder, [...this.ticked.values()]);
        this.problem = 'meeting-names-transcript-changed';
    }

    /** Start with what was answered before; nothing else is filled in. */
    private begin(v: NamesView): void {
        this.view = v;
        this.slots = new Map();
        this.ticked = new Map();
        this.folder = v.folder;
        this.headings = new Map();
        this.actionOf = new Map();
        this.people.clearFilter();
        for (const p of v.current?.present ?? []) this.ticked.set(`id:${p.id}`, chosen(p));
        for (const l of v.current?.labels ?? []) {
            // Names that were only suggested before are not turned into people by opening the window.
            if (l.personId === undefined) continue;
            const c = chosen({ id: l.personId, name: l.name });
            this.slots.set(l.label, c);
            this.ticked.set(c.key, c);
        }
        this.people.sort(v.folder, [...this.ticked.values()]);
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
            const names = kind === 'suggested' ? value.labels.map((l) => ({ label: l.label, name: 'name' in l.person ? l.person.name : l.label })) : kind === 'named' ? this.chosenNames() : [];
            const r = await this.names.answer(v.meetingId, kind, value, v.basis);
            await this.after(r.ok ? { ok: true, next: r.value.next } : { ok: false, code: r.error }, v, names);
        });
    }

    private async after(r: { ok: true; next: NextStep } | { ok: false; code: string }, v: NamesView, names: SpeakerNames): Promise<void> {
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
        const plan = this.names.planActions(v, names, this.choices());
        if (r.next === 'rewrite-offered') this.rewrite(v.meetingId, plan);
        // The same names, but actions that still stand under another one: only those are moved.
        else if (r.next === 'done' && plan && (plan.moves.length > 0 || (plan.learned.length > 0 && this.headings.size + this.actionOf.size > 0))) this.rewrite(v.meetingId, plan, true);
        this.view = null;
        this.next(this.t.saved[r.next]);
    }

    private chosenNames(): SpeakerNames { return [...this.slots].map(([label, c]) => ({ label, name: c.name })); }
    private choices(): { headings: Map<string, string>; actions: Map<string, string> } { return { headings: this.headings, actions: this.actionOf }; }

    /** The summary of a finished note made again in the background, with the actions that were shown as moving. */
    private rewrite(id: MeetingId, plan: ActionPlan | null, onlyActions = false): void {
        const { plugin, names, t } = this;
        const request: RelabelRequest | undefined = plan ? { moves: plan.moves, learned: plan.learned } : undefined;
        if (!onlyActions) new Notice(t.rewriting, 6000);
        void names.rewrite(id, request).then((r) => {
            if (!r.ok) {
                const text = formatGuidance(describeError(plugin.t, r.error));
                if (r.error === ACTIONS_CHANGED) noticeWithAction(text, plugin.t.meetingPipeline.namesOpen, () => openMeetingNames(plugin, id)); else new Notice(text, 9000);
                return;
            }
            new Notice(onlyActions ? t.actionsMoved : t.rewritten, 9000);
            if (r.value.left !== undefined && request && request.moves.length > 0) new Notice(`${t.actionsLeft} ${formatGuidance(describeError(plugin.t, r.value.left))}`, 9000);
        });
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
        this.people.keep(c);
        this.live.setText(label !== null && this.slots.has(label) ? `${label}: ${c.name}` : `${c.name}: ${this.ticked.has(c.key) ? this.t.present : this.t.notPresent}`);
        this.render();
    }

    // ---- drawing -------------------------------------------------------------------------------------------------------------------

    private render(): void {
        if (this.closed) return;
        const focus = (this.body.ownerDocument.activeElement as HTMLElement | null)?.dataset?.control ?? null;
        for (const c of this.parts.splice(0)) c();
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
        this.people.draw(el, this.parts);
        this.drawActions(el, v);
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
                await this.after(r.ok ? { ok: true, next: r.value.next } : { ok: false, code: r.error }, v, a.labels);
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
        const choose = (f: string | null): void => { this.folder = this.folder === f ? null : f; this.people.sort(this.folder, [...this.ticked.values()]); this.render(); };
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

    /** A finished note: which of its actions go to another person, and whose those are that nobody can place. */
    private drawActions(el: HTMLElement, v: NamesView): void {
        const t = this.t;
        if (!v.actions) return;
        if ('left' in v.actions) { el.createEl('p', { cls: 'setting-item-description', text: `${t.actionsLeft} ${this.say(v.actions.left)}` }); return; }
        const plan = this.names.planActions(v, this.chosenNames(), this.choices());
        if (!plan || plan.moves.length + plan.kept + plan.headings.length + plan.unclear.length === 0) return;
        el.createEl('h4', { text: this.plugin.t.meetingPipeline.wordActions });
        const name = (label: string): string => { const c = this.slots.get(label); return c ? `${label}: ${c.name}` : label; };
        const ask = (text: string, control: string, labels: string[], now: string, set: (label: string) => void): void => {
            const line = el.createDiv({ cls: 'ai-organiser-names-line' });
            line.createSpan({ text });
            const select = line.createEl('select', { attr: { 'data-control': control, 'aria-label': text } });
            select.createEl('option', { value: '', text: t.leaveAsIs });
            for (const l of labels) select.createEl('option', { value: l, text: name(l) });
            select.value = now;
            select.disabled = v.readOnly;
            this.parts.push(listen(select, 'change', () => { set(select.value); this.render(); }));
        };
        plan.headings.forEach((h, i) => ask(plural(t.belongsTo, h.count).replace('{name}', () => h.heading), `heading-${i}`, v.speakers.map((s) => s.label), h.label, (l) => { this.headings.set(sameNameKey(h.heading), l); }));
        plan.unclear.forEach((a) => ask(t.whoseAction.replace('{action}', () => a.text), `action-${a.id}`, a.labels, a.label, (l) => { this.actionOf.set(a.id, l); }));
        if (plan.moves.length > 0) el.createEl('p', { cls: 'setting-item-description', text: plural(t.actionsMove, plan.moves.length) });
        if (plan.kept > 0) el.createEl('p', { cls: 'setting-item-description', text: plural(t.actionsKept, plan.kept) });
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
            choice(t.rewrite, 'rewrite', t.rewriteSays, () => { this.rewrite(v.meetingId, this.names.planActions(v, v.current?.labels ?? [], this.choices())); this.next0(); });
        }
        this.button(row, t.later, 'later', () => this.next0());
    }
}

/** Used by the surfaces that only need a button to open it. */
export function openMeetingNames(plugin: AIOrganiserPlugin, meetingId: MeetingId | null = null): void {
    const names = plugin.plaudImport?.names;
    if (names) new MeetingNamesModal(plugin.app, plugin, names, meetingId).open();
}

/** Who was there at a recording that is not imported yet. Every click counts at once; closing the window keeps them. */
export class MeetingPresentModal extends Modal {
    private readonly ticked: Map<string, Choice>;
    private readonly people: PeopleChips;
    private parts: Array<() => void> = [];

    constructor(app: App, private readonly plugin: AIOrganiserPlugin, names: MeetingNamesService, private readonly title: string, present: readonly Choice[], private readonly done: (present: Choice[]) => void) {
        super(app);
        this.ticked = new Map(present.map((c) => [c.key, c]));
        this.people = new PeopleChips(names, plugin.t.meetingNames, (k) => this.ticked.has(k), ({ key, name, ref }) => {
            if (this.ticked.has(key)) this.ticked.delete(key); else this.ticked.set(key, { key, name, ref });
            this.people.keep({ key, name, ref });
            this.render(key);
        });
        this.people.sort(null, [...present]);
    }

    onOpen(): void {
        this.modalEl.addClass('ai-organiser-names');
        this.setTitle(this.plugin.t.meetingNames.whoWasThere);
        this.render(null);
        this.people.focus();
    }
    onClose(): void {
        for (const c of this.parts.splice(0)) c();
        this.contentEl.empty();
        this.done([...this.ticked.values()]);
    }

    private render(focus: string | null): void {
        for (const c of this.parts.splice(0)) c();
        const el = this.contentEl;
        el.empty();
        el.createEl('p', { cls: 'setting-item-description', text: `${this.title}. ${this.plugin.t.meetingNames.whoWasThereSays}` });
        this.people.draw(el, this.parts);
        const b = el.createDiv({ cls: 'ai-organiser-names-buttons' }).createEl('button', { text: this.plugin.t.meetingNames.presentDone, cls: 'mod-cta', attr: { type: 'button', 'data-control': 'done' } });
        this.parts.push(listen(b, 'click', () => this.close()));
        if (focus !== null) el.querySelector<HTMLElement>(`[data-control="${CSS.escape(`person-${focus}`)}"]`)?.focus();
    }
}
