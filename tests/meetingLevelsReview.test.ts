// @vitest-environment happy-dom
/** Only the person's own lines of the unfolded meeting are ticked (invariant 15, A9). Invented. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(): void { /* not looked at */ }
        onOpen(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { this.modalEl.remove(); }
    }
    return { ...real, Modal: DomModal };
});
vi.mock('../src/commands/inboxSweepCommands', () => ({ runSendApproved: vi.fn(async () => undefined) }));

import { en } from '../src/i18n/en';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import type { Selection } from '../src/services/meetingPipeline/meetingActionsService';
import { emptyLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import { buildReviewModel, type ReviewModel } from '../src/services/meetingPipeline/reviewModel';
import { MeetingActionsReviewModal } from '../src/ui/modals/MeetingActionsReviewModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { flush } from './helpers/testUtils';

const NOTE = `# Plan

## Actions

### Nina

- [ ] Order the hedge plants ^aio-aaaaaa

### Ben

- [ ] Paint the shed ^aio-bbbbbb

### Unassigned

- [ ] Book the hall ^aio-cccccc
`;
const model = (): Promise<ReviewModel> => buildReviewModel([0, 1].map((i) => ({
    notePath: `m${i}.md`, title: `Meeting ${i}`, recorded: '2027-01-12', meetingId: `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`, voice: false, parsed: parseMeetingActions(NOTE, ['Nina'], false),
})), emptyLedger(), []);
async function open(on = true, more: object = {}): Promise<void> {
    const service = { open: async () => ({ ok: true, value: await model() }), reviewer: () => 'this', canSend: () => true, hasSecret: async () => true, files: { unreadable: 0, unshared: null }, ...more };
    new MeetingActionsReviewModal({} as never, { t: en, settings: { ...DEFAULT_SETTINGS, meetingLevelsLayout: on, meetingReadWhole: true, meetingNoteFunctions: true, meetingMyNames: ['Nina'] } } as never, service as never).open();
    await flush(20);
}
const groups = (): HTMLDetailsElement[] => Array.from(document.querySelectorAll<HTMLDetailsElement>('details.ai-organiser-meeting-group'));
const rows = (g: number): HTMLInputElement[] => Array.from(groups()[g].querySelectorAll<HTMLInputElement>('li input[type=checkbox]'));
const ticked = (g: number): boolean[] => rows(g).map((b) => b.checked);
const all = (g: number): HTMLInputElement => groups()[g].querySelector<HTMLInputElement>('.ai-organiser-meeting-all input')!;
const set = (box: HTMLInputElement, on: boolean): void => { box.checked = on; box.dispatchEvent(new Event('change')); };
async function unfold(i: number): Promise<void> {
    groups().forEach((g, n) => { if (g.open && n !== i) { g.open = false; g.dispatchEvent(new Event('toggle')); } });
    groups()[i].open = true; groups()[i].dispatchEvent(new Event('toggle'));
    await flush(20);
}
const count = (): string => document.querySelector('button.mod-cta')!.textContent!.replace(/\D/g, '');

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); });

describe('ticks in levels', () => {
    it('ticks the own line of the unfolded meeting only', async () => {
        await open();
        expect(ticked(0)).toEqual([true, false]);
        expect(ticked(1)).toEqual([false, false]);
        expect(count()).toBe('1');
    });
    it('folding takes its ticks back, keeps the person\'s own, and unfolding ticks again', async () => {
        await open();
        set(rows(0)[1], true);
        await unfold(1);
        expect(ticked(0)).toEqual([false, true]);
        expect(ticked(1)).toEqual([true, false]);
        expect(count()).toBe('2');
        await unfold(0);
        expect(ticked(0)).toEqual([true, true]);
    });
    it('a line the person unticked is not ticked again', async () => {
        await open();
        set(rows(0)[0], false);
        await unfold(1);
        await unfold(0);
        expect(ticked(0)).toEqual([false, false]);
    });
    it('Select all takes only the own lines', async () => {
        await open();
        set(all(0), false);
        set(all(0), true);
        expect(ticked(0)).toEqual([true, false]);
    });
    it('does the same in the other layouts', async () => {
        await open(false);
        expect(ticked(0)).toEqual([true, false]);
    });
    it('the own rows come first, the rest folded with its count, and the box says when only some are ticked', async () => {
        await open();
        const folds = Array.from(groups()[0].querySelectorAll<HTMLDetailsElement>('.ai-organiser-meeting-fold'));
        expect(folds.map((f) => [f.querySelector('summary')!.textContent, f.open])).toEqual([['No owner yet (1)', false], ['For other people (1)', false]]);
        expect(groups()[0].querySelector('ul')!.textContent).toContain('Order the hedge plants');
        set(rows(0)[1], true);
        expect(folds[0].querySelector('summary')!.textContent).toBe('No owner yet (1) · 1 ticked');
    });
    it('Send with a tick folded out of sight opens it and sends nothing; the next press sends what was ticked', async () => {
        const sent: string[][] = [];
        await open(true, { send: async (sel: Selection[]) => { sent.push(sel.map((s) => s.row.line.text)); return { ok: true, value: { sent: sel.length } }; }, afterSend: async () => undefined });
        set(rows(0)[1], true);
        await unfold(1);
        set(rows(1)[0], false);
        const send = (): void => { document.querySelector<HTMLButtonElement>('button.mod-cta')!.click(); };
        send();
        await flush(20);
        expect(sent).toEqual([]);
        expect(groups().map((g) => g.open)).toEqual([true, true]);
        expect(groups()[0].querySelector<HTMLDetailsElement>('.ai-organiser-meeting-fold')!.open).toBe(true);
        expect(document.querySelector('.ai-organiser-meeting-status')!.textContent).toContain('1 ticked action was folded away');
        for (const g of groups()) g.dispatchEvent(new Event('toggle'));
        expect(count()).toBe('1');
        send();
        await flush(20);
        expect(sent).toEqual([['Book the hall']]);
    });
});
