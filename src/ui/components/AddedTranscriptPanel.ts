/**
 * What the Teams, Zoom or Meet transcript of a call says, drawn inside the names window: which file was added, who each speaker probably
 * is, what is written differently and what the recording does not have. It only draws and tells the window what was pressed; nothing is
 * ticked or filled in by itself.
 */
import type { Translations } from '../../i18n/types';
import { sameWords, type FixChoice, type MissingChoice, type SpeakerHint, type SplitChoice } from '../../services/meetingPipeline/addedEvidence';
import type { AddedState } from '../../services/meetingPipeline/callTranscripts';
import { formatClock } from '../../services/meetingPipeline/transcriptFile';
import type { RememberRow } from '../../services/meetingPipeline/transcriptCorrections';
import { plural } from '../../utils/plural';
import { listen } from '../utils/domUtils';
import { nameContainer } from '../utils/domUtils';

export interface PanelActions {
    add(): void;
    remove(key: string): void;
    use(label: string, name: string): void;
    useAll(): void;
    /** The clear names, also where a speaker has another one */
    replaceAll(): void;
    /** Someone who spoke there */
    pick(name: string): void;
    openNote(path: string): void;
    remember(on: boolean): void;
    /** Correct this wrong spelling in every later meeting; null: all that are shown */
    always(from: string | null, on: boolean): void;
    redraw(): void;
}
/** What the ticked spellings can add to the list for later meetings; null when that is nothing */
export interface RememberState { on: boolean; rows: readonly RememberRow[]; always: ReadonlySet<string>; wordsAreSent: boolean }
/** `here`: this computer writes the note, so spellings and lines can be chosen */
export interface PanelState { added: AddedState | null; comparing: boolean; error: string | null; here: boolean; finished: boolean; remember: RememberState | null; slots: ReadonlyMap<string, { name: string }>; others: ReadonlyArray<{ label: string; was: string; now: string }> }

const LINES_SHOWN = 200;
const ALMOST_A_MINUTE = 45;

export class AddedTranscriptPanel {
    private readonly shown = new Set<string>();
    private readonly touched = new WeakSet<FixChoice>();

    constructor(private readonly t: Translations['callTranscript'], private readonly act: PanelActions) {}

    private platform(s: AddedState): string { return s.evidence.platforms.map((p) => this.t.platforms[p]).join(` ${this.t.and} `); }
    private say(text: string, values: Record<string, string>): string { return text.replace(/\{(\w+)\}/g, (all, k: string) => values[k] ?? all); }

    private button(el: HTMLElement, parts: Array<() => void>, text: string, control: string, run: () => void): HTMLButtonElement {
        const b = el.createEl('button', { text, attr: { 'data-control': control, type: 'button' } });
        parts.push(listen(b, 'click', run));
        return b;
    }
    private tick(el: HTMLElement, parts: Array<() => void>, control: string, on: boolean, text: string, set: (on: boolean) => void): HTMLElement {
        const label = el.createEl('label', { cls: 'ai-organiser-names-slot' });
        const box = label.createEl('input', { type: 'checkbox', attr: { 'data-control': control } });
        box.checked = on;
        parts.push(listen(box, 'change', () => { set(box.checked); this.act.redraw(); }));
        label.createSpan({ text });
        return label;
    }

    /** At the top: what was added, or the question whether there is something to add. */
    drawTop(el: HTMLElement, parts: Array<() => void>, s: PanelState, say: (code: string) => string): void {
        const t = this.t;
        const box = el.createDiv({ cls: 'ai-organiser-names-added' });
        if (s.error !== null) box.createEl('p', { cls: 'ai-organiser-plaud-error', text: say(s.error), attr: { role: 'alert' } });
        if (s.comparing) { box.createEl('p', { text: t.comparing, attr: { role: 'status' } }); return; }
        // A file that cannot be used has to go first; adding beside it would not help.
        if (s.error !== null && s.added === null) return;
        if (s.added === null || s.added.evidence.sources.length === 0) {
            if (s.added?.stale) box.createEl('p', { text: t.stale });
            if (s.added && s.added.opened !== null && s.here) box.createEl('p', { text: t.takenAway });
            const row = box.createDiv({ cls: 'ai-organiser-names-line' });
            row.createSpan({ text: t.ask });
            this.button(row, parts, t.add, 'call-transcript', () => this.act.add());
            return;
        }
        const e = s.added.evidence;
        const platform = this.platform(s.added);
        box.createEl('p', { text: `${t.sameCall} ${this.say(t.covers, { from: formatClock(e.stretch.from), to: formatClock(e.stretch.to) })}` });
        if (s.added.stale) box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: t.stale });
        e.sources.forEach((source, i) => {
            const row = box.createDiv({ cls: 'ai-organiser-names-line' });
            row.createSpan({ text: `${t.platforms[source.platform]}: ${source.label}` });
            // What is stored can be taken away only where it is written.
            if (s.here || s.added?.opened === null) this.button(row, parts, t.remove, `call-remove-${i}`, () => this.act.remove(source.key)).setAttribute('aria-label', `${t.remove} ${source.label}`);
            if (source.ownNote !== undefined) {
                const path = source.ownNote;
                const two = box.createDiv({ cls: 'ai-organiser-names-line' });
                two.createSpan({ cls: 'setting-item-description', text: t.twoNotes });
                this.button(two, parts, t.openOther, `call-note-${i}`, () => this.act.openNote(path));
            }
        });
        for (const h of e.holes) box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say(t.hole, { from: formatClock(h.from), to: formatClock(h.to) }) });
        if (e.much) box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say(t.much, { platform }) });
        if (e.speakers.length === 0) box.createEl('p', { cls: 'setting-item-description', text: t.noLabels });
        const row = box.createDiv({ cls: 'ai-organiser-names-line' });
        this.button(row, parts, t.addMore, 'call-transcript', () => this.act.add());
        const clear = e.speakers.filter((h) => h.verdict === 'clear' && !s.slots.has(h.label));
        if (clear.length > 0) {
            this.button(row, parts, t.useAll, 'call-use-all', () => this.act.useAll());
            row.createSpan({ cls: 'setting-item-description', text: clear.map((h) => `${h.label}: ${h.names[0]}`).join(', ') });
        }
        if (s.others.length === 0) return;
        box.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.say(plural(t.others, s.others.length), { platform }) });
        const list = box.createEl('ul');
        for (const o of s.others) list.createEl('li', { text: this.say(t.otherName, { label: o.label, was: o.was, now: o.now }) });
        this.button(box, parts, this.say(t.replaceAll, { platform }), 'call-replace-all', () => this.act.replaceAll());
    }

    /** Under a speaker: who that is in the added transcript. */
    drawSpeaker(el: HTMLElement, parts: Array<() => void>, s: PanelState, label: string, isSame: (name: string) => boolean): void {
        const hint = s.added?.evidence.speakers.find((h) => h.label === label);
        if (!s.added || !hint) return;
        const name = hint.names[0] ?? '';
        // A speaker who has a name keeps it; only a clear match that says another one is worth showing.
        if (s.slots.has(label) && (hint.verdict !== 'clear' || isSame(name))) return;
        const row = el.createDiv({ cls: 'ai-organiser-names-suggested' });
        row.createSpan({ text: this.sayHint(hint, this.platform(s.added)) });
        if (hint.verdict === 'clear') this.button(row, parts, this.t.use, `call-use-${label}`, () => this.act.use(label, name)).setAttribute('aria-label', this.say(this.t.useFor, { name, label }));
    }
    private sayHint(h: SpeakerHint, platform: string): string {
        const t = this.t;
        const values = { platform, name: h.names[0] ?? '', names: h.names.slice(0, 3).join(` ${t.and} `), others: h.with.join(', ') };
        if (h.verdict === 'little') return this.say(h.outside ? t.outside : t.little, values);
        if (h.verdict === 'shared') return this.say(h.with.length > 0 ? t.shared : t.sameName, values);
        if (h.verdict === 'clear') return this.say(plural(t.clear, h.places), values);
        return this.say(h.verdict === 'mixed' && h.names.length > 1 ? t.mixed : t.unnamed, values);
    }

    /** Under a speaker in whom the recording has two people: their lines, as the added transcript has them. */
    drawSplit(el: HTMLElement, parts: Array<() => void>, s: PanelState, label: string): void {
        const split: SplitChoice | undefined = s.here ? s.added?.evidence.splits.find((x) => x.label === label) : undefined;
        if (!s.added || !split) return;
        const lines = split.counts.map((c) => this.say(plural(this.t.splitPart, c.lines), { name: c.name })).join(` ${this.t.and} `);
        this.tick(el, parts, `call-split-${label}`, split.on, this.say(this.t.split, { lines, platform: this.platform(s.added) }), (on) => { split.on = on; });
    }

    /** Between the speakers and the people: spellings, and what the recording does not have. */
    drawChoices(el: HTMLElement, parts: Array<() => void>, s: PanelState): void {
        const e = s.added?.evidence;
        if (!s.added || !e || e.sources.length === 0) return;
        const t = this.t;
        const platform = this.platform(s.added);
        if (!s.here) { el.createEl('p', { cls: 'setting-item-description', text: t.otherComputer }); return; }
        if (e.fixes.length > 0) {
            el.createEl('h4', { text: this.say(t.fixes, { platform }) });
            el.createEl('p', { cls: 'setting-item-description', text: this.say(t.fixesSay, { platform }) });
            this.drawFixes(el, parts, e.fixes);
            if (s.remember) this.drawRemember(el, parts, s.remember);
        }
        if (e.missing.length > 0) {
            el.createEl('h4', { text: t.missing });
            for (const m of e.missing) this.drawMissing(el, parts, m);
        }
        // For a finished note the line beside Confirm says what happens.
        if (!s.finished && e.fixes.length + e.missing.length + e.splits.length > 0) el.createEl('p', { cls: 'setting-item-description', text: t.sent });
    }
    /** Under the spellings: keep them for the next meetings. */
    private drawRemember(el: HTMLElement, parts: Array<() => void>, r: RememberState): void {
        const t = this.t;
        const box = el.createDiv({ cls: 'ai-organiser-names-remember' });
        this.tick(box, parts, 'call-remember', r.on, t.remember, (on) => this.act.remember(on));
        if (!r.on) return;
        box.createEl('p', { cls: 'setting-item-description', text: r.wordsAreSent ? t.rememberSays : `${t.rememberSays} ${t.wordsNotSent}` });
        const free = r.rows.filter((x) => x.state === 'free');
        if (free.length > 0) box.createEl('p', { cls: 'setting-item-description', text: t.alwaysSays });
        free.forEach((x, i) => this.tick(box.createDiv(), parts, `call-always-${i}`, r.always.has(x.from), this.say(t.always, { from: x.from, to: x.to }), (on) => this.act.always(x.from, on)));
        if (free.length > 1) this.button(box, parts, t.tickAll, 'call-always-all', () => { this.act.always(null, true); this.act.redraw(); });
        for (const x of r.rows) {
            if (x.state === 'name') box.createEl('p', { cls: 'setting-item-description', text: this.say(t.alwaysName, { from: x.from }) });
            if (x.state === 'other') box.createEl('p', { cls: 'setting-item-description', text: this.say(t.alwaysOther, { from: x.from, also: x.also ?? '' }) });
        }
    }
    /** Likely ones and what is ticked; the rest behind a button. Nothing is left out. */
    private drawFixes(el: HTMLElement, parts: Array<() => void>, all: FixChoice[]): void {
        const open = this.shown.has('fixes');
        const rows = all.map((f, i) => ({ f, i })).sort((a, b) => Number(b.f.likely) - Number(a.f.likely) || a.i - b.i);
        // Unticked again, it stays where the person sees it.
        const always = (f: FixChoice): boolean => f.likely || f.on || this.touched.has(f);
        const list = el.createDiv();
        for (const { f, i } of rows) if (always(f)) this.drawFix(list, parts, all, f, i);
        const less = rows.filter(({ f }) => !always(f));
        if (less.length === 0) return;
        this.button(el, parts, open ? this.t.hideLess : this.t.lessCertain.replace('{count}', String(less.length)), 'call-less-certain', () => { if (open) this.shown.delete('fixes'); else this.shown.add('fixes'); this.act.redraw(); }).setAttribute('aria-expanded', String(open));
        if (open) for (const { f, i } of less) this.drawFix(el, parts, all, f, i);
    }
    private drawFix(el: HTMLElement, parts: Array<() => void>, all: FixChoice[], f: FixChoice, i: number): void {
        const row = this.tick(el.createDiv(), parts, `call-fix-${i}`, f.on, `${f.fix.from} → ${f.fix.to}`, (on) => {
            // Two spellings for the same words: the last one ticked is meant.
            if (on) for (const o of all) if (o !== f && sameWords(o.fix, f.fix)) o.on = false;
            f.on = on;
            this.touched.add(f);
        });
        const where = [...(f.places > 1 ? [plural(this.t.places, f.places)] : []), ...(f.quote !== '' ? [`${formatClock(f.at)} “${f.quote}”`] : [])].join(', ');
        if (where !== '') row.createSpan({ cls: 'ai-organiser-text-muted', text: where });
    }
    private drawMissing(el: HTMLElement, parts: Array<() => void>, m: MissingChoice): void {
        const t = this.t;
        const box = el.createDiv();
        const line = box.createDiv({ cls: 'ai-organiser-names-line' });
        const time = m.seconds === 0 ? [] : [m.seconds < ALMOST_A_MINUTE ? t.underMinute : plural(t.minutes, Math.max(1, Math.round(m.seconds / 60)))];
        this.tick(line, parts, `call-missing-${m.where}`, m.on, `${t.where[m.where]}: ${[plural(t.lines, m.lines.length), ...time, ...m.who].join(', ')}`, (on) => { m.on = on; });
        const open = this.shown.has(m.where);
        this.button(line, parts, open ? t.hide : t.show, `call-show-${m.where}`, () => { if (open) this.shown.delete(m.where); else this.shown.add(m.where); this.act.redraw(); }).setAttribute('aria-expanded', String(open));
        if (!open) return;
        const list = box.createDiv({ cls: 'ai-organiser-names-lines', attr: { tabindex: '0' } });
        for (const l of m.lines.slice(0, LINES_SHOWN)) list.createDiv({ text: `${formatClock(l.at)} ${l.speaker ? `${l.speaker}: ` : ''}${l.text}` });
        if (m.lines.length > LINES_SHOWN) list.createDiv({ cls: 'ai-organiser-text-muted', text: plural(t.moreLines, m.lines.length - LINES_SHOWN) });
    }

    /** Before the people that are kept: who else spoke in the call. */
    drawAlsoSpoke(el: HTMLElement, parts: Array<() => void>, s: PanelState, isPresent: (name: string) => boolean): void {
        const names = s.added?.evidence.alsoSpoke ?? [];
        if (!s.added || names.length === 0) return;
        const text = this.say(this.t.alsoSpoke, { platform: this.platform(s.added) });
        const row = el.createDiv({ cls: 'ai-organiser-names-chips', attr: { role: 'group' } });
        nameContainer(row, text);
        row.createSpan({ cls: 'setting-item-description', text });
        names.forEach((name, i) => this.button(row, parts, name, `call-also-${i}`, () => this.act.pick(name)).setAttribute('aria-pressed', String(isPresent(name))));
    }
}
