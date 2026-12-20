// @vitest-environment happy-dom
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { renderPersonPicker } from '../src/ui/components/PersonPicker';
import { renderRaisedRow } from '../src/ui/components/RaisedRow';
import { buildPersonIndex, type PersonEntry } from '../src/services/rhythm/personNotes';
import { en } from '../src/i18n/en';

beforeAll(() => installObsidianDomShims());

const person = (path: string, aliases: string[] = []): PersonEntry => ({ path, name: path.split('/').pop()!.replace(/\.md$/, ''), aliases, folder: path.slice(0, path.lastIndexOf('/')) });
const index = buildPersonIndex([person('5 People/Anna Berg.md', ['Anna']), person('5 People/Ben Olsen.md'), person('5 People/Cara.md', ['Sam']), person('5 People/Team/Dan.md', ['Sam'])]);
const r = en.rhythm;
const text = { label: r.raisePickerLabel, present: r.raisePresent, searchLabel: r.raiseSearchLabel, whichNote: r.raiseWhichNote, several: r.raiseSeveral, makeNote: r.raiseMakeNote, useNote: r.raiseUseNote, cancel: r.raiseCancel, noPeople: r.raiseNoPeople, nameLabel: r.raiseNameLabel };
const labels = (el: HTMLElement): string[] => Array.from(el.querySelectorAll('button')).map((b) => b.textContent ?? '');
const click = (el: HTMLElement, label: string): void => { (Array.from(el.querySelectorAll('button')).find((b) => b.textContent === label) as HTMLButtonElement).click(); };

function open(present: string[]) {
    const host = document.createElement('div');
    const chosen: Array<[unknown, string]> = [];
    const cancelled = vi.fn();
    const stop = renderPersonPicker(host, { text, index, present, onChoose: (t, n) => chosen.push([t, n]), onCancel: cancelled });
    return { host, chosen, cancelled, stop };
}

describe('person picker', () => {
    it('names of the people who were there come first; one exact note is chosen at once', () => {
        const { host, chosen } = open(['Anna', 'Ben Olsen']);
        expect(labels(host)).toEqual(['Anna', 'Ben Olsen', en.rhythm.raiseCancel]);
        click(host, 'Anna');
        expect(chosen).toEqual([[{ path: '5 People/Anna Berg.md' }, 'Anna']]);
    });

    it('the search field has an accessible name, and finds people by name or alias', () => {
        const { host, chosen } = open([]);
        const input = host.querySelector('input[type="text"]') as HTMLInputElement;
        expect(input.getAttribute('aria-label')).toBe(r.raiseSearchLabel);
        input.value = 'ols';
        input.dispatchEvent(new Event('input'));
        expect(labels(host)).toContain('Ben Olsen (5 People)');
        click(host, 'Ben Olsen (5 People)');
        expect(chosen[0][0]).toEqual({ path: '5 People/Ben Olsen.md' });
    });

    it('two notes with the alias: asked, both listed with their folders, none chosen, nothing added to either', () => {
        const { host, chosen } = open(['Sam']);
        click(host, 'Sam');
        expect(chosen).toEqual([]);
        expect(host.textContent).toContain('More than one note answers to Sam.');
        expect(labels(host)).toEqual(['Cara (5 People)', 'Dan (5 People/Team)', en.rhythm.raiseCancel]);
        expect(host.querySelector('input[type="checkbox"]')).toBeNull();
        click(host, 'Dan (5 People/Team)');
        expect(chosen).toEqual([[{ path: '5 People/Team/Dan.md' }, 'Sam']]);
    });

    it('no note: asked, same first name first, Make a note, the alias box is off; ticked it adds the name as an alias', () => {
        const { host, chosen } = open(['Anna Lund']);
        click(host, 'Anna Lund');
        expect(host.textContent).toContain("Which note is Anna Lund's?");
        const list = labels(host);
        expect(list[0]).toBe('Anna Berg (5 People)');
        expect(list).toContain('Make a note for Anna Lund');
        const box = host.querySelector('input[type="checkbox"]') as HTMLInputElement;
        expect(box.checked).toBe(false);
        click(host, 'Anna Berg (5 People)');
        expect(chosen[0][0]).toEqual({ path: '5 People/Anna Berg.md' });
        box.checked = true;
        click(host, 'Anna Berg (5 People)');
        expect(chosen[1][0]).toEqual({ path: '5 People/Anna Berg.md', alias: 'Anna Lund' });
    });

    it('with no note to use the alias box is not shown', () => {
        const host = document.createElement('div');
        const empty = buildPersonIndex([]);
        renderPersonPicker(host, { text, index: empty, present: ['Eli Strand'], onChoose: () => undefined, onCancel: () => undefined });
        click(host, 'Eli Strand');
        expect(host.querySelector('input[type="checkbox"]')).toBeNull();
        expect(host.textContent).not.toContain('Use this note for');
        expect(labels(host)).toContain('Make a note for Eli Strand');
    });

    it('Make a note for a name asks for a new note', () => {
        const { host, chosen } = open(['Eli Strand']);
        click(host, 'Eli Strand');
        click(host, 'Make a note for Eli Strand');
        expect(chosen).toEqual([[{ newName: 'Eli Strand' }, 'Eli Strand']]);
    });

    it('Cancel and clean-up', () => {
        const { host, cancelled, stop } = open(['Anna']);
        click(host, en.rhythm.raiseCancel);
        expect(cancelled).toHaveBeenCalled();
        stop();
        expect(host.querySelector('.ai-organiser-person-picker')).toBeNull();
    });
});

describe('raised row', () => {
    const laterText = { later: 'Later', tomorrow: 'Tomorrow', nextWeek: 'Next week', pick: 'Pick', pickLabel: 'Pick a day', pickConfirm: 'Set' };
    const base = { status: "On Anna's agenda, not sent to Google Tasks", undoLabel: r.raiseUndo, nextLabel: r.raiseNextMeeting, laterText, choices: { tomorrow: '2026-12-21', nextWeek: '2026-12-27' }, min: '2026-12-21' };
    it('says where the matter is in a status region, and offers Next meeting and Undo', () => {
        const host = document.createElement('div');
        const undo = vi.fn(); const next = vi.fn();
        renderRaisedRow(host, { ...base, offerNext: true, onUndo: undo, onNext: next });
        expect(host.querySelector('[role="status"]')?.textContent).toBe("On Anna's agenda, not sent to Google Tasks");
        expect(labels(host)).toEqual([r.raiseNextMeeting, r.raiseUndo]);
        click(host, r.raiseUndo);
        expect(undo).toHaveBeenCalledTimes(1);
        click(host, r.raiseNextMeeting);
        click(host, 'Tomorrow');
        expect(next).toHaveBeenCalledWith('2026-12-21');
    });
    it('no Next meeting when the person already has a date; hiding it afterwards removes it', () => {
        const host = document.createElement('div');
        const h = renderRaisedRow(host, { ...base, offerNext: false, onUndo: () => undefined, onNext: () => undefined });
        expect(labels(host)).toEqual([r.raiseUndo]);
        const host2 = document.createElement('div');
        const h2 = renderRaisedRow(host2, { ...base, offerNext: true, onUndo: () => undefined, onNext: () => undefined });
        h2.hideNext();
        expect(labels(host2)).toEqual([r.raiseUndo]);
        h.setBusy(true);
        expect((host.querySelector('button') as HTMLButtonElement).disabled).toBe(true);
    });
});

import { renderActionRow } from '../src/ui/components/ActionRow';
describe('rows with a detail of several lines', () => {
    it('are drawn as separate lines; a one-line detail is one element, as before', () => {
        const host = document.createElement('ul');
        renderActionRow(host, { title: 'T', detail: 'one\ntwo\nthree', actions: [] });
        renderActionRow(host, { title: 'U', detail: 'single', actions: [] });
        const [a, b] = Array.from(host.querySelectorAll('li'));
        expect(Array.from(a.querySelectorAll('.setting-item-description')).map((e) => e.textContent)).toEqual(['one', 'two', 'three']);
        expect(Array.from(b.querySelectorAll('.setting-item-description')).map((e) => e.textContent)).toEqual(['single']);
    });
});
