/**
 * The person picker inside a review row: "Raise with…". Names first (the people who were at the meeting, without the person's own names), then a
 * search over all people. A name that matches one note is acted on at once; one that matches none, or several, leads to one question. The picker
 * knows names and notes and nothing else: what is done with the choice is the caller's.
 */
import type { PersonEntry, PersonIndex } from '../../services/rhythm/personNotes';
import { searchPeople, stepForName } from '../../services/rhythm/raiseChoices';
import type { RaiseTarget } from '../../services/rhythm/raiseFlow';
import { listen } from '../utils/domUtils';

export interface PickerText {
    label: string; present: string; searchLabel: string; whichNote: string; several: string; makeNote: string; useNote: string; cancel: string; noPeople: string; nameLabel: string;
}

export interface PersonPickerOptions {
    text: PickerText;
    index: PersonIndex;
    present: readonly string[];
    /** `name`: what the person typed or tapped, so the row can say whom it is about */
    onChoose(target: RaiseTarget, name: string): void;
    onCancel(): void;
}

const fill = (s: string, name: string): string => s.replace('{name}', () => name);

/** Unique per picker, so two open never share an id. */
let pickerDrawing = 0;

/** Draws the picker into `host`; the returned function removes its listeners. */
export function renderPersonPicker(host: HTMLElement, o: PersonPickerOptions): () => void {
    const labelId = `ai-organiser-person-picker-${++pickerDrawing}`;
    const cleanups: Array<() => void> = [];
    const button = (parent: HTMLElement, label: string, onClick: () => void, cls = ''): HTMLButtonElement => {
        const b = parent.createEl('button', { text: label, ...(cls ? { cls } : {}) });
        cleanups.push(listen(b, 'click', onClick));
        return b;
    };
    const root = host.createDiv({ cls: 'ai-organiser-person-picker', attr: { role: 'group', 'aria-labelledby': labelId } });
    // The name of the group is read from a hidden line, not an aria-label, which Obsidian would show as a hint box over the whole picker.
    root.createSpan({ text: o.text.label, cls: 'ai-organiser-visually-hidden', attr: { id: labelId } });
    let body: HTMLElement = root.createDiv();

    const reset = (): HTMLElement => { body.remove(); body = root.createDiv(); return body; };
    const cancel = (el: HTMLElement): void => { button(el.createDiv({ cls: 'ai-organiser-person-picker-actions' }), o.text.cancel, () => o.onCancel()); };
    const note = (p: PersonEntry): string => (p.folder ? `${p.name} (${p.folder})` : p.name);

    const first = (): void => {
        const el = reset();
        if (o.present.length > 0) {
            el.createDiv({ cls: 'setting-item-description', text: o.text.present });
            const list = el.createDiv({ cls: 'ai-organiser-person-picker-list' });
            for (const name of o.present) button(list, name, () => choose(name));
        } else if (o.index.people.length === 0) el.createDiv({ cls: 'setting-item-description', text: o.text.noPeople });
        const search = el.createEl('input', { type: 'text', attr: { 'aria-label': o.text.searchLabel, placeholder: o.text.searchLabel } });
        const results = el.createDiv({ cls: 'ai-organiser-person-picker-list' });
        // One listener for the results, however often they are drawn again: typing keeps no old buttons or callbacks.
        let actions: Array<() => void> = [];
        cleanups.push(listen(results, 'click', (e) => {
            const at = (e.target as HTMLElement).closest('button')?.dataset.at;
            if (at !== undefined) actions[Number(at)]?.();
        }));
        cleanups.push(listen(search, 'input', () => {
            results.empty();
            actions = [];
            const add = (label: string, fn: () => void): void => { results.createEl('button', { text: label, attr: { 'data-at': String(actions.length) } }); actions.push(fn); };
            const typed = search.value;
            for (const p of searchPeople(o.index, typed)) add(note(p), () => o.onChoose({ path: p.path }, p.name));
            // A name nobody has a note for yet can be made from what was typed.
            if (typed.trim() !== '' && stepForName(o.index, typed).kind !== 'found') add(fill(o.text.makeNote, typed.trim()), () => choose(typed));
        }));
        // Enter chooses what was typed, as a name.
        cleanups.push(listen(search, 'keydown', (e) => { if (e.key === 'Enter' && search.value.trim() !== '') { e.preventDefault(); choose(search.value); } }));
        cancel(el);
    };

    const choose = (name: string): void => {
        const step = stepForName(o.index, name);
        if (step.kind === 'found') { o.onChoose({ path: step.person.path }, name.trim()); return; }
        const el = reset();
        if (step.kind === 'ambiguous') {
            el.createDiv({ text: fill(o.text.several, step.name), attr: { role: 'status' } });
            const list = el.createDiv({ cls: 'ai-organiser-person-picker-list' });
            // The name is in both notes already, so nothing is added to either.
            for (const p of step.candidates) button(list, note(p), () => o.onChoose({ path: p.path }, step.name));
            cancel(el);
            return;
        }
        el.createDiv({ text: fill(o.text.whichNote, step.name), attr: { role: 'status' } });
        const candidates = [...step.sameFirstName, ...step.others].slice(0, 50);
        // "Use this note for <name>" is offered only together with notes to use: with none it would be a box that does nothing.
        let box: HTMLInputElement | null = null;
        if (candidates.length > 0) {
            const alias = el.createEl('label', { cls: 'ai-organiser-person-picker-alias' });
            box = alias.createEl('input', { type: 'checkbox' });
            alias.createSpan({ text: ` ${fill(o.text.useNote, step.name)}` });
        }
        const list = el.createDiv({ cls: 'ai-organiser-person-picker-list' });
        for (const p of candidates) {
            button(list, note(p), () => o.onChoose(box?.checked ? { path: p.path, alias: step.name } : { path: p.path }, step.name));
        }
        button(list, fill(o.text.makeNote, step.make), () => o.onChoose({ newName: step.make }, step.make), 'mod-cta');
        cancel(el);
    };

    first();
    return () => { for (const c of cleanups.splice(0)) c(); root.remove(); };
}
