// @vitest-environment happy-dom
/** The documents window over the real service: what it says before sending, what a click does, and that closing it writes nothing. */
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
    return { ...real, Modal: DomModal };
});
const picker = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock('../src/ui/utils/filePickers', () => ({ tryNativeFilePicker: vi.fn(async () => picker.paths), openVaultFilePicker: vi.fn() }));

import { en } from '../src/i18n/en';
import { MeetingDocumentsModal } from '../src/ui/modals/MeetingDocumentsModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { NOTE, world } from './helpers/meetingDocWorld';
import { flush, pageText as text, pageButtons as buttons, pageButton as button } from './helpers/testUtils';

const checkbox = (name: RegExp): HTMLInputElement => {
    const label = Array.from(document.body.querySelectorAll('label')).find((l) => name.test(l.textContent ?? ''));
    if (!label) throw new Error(`no checkbox ${String(name)}`);
    return label.querySelector('input') as HTMLInputElement;
};

async function open() {
    const w = await world();
    picker.paths = ['C:\\invented\\plan.pptx'];
    w.state.disk.set(picker.paths[0], w.bytes);
    const modal = new MeetingDocumentsModal({} as never, { t: en } as never, w.service, NOTE);
    modal.open();
    await flush(40);
    button(en.meetingDocs.chooseFile).click();
    await flush(40);
    return { w, modal };
}

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('the documents window', () => {
    it('says who receives what before sending, and sends only on the press', async () => {
        const { w } = await open();
        const send = button(/^Send to claude/);
        expect(send.disabled).toBe(false);
        expect(text()).toContain('the transcript');
        expect(text()).toContain('1 slide or page, 1 picture,');
        expect([w.state.pictures, w.state.texts.length]).toEqual([0, 0]);
    });

    it('adds only the ticked links, and shows a picture beside what was read from it', async () => {
        const { w } = await open();
        w.state.reply = '{"links":[{"t":"T1","d":["D1.3"]}]}';
        button(/^Send to /).click();
        await flush(40);
        const picture = document.body.querySelector('img') as HTMLImageElement;
        expect(picture.alt).not.toBe('');
        expect(text()).toContain('Read by AI from a picture on the slide: Total 4.2 MEUR');
        expect(text()).toContain('Check numbers against the picture');
        const box = document.body.querySelector<HTMLInputElement>('input[type=checkbox]') as HTMLInputElement;
        box.click();
        expect(button('Add to note').disabled).toBe(true);
        (document.body.querySelector('input[type=checkbox]') as HTMLInputElement).click();
        button('Add to note').click();
        await flush(40);
        const note = w.state.files.get(NOTE) ?? '';
        // The note holds a link; what was read is in the document's own file
        const own = [...w.state.files.entries()].filter(([path]) => path !== NOTE && path.startsWith('Transcripts/plan (')).map(([, text]) => text).join('\n');
        expect(own).toContain('- Total 4.2 MEUR (read by AI from a picture)');
        expect(own).not.toContain('- Start in 2027');
        expect(note).not.toContain('Total 4.2 MEUR');
        expect(note).toContain('plan (1 slide)');
    });

    it('changes nothing when closed with the links shown', async () => {
        const { w, modal } = await open();
        const before = w.state.files.get(NOTE);
        button(/^Send to /).click();
        await flush(40);
        modal.close();
        expect(w.state.files.get(NOTE)).toBe(before);
    });

    it('offers to go on without pictures that could not be read', async () => {
        const { w } = await open();
        w.state.pictureReply = 'no';
        button(/^Send to /).click();
        await flush(40);
        expect(document.body.querySelector('[role=alert]')?.textContent).toContain('pictures');
        button(en.meetingDocs.withoutPictures).click();
        await flush(40);
        expect(button('Add to note')).toBeTruthy();
    });

    it('starts with picture reading ticked, and sends no picture once unticked', async () => {
        const { w } = await open();
        expect(checkbox(/^Read pictures/).checked).toBe(true);
        checkbox(/^Read pictures/).click();
        expect(checkbox(/^Read pictures/).checked).toBe(false);
        expect(text()).toContain('Sends the text of 1 slide or page and the transcript to your AI provider.');
        button(/^Send to /).click();
        await flush(40);
        expect([w.state.pictures, w.state.texts.length]).toEqual([0, 1]);
    });

    it('says at once that a link is not one it can use', async () => {
        await open();
        const input = document.body.querySelector('input[type=url]') as HTMLInputElement;
        input.value = 'https://example.sharepoint.com/x';
        input.dispatchEvent(new Event('input'));
        expect(text()).toContain(en.guidance?.['meeting-docs-bad-link']?.message ?? 'link');
    });

    it('leaves a copy with text to the field it is pasted into, and takes its pictures elsewhere', async () => {
        await open();
        const png = btoa(String.fromCharCode(137, 80, 78, 71));
        const paste = (target: Element): Event => {
            const e = new Event('paste', { bubbles: true, cancelable: true });
            const data: Record<string, string> = { 'text/plain': 'Chat text', 'text/html': `<p>Chat text</p><img src="data:image/png;base64,${png}">` };
            Object.defineProperty(e, 'clipboardData', { value: { items: [], getData: (k: string) => data[k] ?? '' } });
            target.dispatchEvent(e);
            return e;
        };
        const input = document.body.querySelector('input[type=url]') as HTMLInputElement;
        expect(paste(input).defaultPrevented).toBe(false);
        const area = document.body.querySelector('[data-ctl="paste-area"]') as HTMLElement;
        expect(paste(area).defaultPrevented).toBe(true);
    });

    it('leads from a Google link to a file', async () => {
        await open();
        const input = document.body.querySelector('input[type=url]') as HTMLInputElement;
        input.value = 'https://docs.google.com/presentation/d/abcdefghij123456/edit';
        input.dispatchEvent(new Event('input'));
        const opened = vi.spyOn(window, 'open').mockReturnValue(null);
        expect(opened).not.toHaveBeenCalled();
        button('Download as PowerPoint').click();
        expect(opened).toHaveBeenCalledWith('https://docs.google.com/presentation/d/abcdefghij123456/export/pptx');
        expect(button('Choose the downloaded file')).toBeTruthy();
    });
});

describe('an agenda read with the meeting', () => {
    let problem: string | null = null;
    it('saves the agenda once however often Send is pressed, then makes the note again once', async () => {
        problem = null;
        const w = await world({ functions: () => true });
        picker.paths = ['C:\\invented\\agenda.pptx'];
        w.state.disk.set(picker.paths[0], w.bytes);
        let release: (v: unknown) => void = () => {};
        const saved = vi.spyOn(w.service, 'nameWithMeeting').mockImplementation(() => new Promise((r) => { release = r; }) as never);
        const regenerate = vi.fn(async () => ({ ok: true, value: { newActions: 0 } }));
        const modal = new MeetingDocumentsModal({} as never, { t: en, plaudImport: { processing: { regenerate, agendaProblemOf: () => problem } } } as never, w.service, NOTE);
        modal.open();
        await flush(40);
        button(en.meetingDocs.chooseFile).click();
        await flush(40);
        if (!checkbox(new RegExp(en.meetingDocs.asAgenda)).checked) checkbox(new RegExp(en.meetingDocs.asAgenda)).click();
        await flush(40);
        const save = button(en.meetingDocs.agendaSave);
        save.click();
        save.click();
        await flush(40);
        expect(button(en.meetingDocs.agendaSave).disabled).toBe(true);
        release({ ok: true, value: { before: '', after: '', agenda: true, documents: false } });
        await flush(40);
        expect(saved).toHaveBeenCalledTimes(1);
        expect(regenerate).toHaveBeenCalledTimes(1);
        expect(regenerate).toHaveBeenCalledWith(NOTE, undefined, { keepActions: true });
        expect(text()).toContain(en.meetingDocs.agendaRemade);
        expect([w.state.pictures, w.state.texts.length]).toEqual([0, 0]);
    });
});

describe('an agenda that gives no line', () => {
    it('says why, and never that the line was added', async () => {
        const w = await world({ functions: () => true });
        picker.paths = ['C:\\invented\\agenda.pptx'];
        w.state.disk.set(picker.paths[0], w.bytes);
        vi.spyOn(w.service, 'nameWithMeeting').mockResolvedValue({ ok: true, value: { before: '', after: '', agenda: true, documents: false } });
        const regenerate = vi.fn(async () => ({ ok: true, value: { newActions: 0 } }));
        const modal = new MeetingDocumentsModal({} as never, { t: en, plaudImport: { processing: { regenerate, agendaProblemOf: () => 'meeting-agenda-too-long' } } } as never, w.service, NOTE);
        modal.open();
        await flush(40);
        button(en.meetingDocs.chooseFile).click();
        await flush(40);
        if (!checkbox(new RegExp(en.meetingDocs.asAgenda)).checked) checkbox(new RegExp(en.meetingDocs.asAgenda)).click();
        await flush(40);
        button(en.meetingDocs.agendaSave).click();
        await flush(40);
        expect(text()).toContain('more than 40 points');
        expect(text()).not.toContain(en.meetingDocs.agendaRemade);
    });
});

describe('a deck read with the meeting', () => {
    it('is saved with the meeting, never compared or sent, and the note is made again', async () => {
        const w = await world({ functions: () => true });
        picker.paths = ['C:\\invented\\review deck.pptx'];
        w.state.disk.set(picker.paths[0], w.bytes);
        const saved = vi.spyOn(w.service, 'nameWithMeeting').mockResolvedValue({ ok: true, value: { before: '', after: '', agenda: false, documents: true } });
        const regenerate = vi.fn(async () => ({ ok: true, value: { newActions: 0 } }));
        const modal = new MeetingDocumentsModal({} as never, { t: en, plaudImport: { processing: { regenerate, agendaProblemOf: () => null } } } as never, w.service, NOTE);
        modal.open();
        await flush(40);
        button(en.meetingDocs.chooseFile).click();
        await flush(40);
        expect(text()).toContain(en.meetingDocs.readWithMeeting);
        button(en.meetingDocs.documentsSave).click();
        await flush(40);
        expect(saved).toHaveBeenCalledTimes(1);
        const [, named] = saved.mock.calls[0] as unknown as [string, { agenda?: unknown; documents: unknown[] }];
        expect(named.agenda).toBeUndefined();
        expect(named.documents).toHaveLength(1);
        expect(regenerate).toHaveBeenCalledWith(NOTE, undefined, { keepActions: true });
        expect(text()).toContain(en.meetingDocs.documentsRemade);
        expect([w.state.pictures, w.state.texts.length]).toEqual([0, 0]);
    });
});

describe('pictures inside a copied page', () => {
    it('are taken from the copy itself, never fetched from an address', async () => {
        const { picturesInHtml } = await import('../src/ui/modals/MeetingDocumentsModal');
        const png = btoa(String.fromCharCode(137, 80, 78, 71));
        const html = `<p>Chat</p><img alt="a" src="data:image/png;base64,${png}"><img src='https://teams.example/x.png'><IMG SRC="data:image/jpeg;base64,${png}">`;
        const found = picturesInHtml(html);
        expect(found.pictures.map((p) => p.type)).toEqual(['image/png', 'image/jpeg']);
        expect([...await found.pictures[0].read()]).toEqual([137, 80, 78, 71]);
        expect(picturesInHtml('<p>no pictures</p>')).toEqual({ pictures: [], skipped: 0 });
        const many = picturesInHtml(Array.from({ length: 25 }, () => `<img src="data:image/png;base64,${png}">`).join(''));
        expect([many.pictures.length, many.skipped]).toEqual([20, 5]);
        const bad = picturesInHtml('<img src="data:image/png;base64,abc=d">');
        await expect(bad.pictures[0].read()).rejects.toThrow(/decoded/);
    });
});
