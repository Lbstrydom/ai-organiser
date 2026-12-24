// @vitest-environment happy-dom
/** One window for everything around a meeting: what is there is used by one press, and what needs an eye is shown first. Invented names. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => (await import('./helpers/domModal')).withDomModal(orig));
vi.mock('../src/ui/utils/filePickers', () => ({ tryNativeFilePicker: vi.fn(async () => []), openVaultFilePicker: vi.fn() }));
const there = vi.hoisted(() => ({ files: [] as string[], join: vi.fn(), undo: vi.fn(), usePage: vi.fn(), leave: vi.fn(), suggested: [] as unknown[], broken: false }));
vi.mock('../src/services/meetingPipeline/join/meetingFiles', () => ({ filesNotUsed: async () => { if (there.broken) throw new Error('x'); return there.files; }, leaveFilesOut: there.leave, noteUsed: vi.fn() }));
vi.mock('../src/services/meetingPipeline/join/joinPorts', () => ({ noteJoiner: () => ({ join: there.join, undo: there.undo, usePage: there.usePage }) }));
vi.mock('../src/services/meetingPipeline/join/placeholderAnswer', () => ({ shownPlaceholders: async () => ({ suggested: there.suggested, waiting: [] }), answerForMeeting: vi.fn() }));

import { TFile } from 'obsidian';
import { err, ok } from '../src/core/result';
import { en } from '../src/i18n/en';
import { NAMES_WAITING } from '../src/services/meetingPipeline/processingJournal';
import { MeetingDocumentsModal, type MeetingDocumentsOptions } from '../src/ui/modals/MeetingDocumentsModal';
import { plural } from '../src/utils/plural';
import { screenshot } from './helpers/longMeeting';
import { ID, NOTE, world } from './helpers/meetingDocWorld';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { flush, pageButton as button, pageText as text } from './helpers/testUtils';

vi.setConfig({ testTimeout: 60_000 });
const START = 'claude · m';
const ATTENDEES = 'Tracking\nAttendees\nAccepted: 2\nAnna Berg\nBo Lund';
const JOINED = { path: 'Inbox/Untitled.md', title: 'Untitled', tasks: ['a'], found: 1, trashed: true };

async function open(o: { options?: MeetingDocumentsOptions; picture?: string; remake?: unknown; provider?: string; terms?: string[] } = {}) {
    const invited: string[] = [];
    const w = await world({
        functions: () => true,
        askPictures: async () => ({ success: true, content: JSON.stringify({ pictures: [{ p: 'P1', text: o.picture ?? 'Budget 2027 plan', complete: true }] }) }),
        keepInvited: (_id, rows) => { invited.push(...rows.map((r) => r.name)); return rows.length; },
        sources: {
            fromVault: async (p: string) => ok({ name: p.split('/').pop() ?? p, vaultPath: p, bytes: p.endsWith('.png') ? screenshot() : new TextEncoder().encode('Pump costs\n') }),
            fromBytes: (name: string, bytes: Uint8Array) => ok({ name, bytes }),
        } as never,
    });
    if (o.provider) w.state.provider = o.provider;
    if (o.terms) w.state.terms = o.terms;
    const regenerate = vi.fn(async () => o.remake ?? ok({ newActions: 0 }));
    const file = Object.assign(new TFile(), { path: NOTE });
    const app = { metadataCache: { getFileCache: () => null }, vault: { getAbstractFileByPath: () => file, cachedRead: async () => w.state.files.get(NOTE) ?? '', getFileByPath: () => file } };
    const plugin = { t: en, app, settings: { serviceType: 'cloud', cloudServiceType: 'claude', cloudModel: 'm', cloudEndpoint: '' }, plaudImport: { names: { meetingOf: () => ID }, processing: { regenerate, agendaProblemOf: () => null } } };
    new MeetingDocumentsModal(app as never, plugin as never, w.service, NOTE, o.options).open();
    await flush(260);
    return { ...w, app, plugin, regenerate, invited, note: () => w.state.files.get(NOTE) ?? '' };
}

beforeEach(() => { installObsidianDomShims(); there.files = []; there.suggested = []; there.broken = false; there.join.mockReset(); there.undo.mockReset(); there.usePage.mockReset(); there.usePage.mockResolvedValue(ok({ tasks: 1 })); there.leave.mockReset(); there.leave.mockResolvedValue(ok(undefined)); });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('files dropped into the note', () => {
    it('are listed, and nothing is sent before a press', async () => {
        there.files = ['In/shot.png', 'In/costs.txt'];
        const r = await open();
        expect(text()).toContain('shot.png');
        expect(text()).toContain('costs.txt');
        expect([r.regenerate.mock.calls.length, r.state.texts.length]).toEqual([0, 0]);
        expect(r.note()).not.toContain('aio-documents');
    });
    it('are used by the one press that named who reads them', async () => {
        there.files = ['In/shot.png', 'In/costs.txt'];
        const r = await open({ options: { start: START } });
        expect(r.note()).toMatch(/aio-documents: \[.*In\/costs\.txt/);
        expect(r.regenerate).toHaveBeenCalledTimes(1);
        expect(r.regenerate).toHaveBeenCalledWith(NOTE, undefined, { keepActions: true });
        expect(text()).toContain(en.meetingDocs.documentsRemade);
    });
    it.each([
        ['the provider is another one than was named', { provider: 'openai' }],
        ['a picture cannot be checked against keep-out words', { terms: ['secret'] }],
    ])('wait for a second press when %s', async (_n, o) => {
        there.files = ['In/shot.png'];
        const r = await open({ options: { start: START }, ...o });
        expect(r.regenerate).not.toHaveBeenCalled();
        expect(button(/^Send to /)).toBeTruthy();
    });
    it('the same picture in two places is dealt with once, at one press or at two', async () => {
        there.files = ['In/Pasted image 1.png', 'In/Pasted image 2.png'];
        const r = await open({ options: { start: START }, picture: 'Budget 2027 plan\n1 | Hedge | 4.2 kEUR' });
        expect(r.note()).toContain('aio-other-files: ["[[In/Pasted image 1.png]]"]');
        expect(r.note().match(/aio-documents: (.*)/)?.[1].match(/\[\[/g)).toHaveLength(1);
        document.body.replaceChildren();
        there.files = ['In/Pasted image 3.png'];
        new MeetingDocumentsModal(r.app as never, r.plugin as never, r.service, NOTE, { start: START }).open();
        await flush(260);
        // The text file names the last one now, the two before it are named as dealt with
        expect(r.note()).toContain('aio-other-files: ["[[In/Pasted image 1.png]]", "[[In/Pasted image 2.png]]"]');
    });
    it('keep their names while the meeting waits for its speakers', async () => {
        there.files = ['In/costs.txt'];
        const r = await open({ options: { start: START }, remake: err(NAMES_WAITING) });
        expect(r.note()).toContain('In/costs.txt');
        expect(text()).toContain(en.meetingJoin.usedAfterNames);
    });
    it('from another folder are copied into the vault, under their own name, when they are sent', async () => {
        const r = await open();
        const drop = new Event('drop', { bubbles: true, cancelable: true });
        Object.assign(drop, { dataTransfer: { files: [new File(['Pump costs'], 'costs.csv', { type: 'text/csv' })] } });
        document.body.querySelector('[data-ctl="paste-area"]')?.dispatchEvent(drop);
        await flush(120);
        expect(text()).toContain(en.meetingDocs.copySaved);
        expect(r.state.broughtIn).toEqual([]);
        button(en.meetingDocs.documentsSave).click();
        await flush(120);
        expect(r.state.broughtIn).toEqual(['costs.csv']);
        expect(r.note()).toContain('[[Files/costs.csv]]');
    });
});

describe('what a review found', () => {
    it('does not update the note by itself when the files could not be listed, and says so', async () => {
        there.join.mockResolvedValue(ok(JOINED));
        there.broken = true;
        const r = await open({ options: { placeholder: JOINED.path, start: START } });
        expect(text()).toContain('could not be listed');
        expect(r.regenerate).not.toHaveBeenCalled();
    });
    it('a picture without a word in it is dealt with by the same press, also when it is the only file', async () => {
        there.files = ['In/shot.png'];
        const r = await open({ options: { start: START }, picture: '' });
        const add = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === en.meetingDocs.addToNote);
        add?.click();
        await flush(160);
        expect(r.note()).toContain('aio-other-files: ["[[In/shot.png]]"]');
    });
});

describe('a picture of the people invited', () => {
    it('is shown as that, goes to the invite and not into the note, and is not offered again', async () => {
        there.files = ['In/shot.png'];
        const r = await open({ options: { start: START }, picture: ATTENDEES });
        expect(text()).toContain(`${plural(en.meetingDocs.attendeesFound, 2)} Anna Berg, Bo Lund`);
        expect(r.invited).toEqual([]);
        button(en.meetingDocs.addToNote).click();
        await flush(120);
        expect(r.invited).toEqual(['Anna Berg', 'Bo Lund']);
        expect(r.note()).toContain('aio-other-files: ["[[In/shot.png]]"]');
        expect(r.note()).not.toContain('Anna Berg');
        expect(r.regenerate).not.toHaveBeenCalled();
        expect(button(en.meetingDocs.checkNames)).toBeTruthy();
    });
    it('becomes an ordinary picture with one click', async () => {
        there.files = ['In/shot.png'];
        const r = await open({ options: { start: START }, picture: ATTENDEES });
        const radio = Array.from(document.body.querySelectorAll('input[type=radio]')).find((x) => x.closest('label')?.textContent === en.meetingDocs.asDocument) as HTMLInputElement;
        radio.click();
        await flush(20);
        button(en.meetingDocs.addToNote).click();
        await flush(160);
        expect(r.invited).toEqual([]);
        expect(r.note()).toContain('aio-documents');
        expect(r.regenerate).toHaveBeenCalledTimes(1);
    });
});

describe('an inbox note', () => {
    it('joins on the press, says what happened, updates the note and can be taken back', async () => {
        there.join.mockResolvedValue(ok(JOINED));
        there.undo.mockResolvedValue(ok({ path: JOINED.path, left: 0 }));
        const r = await open({ options: { placeholder: JOINED.path, start: START } });
        expect(there.join).toHaveBeenCalledWith(NOTE, JOINED.path);
        expect(text()).toContain(en.meetingJoin.joined.replace(/\\/g, '').replace('{title}', 'Untitled'));
        expect(r.regenerate).toHaveBeenCalledTimes(1);
        button(en.meetingJoin.undo).click();
        await flush(80);
        expect(there.undo).toHaveBeenCalledTimes(1);
        expect(text()).toContain(en.meetingJoin.undone);
        expect(r.regenerate).toHaveBeenCalledTimes(1);
    });
    it('that cannot join says why, and nothing is sent', async () => {
        there.join.mockResolvedValue(err('meeting-join-no-meeting'));
        there.files = ['In/costs.txt'];
        const r = await open({ options: { placeholder: JOINED.path, start: START } });
        expect(text()).toContain('no transcript here yet');
        expect(r.regenerate).not.toHaveBeenCalled();
    });
    it('that looks like one from this meeting is offered with what is in it', async () => {
        there.suggested = [{ path: 'Inbox/Untitled.md', title: 'Untitled', meetingId: ID, by: 'picture' }];
        await open();
        expect(text()).toContain(en.meetingJoin.section);
        expect(button(new RegExp(en.meetingJoin.addAndTrash))).toBeTruthy();
        expect(there.join).not.toHaveBeenCalled();
    });
});

describe('a page from the sketch pad', () => {
    const PAGE = 'Sk/sketch-1798060399040.png';
    const area = (): HTMLTextAreaElement => document.body.querySelector('textarea')!;
    const type = (words: string): void => { area().value = words; area().dispatchEvent(new Event('input')); };
    it('is shown beside its words, and nothing counts before the person presses', async () => {
        there.files = [PAGE];
        const r = await open({ options: { start: START }, picture: 'Ask [unreadable]\n- [ ] Call the nursery' });
        expect(area().value).toBe('Ask [unreadable]\n- [ ] Call the nursery');
        expect(text()).toContain(en.meetingDocs.ownGaps);
        expect([there.usePage.mock.calls.length, r.regenerate.mock.calls.length]).toEqual([0, 0]);
        type('Ask Robin\n- [ ] Call the nursery');
        button(en.meetingDocs.addToNote).click();
        await flush(160);
        expect(there.usePage).toHaveBeenCalledWith(NOTE, PAGE, 'Ask Robin\n- [ ] Call the nursery');
        expect(r.regenerate).toHaveBeenCalledTimes(1);
        // The words are the person's: no file of the app is made of them
        expect(r.note()).not.toContain('aio-documents');
        expect(text()).toContain(plural(en.meetingDocs.ownAdded, 1));
    });
    it('beside a screenshot: each goes its own way with one press', async () => {
        there.files = [PAGE, 'In/shot.png'];
        const r = await open({ options: { start: START } });
        button(en.meetingDocs.addToNote).click();
        await flush(200);
        expect(there.usePage).toHaveBeenCalledTimes(1);
        expect(r.note()).toContain('aio-documents');
        expect(r.note()).not.toContain('sketch-');
        expect(r.regenerate).toHaveBeenCalledTimes(1);
    });
    it('beside a document: the document is not lost', async () => {
        there.files = [PAGE, 'In/costs.txt'];
        const r = await open({ options: { start: START } });
        button(en.meetingDocs.addToNote).click();
        await flush(200);
        expect(there.usePage).toHaveBeenCalledTimes(1);
        expect(r.note()).toContain('In/costs.txt');
        expect(r.regenerate).toHaveBeenCalledTimes(1);
    });
    it('can be left out, and then nothing is made again', async () => {
        there.files = [PAGE];
        const r = await open({ options: { start: START } });
        const box = Array.from(document.body.querySelectorAll<HTMLInputElement>('input[type=checkbox]')).find((x) => x.closest('label')?.textContent === en.meetingDocs.ownUse)!;
        box.click();
        await flush(20);
        button(en.meetingDocs.addToNote).click();
        await flush(120);
        expect(there.leave).toHaveBeenCalledWith(expect.anything(), NOTE, [PAGE]);
        expect([there.usePage.mock.calls.length, r.regenerate.mock.calls.length]).toEqual([0, 0]);
    });
    it('that was no handwriting becomes a slide with one click, and a slide can become handwriting', async () => {
        there.files = [PAGE];
        const r = await open({ options: { start: START } });
        button(en.meetingDocs.ownNot).click();
        await flush(20);
        expect(document.body.querySelector('textarea')).toBeNull();
        (Array.from(document.body.querySelectorAll('input[type=radio]')).find((x) => x.closest('label')?.textContent === en.meetingDocs.asOwn) as HTMLInputElement).click();
        await flush(20);
        expect(area()).toBeTruthy();
        expect(r.regenerate).not.toHaveBeenCalled();
    });
    it('that could not be put in keeps the words on the screen', async () => {
        there.files = [PAGE];
        there.usePage.mockResolvedValue(err('meeting-join-failed'));
        const r = await open({ options: { start: START } });
        type('My words');
        button(en.meetingDocs.addToNote).click();
        await flush(120);
        expect(area().value).toBe('My words');
        expect(r.regenerate).not.toHaveBeenCalled();
    });
});
