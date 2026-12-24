/** The notes of a day joined at once: clear pairs, questions, one failure, taking back, and what each meeting still needs. Invented day. */
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => (await import('./helpers/domModal')).withDomModal(orig));
const there = vi.hoisted(() => ({ day: null as unknown, join: vi.fn(), undo: vi.fn(), answer: vi.fn(), names: vi.fn(), documents: vi.fn() }));
vi.mock('../src/services/meetingPipeline/join/joinPorts', () => ({ noteJoiner: () => ({ join: there.join, undo: there.undo }) }));
vi.mock('../src/services/meetingPipeline/join/placeholderAnswer', () => ({ shownPlaceholders: vi.fn(), answerForMeeting: there.answer }));
vi.mock('../src/services/meetingPipeline/join/matchNotes', async (orig) => ({ ...await orig<object>(), readDay: async () => { if (there.day === null) throw new Error('x'); return there.day; } }));
vi.mock('../src/ui/modals/MeetingNamesModal', () => ({ openMeetingNames: there.names }));
vi.mock('../src/ui/modals/MeetingDocumentsModal', () => ({ openMeetingDocuments: there.documents }));

import { TFile } from 'obsidian';
import { err, ok } from '../src/core/result';
import { en } from '../src/i18n/en';
import { wordOwners, wordsPointTo, type DayNote } from '../src/services/meetingPipeline/join/matchNotes';
import { MatchNotesModal } from '../src/ui/modals/MatchNotesModal';
import { plural } from '../src/utils/plural';
import { installObsidianDomShims } from './helpers/obsidianDom';

const flush = (n = 20): Promise<void> => new Promise((r) => { setTimeout(r, n); });
const meeting = (id: string, h: number) => ({ meetingId: id, path: `M/${id}.md`, title: `2031-05-08 Call ${id}`, day: '2031-05-08', start: new Date(2031, 4, 8, h).getTime() });
const MEETINGS = [meeting('a', 10), meeting('b', 11), meeting('c', 14)];
const note = (title: string, over: Partial<DayNote> = {}): DayNote => ({ path: `Inbox/${title}.md`, title, files: 1, lines: 2, tasks: 0, meetingId: 'a', by: 'picture', sameDay: false, sure: true, twoCalls: false, ...over });
const joined = (path: string, meetingId: string) => ({ path, text: 'x', title: path.slice(6, -3), notePath: `M/${meetingId}.md`, meeting: { meetingId, transcriptPath: 'T' }, archive: 'x', tasks: [], found: 0, trashed: true });
const text = (): string => document.body.textContent ?? '';
const button = (label: string): HTMLButtonElement => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === label)!;
const select = (path: string): HTMLSelectElement => document.body.querySelector(`[data-ctl="choice-${path}"]`)!;
const choose = (path: string, value: string): void => { select(path).value = value; select(path).dispatchEvent(new Event('change')); };
const undos = (): number => Array.from(document.body.querySelectorAll('button')).filter((b) => b.textContent === en.meetingJoin.undo).length;

let states: Record<string, string>;
let written: Set<string>;
async function open(notes: DayNote[] | null, without = [MEETINGS[2]]): Promise<MatchNotesModal> {
    there.day = notes && { notes, meetings: MEETINGS, without };
    const file = (path: string): TFile => Object.assign(new TFile(), { path });
    const app = {
        vault: { getAbstractFileByPath: file, getFileByPath: file, read: async (f: TFile) => (written.has(f.path) ? '---\naio-update: x1\n---\n<!-- aio:meeting-glance write=w -->' : '') },
        workspace: { openLinkText: vi.fn(async () => undefined) },
    };
    const plugin = { t: en, app, settings: {}, waitingStore: { request: vi.fn() }, plaudImport: { names: { list: () => Object.entries(states).map(([meetingId, state]) => ({ meetingId, state })) } } };
    const m = new MatchNotesModal(app as never, plugin as never);
    m.open();
    await flush();
    return m;
}

beforeEach(() => {
    installObsidianDomShims();
    states = {}; written = new Set();
    for (const f of [there.join, there.undo, there.answer, there.names, there.documents]) f.mockReset();
    there.join.mockImplementation(async (at: string, path: string) => ok(joined(path, at.slice(2, -3))));
    there.undo.mockImplementation(async (j: { path: string }) => ok({ path: j.path, left: 0 }));
    there.answer.mockResolvedValue(ok(undefined));
});
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('a day of notes and meetings', () => {
    it('adds the clear ones with one press and leaves the doubtful one as a question', async () => {
        await open([note('One'), note('Two', { meetingId: 'b' }), note('Three', { sure: false })]);
        expect(text()).toContain('Perhaps 2031-05-08 10:00 Call a');
        expect(text()).toContain('Meetings without a note: 2031-05-08 14:00 Call c');
        expect(select('Inbox/Three.md').value).toBe('');
        // What it perhaps is, is the first choice
        expect(Array.from(select('Inbox/Three.md').options).map((o) => o.value)).toEqual(['', 'a', 'b', 'c', '-']);
        button(plural(en.matchNotes.add, 2)).click();
        await flush();
        expect(there.join.mock.calls).toEqual([['M/a.md', 'Inbox/One.md'], ['M/b.md', 'Inbox/Two.md']]);
        expect(select('Inbox/Three.md')).toBeTruthy();
        expect(select('Inbox/One.md')).toBeNull();
        expect(button(plural(en.matchNotes.add, 1))).toBeUndefined();
    });
    it('one that fails says why and does not stop the rest', async () => {
        there.join.mockResolvedValueOnce(err('meeting-join-protected'));
        await open([note('One'), note('Two', { meetingId: 'b' })]);
        button(plural(en.matchNotes.add, 2)).click();
        await flush();
        expect(there.join).toHaveBeenCalledTimes(2);
        expect(document.body.querySelectorAll('.ai-organiser-match-said')).toHaveLength(2);
        expect(select('Inbox/One.md').value).toBe('a');
        expect(button(plural(en.matchNotes.add, 1))).toBeTruthy();
    });
    it('a note that belongs to none is let go, and only that', async () => {
        await open([note('One', { sure: false })]);
        choose('Inbox/One.md', '-');
        button(en.matchNotes.save).click();
        await flush();
        expect(there.answer).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ path: 'Inbox/One.md' }), false);
        expect(there.join).not.toHaveBeenCalled();
        expect(text()).toContain(en.meetingJoin.released);
    });
    it('of two notes in one meeting the last is taken back first', async () => {
        await open([note('One'), note('Two')]);
        button(plural(en.matchNotes.add, 2)).click();
        await flush();
        expect(undos()).toBe(1);
        button(en.meetingJoin.undo).click();
        await flush();
        expect(there.undo.mock.calls[0][0].path).toBe('Inbox/Two.md');
        expect(select('Inbox/Two.md').value).toBe('');
        expect(undos()).toBe(1);
        button(en.meetingJoin.undo).click();
        await flush();
        expect(there.undo.mock.calls[1][0].path).toBe('Inbox/One.md');
        expect(undos()).toBe(0);
    });
    it('offers what each meeting needs next: names once for all, the note of one that is written, nothing for one that comes by itself', async () => {
        states = { a: 'waiting', b: 'rewrite' };
        written.add('M/b.md');
        await open([note('One'), note('Two', { meetingId: 'b' }), note('Three', { meetingId: 'c' })], []);
        button(plural(en.matchNotes.add, 3)).click();
        await flush();
        button(en.matchNotes.update.replace('{meeting}', 'Call b')).click();
        expect(there.documents).toHaveBeenCalledWith(expect.anything(), 'M/b.md', expect.anything());
        expect(text()).not.toContain('Use it in "Call c"');
        button(en.matchNotes.nameSpeakers).click();
        expect(there.names).toHaveBeenCalledWith(expect.anything());
    });
    it('closed half way, it stops after the note under way', async () => {
        let go = (): void => undefined;
        there.join.mockImplementationOnce((at: string, path: string) => new Promise((r) => { go = () => r(ok(joined(path, at.slice(2, -3)))); }));
        const m = await open([note('One'), note('Two')]);
        button(plural(en.matchNotes.add, 2)).click();
        m.close();
        go();
        await flush();
        expect(there.join).toHaveBeenCalledTimes(1);
    });
    it('that cannot be read says so', async () => {
        await open(null);
        expect(text()).toContain(en.matchNotes.notRead);
    });
});

describe('words of a note beside those of the calls', () => {
    const calls = [{ meetingId: 'a', text: 'Garden plan hedge Robin budget' }, { meetingId: 'b', text: 'Pond pump budget' }];
    it.each([
        ['Ask about the hedge', 'a'],
        ['pump noise', 'b'],
        ['the budget', null],
        ['hedge and pump', null],
        ['Untitled', null],
        ['hedge plan, not pump', 'a'],
    ])('%s', (words, expected) => { expect(wordsPointTo(words, wordOwners(calls))).toBe(expected); });
});
