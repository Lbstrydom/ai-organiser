// @vitest-environment happy-dom
/**
 * The naming window over the real service: what a click does, what each button says and does, and that closing it decides nothing. All
 * names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(t: string): void { this.modalEl.setAttribute('data-title', t); }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { if (!this.modalEl.isConnected) return; this.modalEl.remove(); this.onClose(); }
    }
    class ButtonComponent {
        buttonEl = document.createElement('button');
        constructor(parent: HTMLElement) { parent.append(this.buttonEl); }
        setButtonText(t: string): this { this.buttonEl.textContent = t; return this; }
        onClick(fn: () => void): this { this.buttonEl.addEventListener('click', fn); return this; }
        setCta(): this { return this; }
        setDisabled(d: boolean): this { this.buttonEl.disabled = d; return this; }
    }
    return { ...real, ButtonComponent, requestUrl: vi.fn(), Modal: DomModal, setIcon: vi.fn(), setTooltip: vi.fn() };
});
vi.mock('../src/ui/modals/ConfirmationModal', () => ({ confirmWithModal: vi.fn(async () => true) }));
vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...(await orig<object>()), noticeWithAction: vi.fn() }));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { ok } from '../src/core/result';
import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { MeetingNamesModal } from '../src/ui/modals/MeetingNamesModal';
import { PlaudPickerModal } from '../src/ui/modals/PlaudPickerModal';
import { plural } from '../src/utils/plural';
import { en } from '../src/i18n/en';
import { playSample } from '../src/ui/components/playSample';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { TWO_SPEAKERS, computer, copy, launch, model, owner, resetModel, rest, seedMeeting, type Computer, importer, launcher, know } from './helpers/meetingNamesWorld';
import { idOf } from './helpers/testUtils';
import { mockNotices } from './mocks/obsidian';
import type { Scope } from './mocks/obsidian';

installObsidianDomShims();
// The first test also loads the whole pipeline
vi.setConfig({ testTimeout: 30_000 });

const running: PlaudRuntime[] = [];
const windows: MeetingNamesModal[] = [];
const HELD = { stage: 'kept-out', code: 'meeting-names-waiting' } as const;
const go = launcher(running);
const settle = async (...r: PlaudRuntime[]): Promise<void> => { await new Promise((res) => setTimeout(res, 320)); await rest(...r); };
const show = async (c: Computer, r: PlaudRuntime, only: string | null = null): Promise<MeetingNamesModal> => { const w = new MeetingNamesModal(c.plugin.app, c.plugin, r.names, only); windows.push(w); w.open(); await settle(r); return w; };
const text = (w: MeetingNamesModal): string => w.contentEl.textContent ?? '';
const buttons = (w: MeetingNamesModal): HTMLButtonElement[] => Array.from(w.contentEl.querySelectorAll('button'));
const button = (w: MeetingNamesModal, name: string | RegExp): HTMLButtonElement => {
    const found = buttons(w).find((b) => (typeof name === 'string' ? b.textContent === name : name.test(b.textContent ?? '')));
    if (!found) throw new Error(`no button ${String(name)} in: ${buttons(w).map((b) => b.textContent).join(' | ')}`);
    return found;
};
const slot = (w: MeetingNamesModal, label: string): string => w.contentEl.querySelector(`[data-slot="${label}"]`)?.textContent ?? '';
const filter = (w: MeetingNamesModal): HTMLInputElement => w.contentEl.querySelector('input[type="text"]')!;
const type = (w: MeetingNamesModal, value: string): void => { const f = filter(w); f.value = value; f.dispatchEvent(new Event('input')); };
/** What the field at the speaker offers */
const options = (w: MeetingNamesModal): string[] => Array.from(w.contentEl.querySelectorAll('[role="option"]')).map((o) => o.textContent ?? '');
const option = (w: MeetingNamesModal, name: string | RegExp): HTMLElement => {
    const found = Array.from(w.contentEl.querySelectorAll<HTMLElement>('[role="option"]')).find((o) => (typeof name === 'string' ? o.textContent === name : name.test(o.textContent ?? '')));
    if (!found) throw new Error(`no option ${String(name)} in: ${options(w).join(' | ')}`);
    return found;
};
const highlighted = (w: MeetingNamesModal): string | undefined => w.contentEl.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? undefined;
const key = (el: HTMLElement, k: string): void => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); };
const speaker = (w: MeetingNamesModal, name: string): void => { w.contentEl.querySelector(`[data-control="speaker-${name}"]`)!.dispatchEvent(new Event('change')); };
const note = (c: Computer, n: number): string => c.files.get(c.journal()[`rec${n}`].notePath)!;

beforeEach(() => { resetModel(); });
afterEach(() => { for (const w of windows.splice(0)) w.close(); for (const r of running.splice(0)) r.stop(); vi.restoreAllMocks(); });

describe('naming', () => {
    it('a speaker, then a person, then the next meeting; the first note has the names', async () => {
        const c = importer();
        await seedMeeting(c, 3);
        const r = await go(c);
        await know(r, 3, ['Anna Berg', 'Bo Lund']);
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        r.stop();
        const again = await go(c);
        const w = await show(c, again);
        expect(w.contentEl.querySelector('h3')?.textContent).toBe('Names: 1 of 2');
        // Opened at the first speaker without a name, already chosen.
        expect((document.activeElement as HTMLElement).dataset.control).toBe('name-Speaker 1');
        expect(text(w)).toContain('A click names Speaker 1.');
        button(w, 'Anna Berg').click();
        speaker(w, 'Speaker 2');
        button(w, 'Bo Lund').click();
        expect([slot(w, 'Speaker 1'), slot(w, 'Speaker 2')]).toEqual(['Anna Berg', 'Bo Lund']);
        expect([button(w, 'Anna Berg'), button(w, 'Bo Lund')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'true']);
        button(w, 'Confirm').click();
        await settle(again);
        expect(w.contentEl.querySelector('h3')?.textContent).toBe('Names: 2 of 2');
        expect(note(c, 1)).toContain('### Anna Berg');
        expect(note(c, 2)).not.toContain('Actions');
        expect(slot(w, 'Speaker 1')).toBe('No name yet');
    });

    it('a name is the whole text of its button: no number about a person anywhere', async () => {
        const c = importer();
        for (const n of [1, 2, 3, 4, 5, 6]) await seedMeeting(c, n);
        const r = await go(c);
        for (const n of [1, 2, 3, 4, 5]) await know(r, n, ['Anna Berg']);
        const w = await show(c, r);
        const b = button(w, 'Anna Berg');
        expect([b.textContent, b.getAttribute('aria-label'), b.getAttribute('title')]).toEqual(['Anna Berg', null, null]);
    });

    it('typing filters and adds; Enter takes the first result and empties the field; a clicked person can be taken back', async () => {
        const c = importer({ meetingKnownPeople: ['Zed Old'] });
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        expect(text(w)).toContain('Seen before');
        speaker(w, 'Speaker 1');
        type(w, 'Carl Dahl');
        option(w, /^Add .Carl Dahl.$/).click();
        expect(slot(w, 'Speaker 1')).toBe('Carl Dahl');
        expect(button(w, 'Carl Dahl').getAttribute('aria-pressed')).toBe('true');
        speaker(w, 'Speaker 2');
        type(w, 'zed');
        key(filter(w), 'Enter');
        expect(slot(w, 'Speaker 2')).toBe('Zed Old');
        expect(filter(w).value).toBe('');
        button(w, 'Clear').click();
        expect(slot(w, 'Speaker 1')).toBe('No name yet');
        button(w, 'Confirm').click();
        await settle(r);
        // Cleared from the only speaker they had: not there, and nobody to keep
        expect(r.names.people(null).map((p) => p.name)).toEqual(['Zed Old']);
        expect(note(c, 1)).not.toContain('### Carl Dahl');
    });

    it('works from the keyboard: arrows move through the people and back to the field', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        const r = await go(c);
        await know(r, 1, ['Anna Berg', 'Bo Lund']);
        const w = await show(c, r);
        // With "Someone else" chosen the field stands over the people.
        speaker(w, 'none');
        key(filter(w), 'ArrowDown');
        expect(document.activeElement?.textContent).toBe('Anna Berg');
        key(document.activeElement as HTMLElement, 'ArrowRight');
        expect(document.activeElement?.textContent).toBe('Bo Lund');
        (document.activeElement as HTMLElement).click();
        expect(document.activeElement?.getAttribute('aria-pressed')).toBe('true');
        // Still inside the window after it was drawn again
        expect(document.activeElement?.textContent).toBe('Bo Lund');
        key(document.activeElement as HTMLElement, 'ArrowLeft');
        key(document.activeElement as HTMLElement, 'ArrowLeft');
        key(document.activeElement as HTMLElement, 'ArrowLeft');
        expect(document.activeElement).toBe(filter(w));
    });

    it('clicking who was there names no speaker, in whatever order', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        speaker(w, 'none');
        for (const name of ['Dora Falk', 'Gus Holm']) { type(w, name); key(filter(w), 'Enter'); }
        expect([slot(w, 'Speaker 1'), slot(w, 'Speaker 2')]).toEqual(['No name yet', 'No name yet']);
        // "Also there" stays one click away after a speaker was named.
        speaker(w, 'Speaker 2');
        button(w, 'Gus Holm').click();
        speaker(w, 'none');
        type(w, 'Eva Lind');
        key(filter(w), 'Enter');
        expect([slot(w, 'Speaker 1'), slot(w, 'Speaker 2')]).toEqual(['No name yet', 'Gus Holm']);
        expect(['Dora Falk', 'Gus Holm', 'Eva Lind'].map((n) => button(w, n).getAttribute('aria-pressed'))).toEqual(['true', 'true', 'true']);
    });

    it('with "Also there" chosen a click only says that the person was there', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        const also = w.contentEl.querySelector<HTMLInputElement>('[data-control="speaker-none"]')!;
        also.checked = true;
        also.dispatchEvent(new Event('change'));
        type(w, 'Dora Falk');
        key(filter(w), 'Enter');
        expect([slot(w, 'Speaker 1'), slot(w, 'Speaker 2')]).toEqual(['No name yet', 'No name yet']);
        button(w, 'Confirm').click();
        await settle(r);
        expect(model.calls.minutes[0].participants).toContain('Dora Falk');
    });
});

describe('a person who loses their speaker', () => {
    const START = ['Anna Berg', 'Gus Holm'];
    const select = (w: MeetingNamesModal, speaker: string): void => { w.contentEl.querySelector(`[data-control="speaker-${speaker}"]`)!.dispatchEvent(new Event('change')); };
    const add = (w: MeetingNamesModal, name: string): void => { type(w, name); key(filter(w), 'Enter'); };
    const clear = (w: MeetingNamesModal, speaker: string): void => w.contentEl.querySelector<HTMLButtonElement>(`[data-control="clear-${speaker}"]`)!.click();
    const pressed = (w: MeetingNamesModal, name: string): string | null => button(w, name).getAttribute('aria-pressed');
    const said = (w: MeetingNamesModal): string => w.contentEl.querySelector('[aria-live]')!.textContent ?? '';
    const confirm = async (w: MeetingNamesModal, r: PlaudRuntime): Promise<string[]> => {
        button(w, 'Confirm').click();
        await settle(r);
        await settle(r);
        const v = await r.names.open(idOf(1));
        if (!v.ok) throw new Error(v.error);
        return v.value.current!.present.map((p) => p.name).sort();
    };
    /** A finished note with Anna and Gus as its speakers, opened again */
    const finished = async (one = START[0], two = START[1], present: string[] = []): Promise<{ c: Computer; r: PlaudRuntime; w: MeetingNamesModal }> => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const v = await r.names.open(idOf(1));
        if (!v.ok) throw new Error(v.error);
        const labels = [one, two].map((name, i) => ({ label: `Speaker ${i + 1}`, person: { name } }));
        expect((await r.names.answer(idOf(1), 'named', { labels, present: present.map((name) => ({ name })) }, v.value.basis)).ok).toBe(true);
        await rest(r);
        return { c, r, w: await show(c, r, idOf(1)) };
    };

    it('by Clear: not there any more, in the window, aloud and in the rewritten note', async () => {
        const { c, r, w } = await finished();
        clear(w, 'Speaker 1');
        expect([pressed(w, 'Anna Berg'), said(w)]).toEqual(['false', `Anna Berg: ${en.meetingNames.notPresent}`]);
        clear(w, 'Speaker 2');
        select(w, 'Speaker 1');
        add(w, 'Di Falk');
        select(w, 'none');
        add(w, 'Fay Lund');
        expect(await confirm(w, r)).toEqual(['Di Falk', 'Fay Lund']);
        expect(model.calls.minutes.slice(-1)[0].participants).not.toMatch(/Anna|Gus/);
        expect(note(c, 1)).not.toMatch(/Anna|Gus/);
    });

    it('by someone else in their place: not there any more, and both are said', async () => {
        const { r, w } = await finished();
        select(w, 'Speaker 1');
        add(w, 'Di Falk');
        expect([pressed(w, 'Anna Berg'), said(w)]).toEqual(['false', `Speaker 1: Di Falk. Anna Berg: ${en.meetingNames.notPresent}`]);
        expect(await confirm(w, r)).toEqual(['Di Falk', 'Gus Holm']);
    });

    it('by a second click on them: not there any more', async () => {
        const { r, w } = await finished();
        select(w, 'Speaker 1');
        button(w, 'Anna Berg').click();
        expect([slot(w, 'Speaker 1'), pressed(w, 'Anna Berg'), said(w)]).toEqual(['No name yet', 'false', `Anna Berg: ${en.meetingNames.notPresent}`]);
        expect(await confirm(w, r)).toEqual(['Gus Holm']);
    });

    it('with another speaker left they stay, until the last one goes', async () => {
        const { r, w } = await finished('Anna Berg', 'Anna Berg');
        clear(w, 'Speaker 1');
        expect([pressed(w, 'Anna Berg'), said(w)]).toEqual(['true', `Anna Berg: ${en.meetingNames.present}`]);
        clear(w, 'Speaker 2');
        expect(pressed(w, 'Anna Berg')).toBe('false');
        add(w, 'Anna Berg');
        expect(await confirm(w, r)).toEqual(['Anna Berg']);
    });

    it('ticked under "Also there" by the person they stay, also when it was said in an earlier answer', async () => {
        const { r, w } = await finished(START[0], START[1], ['Dora Falk']);
        clear(w, 'Speaker 1');
        select(w, 'none');
        button(w, 'Anna Berg').click();
        select(w, 'Speaker 1');
        button(w, 'Anna Berg').click();
        select(w, 'Speaker 2');
        button(w, 'Dora Falk').click();
        clear(w, 'Speaker 1');
        clear(w, 'Speaker 2');
        expect([pressed(w, 'Anna Berg'), pressed(w, 'Dora Falk'), pressed(w, 'Gus Holm')]).toEqual(['true', 'true', 'false']);
        expect(said(w)).toBe(`Dora Falk: ${en.meetingNames.present}`);
        expect(await confirm(w, r)).toEqual(['Anna Berg', 'Dora Falk']);
    });

    it('a click under "Also there" on someone with a speaker takes both away', async () => {
        const { r, w } = await finished();
        select(w, 'none');
        button(w, 'Anna Berg').click();
        expect([slot(w, 'Speaker 1'), pressed(w, 'Anna Berg')]).toEqual(['No name yet', 'false']);
        expect(await confirm(w, r)).toEqual(['Gus Holm']);
    });
});

describe('suggestions and skipping', () => {
    it('no names found: says so where the person is looking, not above the fold', async () => {
        model.suggest = async () => ok([]);
        const c = importer({ meetingNameSpeakers: true });
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        const seen: string[] = [];
        const shown = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { seen.push(this.textContent ?? ''); });
        button(w, 'Suggest names').click();
        await settle(r);
        expect(seen.at(-1)).toContain('No names could be suggested.');
        shown.mockRestore();
    });

    it('says beside the button what is going on while names are looked up', async () => {
        let done = (): void => undefined;
        model.suggest = async () => { await new Promise<void>((res) => { done = res; }); return ok([]); };
        const c = importer({ meetingNameSpeakers: true });
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        expect(text(w)).not.toContain('Reading the conversation…');
        button(w, 'Suggest names').click();
        expect(button(w, 'Suggest names').parentElement?.textContent).toContain('Reading the conversation…');
        expect(w.contentEl.querySelector('[aria-live]')?.textContent).toBe('Reading the conversation…');
        await vi.waitFor(() => { done(); expect(text(w)).not.toContain('Reading the conversation…'); });
    });

    it('opens at the first speaker who has no name yet', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const v = await r.names.open(idOf(1));
        if (!v.ok) throw new Error(v.error);
        expect((await r.names.answer(idOf(1), 'named', { present: [], labels: [{ label: 'Speaker 1', person: { name: 'Anna Berg' } }] }, v.value.basis)).ok).toBe(true);
        await settle(r);
        const w = await show(c, r, idOf(1));
        expect(slot(w, 'Speaker 1')).toBe('Anna Berg');
        expect(w.contentEl.querySelector<HTMLInputElement>('[data-control="speaker-Speaker 2"]')?.checked).toBe(true);
    });

    const suggest = (): void => { model.suggest = async () => ok([{ label: 'Speaker 1', name: 'Marek', basis: 'addressed', quote: 'Thank you Marek', atMs: 90_000 }, { label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'Thank you Anna', atMs: 95_000 }]); };

    it('a suggestion is marked in words with its quote, its slot is empty, and Confirm does not take it', async () => {
        suggest();
        const c = importer({ meetingNameSpeakers: true });
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        expect(text(w)).toContain('Suggested: Marek');
        expect(text(w)).toContain('Thank you Marek');
        expect(slot(w, 'Speaker 1')).toBe('No name yet');
        button(w, 'Confirm').click();
        await settle(r);
        expect(note(c, 1)).not.toContain('Marek');
        expect(r.names.people(null)).toEqual([]);
    });

    it('Use puts it in the slot, and Confirm then keeps the person', async () => {
        suggest();
        const c = importer({ meetingNameSpeakers: true });
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        buttons(w).filter((b) => b.textContent === 'Use')[0].click();
        expect(slot(w, 'Speaker 1')).toBe('Marek');
        button(w, 'Confirm').click();
        await settle(r);
        expect(r.names.people(null).map((p) => p.name)).toEqual(['Marek']);
    });

    it('Use suggested names says which names and that nobody is kept; Skip says what the summary will show', async () => {
        suggest();
        const c = importer({ meetingNameSpeakers: true });
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        const r = await go(c);
        await r.names.whenAsked();
        const w = await show(c, r);
        expect(text(w)).toContain('Speaker 1: Marek, Speaker 2: Anna. They are not added to your people.');
        expect(text(w)).toContain('The summary will say Speaker 1, Speaker 2.');
        button(w, 'Use suggested names').click();
        await settle(r);
        expect(note(c, 1)).toContain('### Marek');
        expect(r.names.people(null)).toEqual([]);
        button(w, 'Skip').click();
        await settle(r);
        expect(note(c, 2)).not.toContain('Marek');
        expect(model.calls.minutes[1].transcript).toContain('Speaker 1: Good morning');
    });

    it('after names are filled in at once, a speaker that is still without one is chosen for the next click', async () => {
        const c = importer({ meetingNameSpeakers: true });
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        // What "Use all clear matches" does with the names of a call transcript that names one of the two speakers.
        (w as unknown as { fillIn(n: Array<[string, string]>): void }).fillIn([['Speaker 1', 'Marek']]);
        type(w, 'Maren Holm');
        key(filter(w), 'Enter');
        expect([slot(w, 'Speaker 1'), slot(w, 'Speaker 2')]).toEqual(['Marek', 'Maren Holm']);
    });

    it('Use suggested names after a name was chosen fills in the rest, keeps the choice and waits for Confirm', async () => {
        suggest();
        const c = importer({ meetingNameSpeakers: true });
        await seedMeeting(c, 1);
        const r = await go(c);
        await r.names.whenAsked();
        const w = await show(c, r);
        type(w, 'Maren Holm');
        key(filter(w), 'Enter');
        expect(slot(w, 'Speaker 1')).toBe('Maren Holm');
        expect(text(w)).toContain('Speaker 2: Anna. Fills in the speakers without a name. Your own choices stay.');
        expect(text(w)).not.toContain('Speaker 1: Marek, Speaker 2');
        button(w, 'Use suggested names').click();
        await settle(r);
        expect([slot(w, 'Speaker 1'), slot(w, 'Speaker 2')]).toEqual(['Maren Holm', 'Anna']);
        // Nothing is left to suggest.
        expect(buttons(w).map((b) => b.textContent)).not.toContain('Use suggested names');
        expect(buttons(w).map((b) => b.textContent)).not.toContain('Suggest names');
        button(w, 'Confirm').click();
        await settle(r);
        expect(note(c, 1)).toContain('### Maren Holm');
        expect(note(c, 1)).not.toContain('Marek');
    });

    it('a due day with a wrong year gets the year of the meeting in the note', async () => {
        model.actions = (who) => [{ text: 'Send the figures', owner: who('00:08'), due_date: '2020-12-18' }, { text: 'Book the room', owner: who('00:08'), due_date: '2020-07-01' }];
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        button(w, 'Skip').click();
        await settle(r);
        expect(note(c, 1)).toContain('Send the figures [due:: 2026-12-18]');
        expect(note(c, 1)).toMatch(/Book the room \^aio/);
    });

    it('Skip all asks, then keeps the numbers in all of them', async () => {
        const c = importer();
        for (const n of [1, 2, 3]) await seedMeeting(c, n);
        const r = await go(c);
        const w = await show(c, r);
        button(w, 'Skip all').click();
        await settle(r);
        expect([1, 2, 3].map((n) => c.journal()[`rec${n}`].stage)).toEqual(['written', 'written', 'written']);
        expect(w.contentEl.isConnected).toBe(false);
        expect(r.names.counts().waiting).toBe(0);
    });
});

describe('what the window leaves alone and what it says', () => {
    it('closing decides nothing', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const before = c.writes.length;
        const w = await show(c, r);
        type(w, 'Anna Berg');
        key(filter(w), 'Enter');
        w.close();
        await settle(r);
        expect(r.names.counts()).toEqual({ waiting: 1, toCheck: 0 });
        expect(c.writes).toHaveLength(before);
        expect(r.names.people(null)).toEqual([]);
    });

    it('a failed save keeps the choices and says what to do', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        speaker(w, 'Speaker 1');
        type(w, 'Anna Berg');
        key(filter(w), 'Enter');
        c.failWrites.when = () => true;
        button(w, 'Confirm').click();
        await settle(r);
        expect(text(w)).toContain('The answer could not be saved.');
        expect(slot(w, 'Speaker 1')).toBe('Anna Berg');
        c.failWrites.when = null;
        button(w, 'Confirm').click();
        await settle(r);
        expect(note(c, 1)).toContain('### Anna Berg');
    });

    it('a double click saves once', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        const b = button(w, 'Skip');
        b.click();
        b.click();
        await settle(r);
        expect(model.calls.minutes).toHaveLength(1);
    });

    it('on another computer it says where the summary is written; two answers stand side by side', async () => {
        const a = importer({ plaudAutoProcess: false });
        await seedMeeting(a, 1, TWO_SPEAKERS, HELD);
        const ra = await go(a);
        const b = computer('bravo', { meetingNamesFirst: true, plaudImportDeviceId: a.settings.plaudImportDeviceId });
        await copy(a, b, null, () => true);
        const rb = await go(b);
        await know(ra, 1, ['Anna Berg']);
        const w = await show(b, rb);
        expect(text(w)).toContain('written on the computer that imports your recordings');
        speaker(w, 'Speaker 1');
        type(w, 'Anna Holm');
        key(filter(w), 'Enter');
        // The other answer arrives while the window is open: the choice stays, both are shown after Confirm
        await copy(a, b, rb);
        await settle(rb);
        expect(slot(w, 'Speaker 1')).toBe('Anna Holm');
        w.close();
        const seen = (await rb.names.open(idOf(1)));
        expect(seen.ok && seen.value.current?.present.map((p) => p.name)).toEqual(['Anna Berg']);
        // Answer on A again without having seen B's
        const va = await ra.names.open(idOf(1));
        if (!va.ok || !seen.ok) throw new Error('open');
        await rb.names.answer(idOf(1), 'named', { labels: [{ label: 'Speaker 1', person: { name: 'Anna Holm' } }], present: [] }, seen.value.basis);
        await ra.names.answer(idOf(1), 'labels', { labels: [], present: [] }, va.value.basis);
        await copy(a, b, rb);
        const two = await show(b, rb);
        expect(buttons(two).filter((x) => x.textContent === 'Use this one')).toHaveLength(2);
        expect(text(two)).toContain('Speaker 1: Anna Holm (differs)');
    });

    it('no recording here: no play button; with one, it plays from the first quote and goes on while a name is clicked', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const without = await show(c, r);
        expect(without.contentEl.querySelector('[data-testid="speaker-play-preview"]')).toBeNull();
        without.close();
        c.files.set('Audio/rec1.mp3', 'sound');
        const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
        const w = await show(c, r);
        const audio = w.contentEl.querySelector('audio')!;
        w.contentEl.querySelector<HTMLButtonElement>('[data-testid="speaker-play-preview"]')!.click();
        expect(play).toHaveBeenCalledTimes(1);
        expect(audio.src).toContain('rec1.mp3#t=0.00,5.00');
        pause.mockClear();
        type(w, 'Anna Berg');
        key(filter(w), 'Enter');
        expect(w.contentEl.querySelector('audio')).toBe(audio);
        expect(pause).not.toHaveBeenCalled();
        w.close();
        expect(pause).toHaveBeenCalled();
    });

    it('names with markup stay one safe name, and a very long turn gives no long quote', async () => {
        const c = importer();
        const LONG: TranscriptLine[] = [{ at: 0, speaker: 'Speaker 1', text: 'word '.repeat(4000) }, { at: 900, speaker: 'Speaker 2', text: 'Yes, that is what we agreed last week.' }];
        await seedMeeting(c, 1, LONG);
        const r = await go(c);
        const w = await show(c, r);
        for (const q of Array.from(w.contentEl.querySelectorAll('.ai-organiser-names-quote'))) expect((q.textContent ?? '').length).toBeLessThan(215);
        type(w, '[[Eve]] | <!-- x --> \n # Holm');
        key(filter(w), 'Enter');
        button(w, 'Confirm').click();
        await settle(r);
        expect(note(c, 1)).not.toMatch(/\[\[Eve|### .*[|<#]/);
        expect(r.names.people(null)[0].name).not.toMatch(/[[\]|<>]/);
    });

    it('nothing waiting: says so, and lists what waits for a computer', async () => {
        const c = importer({ plaudAutoProcess: false });
        await seedMeeting(c, 1, TWO_SPEAKERS, HELD);
        const r = await go(c);
        await know(r, 1, ['Anna Berg']);
        const w = await show(c, r);
        expect(text(w)).toContain('No meetings are waiting');
        expect(text(w)).toContain('when automatic processing is on again');
    });
});

describe('found by the code audit', () => {
    it('other speakers arrive while the window is open: who was there stays chosen, the labels are asked again', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        speaker(w, 'Speaker 1');
        type(w, 'Anna Berg');
        key(filter(w), 'Enter');
        expect(slot(w, 'Speaker 1')).toBe('Anna Berg');
        const p = c.journal().rec1.transcriptPath!;
        c.files.set(p, `${c.files.get(p)!.trimEnd()}\n[01:50] **Speaker 3:** I have one more question about the budget.\n`);
        c.tick(p);
        c.fire('modify', p);
        button(w, 'Confirm').click();
        await settle(r);
        expect(c.journal().rec1.stage).toBe('kept-out');
        expect([slot(w, 'Speaker 1'), slot(w, 'Speaker 3')]).toEqual(['No name yet', 'No name yet']);
        expect(button(w, 'Anna Berg').getAttribute('aria-pressed')).toBe('true');
    });

    it('a name that matches very many people can still be added', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        const r = await go(c);
        await know(r, 1, Array.from({ length: 45 }, (_, i) => `An Person ${i}`));
        const w = await show(c, r);
        speaker(w, 'Speaker 1');
        type(w, 'An');
        option(w, /^Add .An.$/).click();
        expect(slot(w, 'Speaker 1')).toBe('An');
    });
});

describe('a long list of people', () => {
    it('everyone can be reached with More, also beside someone just added and while filtering; the keyboard goes on from there', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        const r = await go(c);
        const chips = (w: MeetingNamesModal): string[] => Array.from(w.contentEl.querySelectorAll('.ai-organiser-names-person')).map((b) => b.textContent ?? '');
        await know(r, 1, Array.from({ length: 60 }, (_, i) => `An Person ${i + 10}`));
        const w = await show(c, r);
        expect(chips(w)).toHaveLength(60);
        expect(buttons(w).some((b) => b.textContent === 'More')).toBe(false);
        // Added last in the alphabet: it is beyond the first page, but it is not lost.
        type(w, 'Zed New');
        key(filter(w), 'Enter');
        expect(chips(w)).toHaveLength(60);
        button(w, 'More').click();
        expect(chips(w)).toHaveLength(61);
        expect(document.activeElement?.textContent).toBe(chips(w)[60]);
        w.close();
        await know(r, 1, Array.from({ length: 150 }, (_, i) => `An Person ${i + 10}`));
        const again = await show(c, r, idOf(2));
        speaker(again, 'none');
        type(again, 'An');
        expect(chips(again)).toHaveLength(121);
        button(again, 'More').click();
        expect(chips(again)).toHaveLength(151);
        expect(button(again, /^Add .An.$/)).toBeTruthy();
        // A pick clears the filter: the list starts with its first people again.
        (again.contentEl.querySelector('.ai-organiser-names-person') as HTMLElement).click();
        expect(chips(again)).toHaveLength(60);
    });
});

describe('a sample that cannot be played', () => {
    it('is silent: neither a refused playback nor a failing seek escapes', async () => {
        const escaped = vi.fn();
        process.on('unhandledRejection', escaped);
        try {
            const refusing = { currentTime: 0, play: () => Promise.reject(new Error('NotSupported')) };
            expect(() => playSample(refusing as never, 1000)).not.toThrow();
            const stuck = { set currentTime(_v: number) { throw new Error('no data'); }, play: vi.fn() };
            expect(() => playSample(stuck as never, 1000)).not.toThrow();
            await new Promise((r) => setTimeout(r, 20));
            expect(escaped).not.toHaveBeenCalled();
        } finally { process.off('unhandledRejection', escaped); }
    });
});

describe('after a name, the next speaker', () => {
    const checked = (w: MeetingNamesModal): string | undefined => w.contentEl.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.dataset.control;
    const said = (w: MeetingNamesModal): string => w.contentEl.querySelector('[aria-live]')!.textContent ?? '';

    it('is chosen and said, from the top again after the last; with all named nobody is; a changed name does not move on', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        const r = await go(c);
        await know(r, 1, ['Anna Berg', 'Bo Lund', 'Cleo Ray']);
        const w = await show(c, r);
        speaker(w, 'Speaker 2');
        button(w, 'Anna Berg').click();
        expect([checked(w), said(w)]).toEqual(['speaker-Speaker 1', 'Speaker 2: Anna Berg. Next: Speaker 1']);
        expect(text(w)).toContain('A click names Speaker 1.');
        button(w, 'Bo Lund').click();
        expect([checked(w), said(w)]).toEqual(['speaker-none', 'Speaker 1: Bo Lund']);
        expect(text(w)).toContain('A click marks who was there. To name a speaker, choose one below.');
        speaker(w, 'Speaker 1');
        button(w, 'Cleo Ray').click();
        expect([slot(w, 'Speaker 1'), checked(w)]).toEqual(['Cleo Ray', 'speaker-none']);
    });

    it('a button under the speaker keeps the focus at the speakers', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        speaker(w, 'Speaker 2');
        type(w, 'Dora Falk');
        key(filter(w), 'Enter');
        const chip = w.contentEl.querySelector<HTMLButtonElement>('[data-control^="give-"]')!;
        chip.focus();
        chip.click();
        // Nobody is left to name: the focus is on the speaker whose button it was.
        expect([slot(w, 'Speaker 1'), (document.activeElement as HTMLElement).dataset.control]).toEqual(['Dora Falk', 'speaker-Speaker 1']);
    });

    it('every choice in the window has a name of its own', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        const names = (): string[] => Array.from(w.contentEl.querySelectorAll('input[type="radio"]')).map((x) => x.getAttribute('aria-label') ?? '');
        expect(names()).toEqual(['Speaker 1: no name yet', 'Speaker 2: no name yet', 'Someone else who was there']);
        type(w, 'Mara Lind');
        key(filter(w), 'Enter');
        expect(names()[0]).toBe('Speaker 1: Mara Lind');
        for (const el of Array.from(w.contentEl.querySelectorAll('button, input, select, textarea'))) {
            const name = el.getAttribute('aria-label') ?? (el.tagName === 'BUTTON' ? el.textContent : el.closest('label')?.textContent);
            expect(name, el.outerHTML).toBeTruthy();
        }
    });
});

describe('Skip after some names', () => {
    it('keeps them, names only the others, and is not offered once all are named', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        type(w, 'Mara Lind');
        key(filter(w), 'Enter');
        expect(text(w)).toContain('The summary will say Speaker 2.');
        type(w, 'Gus Holm');
        key(filter(w), 'Enter');
        expect(buttons(w).map((b) => b.textContent)).not.toContain('Skip');
        w.contentEl.querySelector<HTMLButtonElement>('[data-control="clear-Speaker 2"]')!.click();
        button(w, 'Skip').click();
        await settle(r);
        expect(r.names.people(null).map((p) => p.name)).toEqual(['Mara Lind']);
        expect(note(c, 1)).toContain('### Mara Lind');
        expect(model.calls.minutes[0].transcript).toContain('Speaker 2: Yes');
    });
});

describe('suggestions follow the invite', () => {
    const heard = (): void => { model.suggest = async () => ok([{ label: 'Speaker 1', name: 'Marek', basis: 'addressed', quote: 'Thank you Marek', atMs: 90_000 }, { label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'Thank you Anna', atMs: 95_000 }]); };
    const invite = async (w: MeetingNamesModal, r: PlaudRuntime, names: string): Promise<void> => {
        const field = w.contentEl.querySelector<HTMLTextAreaElement>('[data-control="invite-text"]')!;
        field.value = names;
        field.dispatchEvent(new Event('input'));
        w.contentEl.querySelector<HTMLButtonElement>('[data-control="invite-add"]')!.click();
        w.contentEl.querySelector<HTMLButtonElement>('[data-control="invite-use"]')!.click();
        await settle(r);
    };

    it('the full name for a first name; a choice between two, which "Use suggested names" leaves alone', async () => {
        heard();
        const c = importer({ meetingNameSpeakers: true });
        await seedMeeting(c, 1);
        const r = await go(c);
        await r.names.whenAsked();
        const w = await show(c, r);
        await invite(w, r, 'Anna Berg\nMarek Ray\nMarek Oh');
        expect(text(w)).toContain('Suggested: Anna Berg');
        expect(text(w)).toContain('Which one:');
        expect(w.contentEl.querySelector('[data-control="which-Speaker 1-1"]')?.getAttribute('aria-label')).toBe('Use Marek Oh: Speaker 1');
        expect(text(w)).toContain('Speaker 2: Anna Berg. They are not added to your people.');
        w.contentEl.querySelector<HTMLButtonElement>('[data-control="which-Speaker 1-1"]')!.click();
        expect(slot(w, 'Speaker 1')).toBe('Marek Oh');
    });

    it('a name that is not on the invite is asked about and never filled in', async () => {
        heard();
        const c = importer({ meetingNameSpeakers: true });
        await seedMeeting(c, 1);
        const r = await go(c);
        await r.names.whenAsked();
        const w = await show(c, r);
        await invite(w, r, 'Dora Falk');
        expect(text(w)).toContain('Is this Marek? They are not on the invite.');
        expect(buttons(w).map((b) => b.textContent)).not.toContain('Use suggested names');
    });

    it('a kept first name with an unanswered surname: the invite name is written, and the person is not renamed', async () => {
        const c = importer();
        await seedMeeting(c, 9);
        const first = await go(c);
        await know(first, 9, ['Anna']);
        await seedMeeting(c, 1);
        first.stop();
        const r = await go(c);
        const w = await show(c, r);
        await invite(w, r, 'Anna Berg');
        button(w, 'Anna Berg').click();
        expect(slot(w, 'Speaker 1')).toBe('Anna Berg');
        button(w, 'Confirm').click();
        await settle(r);
        expect(r.names.people(null).map((p) => p.name)).toEqual(['Anna']);
        expect(note(c, 1)).toContain('### Anna Berg');
        expect(model.calls.minutes.slice(-1)[0].participants).toBe('Anna Berg');
    });
});

it('counts are worded for one and for several', () => {
    expect(plural(en.meetingNames.settingHeld, 1)).toBe('1 meeting still waits. Turning this off does not release it.');
    expect(plural(en.meetingNames.settingHeld, 3)).toBe('3 meetings still wait. Turning this off does not release them.');
});

describe('a finished note', () => {
    const FEW = (o: (clock: string) => string): Array<{ text: string; owner: string }> => [{ text: 'Send the figures', owner: o('00:08') }, { text: 'Book the room', owner: o('01:30') }];
    const finish = async (over: object = {}): Promise<{ c: Computer; r: PlaudRuntime }> => {
        const c = importer(over);
        model.actions = FEW;
        await seedMeeting(c, 1);
        const r = await go(c);
        return { c, r };
    };
    const select = (w: MeetingNamesModal, control: string, value: string): void => { const s = w.contentEl.querySelector<HTMLSelectElement>(`[data-control="${control}"]`)!; s.value = value; s.dispatchEvent(new Event('change')); };
    const heading = (t: string, name: string): string => new RegExp(`### ${name}\\n([\\s\\S]*?)(?=\\n#|$)`).exec(t)?.[1] ?? '';

    it('says how many actions move, and Confirm moves them', async () => {
        const { c, r } = await finish();
        const v = await r.names.open(idOf(1));
        if (!v.ok) throw new Error(v.error);
        await r.names.answer(idOf(1), 'named', { present: [], labels: [{ label: 'Speaker 1', person: { name: 'Bo Lund' } }, { label: 'Speaker 2', person: { name: 'Anna Berg' } }] }, v.value.basis);
        await rest(r);
        const w = await show(c, r, idOf(1));
        expect(text(w)).not.toContain('to the right person');
        w.contentEl.querySelector<HTMLInputElement>('[data-control="speaker-Speaker 2"]')!.dispatchEvent(new Event('change'));
        type(w, 'Anna Holm');
        key(filter(w), 'Enter');
        expect(text(w)).toContain('1 action moves to the right person.');
        button(w, 'Confirm').click();
        await settle(r);
        await settle(r);
        expect(heading(note(c, 1), 'Anna Holm')).toContain('Send the figures');
        expect(note(c, 1)).not.toContain('### Anna Berg');
    });

    it('an action whose owner may be right stays until it is ticked', async () => {
        const { c, r } = await finish();
        const v = await r.names.open(idOf(1));
        if (!v.ok) throw new Error(v.error);
        await r.names.answer(idOf(1), 'named', { present: [], labels: [{ label: 'Speaker 1', person: { name: 'Bo Lund' } }, { label: 'Speaker 2', person: { name: 'Anna Berg' } }] }, v.value.basis);
        await rest(r);
        const w = await show(c, r, idOf(1));
        speaker(w, 'Speaker 2');
        type(w, 'Carl Holm');
        key(filter(w), 'Enter');
        const box = (): HTMLInputElement => w.contentEl.querySelector<HTMLInputElement>('[data-control^="move-"]')!;
        expect(text(w)).toContain(en.meetingNames.actionsDoubt);
        expect(text(w)).toContain('To Carl Holm, from Anna Berg: Send the figures');
        expect(box().checked).toBe(false);
        expect(text(w)).not.toContain('to the right person.');
        box().checked = true;
        box().dispatchEvent(new Event('change'));
        expect(box().checked).toBe(true);
        expect(text(w)).toContain('1 action moves to the right person.');
        button(w, 'Confirm').click();
        await settle(r);
        await settle(r);
        expect(heading(note(c, 1), 'Carl Holm')).toContain('Send the figures');
    });

    it('with call transcripts on, names each action that moves, and leaves one where it is when told', async () => {
        const { c, r } = await finish({ meetingAddTranscript: true });
        const v = await r.names.open(idOf(1));
        if (!v.ok) throw new Error(v.error);
        await r.names.answer(idOf(1), 'named', { present: [], labels: [{ label: 'Speaker 1', person: { name: 'Bo Lund' } }, { label: 'Speaker 2', person: { name: 'Anna Berg' } }] }, v.value.basis);
        await rest(r);
        const w = await show(c, r, idOf(1));
        w.contentEl.querySelector<HTMLInputElement>('[data-control="speaker-Speaker 2"]')!.dispatchEvent(new Event('change'));
        type(w, 'Anna Holm');
        key(filter(w), 'Enter');
        expect(text(w)).toContain('To Anna Holm, from Anna Berg: Send the figures');
        const box = (): HTMLInputElement => w.contentEl.querySelector<HTMLInputElement>('[data-control^="move-"]')!;
        expect(box().checked).toBe(true);
        box().checked = false;
        box().dispatchEvent(new Event('change'));
        expect(text(w)).not.toContain('to the right person');
        expect(box().checked).toBe(false);
        button(w, 'Confirm').click();
        await settle(r);
        await settle(r);
        expect(heading(note(c, 1), 'Anna Berg')).toContain('Send the figures');
        // Opened again, it is still left there until the person says otherwise.
        const again = await show(c, r, idOf(1));
        const now = again.contentEl.querySelector<HTMLInputElement>('[data-control^="move-"]')!;
        expect(now.checked).toBe(false);
    });

    it('asks whose an unknown heading is, with Leave as it is as the answer until the person chooses', async () => {
        const { c, r } = await finish({ meetingNamesFirst: false, meetingNameSpeakers: true });
        // The automatic path found no names here: the person puts one action under a heading of their own.
        const p = c.journal().rec1.notePath;
        c.files.set(p, c.files.get(p)!.replace(/### Unassigned\n/, '### Marek\n'));
        c.settings.meetingNamesFirst = true;
        const w = await show(c, r, idOf(1));
        expect(text(w)).toContain('“Marek” (2 actions) belongs to');
        const choice = w.contentEl.querySelector<HTMLSelectElement>('[data-control="heading-0"]')!;
        expect([choice.value, ...Array.from(choice.options).map((o) => o.textContent)]).toEqual(['', 'Leave as it is', 'Speaker 1', 'Speaker 2']);
        for (const [i, n] of ['Bo Lund', 'Anna Holm'].entries()) { speaker(w, `Speaker ${i + 1}`); type(w, n); key(filter(w), 'Enter'); }
        select(w, 'heading-0', 'Speaker 2');
        expect(text(w)).toContain('2 actions move to the right person.');
        button(w, 'Confirm').click();
        await settle(r);
        await settle(r);
        expect(heading(note(c, 1), 'Anna Holm')).toContain('Send the figures');
        expect(note(c, 1)).not.toContain('### Marek');
    });

    it('says that the actions are left, and why, when the note does not say which heading holds them', async () => {
        const { c, r } = await finish({ meetingNamesFirst: false });
        c.settings.meetingNamesFirst = true;
        const path = c.journal().rec1.notePath;
        c.files.set(path, note(c, 1).replace('aio-note-type: meeting', 'aio-note-type: meeting\naio-layout: wide'));
        const w = await show(c, r, idOf(1));
        expect(text(w)).toContain(`${en.meetingNames.actionsLeft} ${en.guidance['meeting-note-layout-unclear'].message}`);
    });

    it('says why the actions are left alone', async () => {
        const { c, r } = await finish({ meetingNamesFirst: false });
        c.settings.meetingActionsDeviceId = 'elsewhere';
        c.settings.meetingNamesFirst = true;
        const w = await show(c, r, idOf(1));
        expect(text(w)).toContain('Actions stay under their old headings. This device does not know yet what was decided on your other device.');
    });
});

describe('who was there, from the recordings list', () => {
    const REC = { id: 'rec7', title: 'Weekly', recorded: '2026-12-10', duration: '45m 0s' };
    const picker = async (c: Computer, r: PlaudRuntime): Promise<{ w: PlaudPickerModal; importMany: ReturnType<typeof vi.fn> }> => {
        vi.spyOn(r, 'prepare').mockResolvedValue(ok(undefined) as never);
        vi.spyOn(r.service, 'listNew').mockResolvedValue(ok({ since: '2026-12-01', cut: false, duplicates: [], check: [], hidden: [], handled: [], rows: [REC, { ...REC, id: 'rec8', title: 'Memo' }] }) as never);
        const importMany = vi.spyOn(r.service, 'importMany').mockResolvedValue(ok({ items: [] }) as never);
        const w = new PlaudPickerModal(c.plugin.app, c.plugin, r);
        w.open();
        await settle(r);
        return { w, importMany: importMany as never };
    };
    const tick = (w: PlaudPickerModal, at: number): void => { const b = w.contentEl.querySelectorAll<HTMLInputElement>('[data-control="select"]')[at]; b.checked = true; b.dispatchEvent(new Event('change')); };
    const find = (el: ParentNode, name: string): HTMLButtonElement | undefined => Array.from(el.querySelectorAll('button')).find((b) => b.textContent === name);

    it('a ticked meeting can be given its people; they go with the import of that recording only', async () => {
        const c = importer({ plaudImportAs: 'audio' });
        const r = await go(c);
        const { w, importMany } = await picker(c, r);
        expect(find(w.contentEl, 'Who was there?')).toBeUndefined();
        tick(w, 0);
        tick(w, 1);
        find(w.contentEl, 'Who was there?')!.click();
        const dialog = Array.from(document.querySelectorAll<HTMLElement>('.ai-organiser-names')).pop()!;
        const field = dialog.querySelector<HTMLInputElement>('[data-control="filter"]')!;
        expect(document.activeElement).toBe(field);
        field.value = 'Anna Berg';
        field.dispatchEvent(new Event('input'));
        find(dialog, 'Add “Anna Berg”')!.click();
        expect(find(dialog, 'Anna Berg')!.getAttribute('aria-pressed')).toBe('true');
        find(dialog, 'Done')!.click();
        expect(w.contentEl.textContent).toContain('Who was there? Anna Berg');
        expect(document.activeElement).toBe(find(w.contentEl, 'Who was there?'));
        // Looking for new recordings again keeps what was said.
        find(w.contentEl, c.plugin.t.meetingPipeline.checkNow)!.click();
        await settle(r);
        tick(w, 0);
        expect(w.contentEl.textContent).toContain('Who was there? Anna Berg');
        importMany.mockResolvedValue(ok({ items: [{ id: 'rec7', status: 'imported', path: 'a.md', presentUnused: true }] }));
        w.contentEl.querySelector<HTMLElement>('[data-control="import"]')!.click();
        await settle(r);
        expect(importMany.mock.calls[0][1]).toMatchObject({ present: { rec7: [{ name: 'Anna Berg' }] } });
        expect(Object.keys((importMany.mock.calls[0][1] as { present: object }).present)).toEqual(['rec7']);
        expect(w.contentEl.textContent).toContain(c.plugin.t.meetingNames.presentUnused);
        w.close();
    });

    it('is not offered with the setting off, and the import is asked for as before', async () => {
        const c = importer({ plaudImportAs: 'audio', meetingNamesFirst: false });
        const r = await go(c);
        const { w, importMany } = await picker(c, r);
        tick(w, 0);
        expect(find(w.contentEl, 'Who was there?')).toBeUndefined();
        w.contentEl.querySelector<HTMLElement>('[data-control="import"]')!.click();
        await settle(r);
        expect(Object.keys(importMany.mock.calls[0][1] as object)).toEqual(['kinds']);
        w.close();
    });
});

describe('the people list: order and edit', () => {
    const names = (w: MeetingNamesModal): string[] => Array.from(w.contentEl.querySelectorAll('.ai-organiser-names-chips button[data-control^="person-"]')).map((b) => b.textContent ?? '');
    const row = (w: MeetingNamesModal, name: string): HTMLElement => Array.from(w.contentEl.querySelectorAll<HTMLElement>('.ai-organiser-names-edit-row')).find((r) => r.textContent?.includes(name))!;
    const edit = (w: MeetingNamesModal): void => w.contentEl.querySelector<HTMLButtonElement>('[data-control="edit-people"]')!.click();
    const rename = async (w: MeetingNamesModal, r: PlaudRuntime, from: string, to: string): Promise<void> => {
        row(w, from).querySelector<HTMLButtonElement>('[data-control="rename"]')!.click();
        const f = w.contentEl.querySelector<HTMLInputElement>('[data-control="rename-field"]')!;
        f.value = to;
        key(f, 'Enter');
        await settle(r);
    };
    /** Meeting 2 is known with `kept`; meeting 1 is waiting */
    const world = async (kept: string[]): Promise<{ c: Computer; r: PlaudRuntime; w: MeetingNamesModal }> => {
        const c = importer();
        await seedMeeting(c, 2);
        const r = await go(c);
        await know(r, 2, kept);
        await seedMeeting(c, 1);
        r.stop();
        const again = await go(c);
        return { c, r: again, w: await show(c, again, idOf(1)) };
    };

    it('removes a name that was only seen before, and an older settings file does not bring it back', async () => {
        const { c, r, w } = await world(['Ida Roe']);
        c.settings.meetingKnownPeople = ['Tove Gone', 'Stay Here'];
        edit(w);
        edit(w);
        edit(w);
        row(w, 'Tove Gone').querySelector<HTMLButtonElement>('[data-control="remove"]')!.click();
        await settle(r);
        expect(c.settings.meetingKnownPeople).toEqual(['Stay Here']);
        expect(row(w, 'Tove Gone')).toBeUndefined();
        expect(row(w, 'Stay Here').querySelector('[data-control="rename"]')).toBeNull();
        // Another computer's settings arrive with the name still in them.
        c.settings.meetingKnownPeople = ['Tove Gone', 'Stay Here'];
        // The last one gone, the edit mode can still be left.
        row(w, 'Stay Here').querySelector<HTMLButtonElement>('[data-control="remove"]')!.click();
        await settle(r);
        expect(w.contentEl.querySelector('[data-control="edit-people"]')).not.toBeNull();
        c.settings.meetingKnownPeople = ['Tove Gone', 'Fresh Face'];
        r.stop();
        const later = await go(c);
        expect(later.names.seenBefore()).toEqual(['Fresh Face']);
    });

    it('is A to Z by the name as shown, ignoring case and accents, and a click does not move anybody', async () => {
        const { w } = await world(['zoe Ek', 'Åsa Berg', 'anna Cole', 'Bo Lund', 'Edda Fox']);
        const order = ['anna Cole', 'Åsa Berg', 'Bo Lund', 'Edda Fox', 'zoe Ek'];
        expect(names(w)).toEqual(order);
        button(w, 'zoe Ek').click();
        button(w, 'Bo Lund').click();
        expect(names(w)).toEqual(order);
    });

    it('renames a person: the list, the slot and the tick follow, and nobody else changes', async () => {
        const { r, w } = await world(['Marc Dahl', 'Ida Roe']);
        button(w, 'Marc Dahl').click();
        edit(w);
        await rename(w, r, 'Marc Dahl', 'Mark Dahl');
        expect(names(w).length).toBe(0);
        edit(w);
        expect(names(w)).toEqual(['Ida Roe', 'Mark Dahl']);
        expect(slot(w, 'Speaker 1')).toBe('Mark Dahl');
        expect(r.names.people(null).map((p) => p.name).sort()).toEqual(['Ida Roe', 'Mark Dahl']);
    });

    it('a name that is somebody else\'s makes one person, and the chosen one is the survivor', async () => {
        const { r, w } = await world(['Marc Dahl', 'mark dahl']);
        button(w, 'Marc Dahl').click();
        edit(w);
        await rename(w, r, 'Marc Dahl', 'Mark Dahl');
        const survivor = r.names.people(null);
        expect(survivor).toHaveLength(1);
        // The person typed over is the one who was already kept: their spelling and identity stay.
        expect(survivor[0].name).toBe('mark dahl');
        edit(w);
        expect(names(w)).toEqual(['mark dahl']);
        expect(slot(w, 'Speaker 1')).toBe('mark dahl');
        expect(w.contentEl.querySelector(`[data-control="person-id:${survivor[0].id}"]`)?.getAttribute('aria-pressed')).toBe('true');
    });

    it('one edit at a time: while one is under way the other buttons and the toggle are off', async () => {
        const { r, w } = await world(['Ida Roe', 'Lars Vik']);
        edit(w);
        row(w, 'Ida Roe').querySelector<HTMLButtonElement>('[data-control="rename"]')!.click();
        const f = w.contentEl.querySelector<HTMLInputElement>('[data-control="rename-field"]')!;
        f.value = 'Ida Rowe';
        key(f, 'Enter');
        expect(w.contentEl.querySelector<HTMLButtonElement>('[data-control="edit-people"]')!.disabled).toBe(true);
        expect(Array.from(w.contentEl.querySelectorAll<HTMLButtonElement>('.ai-organiser-names-edit-row button')).every((b) => b.disabled)).toBe(true);
        await settle(r);
        expect(w.contentEl.querySelector<HTMLButtonElement>('[data-control="edit-people"]')!.disabled).toBe(false);
    });

    it('a failed rename keeps what was typed in the field', async () => {
        const { r, w } = await world(['Ida Roe']);
        edit(w);
        row(w, 'Ida Roe').querySelector<HTMLButtonElement>('[data-control="rename"]')!.click();
        vi.spyOn(r.names, 'renameOrMerge').mockResolvedValue({ ok: false, error: 'meeting-people-not-saved' });
        const f = w.contentEl.querySelector<HTMLInputElement>('[data-control="rename-field"]')!;
        f.value = 'Ida Rowe';
        key(f, 'Enter');
        await settle(r);
        expect(w.contentEl.querySelector('[role="alert"]')).not.toBeNull();
        expect(w.contentEl.querySelector<HTMLInputElement>('[data-control="rename-field"]')!.value).toBe('Ida Rowe');
    });

    it('removes a person from the list and from what is chosen', async () => {
        const { r, w } = await world(['Ida Roe', 'Lars Vik']);
        button(w, 'Ida Roe').click();
        edit(w);
        row(w, 'Ida Roe').querySelector<HTMLButtonElement>('[data-control="remove"]')!.click();
        await settle(r);
        expect(r.names.people(null).map((p) => p.name)).toEqual(['Lars Vik']);
        // The row is gone: focus goes to the next person's Rename (here the only one left).
        expect((document.activeElement as HTMLElement).dataset.control).toBe('rename');
        expect(document.activeElement?.getAttribute('aria-label')).toContain('Lars Vik');
        expect(slot(w, 'Speaker 1')).toBe('No name yet');
    });
});

describe('closing the window by accident', () => {
    it('keeps what was chosen for a meeting, and opens with it again; Confirm clears it; another meeting does not see it', async () => {
        const c = importer();
        await seedMeeting(c, 3);
        const r0 = await go(c);
        await know(r0, 3, ['Anna Berg', 'Bo Lund']);
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        r0.stop();
        const r = await go(c);
        const w = await show(c, r, idOf(1));
        button(w, 'Anna Berg').click();
        speaker(w, 'Speaker 2');
        button(w, 'Bo Lund').click();
        w.close();
        const again = await show(c, r, idOf(1));
        expect([slot(again, 'Speaker 1'), slot(again, 'Speaker 2')]).toEqual(['Anna Berg', 'Bo Lund']);
        const other = await show(c, r, idOf(2));
        expect(slot(other, 'Speaker 1')).toBe('No name yet');
        other.close();
        button(again, 'Confirm').click();
        await settle(r);
        again.close();
        const settled = await show(c, r, idOf(1));
        expect(settled.contentEl.querySelector('[data-slot="Speaker 1"]')?.textContent ?? 'No name yet').not.toBe('');
        settled.close();
        const store = c.plugin.app.loadLocalStorage('ai-organiser-names-draft') as Record<string, unknown> | null;
        expect(store === null || !(idOf(1) in store)).toBe(true);
    });
});

describe('a draft and the saved answer', () => {
    const FIRST = 'Anna Berg';
    const make = async (): Promise<{ c: Computer; r: PlaudRuntime }> => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const v = await r.names.open(idOf(1));
        if (!v.ok) throw new Error(v.error);
        expect((await r.names.answer(idOf(1), 'named', { labels: [{ label: 'Speaker 1', person: { name: FIRST } }, { label: 'Speaker 2', person: { name: 'Bo Lund' } }], present: [] }, v.value.basis)).ok).toBe(true);
        await rest(r);
        return { c, r };
    };
    const stored = (c: Computer): Record<string, unknown> => (c.plugin.app.loadLocalStorage('ai-organiser-names-draft') as Record<string, unknown> | null) ?? {};

    it('a cleared assignment stays cleared when the window is opened again', async () => {
        const { c, r } = await make();
        const w = await show(c, r, idOf(1));
        w.contentEl.querySelector<HTMLButtonElement>('[data-control="clear-Speaker 1"]')!.click();
        w.close();
        const again = await show(c, r, idOf(1));
        expect(slot(again, 'Speaker 1')).toBe('No name yet');
        expect(slot(again, 'Speaker 2')).toBe('Bo Lund');
    });

    it('everything cleared over a saved answer is a draft too: reopened, it is still all cleared', async () => {
        const { c, r } = await make();
        const w = await show(c, r, idOf(1));
        w.contentEl.querySelector<HTMLButtonElement>('[data-control="clear-Speaker 1"]')!.click();
        w.contentEl.querySelector<HTMLButtonElement>('[data-control="clear-Speaker 2"]')!.click();
        w.close();
        expect(idOf(1) in stored(c)).toBe(true);
        const again = await show(c, r, idOf(1));
        expect([slot(again, 'Speaker 1'), slot(again, 'Speaker 2')]).toEqual(['No name yet', 'No name yet']);
        expect(button(again, FIRST).getAttribute('aria-pressed')).toBe('false');
    });

    it('choices that equal the saved answer delete an earlier draft', async () => {
        const { c, r } = await make();
        const w = await show(c, r, idOf(1));
        w.contentEl.querySelector<HTMLButtonElement>('[data-control="clear-Speaker 1"]')!.click();
        w.close();
        expect(idOf(1) in stored(c)).toBe(true);
        const again = await show(c, r, idOf(1));
        speaker(again, 'Speaker 1');
        button(again, FIRST).click();
        again.close();
        expect(idOf(1) in stored(c)).toBe(false);
    });
});

describe('a name typed at the speaker', () => {
    const field = (): string | undefined => (document.activeElement as HTMLElement | null)?.dataset.control;
    /** The second meeting, with people kept from the first */
    const second = async (people: string[]): Promise<{ c: Computer; r: PlaudRuntime; w: MeetingNamesModal }> => {
        const c = importer();
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        const r = await go(c);
        await know(r, 1, people);
        return { c, r, w: await show(c, r, idOf(2)) };
    };

    it('a whole meeting from the keyboard: Enter takes the highlighted person and the focus is in the next field, then after the speakers', async () => {
        const { w } = await second(['Anna Berg', 'Bo Lund', 'Cleo Ray']);
        expect(field()).toBe('name-Speaker 1');
        // One field at a time
        expect(w.contentEl.querySelectorAll('input[type="text"]')).toHaveLength(1);
        type(w, 'an be');
        expect([options(w)[0], highlighted(w)]).toEqual(['Anna Berg', 'Anna Berg']);
        key(filter(w), 'Enter');
        expect([slot(w, 'Speaker 1'), field(), filter(w).value]).toEqual(['Anna Berg', 'name-Speaker 2', '']);
        type(w, 'lund');
        key(filter(w), 'Enter');
        expect([slot(w, 'Speaker 2'), field()]).toEqual(['Bo Lund', 'speaker-none']);
        expect(filter(w).dataset.control).toBe('filter');
    });

    it('offers at most five before typing, without who has a speaker already; Enter on the empty field names nobody', async () => {
        const { w } = await second(['Anna Berg', 'Bo Lund', 'Cleo Ray', 'Dora Falk', 'Emil Holm', 'Frida Moe', 'Gus Nor']);
        expect(options(w)).toHaveLength(5);
        const first = options(w)[0];
        key(filter(w), 'Enter');
        expect(slot(w, 'Speaker 1')).toBe('No name yet');
        key(filter(w), 'ArrowDown');
        expect([highlighted(w), filter(w).getAttribute('aria-activedescendant')]).toEqual([first, option(w, first).id]);
        key(filter(w), 'Enter');
        expect(slot(w, 'Speaker 1')).toBe(first);
        expect(options(w)).not.toContain(first);
        expect(options(w)).toHaveLength(5);
    });

    it('who was ticked as there comes first, all of them', async () => {
        const people = ['Anna Berg', 'Bo Lund', 'Cleo Ray', 'Dora Falk', 'Emil Holm', 'Frida Moe', 'Gus Nor'];
        const { w } = await second(people);
        speaker(w, 'none');
        for (const p of people.slice(1)) button(w, p).click();
        speaker(w, 'Speaker 1');
        expect([...options(w)].sort()).toEqual(people.slice(1));
    });

    it('with only close matches Enter picks nothing until one is highlighted, and Add stays', async () => {
        const { r, w, c } = await second(['Joonatan Berg', 'Bo Lund']);
        type(w, 'Jonatan');
        expect(options(w)).toEqual(['Joonatan Berg', 'Add “Jonatan”']);
        expect(highlighted(w)).toBeUndefined();
        expect(text(w)).toContain('Only close matches.');
        key(filter(w), 'Enter');
        expect([slot(w, 'Speaker 1'), filter(w).value, field()]).toEqual(['No name yet', 'Jonatan', 'name-Speaker 1']);
        expect(w.contentEl.querySelector('[aria-live]')!.textContent).toContain('Only close matches.');
        key(filter(w), 'ArrowDown');
        key(filter(w), 'Enter');
        expect(slot(w, 'Speaker 1')).toBe('Joonatan Berg');
        type(w, 'Jonatan');
        option(w, 'Add “Jonatan”').click();
        button(w, 'Confirm').click();
        await settle(r);
        // Two people: a close name merged nobody.
        expect(r.names.people(null).map((p) => p.name).sort()).toEqual(['Bo Lund', 'Jonatan', 'Joonatan Berg']);
        expect(note(c, 2)).toContain('Joonatan Berg');
    });

    it('over the people too, Enter leaves a close match alone', async () => {
        const { w } = await second(['Joonatan Berg']);
        speaker(w, 'none');
        type(w, 'Jonatan');
        key(filter(w), 'Enter');
        expect([filter(w).value, button(w, 'Joonatan Berg').getAttribute('aria-pressed')]).toEqual(['Jonatan', 'false']);
        expect(button(w, 'Add “Jonatan”')).toBeTruthy();
        expect(text(w)).toContain('Only close matches.');
        type(w, 'Joo');
        expect(text(w)).not.toContain('Only close matches.');
    });

    it('a new name is added by Enter when nobody is like it', async () => {
        const { w } = await second(['Anna Berg']);
        type(w, 'Quentin Vale');
        expect(highlighted(w)).toBe('Add “Quentin Vale”');
        key(filter(w), 'Enter');
        expect(slot(w, 'Speaker 1')).toBe('Quentin Vale');
    });

    it('Escape clears what was typed and only then closes the window, and nothing of it is left behind', async () => {
        const { c, w } = await second(['Anna Berg']);
        const { scopes } = (c.plugin.app as unknown as { keymap: { scopes: Scope[] } }).keymap;
        const escape = (): void => { scopes[scopes.length - 1].press(new KeyboardEvent('keydown', { key: 'Escape' })); };
        expect(scopes).toHaveLength(1);
        type(w, 'ann');
        escape();
        expect([filter(w).value, options(w), w.modalEl.isConnected]).toEqual(['', ['Anna Berg'], true]);
        key(filter(w), 'ArrowDown');
        escape();
        expect([highlighted(w), w.modalEl.isConnected]).toEqual([undefined, true]);
        type(w, 'ann');
        key(filter(w), 'Enter');
        // One field, one hold: also after it was drawn again at the next speaker.
        expect([field(), scopes.length]).toEqual(['name-Speaker 2', 1]);
        escape();
        expect([w.modalEl.isConnected, scopes.length]).toEqual([false, 0]);
    });

    it('a click on a speaker goes to the field, also on the one already chosen; the arrow keys stay on the speakers', async () => {
        const { w } = await second(['Anna Berg']);
        const radio = (n: number): HTMLInputElement => w.contentEl.querySelector(`[data-control="speaker-Speaker ${n}"]`)!;
        const point = (n: number): void => { radio(n).dispatchEvent(new Event('pointerdown', { bubbles: true })); };
        radio(2).focus();
        speaker(w, 'Speaker 2');
        expect(field()).toBe('speaker-Speaker 2');
        point(2);
        radio(2).dispatchEvent(new Event('click'));
        expect(field()).toBe('name-Speaker 2');
        radio(1).focus();
        point(1);
        radio(1).dispatchEvent(new Event('change'));
        expect(field()).toBe('name-Speaker 1');
    });

    it('everybody the text finds can be reached with the arrow keys', async () => {
        const { w } = await second(Array.from({ length: 12 }, (_, i) => `An Person ${i + 10}`));
        type(w, 'an');
        expect(options(w)).toHaveLength(13);
        for (let i = 0; i < 20; i++) key(filter(w), 'ArrowDown');
        expect(highlighted(w)).toBe('Add “an”');
    });

    it('a pick while the window is at work names nobody and keeps what was typed', async () => {
        const { w } = await second(['Anna Berg']);
        const inside = w as unknown as { busy: boolean; render(): void };
        type(w, 'ann');
        inside.busy = true;
        key(filter(w), 'Enter');
        inside.busy = false;
        inside.render();
        expect([slot(w, 'Speaker 1'), filter(w).value, highlighted(w)]).toEqual(['No name yet', 'ann', 'Anna Berg']);
    });

    it('a key held down names nobody', async () => {
        const { w } = await second(['Anna Berg']);
        type(w, 'ann');
        filter(w).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }));
        expect(slot(w, 'Speaker 1')).toBe('No name yet');
    });

    it('the name a speaker already has stays when it is typed again, and another one goes on to the next speaker', async () => {
        const { w } = await second(['Anna Berg', 'Bo Lund']);
        type(w, 'anna');
        key(filter(w), 'Enter');
        speaker(w, 'Speaker 1');
        type(w, 'anna');
        key(filter(w), 'Enter');
        expect([slot(w, 'Speaker 1'), field()]).toEqual(['Anna Berg', 'name-Speaker 2']);
        speaker(w, 'Speaker 1');
        filter(w).focus();
        type(w, 'bo');
        key(filter(w), 'Enter');
        expect([slot(w, 'Speaker 1'), field()]).toEqual(['Bo Lund', 'name-Speaker 2']);
    });

    it('keeps what is being typed when something arrives, and drops it at another speaker', async () => {
        const { r, w } = await second(['Anna Berg']);
        type(w, 'ann');
        await know(r, 1, ['Anna Berg', 'Anneli Ek']);
        await settle(r);
        expect([filter(w).value, field(), slot(w, 'Speaker 1')]).toEqual(['ann', 'name-Speaker 1', 'No name yet']);
        speaker(w, 'Speaker 2');
        expect(filter(w).value).toBe('');
    });

    it('a redraw keeps the person highlighted with the arrow keys; typing on starts again', async () => {
        const { r, w } = await second(['Joonatan Berg', 'Joonas Ek']);
        type(w, 'Jonata');
        key(filter(w), 'ArrowDown');
        const before = filter(w);
        await know(r, 1, ['Jonattan Ask', 'Joonatan Berg', 'Joonas Ek']);
        await settle(r);
        expect(filter(w)).not.toBe(before);
        expect(highlighted(w)).toBe('Joonatan Berg');
        type(w, 'Jonatann');
        expect(highlighted(w)).toBeUndefined();
    });

    it('while people are edited their list has the field, and the speaker has none', async () => {
        const { w } = await second(['Anna Berg', 'Bo Lund']);
        button(w, 'Edit people').focus();
        button(w, 'Edit people').click();
        expect(Array.from(w.contentEl.querySelectorAll<HTMLInputElement>('input[type="text"]')).map((x) => x.dataset.control)).toEqual(['filter']);
        expect(field()).toBe('edit-people');
        type(w, 'lund');
        expect(w.contentEl.querySelectorAll('.ai-organiser-names-edit-row')).toHaveLength(1);
        button(w, 'Done editing').click();
        expect(filter(w).dataset.control).toBe('name-Speaker 1');
    });

    it('saves the same answer as clicks on the people do', async () => {
        const answers: unknown[] = [];
        for (const how of ['click', 'type'] as const) {
            const { r, w } = await second(['Anna Berg', 'Bo Lund']);
            const answer = vi.spyOn(r.names, 'answer');
            for (const p of ['Anna Berg', 'Bo Lund']) { if (how === 'click') button(w, p).click(); else { type(w, p); key(filter(w), 'Enter'); } }
            button(w, 'Confirm').click();
            await settle(r);
            const names = new Map(r.names.people(null).map((p) => [p.id, p.name]));
            answers.push(JSON.parse(JSON.stringify(answer.mock.calls[0].slice(1, 3)), (_k, v: unknown) => (typeof v === 'string' ? names.get(v) ?? v : v)));
            w.close();
        }
        expect(answers[1]).toEqual(answers[0]);
        expect(JSON.stringify(answers[0])).toContain('Anna Berg');
    });

    it('is a field with a list for a screen reader', async () => {
        const { w } = await second(['Anna Berg']);
        const f = filter(w);
        expect([f.getAttribute('role'), f.getAttribute('aria-label'), f.getAttribute('aria-expanded')]).toEqual(['combobox', 'Name for Speaker 1', 'true']);
        expect(document.getElementById(f.getAttribute('aria-controls')!)?.getAttribute('role')).toBe('listbox');
    });
});

describe('after Confirm something true is said, once', () => {
    const confirmOne = async (processing: boolean): Promise<string[]> => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const w = await show(c, r);
        button(w, 'Skip') && speaker(w, 'Speaker 1');
        type(w, 'Carl Dahl');
        key(filter(w), 'Enter');
        c.plugin.settings.plaudAutoProcess = processing;
        mockNotices.length = 0;
        button(w, 'Confirm').click();
        await settle(r);
        return mockNotices.filter((m) => m.startsWith('Saved'));
    };

    it('the summary is being made', async () => {
        expect(await confirmOne(true)).toEqual([en.meetingNames.saved.queued]);
    });

    it('the summary waits for automatic processing', async () => {
        expect(await confirmOne(false)).toEqual([en.meetingNames.saved['processing-off']]);
    });
});
