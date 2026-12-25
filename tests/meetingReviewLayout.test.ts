// @vitest-environment happy-dom
/** The review window with many meetings: one open at a time, ticks kept across them, and the buttons never scrolled away. */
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
import { emptyLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import { buildReviewModel, type ReviewModel } from '../src/services/meetingPipeline/reviewModel';
import { MeetingActionsReviewModal } from '../src/ui/modals/MeetingActionsReviewModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { ACTIONS } from './helpers/taskListOffCases';
import { flush } from './helpers/testUtils';

const NOTE = `# Plan\n\n${ACTIONS}`;
const model = (n: number): Promise<ReviewModel> => buildReviewModel(Array.from({ length: n }, (_, i) => ({
    notePath: `m${i}.md`, title: `Meeting ${i}`, recorded: '2027-01-12', meetingId: `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`, voice: false, parsed: parseMeetingActions(NOTE, ['Louis'], false),
})), emptyLedger(), []);
async function open(n: number, focusPath?: string): Promise<void> {
    const service = { open: async () => ({ ok: true, value: await model(n) }), reviewer: () => 'this', canSend: () => true, hasSecret: async () => true, files: { unreadable: 0, unshared: null }, send: async () => ({ ok: true, value: { sent: 0 } }), afterSend: async () => undefined };
    new MeetingActionsReviewModal({} as never, { t: en, settings: DEFAULT_SETTINGS } as never, service as never, focusPath).open();
    // The window is drawn after many hashes, one after the other: a busy computer needs more than a fixed number of turns.
    await vi.waitFor(() => expect(groups()).toHaveLength(n), { timeout: 4000 });
    await flush(20);
}
const groups = (): HTMLDetailsElement[] => Array.from(document.querySelectorAll<HTMLDetailsElement>('details.ai-organiser-meeting-group'));
const openOnes = (): number[] => groups().flatMap((g, i) => g.open ? [i] : []);
async function unfold(i: number): Promise<void> { groups()[i].open = true; groups()[i].dispatchEvent(new Event('toggle')); await flush(20); }
const send = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('button.mod-cta')!;

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); });

describe('review window with many meetings', () => {
    it('opened without a note, only the first meeting is open', async () => {
        await open(5);
        expect(groups()).toHaveLength(5);
        expect(openOnes()).toEqual([0]);
    });

    it('opening one meeting closes the others', async () => {
        await open(5);
        await unfold(3);
        expect(openOnes()).toEqual([3]);
    });

    it('opened from a note, that meeting is the one open', async () => {
        await open(3, 'm2.md');
        expect(openOnes()).toEqual([0]);
        expect(groups()[0].textContent).toContain('Meeting 2');
    });

    it('opened from a note that is not in the list, the first meeting is open', async () => {
        await open(3, 'elsewhere.md');
        expect(openOnes()).toEqual([0]);
    });

    it('ticks stay when another meeting is opened, and the button counts all of them', async () => {
        await open(3);
        const first = groups()[0].querySelector<HTMLInputElement>('li input[type=checkbox]')!;
        first.checked = true; first.dispatchEvent(new Event('change'));
        await unfold(1);
        const again = groups()[0].querySelector<HTMLInputElement>('li input[type=checkbox]')!;
        expect(again.checked).toBe(true);
        // The one ticked by hand, and the own actions of the meeting that is open now
        const own = groups()[1].querySelectorAll('.ai-organiser-meeting-rows li input[type=checkbox]:checked').length;
        expect(own).toBeGreaterThan(0);
        expect(send().textContent).toBe(en.meetingPipeline.sendSelected.replace('{count}', String(1 + own)));
    });

    it('a closed meeting with ticks says how many', async () => {
        await open(3);
        const first = groups()[0].querySelector<HTMLInputElement>('li input[type=checkbox]')!;
        first.checked = true; first.dispatchEvent(new Event('change'));
        await unfold(1);
        expect(groups()[0].querySelector('summary')!.textContent).toContain(en.meetingPipeline.reviewTickedCount.replace('{count}', '1'));
        expect(groups()[1].querySelector('summary')!.textContent).not.toContain(en.meetingPipeline.reviewTickedCount.replace('{count}', '1'));
    });

    it('a row is the tick box and one body, so the date and buttons line up under the text', async () => {
        await open(2);
        const row = groups()[0].querySelector('li.ai-organiser-meeting-row')!;
        expect(Array.from(row.children).map((c) => c.tagName + '.' + (c.className || ''))).toEqual(['INPUT.', 'DIV.ai-organiser-meeting-body']);
        const body = row.querySelector('.ai-organiser-meeting-body')!;
        expect(body.querySelector('.ai-organiser-meeting-text')).not.toBeNull();
        expect(body.querySelector('.ai-organiser-meeting-due')).not.toBeNull();
    });

    it('the buttons are outside the scrolled part', async () => {
        await open(15);
        const footer = document.querySelector('.ai-organiser-meeting-footer')!;
        const scroller = document.querySelector('.ai-organiser-meeting-scroll')!;
        expect(scroller).not.toBeNull();
        expect(scroller.contains(footer)).toBe(false);
        expect(scroller.contains(groups()[14])).toBe(true);
        expect(send()).not.toBeNull();
    });
});
