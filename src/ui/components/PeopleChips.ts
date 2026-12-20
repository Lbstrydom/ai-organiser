/**
 * The people to choose from: a filter field, the people met most as buttons, and a button that adds who was typed. It knows who is offered
 * and in which order; what a click means is the window's. No number about a person is shown.
 */
import type { Translations } from '../../i18n/types';
import type { MeetingNamesService, PersonRef } from '../../services/meetingPipeline/people/meetingNamesService';
import type { Person } from '../../services/meetingPipeline/people/meetingPeople';
import { listen } from '../utils/domUtils';
import { nameContainer } from '../utils/domUtils';

const FIRST_PEOPLE = 12;
const MORE_PEOPLE = 24;

/** `add`: the button that makes a new person of what was typed */
export interface Choice { key: string; name: string; ref: PersonRef; add?: true }
export const chosen = (p: { id: string; name: string }): Choice => ({ key: `id:${p.id}`, name: p.name, ref: { id: p.id } });
export const typed = (name: string): Choice => ({ key: `name:${name.trim().toLowerCase()}`, name: name.trim(), ref: { name: name.trim() } });

export class PeopleChips {
    private filter = '';
    private shown = FIRST_PEOPLE;
    /** The people in the order of this opening: it does not change under the pointer */
    private order: Person[] = [];
    private front: Choice[] = [];
    private input: HTMLInputElement | null = null;
    private peopleEl: HTMLElement | null = null;

    constructor(private readonly names: MeetingNamesService, private readonly t: Translations['meetingNames'], private readonly isTicked: (key: string) => boolean, private readonly onPick: (c: Choice) => void) {}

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

    /** The filter field and the people under it. `parts` gets what has to be undone when they are drawn again. */
    draw(el: HTMLElement, parts: Array<() => void>): void {
        const t = this.t;
        const input = el.createEl('input', { type: 'text', cls: 'ai-organiser-names-filter', attr: { placeholder: t.filter, 'aria-label': t.filter, 'data-control': 'filter', maxlength: '100' } });
        this.input = input;
        input.value = this.filter;
        parts.push(listen(input, 'input', () => { this.setFilter(input.value); this.drawPeople(); }));
        parts.push(listen(input, 'keydown', (e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); this.peopleEl?.querySelector<HTMLElement>('button')?.focus(); return; }
            if (e.key !== 'Enter' || e.isComposing) return;
            e.preventDefault();
            const first = this.filter.trim() === '' ? undefined : this.results()[0];
            if (first) { this.clearFilter(); this.onPick(first); this.focus(); }
        }));
        this.peopleEl = el.createDiv({ cls: 'ai-organiser-names-people' });
        this.drawPeople();
    }

    /** Everyone to choose from: those of this opening in their order, or what the filter finds, with Add at the end. */
    private results(): Choice[] {
        const wanted = this.filter.trim().toLowerCase();
        const all = this.order.map(chosen);
        if (wanted === '') {
            const front = new Set(this.front.map((c) => c.key));
            return [...this.front, ...all.filter((c) => !front.has(c.key))];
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
        const people = all.filter((c) => !c.add);
        // Only so many at once, but always those in front and the button that adds what was typed.
        const page = Math.max(this.shown, filtering ? FIRST_PEOPLE + MORE_PEOPLE : this.front.length);
        const found = [...people.slice(0, page), ...all.filter((c) => c.add)];
        const seen = new Set((filtering || this.order.length === 0 ? this.seen() : []).map((c) => c.key));
        const unconfirmed = filtering ? [] : [...this.seen().filter((c) => seen.has(c.key) && !found.some((f) => f.key === c.key))].slice(0, MORE_PEOPLE);
        const group = (into: HTMLElement, list: Choice[]): void => list.forEach((c) => {
            const b = into.createEl('button', { text: c.add ? t.add.replace('{name}', () => c.name) : c.name, cls: 'ai-organiser-names-person', attr: { type: 'button', 'data-control': `person-${c.key}` } });
            if (!c.add) b.setAttribute('aria-pressed', String(this.isTicked(c.key)));
            b.addEventListener('click', () => { this.clearFilter(); this.onPick(c); });
        });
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
        if (at + step < 0) this.focus(); else all[Math.min(all.length - 1, at + step)].focus();
    }
}
