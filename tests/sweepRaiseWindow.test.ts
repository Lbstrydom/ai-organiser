// @vitest-environment happy-dom
/** "Raise with…" in the sweep review: only on items that may be raised, the row cannot be added after it, the note counts as handled, and Undo gives it back. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => {
    const mod = await import('./mocks/obsidian');
    class DomModal {
        contentEl = document.createElement('div');
        containerEl = document.createElement('div');
        constructor(public app: unknown) {}
        open(): void { (this as unknown as { onOpen(): void }).onOpen(); }
        close(): void { (this as unknown as { onClose(): void }).onClose(); }
        onOpen(): void { /* nothing to set up */ }
        onClose(): void { /* nothing to clean up */ }
    }
    return { ...mod, Modal: DomModal };
});

import { en } from '../src/i18n/en';
import { createTFolder } from './mocks/obsidian';
import { World } from './helpers/raiseWorld';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { InboxSweepReviewModal } from '../src/ui/modals/InboxSweepReviewModal';
import type { NoteProposals } from '../src/services/inboxSweep/sweepService';
import type { CommitInput } from '../src/services/inboxSweep/sweepCommit';
import { itemKeys } from '../src/services/inboxSweep/sweepItemIdentity';

const flush = async (): Promise<void> => { for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0)); };
const note = (): NoteProposals => ({
    path: '0 Inbox/Call.md', contentHash: 'h1', dropped: 0, truncated: false, reported: [false, false, false],
    items: [
        { kind: 'next_action', text: 'Agree the budget', context: '', evidence: 'we must agree the budget' },
        { kind: 'waiting_for', text: 'the signed offer', context: '', evidence: 'Anna will send the offer', waitingOn: 'Anna Berg' },
        { kind: 'project', text: 'Move the office', context: '', evidence: 'moving the office is a project' },
    ],
});
let w: World;

function open(over: Record<string, unknown> = {}, quick = false) {
    const results: Array<CommitInput | null> = [];
    const base = w.plugin({ weeklyRhythm: true, featureFlags: { 'inbox-sweep': true }, sweepReportedItems: {}, meetingMyNames: ['Louis'], ...over }) as Record<string, unknown>;
    const plugin = { ...base, settings: { ...(base.settings as object), ...over } };
    const modal = new InboxSweepReviewModal({} as never, plugin as never, [note()], (r) => results.push(r), undefined, null, () => null, quick ? { text: 'Write it', allowSwept: true } : null);
    modal.open();
    const el = (modal as unknown as { contentEl: HTMLElement }).contentEl;
    return { modal, el, results, plugin };
}
const rowButtons = (el: HTMLElement): string[][] => Array.from(el.querySelectorAll('.ai-organiser-sweep-item')).map((r) => Array.from(r.querySelectorAll('button')).map((b) => b.textContent ?? ''));
const click = async (el: HTMLElement, label: string, within?: Element): Promise<void> => { (Array.from((within ?? el).querySelectorAll('button')).find((b) => b.textContent === label) as HTMLButtonElement).click(); await flush(); };
const boxes = (el: HTMLElement): HTMLInputElement[] => Array.from(el.querySelectorAll<HTMLInputElement>('.ai-organiser-sweep-item > input[type="checkbox"]'));

beforeEach(() => {
    installObsidianDomShims();
    w = new World();
    w.files.set('5 People', createTFolder('5 People'));
    w.files.set('0 Inbox', createTFolder('0 Inbox'));
    w.add('0 Inbox/Call.md', 'call');
    w.add('5 People/Anna Berg.md', '# Anna\n\n## Agenda\n\n- [ ] Old\n');
});
afterEach(() => { document.body.replaceChildren(); });

describe('where it is offered', () => {
    it('on a next action and a project, not on a waiting item', () => {
        const { el } = open();
        expect(rowButtons(el).map((b) => b.includes(en.rhythm.raiseWith))).toEqual([true, false, true]);
    });
    it.each([['the switch is off', { weeklyRhythm: false }], ['no people folder', { peopleNotesFolder: '' }], ['no inbox feature', { featureFlags: {} }]])('nothing when %s', (_n, over) => {
        const { el } = open(over);
        expect(el.textContent).not.toContain(en.rhythm.raiseWith);
    });
    it('not in quick mode, where one task is sent as written', () => {
        const { el } = open({}, true);
        expect(el.textContent).not.toContain(en.rhythm.raiseWith);
    });
});

describe('raise, then Undo', () => {
    it('saves the keys, locks the row, counts the note as handled, adds nothing to the report; Undo gives it all back', async () => {
        const { el, results, plugin, modal } = open();
        const first = el.querySelector('.ai-organiser-sweep-item') as HTMLElement;
        await click(el, en.rhythm.raiseWith, first);
        await click(el, 'Anna Berg', first).catch(() => undefined);
        // the picker has no present names in a sweep: type the name
        const input = first.querySelector('input[type="text"][aria-label="Search all people"]') as HTMLInputElement;
        input.value = 'anna';
        input.dispatchEvent(new Event('input'));
        await click(el, 'Anna Berg (5 People)', first);
        const settings = (plugin as unknown as { settings: { sweepReportedItems: Record<string, string[]> } }).settings;
        expect(settings.sweepReportedItems['0 Inbox/Call.md']).toEqual(itemKeys({ text: 'Agree the budget', evidence: 'we must agree the budget', edited: 'Agree the budget' }));
        expect(w.disk.get('5 People/Anna Berg.md')).toContain('- [ ] Agree the budget [[0 Inbox/Call]]');
        expect(first.textContent).toContain("On Anna Berg's agenda, not sent to Google Tasks");
        expect(boxes(el)[0].disabled).toBe(true);
        expect(boxes(el)[0].checked).toBe(false);
        // The note follows its items: nothing else ticked, the raised one counts as handled
        const swept = el.querySelector<HTMLInputElement>('.ai-organiser-sweep-swept input')!;
        expect(swept.checked).toBe(false);
        await click(el, en.rhythm.raiseUndo, first);
        expect(settings.sweepReportedItems).toEqual({});
        expect(w.disk.get('5 People/Anna Berg.md')).toBe('# Anna\n\n## Agenda\n\n- [ ] Old\n');
        expect(boxes(el)[0].disabled).toBe(false);
        expect(first.textContent).toContain(en.rhythm.raiseWith);
        modal.close();
        expect(results).toEqual([null]);
    });

    it('words edited while the picker is open: the topic and its keys are the edited words', async () => {
        const { el, plugin } = open();
        const first = el.querySelector('.ai-organiser-sweep-item') as HTMLElement;
        await click(el, en.rhythm.raiseWith, first);
        const words = first.querySelector(`input[aria-label="${'Item text'}"]`) ?? first.querySelector('input[type="text"]:not([aria-label="Search all people"])') as HTMLInputElement;
        (words as HTMLInputElement).value = 'Agree the smaller budget';
        words.dispatchEvent(new Event('input'));
        const input = first.querySelector('input[type="text"][aria-label="Search all people"]') as HTMLInputElement;
        input.value = 'anna';
        input.dispatchEvent(new Event('input'));
        await click(el, 'Anna Berg (5 People)', first);
        const settings = (plugin as unknown as { settings: { sweepReportedItems: Record<string, string[]> } }).settings;
        expect(w.disk.get('5 People/Anna Berg.md')).toContain('- [ ] Agree the smaller budget [[0 Inbox/Call]]');
        expect(settings.sweepReportedItems['0 Inbox/Call.md']).toEqual(itemKeys({ text: 'Agree the budget', evidence: 'we must agree the budget', edited: 'Agree the smaller budget' }));
    });

    it('a raised row is not lost by closing, and is never in what is added', async () => {
        const { el, results, modal } = open();
        const first = el.querySelector('.ai-organiser-sweep-item') as HTMLElement;
        await click(el, en.rhythm.raiseWith, first);
        const input = first.querySelector('input[type="text"][aria-label="Search all people"]') as HTMLInputElement;
        input.value = 'anna';
        input.dispatchEvent(new Event('input'));
        await click(el, 'Anna Berg (5 People)', first);
        // closing asks for nothing: nothing is ticked and nothing was written by the person
        modal.close();
        expect(results).toEqual([null]);
    });
});
