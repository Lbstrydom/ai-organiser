/**
 * The people to choose from: a filter field (unless the name is typed at the speaker), everybody as buttons, and a button that adds who was typed. It knows who is offered
 * and in which order; what a click means is the window's. No number about a person is shown.
 */
import { setIcon } from 'obsidian';
import type { Translations } from '../../i18n/types';
import type { MeetingNamesService, PersonRef } from '../../services/meetingPipeline/people/meetingNamesService';
import type { Person } from '../../services/meetingPipeline/people/meetingPeople';
import { fitRank, nameFit, type NameFit } from '../../services/meetingPipeline/people/nameSearch';
import { listen } from '../utils/domUtils';
import { nameContainer } from '../utils/domUtils';

const FIRST_PEOPLE = 60;
const MORE_PEOPLE = 60;
const LIKELY_PEOPLE = 5;

/** `add`: the button that makes a new person of what was typed */
/** `declined`: the invite says they declined, so ticking all of the invite leaves them out */
export interface Choice { key: string; name: string; ref: PersonRef; add?: true; declined?: true }
export const chosen = (p: { id: string; name: string }): Choice => ({ key: `id:${p.id}`, name: p.name, ref: { id: p.id } });
export const typed = (name: string): Choice => ({ key: `name:${name.trim().toLowerCase()}`, name: name.trim(), ref: { name: name.trim() } });

/** Someone the typed text finds; `Add` fits as well as nothing else does */
export interface Found extends Choice { fit?: NameFit }
/** Who Enter picks: the first, but never a merely close match, nor a new person while there are close ones. */
export function enterPick(found: readonly Found[]): Found | undefined {
    const first = found.find((c) => c.fit !== 'close');
    return first?.add && found.length > 1 ? undefined : first;
}

/** What the window does for the edit mode: it owns who is ticked and in which slot, so a rename or removal is its business. A text is the problem to show. */
export interface PeopleEditing {
    canEdit(): boolean;
    /** The edit mode was turned on or off: the list has its own field in it */
    toggled(): void;
    rename(id: string, name: string): Promise<string | null>;
    remove(id: string): Promise<string | null>;
    /** A name from before that nobody confirmed. */
    removeSeen(name: string): Promise<string | null>;
}

/** By the name as shown: case and accents do not decide the order, and the same name keeps the same place. */
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
export const byName = (a: Choice, b: Choice): number => collator.compare(a.name, b.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

const firstOfEach = <T>(all: readonly T[], keyOf: (x: T) => string): T[] => { const seen = new Set<string>(); return all.filter((x) => !seen.has(keyOf(x)) && seen.add(keyOf(x))); };

export class PeopleChips {
    private editing = false;
    private renaming: string | null = null;
    private problem = '';
    /** One change at a time: the number of the one in flight, and whether any is */
    private op = 0;
    private working = false;
    /** What was typed into the field of a rename that failed: it stays for another try */
    private attempt: string | null = null;
    private toggleEl: HTMLButtonElement | null = null;
    private filter = '';
    private shown = FIRST_PEOPLE;
    /** The people in the order of this opening: it does not change under the pointer */
    private order: Person[] = [];
    private front: Choice[] = [];
    /** Those on the invite, offered first under their own heading; `tickAll` says they all were there */
    private invited: Choice[] = [];
    private tickAll: (() => void) | null = null;
    private input: HTMLInputElement | null = null;
    private peopleEl: HTMLElement | null = null;

    constructor(private readonly names: MeetingNamesService, private readonly t: Translations['meetingNames'], private readonly isTicked: (key: string) => boolean, private readonly onPick: (c: Choice) => void, private readonly edit?: PeopleEditing) {}

    /** The people in the order for `folder`, with `front` before them. */
    sort(folder: string | null, front: Choice[]): void {
        this.order = this.names.people(folder);
        this.front = front;
        this.shown = FIRST_PEOPLE;
    }
    clearFilter(): void { this.setFilter(''); }
    /** Another filter is another list: it starts with its first people again. */
    private setFilter(text: string): void {
        if (text !== this.filter) this.shown = FIRST_PEOPLE;
        this.filter = text;
    }
    /** Someone who was picked and is not among them yet stays in sight. */
    keep(c: Choice): void { if (![...this.front, ...this.order.map(chosen)].some((x) => x.key === c.key)) this.front = [...this.front, c]; }
    focus(): void { this.input?.focus(); }

    /** Who is on the invite. Being invited ticks nobody. */
    setInvited(invited: Choice[], tickAll: () => void): void {
        this.invited = [...invited].sort(byName);
        this.tickAll = tickAll;
    }

    get isEditing(): boolean { return this.editing && this.edit?.canEdit() === true; }

    /** The people, under the filter field. `parts` gets what has to be undone when they are drawn again. `field` false: the name is typed somewhere else. */
    draw(el: HTMLElement, parts: Array<() => void>, field = true): void {
        if (field) this.drawFilter(el, parts); else { this.input = null; this.clearFilter(); }
        this.drawToggle(el, parts);
        this.peopleEl = el.createDiv({ cls: 'ai-organiser-names-people' });
        this.drawPeople();
    }
    private drawFilter(el: HTMLElement, parts: Array<() => void>): void {
        const t = this.t;
        const input = el.createEl('input', { type: 'text', cls: 'ai-organiser-names-filter', attr: { placeholder: t.filter, 'aria-label': t.filter, 'data-control': 'filter', maxlength: '100' } });
        this.input = input;
        input.value = this.filter;
        parts.push(listen(input, 'input', () => { this.setFilter(input.value); this.drawPeople(); }));
        parts.push(listen(input, 'keydown', (e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); this.peopleEl?.querySelector<HTMLElement>('button')?.focus(); return; }
            if (e.key !== 'Enter' || e.isComposing) return;
            e.preventDefault();
            if (this.filter.trim() === '' || this.isEditing) return;
            const first = enterPick(this.found());
            if (first) { this.clearFilter(); this.onPick(first); this.focus(); }
        }));
    }
    private drawToggle(el: HTMLElement, parts: Array<() => void>): void {
        const t = this.t;
        if (this.edit?.canEdit() && (this.editing || this.order.length > 0 || this.names.seenBefore().length > 0)) {
            const toggle = el.createEl('button', { cls: 'ai-organiser-names-edit-toggle', attr: { type: 'button', 'data-control': 'edit-people', 'aria-pressed': String(this.editing) } });
            setIcon(toggle, 'pencil');
            this.toggleEl = toggle;
            toggle.createSpan({ text: this.editing ? t.donePeople : t.editPeople });
            parts.push(listen(toggle, 'click', () => {
                this.editing = !this.editing;
                this.renaming = null;
                this.attempt = null;
                this.problem = '';
                this.edit?.toggled();
            }));
        }
    }

    /** One row for each kept person: the name, Rename, Remove. Rename turns the name into a field (Enter saves, Escape goes back). */
    private drawEditing(el: HTMLElement): void {
        const t = this.t;
        const wanted = this.filter.trim();
        const rank = (p: Person): number => { const fit = nameFit(wanted, [p.name, ...p.aliases]); return fit === null ? -1 : fitRank(fit); };
        const list = wanted === '' ? this.order.map(chosen).sort(byName) : this.order.map((p) => ({ c: chosen(p), at: rank(p) })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at || byName(a.c, b.c)).map((x) => x.c);
        if (this.problem !== '') el.createEl('p', { cls: 'ai-organiser-plaud-warning', text: this.problem, attr: { role: 'alert' } });
        const box = el.createDiv({ cls: 'ai-organiser-names-edit-list', attr: { role: 'list' } });
        for (const c of list) {
            const id = c.key.slice(3);
            const row = box.createDiv({ cls: 'ai-organiser-names-edit-row', attr: { role: 'listitem', 'data-control': `edit-row-${id}` } });
            if (this.renaming === id) {
                const field = row.createEl('input', { type: 'text', cls: 'ai-organiser-names-edit-field', attr: { 'aria-label': t.newNameFor.replace('{name}', () => c.name), maxlength: '100', 'data-control': 'rename-field' } });
                field.value = this.attempt ?? c.name;
                const save = (): void => { if (this.working) return; this.attempt = field.value; void this.run(this.edit!.rename(id, field.value), null); };
                field.addEventListener('keydown', (e) => {
                    if (e.isComposing) return;
                    if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.renaming = null; this.attempt = null; this.drawPeople(); this.focusRow(id, 'rename'); }
                });
                const ok = row.createEl('button', { text: t.save, attr: { type: 'button', 'data-control': 'rename-save' } });
                ok.disabled = this.working;
                ok.addEventListener('click', save);
                const no = row.createEl('button', { text: t.cancel, attr: { type: 'button', 'data-control': 'rename-cancel' } });
                no.disabled = this.working;
                no.addEventListener('click', () => { this.renaming = null; this.attempt = null; this.drawPeople(); this.focusRow(id, 'rename'); });
                field.readOnly = this.working;
                field.focus();
                field.select();
                continue;
            }
            row.createSpan({ cls: 'ai-organiser-names-edit-name', text: c.name });
            const rename = row.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'data-control': 'rename', 'aria-label': t.renameFor.replace('{name}', () => c.name), title: t.rename } });
            rename.disabled = this.working;
            setIcon(rename, 'pencil');
            rename.addEventListener('click', () => { this.problem = ''; this.attempt = null; this.renaming = id; this.drawPeople(); });
            const remove = row.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'data-control': 'remove', 'aria-label': t.removeFor.replace('{name}', () => c.name), title: t.remove } });
            remove.disabled = this.working;
            setIcon(remove, 'trash-2');
            remove.addEventListener('click', () => {
                const ids = Array.from(this.peopleEl?.querySelectorAll<HTMLElement>('.ai-organiser-names-edit-row[data-control]') ?? []).map((r) => r.getAttribute('data-control')?.slice('edit-row-'.length) ?? '');
                const at = ids.indexOf(id);
                void this.run(this.edit!.remove(id), id, ids[at + 1] ?? ids[at - 1] ?? null);
            });
        }
        this.drawSeenRows(el, box, wanted);
    }
    /** Names nobody confirmed can only be removed: there is no kept person to rename. */
    private drawSeenRows(el: HTMLElement, box: HTMLElement, wanted: string): void {
        const t = this.t;
        const seen = this.seen().filter((c) => wanted === '' || nameFit(wanted, [c.name]) !== null);
        if (seen.length === 0) return;
        box.createDiv({ cls: 'setting-item-description', text: t.seenBefore });
        for (const c of seen) {
            const row = box.createDiv({ cls: 'ai-organiser-names-edit-row', attr: { role: 'listitem' } });
            row.createSpan({ cls: 'ai-organiser-names-edit-name', text: c.name });
            const remove = row.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'data-control': 'remove', 'aria-label': t.removeFor.replace('{name}', () => c.name), title: t.remove } });
            remove.disabled = this.working;
            setIcon(remove, 'trash-2');
            // No row to go on with is named: the focus goes back to the toggle.
            remove.addEventListener('click', () => void this.run(this.edit!.removeSeen(c.name), c.key));
        }
    }
    private async run(work: Promise<string | null>, focusAfter: string | null, next: string | null = null): Promise<void> {
        if (this.working) return;
        const op = ++this.op;
        this.working = true;
        this.drawPeople();
        let problem: string | null;
        try { problem = await work; } finally { if (op === this.op) this.working = false; }
        // A completion of an earlier change does not touch what is shown now.
        if (op !== this.op) return;
        this.problem = problem ?? '';
        if (problem === null) { this.renaming = null; this.attempt = null; }
        this.drawPeople();
        if (focusAfter !== null && problem === null) {
            // The row is gone: the next one's Rename, else the one before, else the toggle.
            const target = next === null ? null : this.peopleEl?.querySelector<HTMLElement>(`[data-control="edit-row-${CSS.escape(next)}"] [data-control="rename"]`);
            (target ?? this.toggleEl)?.focus();
        } else if (focusAfter === null && problem === null) this.peopleEl?.querySelector<HTMLElement>('[data-control="rename"]')?.focus();
        else if (problem !== null) this.peopleEl?.querySelector<HTMLElement>('[data-control="rename-field"]')?.focus();
    }
    private focusRow(id: string, control: string): void { this.peopleEl?.querySelector<HTMLElement>(`[data-control="edit-row-${CSS.escape(id)}"] [data-control="${control}"]`)?.focus(); }

    /** Everyone to choose from: those of this opening from A to Z, or what the filter finds, best first, with Add at the end. */
    private results(): Found[] {
        if (this.filter.trim() !== '') return this.found();
        // A name that was typed and is not kept yet stands among them too; picking never moves anybody.
        const all = this.order.map(chosen);
        const have = new Set(all.map((c) => c.key));
        const onInvite = new Set(this.invited.map((c) => c.key));
        return [...all, ...this.front.filter((c) => !have.has(c.key))].filter((c) => !onInvite.has(c.key)).sort(byName);
    }
    /** What the filter finds, from A to Z where it fits as well. */
    private found(): Found[] {
        const kept = this.order.map((p) => ({ c: chosen(p), names: [p.name, ...p.aliases] }));
        const added = [...this.front, ...this.invited].filter((c) => c.key.startsWith('name:')).map((c) => ({ c, names: [c.name] }));
        return this.ranked(this.filter, [...added, ...kept].sort((a, b) => byName(a.c, b.c)));
    }
    /** Who a text typed at a speaker finds: where they fit as well, those on the invite come first, then the regulars of the folder. */
    search(text: string): Found[] {
        const of = new Map(this.order.map((p) => [`id:${p.id}`, p]));
        const names = (c: Choice): string[] => { const p = of.get(c.key); return p ? [c.name, p.name, ...p.aliases] : [c.name]; };
        return this.ranked(text, [...this.invited, ...this.order.map(chosen), ...this.front].map((c) => ({ c, names: names(c) })));
    }
    /** The people to offer at a speaker before anything is typed: who was ticked as there and has no speaker, then the invite, then the regulars. */
    likely(waiting: readonly Choice[], hasSpeaker: (key: string) => boolean): Choice[] {
        const rest = [...this.invited.filter((c) => !c.declined), ...this.order.map(chosen)];
        const free = waiting.filter((c) => !hasSpeaker(c.key));
        return firstOfEach([...free, ...rest], (c) => c.key).filter((c) => !hasSpeaker(c.key)).slice(0, Math.max(LIKELY_PEOPLE, free.length));
    }
    /** Best fit first, else in the order given; names nobody confirmed after the others; Add unless somebody has exactly this name. */
    private ranked(text: string, people: ReadonlyArray<{ c: Choice; names: string[] }>): Found[] {
        const pool = firstOfEach([...people, ...this.seen().map((c) => ({ c, names: [c.name] }))], (x) => x.c.key);
        const found = pool.flatMap(({ c, names }) => { const fit = nameFit(text, names); return fit === null ? [] : [{ ...c, fit }]; }).sort((a, b) => fitRank(a.fit) - fitRank(b.fit));
        const exact = pool.some(({ c }) => nameFit(text, [c.name]) === 'exact') || this.order.some((p) => nameFit(text, [p.name]) === 'exact');
        return [...found, ...(exact ? [] : [{ ...typed(text), add: true as const }])];
    }
    private seen(): Choice[] { return this.names.seenBefore().map(typed).sort(byName); }

    private drawPeople(): void {
        const el = this.peopleEl;
        if (!el) return;
        const t = this.t;
        el.empty();
        if (this.toggleEl) this.toggleEl.disabled = this.working;
        if (this.editing && this.edit?.canEdit()) { this.drawEditing(el); return; }
        const filtering = this.filter.trim() !== '';
        const all = this.results();
        const people = all.filter((c) => !c.add);
        // Only so many at once, but always those in front and the button that adds what was typed.
        const page = Math.max(this.shown, filtering ? FIRST_PEOPLE + MORE_PEOPLE : this.front.length);
        const found = [...people.slice(0, page), ...all.filter((c) => c.add)];
        const seen = new Set((filtering || this.order.length === 0 ? this.seen() : []).map((c) => c.key));
        const invited = filtering ? [] : this.invited;
        const unconfirmed = filtering ? [] : [...this.seen().filter((c) => seen.has(c.key) && ![...found, ...invited].some((f) => f.key === c.key))].slice(0, MORE_PEOPLE);
        const group = (into: HTMLElement, list: Choice[]): void => list.forEach((c) => {
            const b = into.createEl('button', { text: c.add ? t.add.replace('{name}', () => c.name) : c.name, cls: 'ai-organiser-names-person', attr: { type: 'button', 'data-control': `person-${c.key}` } });
            if (!c.add) b.setAttribute('aria-pressed', String(this.isTicked(c.key)));
            b.addEventListener('click', () => { this.clearFilter(); this.onPick(c); });
        });
        if (invited.length > 0) {
            const head = el.createDiv({ cls: 'ai-organiser-names-line' });
            head.createEl('strong', { text: t.onInvite });
            const all = head.createEl('button', { text: t.tickAll, attr: { type: 'button', 'data-control': 'tick-all' } });
            all.disabled = invited.every((c) => c.declined || this.isTicked(c.key));
            all.addEventListener('click', () => this.tickAll?.());
            el.createDiv({ cls: 'setting-item-description', text: t.invitedNotPresent });
            const declined = invited.filter((c) => c.declined).map((c) => c.name);
            if (declined.length > 0) el.createDiv({ cls: 'setting-item-description', text: t.declinedOnes.replace('{names}', () => declined.join(', ')) });
            const first = el.createDiv({ cls: 'ai-organiser-names-chips', attr: { role: 'group' } });
            nameContainer(first, t.onInvite);
            first.addEventListener('keydown', (e) => this.arrows(e, first));
            group(first, invited);
            el.createEl('strong', { text: t.notOnInvite });
        }
        if (filtering && enterPick(all) === undefined) el.createDiv({ cls: 'setting-item-description', text: t.closeOnly, attr: { role: 'status' } });
        const main = el.createDiv({ cls: 'ai-organiser-names-chips', attr: { role: 'group' } });
        nameContainer(main, t.peopleHeading);
        main.addEventListener('keydown', (e) => this.arrows(e, main));
        group(main, filtering ? found.filter((c) => !seen.has(c.key)) : found);
        const before = filtering ? found.filter((c) => seen.has(c.key)) : unconfirmed;
        if (before.length > 0) {
            el.createDiv({ cls: 'setting-item-description', text: t.seenBefore });
            const old = el.createDiv({ cls: 'ai-organiser-names-chips', attr: { role: 'group' } });
            nameContainer(old, t.seenBefore);
            old.addEventListener('keydown', (e) => this.arrows(e, old));
            group(old, before);
        }
        if (people.length <= page) return;
        const more = main.createEl('button', { text: t.more, attr: { type: 'button', 'data-control': 'more' } });
        more.addEventListener('click', () => {
            this.shown = page + MORE_PEOPLE;
            this.drawPeople();
            // The button is gone or has moved: go on with the first person it brought.
            el.querySelector<HTMLElement>(`[data-control="${CSS.escape(`person-${people[page].key}`)}"]`)?.focus();
        });
    }

    private arrows(e: KeyboardEvent, box: HTMLElement): void {
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (step === 0) return;
        const all = Array.from(box.querySelectorAll<HTMLElement>('button'));
        const at = all.indexOf(e.target as HTMLElement);
        if (at < 0) return;
        e.preventDefault();
        if (at + step < 0 && this.input) this.focus(); else all[Math.max(0, Math.min(all.length - 1, at + step))].focus();
    }
}
