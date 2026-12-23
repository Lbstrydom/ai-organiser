// @vitest-environment happy-dom
/** A picture as the meeting's agenda, and the note made again after files were added. Invented names, topics and figures. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => (await import('./helpers/domModal')).withDomModal(orig));
const picker = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock('../src/ui/utils/filePickers', () => ({ tryNativeFilePicker: vi.fn(async () => picker.paths), openVaultFilePicker: vi.fn() }));

import { err, ok } from '../src/core/result';
import { en } from '../src/i18n/en';
import { agendaPointsOf } from '../src/services/meetingPipeline/meetingDocs/agenda';
import type { ReadDocument } from '../src/services/meetingPipeline/meetingDocs/documentTypes';
import { pictureAgenda, pictureName } from '../src/services/meetingPipeline/meetingDocs/pictureAgenda';
import { NAMES_WAITING } from '../src/services/meetingPipeline/processingJournal';
import { MeetingDocumentsModal } from '../src/ui/modals/MeetingDocumentsModal';
import { screenshot } from './helpers/longMeeting';
import { NOTE, noteText, signal, world } from './helpers/meetingDocWorld';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { flush, pageButton as button, pageText as text } from './helpers/testUtils';

vi.setConfig({ testTimeout: 60_000 });

const PROGRAMME = [
    'Orchard club monthly meeting',
    'Dear all,',
    'Friday 4 September',
    'Location: the barn',
    'No. | Topic | Resp | Time',
    '1 | Opening and news | Alex | 14:00 - 14:05',
    '2 | Cider press repair | Kim | 14:05 – 14:25',
    '3 | Spring planting | Robin | 14:25 – 14:40',
    '3.1 Bare-root order',
    '3.2 Volunteer days',
    '- | Lunch | | 14:40 – 15:10',
    '4 | Insurance renewal | Alex | 15:10 – 15:20',
    'Closing',
    'Kind regards',
    'Jo Bramley',
].join('\n');
const TARGETS = [
    'Number | Target | Weight | Status',
    '1 | Members kept | 30% | on track',
    '2 | Juice sold | 25% | late',
    '3 | Trees planted | 25% | done',
    '4 | Volunteer hours | 20% | on track',
].join('\n');
const TOPICS = ['Opening and news', 'Cider press repair', 'Spring planting', 'Insurance renewal'];
const TITLE = 'Orchard club monthly meeting';
const AGENDA_PICTURE = 'C:\\invented\\Screenshot 2026-09-04 101010.png';
const TARGET_PICTURE = 'C:\\invented\\Screenshot 2026-09-04 101011.png';

const reply = (words: string): string => JSON.stringify({ pictures: [{ p: 'P1', text: words, complete: true }] });
const radio = (name: string, label: string): HTMLInputElement => {
    const group = Array.from(document.body.querySelectorAll('fieldset')).find((g) => g.querySelector('legend')?.textContent === `${en.meetingDocs.whatIsThis} ${name}`);
    const found = Array.from(group?.querySelectorAll('input') ?? []).find((r) => r.closest('label')?.textContent === label);
    if (!found) throw new Error(`no choice ${label} for ${name} in ${text()}`);
    return found;
};

/** A meeting service whose picture reader gives `pictures` in turn, and a window over it with a fake remake. */
async function room(pictures: string[], o: { functions?: boolean; remake?: () => Promise<unknown> } = {}) {
    let next = 0;
    const w = await world({
        functions: () => o.functions !== false,
        askPictures: async () => ({ success: true, content: reply(pictures[next++] ?? '') }),
    });
    w.state.disk.set(AGENDA_PICTURE, screenshot());
    // Two different pictures: a part is known by the bytes of its file
    w.state.disk.set(TARGET_PICTURE, new Uint8Array([...screenshot(), 1]));
    const regenerate = vi.fn(o.remake ?? (async () => ok({ newActions: 0 })));
    const plugin = { t: en, plaudImport: { processing: { regenerate, agendaProblemOf: () => null } } } as never;
    const modal = (): void => { new MeetingDocumentsModal({} as never, plugin, w.service, NOTE).open(); };
    const choose = async (paths: string[]): Promise<void> => {
        picker.paths = paths;
        modal();
        await flush(60);
        button(en.meetingDocs.chooseFile).click();
        await flush(120);
    };
    const press = async (label: string | RegExp): Promise<void> => { button(label).click(); await flush(160); };
    const note = (): string => w.state.files.get(NOTE) ?? '';
    const agendaFile = (): string => /^aio-agenda: "\[\[(.+?)\]\]"$/m.exec(note())?.[1] ?? '';
    return { ...w, regenerate, modal, choose, press, note, agendaFile };
}

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('the text of a picture looked at as an agenda', () => {
    it('takes the words of each numbered or timed row, and numbered lines under a row as its points', () => {
        const got = pictureAgenda(PROGRAMME);
        expect(got.looks).toBe(true);
        expect(got.title).toBe(TITLE);
        expect(got.topics.map((t) => t.topic)).toEqual(TOPICS);
        expect(got.topics.map((t) => t.subs)).toEqual([[], [], ['Bare-root order', 'Volunteer days'], []]);
    });
    it('takes numbered and timed lines without a table', () => {
        expect(pictureAgenda('Agenda\n1. Roof\n2. Budget\n3. Summer fair').topics.map((t) => t.topic)).toEqual(['Roof', 'Budget', 'Summer fair']);
        const timed = pictureAgenda('09:00 Welcome and roof\n09.30 - 10.00 Budget\n10:00-10:30 Summer fair\n12:00 Lunch');
        expect([timed.looks, timed.topics.map((t) => t.topic)]).toEqual([true, ['Welcome and roof', 'Budget', 'Summer fair']]);
    });
    it('keeps every topic of an unnumbered agenda, with or without a heading', () => {
        const topics = (text: string): string[] => pictureAgenda(text).topics.map((x) => x.topic);
        expect(topics('Agenda\nCider press repair\nSpring planting\nInsurance renewal')).toEqual(['Cider press repair', 'Spring planting', 'Insurance renewal']);
        expect(topics('Cider press repair\nSpring planting\nInsurance renewal')).toEqual(['Cider press repair', 'Spring planting', 'Insurance renewal']);
        expect(topics('Orchard meeting\nCider press repair\nSpring planting')).toEqual(['Cider press repair', 'Spring planting']);
    });
    it('keeps the numbering of a table going in a list below it, apart from the points under a row', () => {
        const got = pictureAgenda('Agenda\n1 | Press repair | Kim | 09:00-09:15\n2 | Spring planting | Robin | 09:15-09:30\n3. Volunteer days\n4. Insurance');
        expect(got.topics.map((x) => x.topic)).toEqual(['Press repair', 'Spring planting', 'Volunteer days', 'Insurance']);
        const under = pictureAgenda('Agenda\n1 | Press repair | Kim | 09:00-09:15\n1. Order parts\n2. Book the fitter\n2 | Insurance | Alex | 09:15-09:30');
        expect(under.topics.map((x) => [x.topic, x.subs])).toEqual([['Press repair', ['Order parts', 'Book the fitter']], ['Insurance', []]]);
    });
    it('does not take a numbered table of targets, a few numbered lines or plain text for an agenda', () => {
        expect(pictureAgenda(TARGETS).looks).toBe(false);
        expect(pictureAgenda(`Topics\n${TARGETS}`).looks).toBe(false);
        expect(pictureAgenda('Steps\n1. Wash\n2. Press\n3. Bottle').looks).toBe(false);
        expect(pictureAgenda('Agenda\n1. Roof\n2. Budget').looks).toBe(false);
        expect(pictureAgenda('The press is broken and the parts come on Friday.').looks).toBe(false);
    });
    it('gives those topics as the agenda points of a picture, and reads a PDF as before', () => {
        const doc = (kind: string): ReadDocument => ({ kind, places: [{ n: 1, title: '', parts: [{ kind: 'text', text: PROGRAMME }] }] } as unknown as ReadDocument);
        expect(agendaPointsOf(doc('image'))).toEqual(ok(TOPICS));
        // A PDF's points are read by the rules of a document, as before this change
        const pdf = { kind: 'pdf', places: [{ n: 1, title: '', parts: [{ kind: 'text', text: '1. Release scope\n2. Access\n3. Support' }] }] } as unknown as ReadDocument;
        expect(agendaPointsOf(pdf)).toEqual(ok(['Release scope', 'Access', 'Support']));
    });
    it('names a picture by what it says, never by when it was captured', () => {
        expect(pictureName('Screenshot 2026-09-04 101010', PROGRAMME, true, 1)).toBe(`${TITLE} agenda`);
        expect(pictureName('Pasted image 20260904', PROGRAMME, false, 1)).toBe(TITLE);
        expect(pictureName('Screenshot 1', TARGETS, true, 1)).toBe('Agenda');
        expect(pictureName('Screenshot 1', TARGETS, false, 2)).toBe('Picture 2');
        expect(pictureName('wall plan', PROGRAMME, true, 1)).toBe('wall plan');
    });
});

describe('a picture that is the agenda', () => {
    it('is preselected from its text, sends no extract comparison, is named with the meeting and the note is made again', async () => {
        const r = await room([PROGRAMME]);
        await r.choose([AGENDA_PICTURE]);
        expect(text()).toContain(en.meetingDocs.remakeAfterAdd);
        expect(text()).toContain('Sends 1 picture to your AI provider.');
        await r.press(/^Send to /);
        expect(r.state.texts).toEqual([]);
        expect(radio(`${TITLE} agenda`, en.meetingDocs.asAgenda).checked).toBe(true);
        expect(Array.from(document.body.querySelectorAll('ol li')).map((li) => li.textContent)).toEqual(TOPICS);
        await r.press(en.meetingDocs.addToNote);
        expect(r.agendaFile()).toMatch(/^Transcripts\/.+agenda \([0-9a-f]{6}\)\.md$/);
        expect(r.note()).toContain(`${TITLE} agenda`);
        expect(r.note()).not.toContain('Screenshot');
        expect(r.note()).toContain('## Documents');
        expect(r.note()).not.toContain('## Agenda check');
        expect(r.regenerate).toHaveBeenCalledTimes(1);
        expect(text()).toContain(en.meetingDocs.agendaRemade);
        // The remake reads the agenda from that file: the points are the topics
        const read = await r.service.readAgenda(r.agendaFile(), signal(), /aio-meeting-id: (\S+)/.exec(r.note())![1]);
        expect(read).toMatchObject({ ok: true, value: { points: TOPICS } });
        // The picture itself is saved nowhere
        expect([...r.state.files.keys()].filter((p) => /\.(png|jpe?g)$/i.test(p))).toEqual([]);
    });

    it('can be changed to a document by the person, and a table of targets is a document from the start', async () => {
        const r = await room([PROGRAMME, TARGETS]);
        await r.choose([AGENDA_PICTURE, TARGET_PICTURE]);
        await r.press(/^Send to /);
        expect(radio('Picture 2', en.meetingDocs.asDocument).checked).toBe(true);
        expect(text()).toContain(en.meetingDocs.pictureContext);
        radio(`${TITLE} agenda`, en.meetingDocs.asDocument).click();
        await flush(20);
        await r.press(en.meetingDocs.addToNote);
        expect(r.agendaFile()).toBe('');
        expect(r.note()).toMatch(/^aio-documents: \[.+\]$/m);
        expect(r.note()).not.toMatch(/Members kept|30%/);
    });

    it.each([
        ['fails', 'meeting-failed', en.meetingDocs.notChanged.split('{reason}')[0]],
    ])('leaves the note as it was when making it again %s', async (_name, code, said) => {
        const r = await room([PROGRAMME], { remake: async () => err(code) });
        await r.choose([AGENDA_PICTURE]);
        await r.press(/^Send to /);
        await r.press(en.meetingDocs.addToNote);
        expect(r.note()).toBe(noteText);
        expect(text()).toContain(said);
        expect(text()).not.toContain(en.meetingDocs.agendaAdded);
    });

    it('keeps what was named when the meeting waits for the names of its speakers: the first summary reads it', async () => {
        const r = await room([PROGRAMME], { remake: async () => err(NAMES_WAITING) });
        await r.choose([AGENDA_PICTURE]);
        await r.press(/^Send to /);
        await r.press(en.meetingDocs.addToNote);
        expect(r.note()).toContain('aio-agenda: ');
        expect(text()).toContain(en.meetingJoin.usedAfterNames);
    });

    it('leaves the note as it was when nothing can make it again', async () => {
        const r = await room([PROGRAMME]);
        picker.paths = [AGENDA_PICTURE];
        new MeetingDocumentsModal({} as never, { t: en } as never, r.service, NOTE).open();
        await flush(60);
        await r.press(en.meetingDocs.chooseFile);
        await r.press(/^Send to /);
        await r.press(en.meetingDocs.addToNote);
        expect(r.note()).toBe(noteText);
        expect(text()).toContain('The note was not changed.');
    });

    it('with whole-meeting reading off, is shown before it is compared, and compared here', async () => {
        const r = await room([PROGRAMME], { functions: false });
        r.state.reply = '{"points":[]}';
        await r.choose([AGENDA_PICTURE]);
        await r.press(/^Send to /);
        expect(text()).toContain(en.meetingDocs.pictureSort);
        expect(r.state.texts).toEqual([]);
        expect(radio(`${TITLE} agenda`, en.meetingDocs.asAgenda).checked).toBe(true);
        await r.press(en.meetingDocs.goOn);
        expect(r.state.texts).toHaveLength(1);
        expect(r.state.texts[0]).toContain('Cider press repair');
        expect(r.regenerate).not.toHaveBeenCalled();
        await r.press(en.meetingDocs.addToNote);
        // An agenda that was checked: the section keeps its heading
        expect(r.note()).toContain('## Agenda check');
        expect(r.regenerate).not.toHaveBeenCalled();
        // A point the answer passes over is kept, as not clear: none of the picture's topics is lost
        for (const topic of TOPICS) expect(r.note()).toContain(`- ${topic}: not clear`);
    });
});

describe('a picture that was added before', () => {
    /** The note as the earlier build left it: an "Agenda check" heading over two links to screenshots, and nothing named. */
    async function earlier(remake?: () => Promise<unknown>) {
        const r = await room([PROGRAMME, TARGETS], { remake });
        expect((await r.service.open(NOTE)).ok).toBe(true);
        const chosen = [];
        for (const path of [AGENDA_PICTURE, TARGET_PICTURE]) {
            const picked = await r.service.read({ diskPath: path }, { notes: false, hidden: false });
            if (!picked.ok) throw new Error(picked.error);
            chosen.push({ picked: picked.value, pictures: true });
        }
        const run = r.service.confirm(chosen);
        if (!run.ok) throw new Error(run.error);
        expect((await r.service.readPictures(run.value, signal(), () => {})).ok).toBe(true);
        r.state.reply = '{"links":[{"t":"T1","d":["D1.1"]},{"t":"T1","d":["D2.1"]}]}';
        const found = await r.service.find(run.value, signal(), () => {});
        if (!found.ok) throw new Error(found.error);
        const done = await r.service.add(run.value, found.value.links.map((l) => l.id));
        expect({ done: done.ok, links: found.value.links.map((l) => l.file) }).toEqual({ done: true, links: [0, 1] });
        r.state.texts.length = 0;
        // As that build headed them
        const old = r.note().replace('## Documents', '## Agenda check');
        r.state.files.set(NOTE, old);
        expect(old.match(/aio:meeting-doc v=1/g)).toHaveLength(2);
        expect(old).not.toMatch(/aio-agenda|aio-documents/);
        return { ...r, old };
    }

    it('is made the agenda in the window without being read again, and the note is made again', async () => {
        const r = await earlier();
        r.modal();
        await flush(80);
        radio(`${TITLE} (1 picture)`, en.meetingDocs.asAgenda).click();
        await flush(20);
        expect(text()).toContain(en.meetingDocs.remakeNow);
        await r.press(/and update the note$/);
        expect(r.agendaFile()).toContain('Transcripts/');
        expect(r.note()).toContain(`${TITLE} agenda (1 picture)`);
        expect(r.note()).toContain('Picture 2 (1 picture)');
        expect(r.note()).toContain('## Documents');
        expect(r.note()).toMatch(/^aio-documents: \[.+\]$/m);
        expect(r.regenerate).toHaveBeenCalledWith(NOTE, undefined, { keepActions: true });
        expect(text()).toContain(en.meetingDocs.agendaRemade);
        const read = await r.service.readAgenda(r.agendaFile(), signal(), /aio-meeting-id: (\S+)/.exec(r.note())![1]);
        expect(read).toMatchObject({ ok: true, value: { points: TOPICS } });
    });

    it('leaves that note exactly as it was when making it again fails', async () => {
        const r = await earlier(async () => err('meeting-failed'));
        r.modal();
        await flush(80);
        radio(`${TITLE} (1 picture)`, en.meetingDocs.asAgenda).click();
        await flush(20);
        await r.press(/and update the note$/);
        expect(r.note()).toBe(r.old);
    });

    it('is not offered as an agenda while the whole meeting is not read at once', async () => {
        const r = await earlier();
        const off = await room([], { functions: false });
        for (const [path, body] of r.state.files) off.state.files.set(path, body);
        off.modal();
        await flush(80);
        expect(document.body.querySelector('fieldset')).toBeNull();
        expect(off.note()).toBe(r.old);
    });
});

