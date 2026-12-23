/**
 * The field at the chosen speaker: a few likely people before anything is typed, then what the search finds. What is highlighted is what
 * Enter picks; a merely close match is never highlighted by itself. It keeps what is being typed when the window is drawn again.
 */
import type { Translations } from '../../i18n/types';
import { listen, nameContainer } from '../utils/domUtils';
import { enterPick, type Choice, type Found } from './PeopleChips';

const MOST_FOUND = 8;

export interface NameFieldHost {
    /** Who the typed text finds, best first, with Add at the end */
    search(text: string): Found[];
    /** `typing`: the field had the focus, so the next one gets it too */
    pick(c: Choice, typing: boolean): void;
    say(text: string): void;
}

export const nameFieldControl = (label: string): string => `name-${label}`;

export class SpeakerNameField {
    private label = '';
    private text = '';
    private at = -1;

    constructor(private readonly t: Translations['meetingNames'], private readonly host: NameFieldHost) {}

    /** Another meeting: nothing is being typed. */
    reset(): void { this.label = ''; this.text = ''; this.at = -1; }

    draw(el: HTMLElement, parts: Array<() => void>, label: string, likely: readonly Choice[]): void {
        const t = this.t;
        if (label !== this.label) { this.reset(); this.label = label; }
        const named = t.nameFor.replace('{label}', () => label);
        const box = el.createDiv({ cls: 'ai-organiser-names-at' });
        const id = `ai-organiser-names-at-list`;
        const input = box.createEl('input', { type: 'text', cls: 'ai-organiser-names-filter', attr: {
            placeholder: t.typeName, 'aria-label': named, 'data-control': nameFieldControl(label), maxlength: '100', autocomplete: 'off', role: 'combobox', 'aria-autocomplete': 'list', 'aria-controls': id,
        } });
        input.value = this.text;
        const list = box.createDiv({ cls: 'ai-organiser-names-options', attr: { id, role: 'listbox' } });
        nameContainer(list, named);
        const hint = box.createDiv({ cls: 'setting-item-description', attr: { id: `${id}-hint` } });
        input.setAttribute('aria-describedby', hint.id);
        let options: Choice[] = [];
        const pick = (c: Choice): void => {
            const typing = input.ownerDocument.activeElement === input;
            this.reset();
            this.host.pick(c, typing);
        };
        const mark = (): void => {
            const all = Array.from(list.children);
            all.forEach((o, i) => { o.setAttribute('aria-selected', String(i === this.at)); o.toggleClass('is-active', i === this.at); });
            const active = all[this.at];
            if (active) { input.setAttribute('aria-activedescendant', active.id); active.scrollIntoView?.({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
        };
        /** `again`: what is highlighted follows from what is typed now */
        const show = (again: boolean): void => {
            const found = this.text.trim() === '' ? null : this.host.search(this.text);
            const add = found?.filter((c) => c.add) ?? [];
            options = found === null ? [...likely] : [...found.filter((c) => !c.add).slice(0, MOST_FOUND), ...add];
            const enter = found === null ? undefined : enterPick(found);
            if (again) this.at = enter === undefined ? -1 : options.findIndex((c) => c.key === enter.key);
            if (this.at >= options.length) this.at = -1;
            list.empty();
            options.forEach((c, i) => {
                const o = list.createDiv({ cls: 'ai-organiser-names-option', text: c.add ? t.add.replace('{name}', () => c.name) : c.name, attr: { id: `${id}-${i}`, role: 'option', 'data-control': `option-${c.key}` } });
                // The field keeps the focus, and a phone its keyboard.
                o.addEventListener('mousedown', (e) => e.preventDefault());
                o.addEventListener('click', () => pick(c));
            });
            input.setAttribute('aria-expanded', String(options.length > 0));
            hint.setText(found !== null && enter === undefined ? t.closeOnly : '');
            mark();
        };
        parts.push(listen(input, 'input', () => { this.text = input.value; show(true); }));
        parts.push(listen(input, 'keydown', (e) => {
            if (e.isComposing) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                this.at = Math.max(Math.min(this.at + (e.key === 'ArrowDown' ? 1 : -1), options.length - 1), Math.min(0, options.length - 1));
                mark();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                // A key held down does not go on naming the next speakers.
                if (e.repeat) return;
                const c = options[this.at];
                if (c) pick(c); else if (this.text.trim() !== '') this.host.say(t.closeOnly);
            } else if (e.key === 'Escape' && (this.text !== '' || this.at >= 0)) {
                // The first Escape clears what was typed; the next one is the window's.
                e.preventDefault();
                e.stopPropagation();
                this.text = '';
                input.value = '';
                show(true);
            }
        }));
        show(false);
    }
}
