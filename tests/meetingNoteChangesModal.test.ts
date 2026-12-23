// @vitest-environment happy-dom
/** The "Tell this meeting note what changed" window, its command and menu item, and that none of it exists while its setting is off. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) { this.modalEl.setAttribute('role', 'dialog'); }
        setTitle(t: string): void { this.modalEl.setAttribute('aria-label', t); }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { if (!this.modalEl.isConnected) return; this.modalEl.remove(); this.onClose(); }
    }
    return { ...real, Modal: DomModal };
});

import { en } from '../src/i18n/en';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { ok, type Result } from '../src/core/result';
import { registerPlaudImportCommands, remakeOfferFor } from '../src/commands/plaudImportCommands';
import { logger } from '../src/utils/logger';
import { ACTION_BY_ID } from '../src/core/actionRegistry';
import { menuProviders } from '../src/ui/pluginMenu';
import { buildCommandCategories, type PickerCommand } from '../src/ui/modals/CommandPickerModal';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { STATUS_CHANGED, type LineStatus } from '../src/services/meetingPipeline/meetingActionsService';
import { NoteChangesService, type NoteChangesPorts } from '../src/services/meetingPipeline/noteChanges/noteChangesService';
import { parseMyNotes } from '../src/services/meetingPipeline/noteChanges/myNotes';
import { codeOnlyBrief } from '../src/services/meetingPipeline/execBrief';
import { finalizeBrief, withStoredBrief } from '../src/services/meetingPipeline/execBriefFinish';
import { MeetingNoteChangesModal } from '../src/ui/modals/MeetingNoteChangesModal';
import { installObsidianDomShims } from './helpers/obsidianDom';

const t = en.noteChanges;
const MEETING = '11111111-2222-4333-8444-555555555555';
const MY = ['Louis Strydom'];
const NOTE = [
    '---', `aio-meeting-id: ${MEETING}`, 'aio-note-type: meeting', '---', '', '## Actions', '',
    '### Louis Strydom', '- [ ] Draft the bonus proposal ^aio-aaaaaa', '',
    '### Unassigned', '- [ ] Send the deck ^aio-cccccc', '',
].join('\n');

interface World { note: string; notesFile: string | null; reply: string; asked: number; statuses: Map<string, LineStatus>; decideError: string | null; readError: string | null; notesError: string | null; store: Awaited<ReturnType<NoteChangesPorts['briefStore']>>; service: NoteChangesService }
function world(reply: object, sent: string[] = []): World {
    const w: World = { note: NOTE, notesFile: null, reply: JSON.stringify(reply), asked: 0, statuses: new Map(), decideError: null, readError: null, notesError: null, store: ok(null), service: undefined as never };
    for (const l of parseMeetingActions(NOTE, MY, false).lines) w.statuses.set(l.blockId!, { rev: sent.includes(l.blockId!) ? 1 : 0, state: sent.includes(l.blockId!) ? 'sent' : null, final: sent.includes(l.blockId!), sent: sent.includes(l.blockId!) });
    const ports: NoteChangesPorts = {
        readNote: async () => ok(w.note),
        editNote: async (_p, _b, recompute): Promise<Result<void>> => { const r = recompute(w.note); if (!r.ok) return r; w.note = r.value; return ok(undefined); },
        allowed: () => true,
        llmAllowed: async () => ok(undefined),
        ask: async () => { w.asked++; return w.readError ? { ok: false, error: w.readError } : ok(w.reply); },
        meeting: () => ({ meetingId: MEETING, transcriptPath: 'T/board.md', day: '2026-12-18' }),
        people: () => ({ attendees: ['Kenneth Engblom', 'Anna Berg', 'Anna Smit'], known: [] }),
        myNames: () => MY,
        statuses: async () => ok(new Map(w.statuses)),
        guarded: async (_m, _checks, body) => body(async (items) => (w.decideError ? { ok: false, error: w.decideError } : ok(items.map((i) => ({ blockId: i.blockId, rev: 1, fingerprint: 'f' }))))),
        outputLimit: () => 64_000,
        notes: { append: async (_m, entries) => { if (w.notesError) return { ok: false, error: w.notesError }; w.notesFile = `---\naio-notes-of: ${MEETING}\n---\n\n${entries.map((e) => `- ${e.day} · ${e.text} ^${e.id}`).join('\n')}\n`; return ok({ added: entries.length, path: 'T/board (my notes).md' }); } },
        today: () => '2026-12-18',
        newId: () => 'new001',
        briefStore: async () => w.store,
    };
    w.service = new NoteChangesService(ports);
    return w;
}

const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); };
const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role=dialog]')!;
const buttons = (within: ParentNode = document.body): HTMLButtonElement[] => Array.from(within.querySelectorAll('button'));
const button = (name: string | RegExp, within: ParentNode = document.body): HTMLButtonElement => {
    const b = buttons(within).find((x) => (typeof name === 'string' ? x.textContent === name : name.test(x.textContent ?? '')));
    if (!b) throw new Error(`no button ${String(name)} in ${buttons(within).map((x) => x.textContent).join(' | ')}`);
    return b;
};
const box = (): HTMLTextAreaElement => document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${t.label}"]`)!;
const group = (name: string): HTMLElement | null => Array.from(document.querySelectorAll<HTMLElement>('[role=group][aria-labelledby]')).find((g) => document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent === name) ?? null;
const cards = (name: string): HTMLElement[] => Array.from(group(name)?.querySelectorAll<HTMLElement>('.ai-organiser-meeting-changes-card') ?? []);
const text = (): string => dialog().textContent ?? '';

async function open(w: World, said: string): Promise<MeetingNoteChangesModal> {
    const modal = new MeetingNoteChangesModal({} as never, { t: en } as never, w.service, 'M/board.md');
    modal.open();
    box().value = said;
    box().dispatchEvent(new Event('input'));
    box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }));
    await flush();
    return modal;
}

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('the window', () => {
    it('opens on a labelled box with the focus, and Read waits for text', () => {
        new MeetingNoteChangesModal({} as never, { t: en } as never, world({}).service, 'M/board.md').open();
        expect(box()).not.toBeNull();
        expect(document.activeElement).toBe(box());
        expect(document.querySelector(`label[for="${box().id}"]`)?.textContent).toMatch(/what changed/i);
        expect(button(t.read).disabled).toBe(true);
        box().value = 'x';
        box().dispatchEvent(new Event('input'));
        expect(button(t.read).disabled).toBe(false);
    });

    it('Ctrl+Enter reads, an accepted owner change moves the action, and nothing else is offered for it', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        await open(w, 'Kenneth owns the bonus proposal not me');
        expect(w.asked).toBe(1);
        const [card] = cards(t.changesGroup);
        expect(card.textContent).toMatch(/bonus/i);
        expect(card.textContent).toMatch(/Kenneth/);
        // Undecided: Save says so, and is off while nothing is accepted.
        expect(button('Save (1 not decided)').disabled).toBe(true);
        button(t.accept, card).click();
        expect(button(t.save).disabled).toBe(false);
        button(t.save).click();
        await flush();
        expect(parseMeetingActions(w.note, MY, false).lines.find((l) => l.blockId === 'aio-aaaaaa')?.heading).toBe('Kenneth Engblom');
        expect(text()).toContain('Saved 1 change to the note.');
        expect(button(t.close)).toBeTruthy();
    });

    it('a name it could not place blocks Accept until one is chosen or kept as typed', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Anna' }, { kind: 'owner', action: 'aio-cccccc', to: 'Zebedee' }], notes: [] });
        await open(w, 'Anna does the bonus, Zebedee the deck');
        let [anna, zeb] = cards(t.changesGroup);
        expect(button(t.accept, anna).disabled).toBe(true);
        expect(button(t.accept, zeb).disabled).toBe(true);
        const list = anna.querySelector<HTMLSelectElement>('select')!;
        expect(Array.from(list.options).map((o) => o.value)).toEqual(['Anna Berg', 'Anna Smit']);
        expect(Number(list.getAttribute('size'))).toBeGreaterThan(1);
        list.value = 'Anna Smit';
        list.dispatchEvent(new Event('change'));
        [anna, zeb] = cards(t.changesGroup);
        expect(button(t.accept, anna).disabled).toBe(false);
        expect(anna.textContent).toContain('Anna Smit');
        button(t.keepTyped, zeb).click();
        [anna, zeb] = cards(t.changesGroup);
        expect(button(t.accept, zeb).disabled).toBe(false);
    });

    it('a sent action says its Google task stays, and the changes have no Accept all', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-cccccc' }], notes: ['A memory'] }, ['aio-cccccc']);
        await open(w, 'cancel the deck');
        expect(cards(t.changesGroup)[0].textContent).toMatch(/Google task/);
        expect(buttons(group(t.changesGroup)!).map((b) => b.textContent)).not.toContain(t.acceptAll);
        expect(buttons(group(t.notesGroup)!).map((b) => b.textContent)).toContain(t.acceptAll);
    });

    it('without a sent line the changes can be accepted all at once', async () => {
        const w = world({ changes: [{ kind: 'done', action: 'aio-aaaaaa' }, { kind: 'done', action: 'aio-cccccc' }], notes: [] });
        await open(w, 'both done');
        button(t.acceptAll, group(t.changesGroup)!).click();
        button(t.save).click();
        await flush();
        expect(parseMeetingActions(w.note, MY, false).lines.every((l) => l.ticked)).toBe(true);
    });

    it('nothing to change offers to save it as a note, in an editable box', async () => {
        const w = world({ changes: [], notes: [] });
        await open(w, 'I remember the venue was too small');
        expect(text()).toContain(t.nothing);
        button(t.saveAsNote).click();
        const area = group(t.notesGroup)!.querySelector<HTMLTextAreaElement>('textarea')!;
        expect(area.value).toBe('I remember the venue was too small');
        area.value = 'The venue was too small';
        area.dispatchEvent(new Event('input'));
        button(t.save).click();
        await flush();
        expect(parseMyNotes(w.notesFile!)!.entries.map((e) => e.text)).toEqual(['The venue was too small']);
        expect(w.note).toBe(NOTE);
        expect(text()).toContain(t.savedNotes);
    });

    it('a brief note whose Bottom line was edited: Try again after the notes failed still says the Bottom line was left', async () => {
        const made = codeOnlyBrief({ rows: [{ id: 'D1', kind: 'decision', text: 'The bonus is paid' }], later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: [] });
        if (!made.ok) throw new Error(made.error);
        const fin = finalizeBrief(NOTE.replace('aio-note-type: meeting\n', 'aio-note-type: meeting\naio-layout: brief\n')
            .replace('## Actions\n', '<!-- aio:meeting-glance layout=brief write=w1 -->\n## Bottom line\n\n- x\n\n## Decided\n\n- The bonus is paid\n<!-- /aio:meeting-glance -->\n\n## Next steps\n'), made.value, MY);
        if (!fin.ok) throw new Error(fin.error);
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: ['Kenneth said yes'] });
        w.note = fin.value.replace(/^(- Your move: .*)$/m, '$1\n- My own line');
        expect(w.note).toContain('- My own line');
        w.store = ok(withStoredBrief(null, MEETING, 'w1', made.value));
        w.notesError = 'meeting-notes-write-failed';
        const save = vi.spyOn(w.service, 'save');
        await open(w, 'Kenneth owns the bonus proposal, not me');
        button(t.accept, cards(t.changesGroup)[0]).click();
        button(t.accept, cards(t.notesGroup)[0]).click();
        button(t.save).click();
        await flush();
        expect(text()).not.toContain(en.meetingPipeline.bottomLineEdited);
        w.notesError = null;
        button(t.retry).click();
        await flush();
        // The retry writes only the notes: what the first try said of the Bottom line is handed on, and told at the end
        expect(save.mock.calls.map((c) => c[3])).toEqual([undefined, 'edited']);
        expect(save.mock.calls[1][1]).toEqual(['decisions', 'note']);
        expect(text()).toContain(en.meetingPipeline.bottomLineEdited);
        expect(w.note).toContain('- My own line');
    });

    it('a skipped note is not stored', async () => {
        const w = world({ changes: [], notes: ['Kept', 'Skipped'] });
        await open(w, 'two things');
        const [kept, skipped] = cards(t.notesGroup);
        button(t.accept, kept).click();
        button(t.skip, cards(t.notesGroup)[1]).click();
        void skipped;
        button(t.save).click();
        await flush();
        expect(parseMyNotes(w.notesFile!)!.entries.map((e) => e.text)).toEqual(['Kept']);
    });

    it('a failed read keeps the text, says what to do and gives the box the focus again', async () => {
        const w = world({});
        w.readError = 'meeting-changes-read-failed';
        await open(w, 'Kenneth owns it');
        expect(document.querySelector('[role=alert]')?.textContent).toContain(en.guidance['meeting-changes-read-failed'].message);
        expect(box().value).toBe('Kenneth owns it');
        expect(document.activeElement).toBe(box());
    });

    it('when a line was sent meanwhile the card says so and must be accepted again', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-cccccc' }], notes: [] });
        await open(w, 'cancel the deck');
        button(t.accept, cards(t.changesGroup)[0]).click();
        w.decideError = STATUS_CHANGED;
        w.statuses.set('aio-cccccc', { rev: 1, state: 'sent', final: true, sent: true });
        button(t.save).click();
        await flush();
        expect(text()).toContain(t.refreshed);
        const [card] = cards(t.changesGroup);
        expect(card.textContent).toMatch(/Google task/);
        expect(card.getAttribute('data-choice')).toBe('');
        expect(w.note).toBe(NOTE);
    });
});

describe('a save that wrote part of its operation (M8, M14, L1)', () => {
    it('holds that one operation: the cards and a new reading are locked, and only Try again or Close is offered', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: ['A memory'] });
        const prepare = vi.spyOn(w.service, 'prepare');
        const save = vi.spyOn(w.service, 'save');
        await open(w, 'Kenneth owns the bonus proposal');
        button(t.accept, cards(t.changesGroup)[0]).click();
        button(t.accept, cards(t.notesGroup)[0]).click();
        w.notesError = 'meeting-notes-write-failed';
        button(t.save).click();
        await flush();
        // The note was edited; the notes file was not.
        expect(parseMeetingActions(w.note, MY, false).lines.find((l) => l.blockId === 'aio-aaaaaa')?.heading).toBe('Kenneth Engblom');
        expect(text()).toContain(t.partly);
        const footer = buttons(dialog()).filter((b) => b.textContent === t.retry || b.textContent === t.closePartly || b.textContent === t.save);
        expect(footer.map((b) => b.textContent)).toEqual([t.retry, t.closePartly]);
        for (const c of [...cards(t.changesGroup), ...cards(t.notesGroup)]) for (const b of buttons(c)) expect(b.disabled).toBe(true);
        expect(group(t.notesGroup)!.querySelector('textarea')!.disabled).toBe(true);
        expect(box().disabled).toBe(true);
        expect(button(t.read).disabled).toBe(true);
        // Ctrl+Enter does not read again.
        box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }));
        await flush();
        expect(w.asked).toBe(1);
        // Try again runs the pending step of the same operation.
        w.notesError = null;
        button(t.retry).click();
        await flush();
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(save).toHaveBeenCalledTimes(2);
        expect(save.mock.calls[1][0]).toBe(save.mock.calls[0][0]);
        expect(save.mock.calls[1][1]).toEqual(['decisions', 'note']);
        expect(parseMyNotes(w.notesFile!)!.entries.map((e) => e.text)).toEqual(['A memory']);
        expect(button(t.close)).toBeTruthy();
    });

    it('a note edit that throws after the decision: recovery, and Try again runs the same operation with what it wrote', async () => {
        const w = world({ changes: [{ kind: 'cancel', action: 'aio-cccccc' }], notes: [] });
        const prepare = vi.spyOn(w.service, 'prepare');
        const save = vi.spyOn(w.service, 'save');
        await open(w, 'cancel the deck');
        button(t.accept, cards(t.changesGroup)[0]).click();
        const ports = (w.service as unknown as { p: NoteChangesPorts }).p;
        const edit = ports.editNote;
        ports.editNote = async () => { throw new Error('disk gone'); };
        button(t.save).click();
        await flush();
        expect(document.querySelector('[role=alert]')?.textContent).toContain(en.guidance['meeting-changes-save-failed'].message);
        expect(buttons(dialog()).filter((b) => b.textContent === t.retry || b.textContent === t.closePartly).map((b) => b.textContent)).toEqual([t.retry, t.closePartly]);
        expect(button(t.skip, cards(t.changesGroup)[0]).disabled).toBe(true);
        ports.editNote = edit;
        button(t.retry).click();
        await flush();
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(save.mock.calls[1][0]).toBe(save.mock.calls[0][0]);
        expect(save.mock.calls[1][1]).toEqual(['decisions']);
        expect(save.mock.calls[1][2]).toEqual([{ blockId: 'aio-cccccc', rev: 1, fingerprint: 'f' }]);
        expect(w.note).not.toContain('aio-cccccc');
    });

    it('a refusal before anything was written leaves the cards free to change', async () => {
        const w = world({ changes: [{ kind: 'owner', action: 'aio-aaaaaa', to: 'Kenneth' }], notes: [] });
        await open(w, 'Kenneth owns the bonus proposal');
        button(t.accept, cards(t.changesGroup)[0]).click();
        w.note = NOTE.replace('Draft the bonus proposal', 'Draft the bonus plan');
        button(t.save).click();
        await flush();
        expect(document.querySelector('[role=alert]')?.textContent).toContain(en.guidance['meeting-changes-note-changed'].message);
        expect(button(t.skip, cards(t.changesGroup)[0]).disabled).toBe(false);
        expect(button(t.read).disabled).toBe(false);
    });

    it('typing in a note does not pile up footer listeners', async () => {
        const w = world({ changes: [], notes: ['A memory'] });
        const modal = await open(w, 'a memory');
        const area = group(t.notesGroup)!.querySelector<HTMLTextAreaElement>('textarea')!;
        for (let i = 0; i < 25; i++) { area.value = `A memory ${i}`; area.dispatchEvent(new Event('input')); }
        expect((modal as unknown as { footerCleanups: unknown[] }).footerCleanups).toHaveLength(1);
    });
});

describe('more than one reading holds (round 3: M2)', () => {
    it('the window says so beside the cards', async () => {
        const w = world({ changes: [{ kind: 'done', action: 'aio-aaaaaa' }], notes: [], more: true });
        await open(w, 'all of them');
        expect(text()).toContain(t.more);
        const none = world({ changes: [{ kind: 'done', action: 'aio-aaaaaa' }], notes: [] });
        document.body.replaceChildren();
        await open(none, 'one');
        expect(text()).not.toContain(t.more);
    });
});

describe('the final gate (modal)', () => {
    it('saving a long dictation as notes keeps all of it, in notes that fit', async () => {
        const w = world({ changes: [], notes: [] });
        const said = Array.from({ length: 20 }, (_, i) => `Point ${i + 1}: the venue was too small for everyone who came.`).join(' ');
        await open(w, said);
        button(t.saveAsNote).click();
        const areas = Array.from(group(t.notesGroup)!.querySelectorAll<HTMLTextAreaElement>('textarea'));
        expect(areas.length).toBeGreaterThan(1);
        expect(areas.every((a) => a.value.length <= 400)).toBe(true);
        button(t.save).click();
        await flush();
        const saved = parseMyNotes(w.notesFile!)!.entries.map((e) => e.text);
        expect(saved.join(' ').replace(/\s+/g, '')).toBe(said.replace(/\s+/g, ''));
    });

    it('a save that rejects says saving stopped, not that the note changed', async () => {
        const w = world({ changes: [{ kind: 'done', action: 'aio-aaaaaa' }], notes: [] });
        await open(w, 'done');
        button(t.accept, cards(t.changesGroup)[0]).click();
        vi.spyOn(w.service, 'save').mockRejectedValue(new Error('boom'));
        button(t.save).click();
        await flush();
        expect(document.querySelector('[role=alert]')?.textContent).toContain(en.guidance['meeting-changes-save-failed'].message);
    });
});

describe('the persona run (window)', () => {
    it('reading again over decided cards asks first; with nothing decided it reads at once', async () => {
        const w = world({ changes: [{ kind: 'done', action: 'aio-aaaaaa' }], notes: ['One'] });
        await open(w, 'done, and a memory');
        button(t.read).click();
        await flush();
        expect(w.asked).toBe(2);
        button(t.accept, cards(t.changesGroup)[0]).click();
        button(t.read).click();
        await flush();
        expect(w.asked).toBe(2);
        expect(text()).toContain(t.readAgainHint);
        expect(cards(t.changesGroup)).toHaveLength(1);
        button(t.readAgain).click();
        await flush();
        expect(w.asked).toBe(3);
        expect(button(t.read).textContent).toBe(t.read);
    });

    it('Save counts the cards not decided, and the result names the notes left out, once', async () => {
        const w = world({ changes: [{ kind: 'done', action: 'aio-aaaaaa' }], notes: ['One', 'Two', 'Three'] });
        await open(w, 'done, and three memories');
        button(t.accept, cards(t.changesGroup)[0]).click();
        const save = button('Save (3 not decided)');
        expect(save.disabled).toBe(false);
        save.click();
        await flush();
        expect(text()).toContain('3 notes were not saved.');
        expect(text().split('Saved 1 change to the note.').length - 1).toBe(1);
        expect(w.notesFile).toBeNull();
    });

    it('not mine with a named owner shows only the move', async () => {
        const w = world({ changes: [{ kind: 'not-mine', action: 'aio-aaaaaa', to: 'Anna Berg' }], notes: [] });
        await open(w, 'not mine, Anna Berg does it');
        const card = cards(t.changesGroup)[0].textContent ?? '';
        expect(card).toContain('Anna Berg');
        expect(card).not.toContain(t.endNotMine);
    });

    it('after notes are saved, Open my notes opens the file', async () => {
        const w = world({ changes: [], notes: ['A memory'] });
        const openLinkText = vi.fn(async () => undefined);
        const modal = new MeetingNoteChangesModal({ workspace: { openLinkText } } as never, { t: en } as never, w.service, 'M/board.md');
        modal.open();
        box().value = 'a memory';
        box().dispatchEvent(new Event('input'));
        box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }));
        await flush();
        button(t.accept, cards(t.notesGroup)[0]).click();
        button(t.save).click();
        await flush();
        expect(text().split(t.savedNotes).length - 1).toBe(1);
        const link = Array.from(dialog().querySelectorAll('a')).find((a) => a.textContent === t.openNotes)!;
        link.click();
        expect(openLinkText).toHaveBeenCalledWith('T/board (my notes).md', '', true);
    });
});

describe('Update this meeting note: the remake in the same window', () => {
    const hidden = (b: HTMLButtonElement): boolean => b.classList.contains('ai-organiser-hidden');
    const offer = (notes: boolean) => ({ run: vi.fn(), hasNotes: vi.fn(async () => notes) });
    const openWith = async (w: World, remake: ReturnType<typeof offer>): Promise<MeetingNoteChangesModal> => {
        const modal = new MeetingNoteChangesModal({} as never, { t: en } as never, w.service, 'M/board.md', remake);
        modal.open();
        await flush();
        return modal;
    };
    const type = (said: string): void => { box().value = said; box().dispatchEvent(new Event('input')); };

    it('box empty: the main button remakes from the recording; with text it reads', async () => {
        const remake = offer(false);
        const w = world({ changes: [], notes: [] });
        await openWith(w, remake);
        const main = button(t.remakeFromRecording);
        expect(main.disabled).toBe(false);
        expect(hidden(button(t.remakeSummary))).toBe(true);
        type('Kenneth owns the deck');
        expect(main.textContent).toBe(t.read);
        type('  ');
        expect(main.textContent).toBe(t.remakeFromRecording);
        main.click();
        expect(remake.run).toHaveBeenCalledTimes(1);
        expect(w.asked).toBe(0);
    });

    it('Ctrl+Enter in an empty box does nothing: no remake, no reading, no error', async () => {
        const remake = offer(false);
        const w = world({});
        await openWith(w, remake);
        box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }));
        await flush();
        expect(remake.run).not.toHaveBeenCalled();
        expect(w.asked).toBe(0);
        expect(document.querySelector('[role=alert]')?.classList.contains('ai-organiser-hidden')).toBe(true);
    });

    it('with notes on file and text in the box: a second button remakes the summary', async () => {
        const remake = offer(true);
        await openWith(world({}), remake);
        type('something');
        const second = button(t.remakeSummary);
        expect(hidden(second)).toBe(false);
        expect(second.classList.contains('mod-cta')).toBe(false);
        second.click();
        expect(remake.run).toHaveBeenCalledTimes(1);
    });

    it('a notes lookup that fails is a maybe: the second button is offered, and the main button still remakes', async () => {
        const remake = { run: vi.fn(), hasNotes: vi.fn(async (): Promise<boolean> => { throw new Error('disk'); }) };
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        await openWith(world({}), remake as never);
        expect(button(t.remakeFromRecording).disabled).toBe(false);
        type('something');
        expect(hidden(button(t.remakeSummary))).toBe(false);
        expect(warn).toHaveBeenCalled();
        // The service says maybe too, when the file cannot be read
        const w = world({});
        const svc = new NoteChangesService({ ...(w.service as unknown as { p: NoteChangesPorts }).p, notes: { append: async () => ok({ added: 0, path: '' }), read: async () => ({ ok: false as const, error: 'meeting-notes-unreadable' }) } });
        expect(await svc.hasNotes('M/board.md')).toBe(true);
    });

    it('after notes are saved the result offers the remake, and the button runs it; never on its own', async () => {
        const remake = offer(false);
        const w = world({ changes: [], notes: ['A memory'] });
        await openWith(w, remake);
        type('a memory');
        button(t.read).click();
        await flush();
        expect(hidden(button(t.remakeSummary))).toBe(true);
        button(t.accept, cards(t.notesGroup)[0]).click();
        button(t.save).click();
        await flush();
        expect(text()).toContain(t.remakeOffer);
        expect(remake.run).not.toHaveBeenCalled();
        button(t.remakeSummary).click();
        expect(remake.run).toHaveBeenCalledTimes(1);
    });

    it('the remake it runs is today\'s regenerate of this note', async () => {
        const file = { path: 'M/board.md', extension: 'md' };
        const regenerate = vi.fn(async () => ({ ok: true, value: { newActions: 0 } }));
        const p = { t: en, settings: DEFAULT_SETTINGS, app: { vault: { getFileByPath: (path: string) => (path === file.path ? file : null) }, workspace: { getActiveFile: () => null } }, plaudImport: { processing: { regenerate } } };
        const o = remakeOfferFor(p as never, 'M/board.md', { hasNotes: async () => true });
        o.run();
        await flush();
        expect(regenerate).toHaveBeenCalledWith('M/board.md');
        expect(await o.hasNotes()).toBe(true);
    });
});

describe('the command and the menu item', () => {
    const ids = (commands: readonly PickerCommand[]): string[] => commands.flatMap((c) => [c.id, ...ids(c.subCommands ?? [])]);
    const on = { ...DEFAULT_SETTINGS, meetingReadWhole: true, meetingNoteChanges: true, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true } };
    function plugin(settings: typeof DEFAULT_SETTINGS, meetingOf: () => string | null = () => MEETING) {
        const commands = new Map<string, { checkCallback?: (checking: boolean) => boolean }>();
        const file = { path: 'Meetings/a.md', extension: 'md' };
        const p = {
            t: en, settings, register: vi.fn(), registerEvent: vi.fn(), plaudImport: { names: { meetingOf, wanted: () => false } },
            addCommand: (c: { id: string; checkCallback?: (checking: boolean) => boolean }) => commands.set(c.id, c),
            app: { workspace: { getActiveFile: () => file, on: vi.fn() }, vault: { on: vi.fn() }, metadataCache: { on: vi.fn(), getFileCache: () => ({ frontmatter: { 'aio-meeting-id': MEETING, 'aio-note-type': 'meeting', source: 'plaud' } }) } },
        };
        registerPlaudImportCommands(p as never);
        const menu = (): string[] => menuProviders(p).flatMap((m) => m({ kind: 'file', file, editor: {}, selection: '' } as never)).map((c) => c.id);
        return { commands, menu };
    }

    it('on, but Update is not offered for this meeting note: its remake stays, in the menu and the palette', () => {
        const other = plugin(on, () => null);
        expect(other.commands.get('update-meeting-note')?.checkCallback?.(true)).toBe(false);
        expect(other.menu()).not.toContain('update-meeting-note');
        expect(other.menu()).toContain('regenerate-meeting-summary');
        expect(other.commands.get('regenerate-meeting-summary')?.checkCallback?.(true)).toBe(true);
    });

    it('off: the remake is in the palette as before', () => {
        expect(plugin({ ...on, meetingNoteChanges: false }).commands.get('regenerate-meeting-summary')?.checkCallback?.(true)).toBe(true);
    });

    const picker = (s: Record<string, unknown>): string[] => buildCommandCategories(en, () => {}, [], { settings: s, isEnabled: () => true }).flatMap((c) => ids(c.commands));

    it('with its setting off (the default) there is no Update command, no menu item and no picker entry; the remake is as it was', () => {
        expect(DEFAULT_SETTINGS.meetingNoteChanges).toBe(false);
        const off = plugin({ ...on, meetingNoteChanges: false });
        for (const id of ['update-meeting-note', 'tell-note-changes']) expect(off.commands.get(id)?.checkCallback?.(true), id).toBe(false);
        expect(off.menu()).not.toContain('update-meeting-note');
        expect(off.menu()).toContain('regenerate-meeting-summary');
        const was = picker({ meetingNoteChanges: false, meetingReadWhole: true });
        expect(was).not.toContain('update-meeting-note');
        expect(was).toContain('regenerate-meeting-summary');
        expect(picker({})).toEqual(was);
    });

    it('needs the whole reading too: without it the remake stays', () => {
        const half = plugin({ ...on, meetingReadWhole: false });
        expect(half.commands.get('update-meeting-note')?.checkCallback?.(true)).toBe(false);
        expect(half.menu()).toContain('regenerate-meeting-summary');
        expect(picker({ meetingNoteChanges: true, meetingReadWhole: false })).toContain('regenerate-meeting-summary');
    });

    it('on: one entry, Update this meeting note, findable by update and by remake; the old two are hidden, their commands kept', () => {
        const live = plugin(on);
        expect(live.commands.get('update-meeting-note')?.checkCallback?.(true)).toBe(true);
        // One thing to click: both old commands stay registered but are not offered in the palette
        expect(live.commands.get('tell-note-changes')?.checkCallback?.(true)).toBe(false);
        expect(live.commands.get('regenerate-meeting-summary')?.checkCallback?.(true)).toBe(false);
        expect(live.menu()).toContain('update-meeting-note');
        expect(live.menu()).not.toContain('regenerate-meeting-summary');
        expect(live.menu()).not.toContain('tell-note-changes');
        const shown = picker({ meetingNoteChanges: true, meetingReadWhole: true });
        expect(shown).toContain('update-meeting-note');
        for (const id of ['regenerate-meeting-summary', 'tell-note-changes']) expect(shown).not.toContain(id);
        expect(en.commands.updateMeetingNote).toBe('Update this meeting note');
        expect(ACTION_BY_ID.get('update-meeting-note')!.synonyms).toEqual(expect.arrayContaining(['update', 'remake', 'regenerate']));
        // Everything else is as it was.
        expect(shown.filter((x) => x !== 'update-meeting-note')).toEqual(picker({}).filter((x) => x !== 'regenerate-meeting-summary'));
    });
});
