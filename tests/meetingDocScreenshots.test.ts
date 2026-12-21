// @vitest-environment happy-dom
/** Pictures as documents: pieces that keep text readable, rows that stay rows, pasted screenshots, and the rules that stay. Pictures are made up. */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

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

import * as XLSX from 'xlsx';
import { en } from '../src/i18n/en';
import { withoutDocuments } from '../src/services/meetingPipeline/meetingDocs/documentBlock';
import { CUT_MARK, MAX_SCREENSHOT_CHARS, parsePictureAnswer } from '../src/services/meetingPipeline/meetingDocs/documentPictures';
import { documentKindOf, readDocument, type ReaderPorts } from '../src/services/meetingPipeline/meetingDocs/documentReader';
import { DocumentSources, MAX_PASTED_PICTURE_BYTES, suggestDocuments } from '../src/services/meetingPipeline/meetingDocs/documentSources';
import { KEY_WIDTH, MAX_PIECES, MIN_PICTURE_SCALE, PIECE_HEIGHT, PIECE_WIDTH, planPieces } from '../src/services/meetingPipeline/meetingDocs/picturePieces';
import type { SweepPolicy } from '../src/services/inboxSweep/sweepGuard';
import { MeetingDocumentsModal, pastedName } from '../src/ui/modals/MeetingDocumentsModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { NOTE, signal, world } from './helpers/meetingDocWorld';
import { PNG_1PX } from './helpers/meetingDocFixtures';

/** A header that states the size; the fake drawing port never decodes it. */
function png(width = 1600, height = 900, mark = 0): Uint8Array {
    const bytes = new Uint8Array([...Buffer.from(PNG_1PX, 'base64'), mark]);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return bytes;
}
const reply = (text: string, complete = true): string => JSON.stringify({ pictures: [{ p: 'P1', text, complete }] });
const BOARD = 'Task | Owner | Due | State\nOrder paint | Alex Example | 3 May | Late\nBook room | [unreadable] | 9 May | Done';
const options = { notes: false, hidden: false };

async function pastedRun(w: Awaited<ReturnType<typeof world>>, names = ['Screenshot a.png']) {
    expect((await w.service.open(NOTE)).ok).toBe(true);
    const chosen = [];
    for (const [i, name] of names.entries()) {
        const picked = await w.service.read({ pasted: { name, bytes: png(1600, 900, i) } }, options);
        if (!picked.ok) throw new Error(picked.error);
        chosen.push({ picked: picked.value, pictures: true });
    }
    const run = w.service.confirm(chosen);
    if (!run.ok) throw new Error(run.error);
    return { run: run.value, chosen };
}

describe('pieces that keep small text readable', () => {
    it('keeps a usual screenshot whole and never shrinks past the limit', () => {
        expect(planPieces(1920, 1080)).toMatchObject({ scale: 1, pieces: [{ x: 0, y: 0, width: 1920, height: 1080, key: 0 }] });
        expect(planPieces(2560, 1440)?.pieces).toHaveLength(1);
    });
    it.each([[1200, 6000], [5200, 1100], [4000, 3000]])('cuts %i x %i into overlapping pieces that cover it', (width, height) => {
        const plan = planPieces(width, height);
        expect(plan?.scale).toBeGreaterThanOrEqual(MIN_PICTURE_SCALE);
        expect(plan!.pieces.length).toBeGreaterThan(1);
        for (const p of plan!.pieces) {
            expect(p.key + p.width).toBeLessThanOrEqual(PIECE_WIDTH);
            expect(p.height).toBeLessThanOrEqual(PIECE_HEIGHT);
            expect(p.key).toBe(p.x === 0 ? 0 : KEY_WIDTH);
        }
        expect(Math.max(...plan!.pieces.map((p) => p.x + p.width))).toBe(plan!.width);
        expect(Math.max(...plan!.pieces.map((p) => p.y + p.height))).toBe(plan!.height);
        for (let y = 0; y < plan!.height; y += 7) expect(plan!.pieces.some((p) => p.y <= y && y < p.y + p.height)).toBe(true);
    });
    it('refuses what would need too many pieces', () => {
        expect(planPieces(1200, 20_000)).toBeNull();
        expect(planPieces(1200, 6000)!.pieces.length).toBeLessThanOrEqual(MAX_PIECES);
    });
});

describe('a picture as a document', () => {
    const ports = {} as ReaderPorts;
    it('is one place with one picture part, whatever its name says', async () => {
        for (const name of ['a.png', 'a.JPG', 'a.jpeg', 'a.webp']) expect(documentKindOf(name)).toBe('image');
        const read = await readDocument('board.jpg', png(), options, ports);
        expect(read).toMatchObject({ ok: true, value: { kind: 'image', places: [{ n: 1, parts: [{ kind: 'picture' }] }], pictures: [{ ext: 'png', screenshot: true }] } });
    });
    it('says why a picture cannot be taken', async () => {
        expect(await readDocument('a.png', new Uint8Array([1, 2, 3]), options, ports)).toMatchObject({ ok: false, error: 'meeting-docs-picture-unreadable' });
        expect(await readDocument('a.png', png(1200, 30_000), options, ports)).toMatchObject({ ok: false, error: 'meeting-docs-picture-too-large' });
    });
    it('is suggested like other files, and a pasted one is bounded', () => {
        expect(suggestDocuments([{ path: 'in/board.png', name: 'board.png', mtime: 0 }], 0, new Set())).toHaveLength(1);
        const sources = new DocumentSources({} as never, () => null, () => ({}) as SweepPolicy, 10);
        expect(sources.fromBytes('a.png', new Uint8Array(11))).toMatchObject({ ok: false, error: 'meeting-docs-too-large' });
        const roomy = new DocumentSources({} as never, () => null, () => ({}) as SweepPolicy);
        expect(roomy.fromBytes('a.png', new Uint8Array(MAX_PASTED_PICTURE_BYTES + 1))).toMatchObject({ ok: false, error: 'meeting-docs-picture-too-large' });
        expect(sources.fromBytes('a.png', new Uint8Array(0))).toMatchObject({ ok: false, error: 'meeting-docs-picture-unreadable' });
    });
});

describe('a run over screenshots', () => {
    it('sends nothing before the press, then the pieces, and writes the rows as lines the summary never sees', async () => {
        const w = await world();
        const sent: Array<{ type: string; text?: string }[]> = [];
        const ports = (w.service as unknown as { d: { askPictures: (p: never[]) => Promise<unknown> } }).d;
        const ask = ports.askPictures;
        ports.askPictures = async (parts) => { sent.push(parts); return ask(parts); };
        w.state.pictureReply = reply(BOARD);
        w.state.reply = '{"links":[{"t":"T1","d":["D1.1"]}]}';
        const before = w.state.files.get(NOTE)!;
        const { run } = await pastedRun(w);
        expect([w.state.pictures, w.state.texts.length]).toEqual([0, 0]);
        expect((await w.service.readPictures(run, signal(), () => {})).ok).toBe(true);
        expect(sent[0].map((p) => p.type)).toEqual(['text', 'image', 'image']);
        expect(sent[0][0].text).toContain('One line per row');
        const found = await w.service.find(run, signal(), () => {});
        expect(found.ok && found.value.links[0].lines[0]).toMatchObject({ text: BOARD, more: [{ base64: 'cccc' }] });
        expect((await w.service.add(run, [0])).ok).toBe(true);
        const note = w.state.files.get(NOTE)!;
        const own = [...w.state.files.entries()].filter(([path]) => path !== NOTE && path.startsWith('Transcripts/Screenshot a (')).map(([, text]) => text).join('\n');
        expect(own).toContain('- Task | Owner | Due | State\n- Order paint | Alex Example | 3 May | Late');
        expect(own).toContain('Read by AI from the picture.');
        expect(note).not.toContain('Order paint');
        expect(note).toContain('Screenshot a (1 picture)');
        expect(withoutDocuments(note)).toBe(before);
        const opened = await w.service.open(NOTE);
        expect(opened.ok && opened.value.sources).toMatchObject([{ name: 'Screenshot a (1 picture)', changed: false }]);
    });

    it('keeps the order of several screenshots, one request each', async () => {
        const w = await world();
        w.state.pictureReply = reply(BOARD);
        w.state.reply = '{"links":[{"t":"T1","d":["D1.1"]}]}';
        const { run } = await pastedRun(w, ['Screenshot a.png', 'Screenshot b.png']);
        expect(run.preview).toMatchObject({ requests: 4, transcriptSends: 2 });
        await w.service.readPictures(run, signal(), () => {});
        await w.service.find(run, signal(), () => {});
        expect((await w.service.add(run, [0, 1])).ok).toBe(true);
        const note = w.state.files.get(NOTE)!;
        expect(note.indexOf('Screenshot a (')).toBeLessThan(note.indexOf('Screenshot b ('));
    });

    it('marks a text that did not fit', async () => {
        const w = await world();
        w.state.pictureReply = reply('row | owner\n'.repeat(1000));
        w.state.reply = '{"links":[{"t":"T1","d":["D1.1"]}]}';
        const { run } = await pastedRun(w);
        await w.service.readPictures(run, signal(), () => {});
        const found = await w.service.find(run, signal(), () => {});
        const text = found.ok ? found.value.links[0].lines[0].text : '';
        expect(text.length).toBeLessThanOrEqual(MAX_SCREENSHOT_CHARS);
        expect(text).toContain(CUT_MARK);
    });

    it('marks a text the model says is not whole, and one from a cut-off answer', () => {
        const cut = (content: string, truncated: boolean): string | undefined => {
            const parsed = parsePictureAnswer(content, ['P1'], truncated, true);
            return parsed.ok ? parsed.value.texts.get('P1')?.text : undefined;
        };
        expect(cut(reply('a | b'), false)).toBe('a | b');
        expect(cut(reply('a | b', false), false)).toContain(CUT_MARK);
        expect(cut('{"pictures":[{"p":"P1","text":"a | b","complete":true},{"p":', true)).toContain(CUT_MARK);
    });

    it('stops on a keep-out word read from the picture', async () => {
        const w = await world();
        w.state.pictureReply = reply(BOARD);
        w.state.terms = ['paint'];
        const { run } = await pastedRun(w);
        expect(await w.service.readPictures(run, signal(), () => {})).toMatchObject({ ok: false, error: 'meeting-docs-kept-out' });
        expect(w.state.texts).toHaveLength(0);
    });

    it('fails a reading without an answer, and sends no transcript for a picture without text', async () => {
        const w = await world();
        w.state.pictureReply = 'no';
        const { run } = await pastedRun(w);
        expect(await w.service.readPictures(run, signal(), () => {})).toMatchObject({ ok: false, error: 'meeting-docs-pictures-failed' });
        w.state.pictureReply = reply('');
        expect((await w.service.readPictures(run, signal(), () => {})).ok).toBe(true);
        const found = await w.service.find(run, signal(), () => {});
        expect(found).toMatchObject({ ok: true, value: { links: [], noText: ['Screenshot a.png'] } });
        expect(w.state.texts).toHaveLength(0);
    });

    it('needs a model that reads pictures', async () => {
        const w = await world();
        const { chosen } = await pastedRun(w);
        (w.service as unknown as { d: { canReadImages: () => boolean } }).d.canReadImages = () => false;
        expect(w.service.confirm(chosen)).toMatchObject({ ok: false, error: 'meeting-docs-picture-needs-vision' });
    });
});

describe('pasting in the window', () => {
    const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0)); };
    const paste = (types: string[]): Event => {
        const event = new Event('paste', { cancelable: true });
        Object.defineProperty(event, 'clipboardData', {
            value: { items: types.map((type, i) => ({ kind: type.startsWith('text') ? 'string' : 'file', type, getAsFile: () => ({ type, arrayBuffer: async () => png(1600, 900, i).buffer }) })) },
        });
        document.dispatchEvent(event);
        return event;
    };
    beforeEach(() => { installObsidianDomShims(); });
    afterEach(() => { document.body.replaceChildren(); });

    it('names a screenshot by date and time and never twice the same', () => {
        const at = new Date(2026, 11, 16, 9, 5, 7);
        expect(pastedName(at, 'png', new Set())).toBe('Screenshot 2026-12-16 09.05.07.png');
        expect(pastedName(at, 'png', new Set(['Screenshot 2026-12-16 09.05.07.png']))).toBe('Screenshot 2026-12-16 09.05.07 (2).png');
    });

    it('takes pasted pictures in order, leaves text alone, and stops listening when closed', async () => {
        const w = await world();
        const modal = new MeetingDocumentsModal({} as never, { t: en } as never, w.service, NOTE);
        modal.open();
        await flush();
        expect(paste(['text/plain']).defaultPrevented).toBe(false);
        expect(paste(['image/png', 'image/png']).defaultPrevented).toBe(true);
        await flush();
        const names = Array.from(document.body.querySelectorAll('strong')).map((e) => e.textContent ?? '');
        expect(names).toHaveLength(2);
        expect(names[1]).toContain('(2)');
        expect(document.body.textContent).toContain(en.meetingDocs.pastedNotSaved);
        expect(document.body.textContent).toContain('Sends 2 pictures');
        expect(w.state.pictures).toBe(0);
        modal.close();
        expect(paste(['image/png']).defaultPrevented).toBe(false);
    });

    it('turns away a pasted or dropped picture over the attachment ceiling without reading it', async () => {
        const w = await world();
        const modal = new MeetingDocumentsModal({} as never, { t: en } as never, w.service, NOTE);
        modal.open();
        await flush();
        const read = vi.fn(async () => new ArrayBuffer(8));
        const event = new Event('paste', { cancelable: true });
        Object.defineProperty(event, 'clipboardData', {
            value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => ({ type: 'image/png', size: MAX_PASTED_PICTURE_BYTES + 1, arrayBuffer: read }) }] },
        });
        document.dispatchEvent(event);
        await flush();
        expect(read).not.toHaveBeenCalled();
        expect(document.body.querySelectorAll('strong')).toHaveLength(0);
        expect(document.body.textContent).toContain(en.guidance['meeting-docs-picture-too-large'].message);
    });

    it('keeps the order of two pastes when the first is read more slowly', async () => {
        // Pasted pictures are named by the clock second; pin it so a slow run cannot cross a second between the two pastes.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-18T17:07:49'));
        onTestFinished(() => { vi.useRealTimers(); });
        const w = await world();
        new MeetingDocumentsModal({} as never, { t: en } as never, w.service, NOTE).open();
        await flush();
        const slow = (ms: number): void => {
            const event = new Event('paste', { cancelable: true });
            const file = { type: 'image/png', arrayBuffer: () => new Promise((r) => setTimeout(() => r(png(1600, 900, ms).buffer), ms)) };
            Object.defineProperty(event, 'clipboardData', { value: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] } });
            document.dispatchEvent(event);
        };
        slow(30);
        slow(0);
        await new Promise((r) => setTimeout(r, 80));
        await flush();
        const names = Array.from(document.body.querySelectorAll('strong')).map((e) => e.textContent ?? '');
        expect(names).toHaveLength(2);
        expect(names[1]).toContain('(2)');
    });

    it('lets the person choose the sheets of a spreadsheet', async () => {
        const w = await world();
        const wb = XLSX.utils.book_new();
        for (const name of ['Tasks', 'Notes']) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Task', 'Owner'], ['one', 'Alex'], ['two', 'Kim']]), name);
        w.state.disk.set('C:\\invented\\plan.xlsx', new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer));
        const modal = new MeetingDocumentsModal({} as never, { t: en } as never, w.service, NOTE);
        modal.open();
        await flush();
        (modal as unknown as { addPick: (pick: { diskPath: string }, name: string) => void }).addPick({ diskPath: 'C:\\invented\\plan.xlsx' }, 'plan.xlsx');
        await flush();
        expect(document.body.textContent).toContain('Sends the text of 4 rows');
        const box = Array.from(document.body.querySelectorAll('label')).find((l) => l.textContent?.startsWith('Notes'))?.querySelector('input');
        box?.click();
        expect(document.body.textContent).toContain('Sends the text of 2 rows');
    });

    it('says what to do with a pasted format it cannot take', async () => {
        const w = await world();
        new MeetingDocumentsModal({} as never, { t: en } as never, w.service, NOTE).open();
        await flush();
        paste(['image/gif']);
        await flush();
        expect(document.body.querySelector('[role=alert]')?.textContent).toContain('PNG, JPEG or WebP');
    });
});
