/**
 * The field at the chosen speaker: a few likely people before anything is typed, then what the search finds. What is highlighted is what
 * Enter picks; a merely close match is never highlighted by itself. It keeps what is being typed when the window is drawn again.
 */
import type { Translations } from '../../i18n/types';
import { listen, nameContainer } from '../utils/domUtils';
import { enterPick, type Choice, type Found } from './PeopleChips';

/** All of them scroll and can be reached with the arrow keys; more than this many ask for another letter. */
const MOST_FOUND = 60;

export interface NameFieldHost {
    /** Who the typed text finds, best first, with Add at the end */
    search(text: string): Found[];
    /** `typing`: the field had the focus, so the next one gets it too. False: not now, and what was typed stays */
    pick(c: Choice, typing: boolean): boolean;
    say(text: string): void;
    /** Escape asks `first` until the returned function is called; the window closes only when that had nothing to clear */
    holdEscape(first: () => boolean): () => void;
}

export const nameFieldControl = (label: string): string => `name-${label}`;

export class SpeakerNameField {
    private label = '';
    private text = '';
    /** The person highlighted with the arrow keys: it stays on them when others arrive, and goes when they do */
    private marked: string | null = null;

    constructor(private readonly t: Translations['meetingNames'], private readonly host: NameFieldHost) {}

    /** Another meeting: nothing is being typed. */
    reset(): void { this.label = ''; this.text = ''; this.marked = null; }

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
        let at = -1;
        const pick = (c: Choice): void => {
            const typing = input.ownerDocument.activeElement === input;
            const { label, text, marked } = this;
            this.reset();
            if (!this.host.pick(c, typing)) Object.assign(this, { label, text, marked });
        };
        const mark = (): void => {
            const all = Array.from(list.children);
            all.forEach((o, i) => { o.setAttribute('aria-selected', String(i === at)); o.toggleClass('is-active', i === at); });
            const active = all[at];
            if (active) { input.setAttribute('aria-activedescendant', active.id); active.scrollIntoView?.({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
        };
        const show = (): void => {
            const found = this.text.trim() === '' ? null : this.host.search(this.text);
            const add = found?.filter((c) => c.add) ?? [];
            options = found === null ? [...likely] : [...found.filter((c) => !c.add).slice(0, MOST_FOUND), ...add];
            const enter = found === null ? undefined : enterPick(found);
            const place = (key: string | undefined): number => options.findIndex((c) => c.key === key);
            at = this.marked === null ? -1 : place(this.marked);
            if (at < 0) { this.marked = null; at = place(enter?.key); }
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
        parts.push(listen(input, 'input', () => { this.text = input.value; this.marked = null; show(); }));
        parts.push(listen(input, 'keydown', (e) => {
            if (e.isComposing) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                at = Math.max(Math.min(at + (e.key === 'ArrowDown' ? 1 : -1), options.length - 1), Math.min(0, options.length - 1));
                this.marked = options[at]?.key ?? null;
                mark();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                // A key held down does not go on naming the next speakers.
                if (e.repeat) return;
                const c = options[at];
                if (c) pick(c); else if (this.text.trim() !== '') this.host.say(t.closeOnly);
            }
        }));
        // The first Escape clears what was typed; the next one is the window's.
        const clear = (): boolean => {
            if (this.text === '' && at < 0) return false;
            this.text = '';
            this.marked = null;
            input.value = '';
            show();
            return true;
        };
        let release: (() => void) | null = null;
        const letGo = (): void => { release?.(); release = null; };
        parts.push(listen(input, 'focus', () => { release ??= this.host.holdEscape(clear); }), listen(input, 'blur', letGo), letGo);
        show();
    }
}
