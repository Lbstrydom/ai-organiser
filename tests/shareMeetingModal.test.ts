// @vitest-environment happy-dom
/** "Share this meeting": the window shows every line, keeps what the person took out, and hands over exactly what is left. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => {
    const m = await import('./mocks/obsidian');
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        title = '';
        constructor(public app: unknown) { document.body.appendChild(this.modalEl); this.modalEl.appendChild(this.contentEl); }
        setTitle(t: string): void { this.title = t; }
        open(): void { (this as unknown as { onOpen(): void }).onOpen(); }
        close(): void { (this as unknown as { onClose(): void }).onClose(); }
    }
    return { ...m, Modal: DomModal };
});

import { shareLabels } from '../src/commands/meetingWordExport';
import { en } from '../src/i18n/en';
import { parseMeetingDocument, type MeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { buildShareCopy } from '../src/services/meetingPipeline/shareCopy';
import { shareSnapshot } from '../src/services/meetingPipeline/shareVersion';
import { ShareMeetingModal, type ShareHow, type ShareMeetingOptions } from '../src/ui/modals/ShareMeetingModal';
import { levelsNote, MINE } from './helpers/levelsNote';
import { installObsidianDomShims } from './helpers/obsidianDom';

installObsidianDomShims();
const LABELS = shareLabels({ t: en } as never);
const parsed = (text: string): MeetingDocument => { const r = parseMeetingDocument(text, { kind: 'meeting', basename: 'x', myNames: MINE }); if (!r.ok) throw new Error(r.error); return r.value; };

type Sent = { how: ShareHow; plain: string };
function open(over: { privacy?: ShareMeetingOptions["privacy"]; doc?: MeetingDocument; leftOut?: string; main?: 'copy' | 'word'; answer?: () => Promise<boolean> } = {}) {
    const sent: Sent[] = [];
    const modal = new ShareMeetingModal({} as never, {
        t: en, snapshot: shareSnapshot(over.doc ?? parsed(levelsNote()), LABELS), ...(over.privacy ? { privacy: over.privacy } : {}),
        day: '10 December 2026', leftOut: over.leftOut ?? '', main: over.main ?? 'copy',
        run: (how, doc) => { sent.push({ how, plain: buildShareCopy(doc, LABELS).plain }); return over.answer ? over.answer() : Promise.resolve(true); },
    });
    modal.open();
    const el = modal.contentEl;
    const label = (text: string): HTMLLabelElement => { const l = Array.from(el.querySelectorAll('label')).find((x) => x.textContent?.startsWith(text)); if (!l) throw new Error(`no row ${text}`); return l; };
    const box = (text: string): HTMLInputElement => label(text).querySelector('input')!;
    const click = (text: string): void => { const b = box(text); b.checked = !b.checked; b.dispatchEvent(new Event('change')); };
    const button = (text: string): HTMLButtonElement => { const b = Array.from(el.querySelectorAll('button')).find((x) => x.textContent === text); if (!b) throw new Error(`no button ${text}`); return b; };
    return { modal, el, sent, label, box, click, button, text: () => el.textContent ?? '' };
}
const t = en.meetingPipeline;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('the share window', () => {
    beforeEach(() => { document.body.replaceChildren(); });

    it('opens on the first page, says to look, and offers three ways out', () => {
        const w = open({ leftOut: 'Left out: "My notes".' });
        for (const s of [t.shareCheck, 'Left out: "My notes".', '10 December 2026', 'In short', 'Decided', 'Still open', 'Needs an owner', 'Anna Berg']) expect(w.text()).toContain(s);
        expect(w.box(t.shareDetails).checked).toBe(false);
        expect(w.text()).not.toContain('Topics');
        expect(Array.from(w.el.querySelectorAll('button')).map((b) => b.textContent)).toEqual([t.shareCopyButton, t.shareWordButton, t.shareActionsButton]);
        expect(w.button(t.shareCopyButton).classList.contains('mod-cta')).toBe(true);
    });

    it('says where to add the name when the app does not know whose actions they are', () => {
        const own = { kind: 'meeting' as const, title: 'T', leftOut: [], sections: [{ id: 'actions' as const, actions: [{ owner: 'Your actions', runs: [{ text: 'Dig' }], done: false }] }] };
        const w = open({ doc: own });
        expect(w.text()).toContain(t.shareUnnamedHint);
        expect(w.text()).not.toContain('Your actions');
        expect(open().text()).not.toContain(t.shareUnnamedHint);
    });

    it('opened for Word, saving is the main button', () => {
        const w = open({ main: 'word' });
        expect(w.el.querySelector('button')?.textContent).toBe(t.shareWordButton);
        expect(w.el.querySelectorAll('.mod-cta')).toHaveLength(1);
    });

    it('a line taken out stays in place, is not sent, and its heading shows that a part is out', async () => {
        const w = open();
        w.click('Book the hall');
        expect(w.label('Book the hall').classList.contains('is-out')).toBe(true);
        expect([w.box('Needs an owner').checked, w.label('Needs an owner').classList.contains('is-out')]).toEqual([false, true]);
        expect(w.box('Actions').indeterminate).toBe(true);
        w.button(t.shareCopyButton).click();
        await settle();
        expect(w.sent).toHaveLength(1);
        expect(w.sent[0].plain).not.toMatch(/Book the hall|Needs an owner/);
        expect(w.sent[0].plain).toContain('Order the hedge plants');
    });

    it('topics are shown open with the word that folding hides nothing, and what was taken out survives the tick', async () => {
        const w = open({ answer: () => Promise.resolve(false) });
        w.click('Order the hedge plants');
        w.click(t.shareDetails);
        expect(w.text()).toContain(t.shareFolded);
        expect(w.box('Order the hedge plants').checked).toBe(false);
        w.click('Topics');
        w.click(t.shareDetails);
        expect(w.text()).not.toContain(t.shareFolded);
        w.click(t.shareDetails);
        expect(w.box('Topics').checked).toBe(false);
        w.button(t.shareWordButton).click();
        await settle();
        expect(w.sent[0].how).toBe('word');
        expect(w.sent[0].plain).not.toContain('Topics');
    });

    it('with nothing left there is nothing to press, and without actions no copy of them', () => {
        const w = open();
        w.click('Actions');
        expect([w.button(t.shareActionsButton).disabled, w.button(t.shareCopyButton).disabled]).toEqual([true, false]);
        for (const s of ['In short', 'Decided', 'Still open']) w.click(s);
        expect([w.button(t.shareWordButton).disabled, w.button(t.shareCopyButton).disabled]).toEqual([true, true]);
        w.click('Decided');
        expect(w.button(t.shareCopyButton).disabled).toBe(false);
    });

    it('while one runs nothing else can be pressed; a cancel or a failure leaves the window as it was', async () => {
        let finish: (done: boolean) => void = () => undefined;
        const w = open({ answer: () => new Promise((r) => { finish = r; }) });
        w.click('Book the hall');
        w.button(t.shareWordButton).click();
        w.button(t.shareCopyButton).click();
        expect(w.sent).toHaveLength(1);
        expect(Array.from(w.el.querySelectorAll('input, button')).every((x) => (x as HTMLInputElement).disabled)).toBe(true);
        finish(false);
        await settle();
        expect(w.button(t.shareCopyButton).disabled).toBe(false);
        expect(w.box('Book the hall').checked).toBe(false);
        expect(w.el.childElementCount).toBeGreaterThan(0);
    });

    it('closes when done; closed meanwhile, it is not touched again', async () => {
        const w = open();
        w.button(t.shareCopyButton).click();
        await settle();
        expect(w.el.childElementCount).toBe(0);
        let finish: (done: boolean) => void = () => undefined;
        const x = open({ answer: () => new Promise((r) => { finish = r; }) });
        x.button(t.shareCopyButton).click();
        x.modal.close();
        const close = vi.spyOn(x.modal, 'close');
        finish(true);
        await settle();
        expect(close).not.toHaveBeenCalled();
    });

    it('a note with nothing for the first page says where the rest is', () => {
        const w = open({ doc: { kind: 'meeting', title: 'T', leftOut: [], sections: [{ id: 'minutes', blocks: [{ type: 'paragraph', runs: [{ text: 'Only this' }] }] }] } });
        expect(w.text()).toContain(t.shareNoFirstPage);
        expect(w.button(t.shareCopyButton).disabled).toBe(true);
        w.click(t.shareDetails);
        expect(w.text()).not.toContain(t.shareNoFirstPage);
        expect(w.button(t.shareCopyButton).disabled).toBe(false);
    });

    it('words are shown as words, never as markup', () => {
        const w = open({ doc: { kind: 'meeting', title: '<b>T</b>', leftOut: [], sections: [{ id: 'glance', blocks: [{ type: 'paragraph', runs: [{ text: '<img src=x>' }] }] }] } });
        expect(w.el.querySelector('img, b')).toBeNull();
        expect(w.text()).toContain('<img src=x>');
    });
});

describe('private lines in the share window', () => {
    beforeEach(() => { document.body.replaceChildren(); });
    const snapshotIds = () => shareSnapshot(parsed(levelsNote()), LABELS).rows.filter((r) => r.kind === 'line');

    it('waits for the check, unticks what it finds with the reason, and lets the person tick it again', async () => {
        const line = snapshotIds()[0];
        const text = line.runs.map((r) => r.text).join('');
        const w = open({ privacy: { flags: new Map(), check: () => Promise.resolve(new Map([[line.id, 'criticism' as const]])) } });
        expect(w.button(t.shareCopyButton).disabled).toBe(true);
        await settle();
        expect(w.button(t.shareCopyButton).disabled).toBe(false);
        expect(w.box(text).checked).toBe(false);
        expect(w.label(text).textContent).toContain(t.sharePrivate.criticism);
        w.click(text);
        expect(w.box(text).checked).toBe(true);
    });

    it('says so when the check cannot run', async () => {
        const w = open({ privacy: { flags: new Map(), check: () => Promise.resolve(null) } });
        await settle();
        expect(w.text()).toContain(t.shareCheckFailed);
        expect(w.button(t.shareCopyButton).disabled).toBe(false);
    });
});
