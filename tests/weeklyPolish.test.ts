// @vitest-environment happy-dom
/** Weekly rhythm polish: a date is never shown twice, Back today leaves out the name, the fold counts things, the question has its own labels, Next meeting re-reads. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/filing/laterNote', () => ({ setLater: vi.fn(async () => ({ ok: true, value: undefined })) }));
vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        containerEl = document.createElement('div');
        constructor(public app: unknown) {}
        close(): void { /* not looked at */ }
    }
    class Btn { constructor(private p: HTMLElement) { this.el = p.createEl('button'); } el: HTMLButtonElement; setButtonText(t: string) { this.el.textContent = t; return this; } setCta() { return this; } onClick() { return this; } }
    return { ...real, Modal: DomModal, ButtonComponent: Btn };
});
vi.mock('../src/ui/views/processRefresh', () => ({ refreshProcessViews: vi.fn() }));

import { en } from '../src/i18n/en';
import { startsWithDate, titleWithoutDay } from '../src/utils/dateInTitle';
import { personAgendaText } from '../src/services/rhythm/personAgenda';
import { renderWaitingFold } from '../src/ui/components/PersonAgendaRow';
import { renderMeetingsBlock, type MeetingsBlockDeps } from '../src/ui/personMeetingsBlock';
import { ConfirmationModal } from '../src/ui/modals/ConfirmationModal';
import { RaiseHost } from '../src/ui/raiseHost';
import { installObsidianDomShims } from './helpers/obsidianDom';

const words = en.rhythm;
const open = (n: number) => ({ state: 'ok' as const, open: Array.from({ length: n }, (_, i) => ({ text: `t${i}` })) as never });

describe('a date is never shown twice', () => {
    it('leaves out the day a title begins with, only when it is the day shown', () => {
        expect(titleWithoutDay('2026-12-18 AIO agenda check one', '2026-12-18')).toBe('AIO agenda check one');
        expect(titleWithoutDay('2026-12-18 - Budget', '2026-12-18')).toBe('Budget');
        expect(titleWithoutDay('2026-12-10 Budget', '2026-12-18')).toBe('2026-12-10 Budget');
        expect(titleWithoutDay('2026-12-18', '2026-12-18')).toBe('2026-12-18');
        expect(titleWithoutDay('Budget', '2026-12-18')).toBe('Budget');
        expect(titleWithoutDay('Budget', null)).toBe('Budget');
        expect(startsWithDate('2026-12-18 Budget', '2026-12-18')).toBe(true);
    });
    it('Last met and All N meetings draw the title without its leading day', () => {
        installObsidianDomShims();
        const meetings = [{ path: 'a.md', title: '2026-12-18 Budget', day: '2026-12-18', meetingId: 'a' }, { path: 'b.md', title: '2026-12-10 Plan', day: '2026-12-10', meetingId: 'b' }];
        const deps: MeetingsBlockDeps = { isPerson: () => true, meetings: () => meetings as never, today: () => '2026-12-20', describe: (d) => d, open: () => undefined, text: { lastMet: 'Last met {date}:', all: 'All {n} meetings', more: 'more' } };
        const root = renderMeetingsBlock(document, deps, '5 People/Anna.md')!;
        expect(root.querySelector('.ai-organiser-person-meetings-last')!.textContent).toBe('Last met 2026-12-18: Budget');
        expect(Array.from(root.querySelectorAll('li')).map((l) => l.textContent)).toEqual(['2026-12-18: Budget', '2026-12-10: Plan']);
    });
});

describe('Back today leaves out the name', () => {
    it('says the rest only, with a capital; elsewhere the name stays', () => {
        const facts = { name: 'Anna', topics: open(2), waiting: { state: 'ok' as const, items: [{ id: 'x' }] as never } };
        expect(personAgendaText(facts, words, false)).toBe('2 topics to raise, waiting for 1 thing');
        expect(personAgendaText(facts, words)).toBe('Anna: 2 topics to raise, waiting for 1 thing');
        expect(personAgendaText({ ...facts, topics: open(0), waiting: { state: 'ok', items: [{ id: 'x' }, { id: 'y' }] as never } }, words, false)).toBe('Waiting for 2 things');
    });
});

describe('the waiting fold', () => {
    it('counts things, with the plural helper', () => {
        installObsidianDomShims();
        const labels = { open: 'Open', done: 'Done', waitingFold: words.agendaWaitingFold, nextMeeting: 'Next meeting…' };
        const one = document.createElement('div');
        renderWaitingFold(one, [{ id: '1', text: 'a' }] as never, labels, () => undefined, () => undefined);
        expect(one.querySelector('summary')!.textContent).toBe('Waiting for 1 thing');
        const two = document.createElement('div');
        renderWaitingFold(two, [{ id: '1', text: 'a' }, { id: '2', text: 'b' }] as never, labels, () => undefined, () => undefined);
        expect(two.querySelector('summary')!.textContent).toBe('Waiting for 2 things');
    });
});

describe('the earlier-meetings question', () => {
    it('uses its own two labels, and the usual ones without them', () => {
        installObsidianDomShims();
        const labels = (m: ConfirmationModal) => Array.from((m as unknown as { contentEl: HTMLElement }).contentEl.querySelectorAll('button')).map((b) => b.textContent);
        expect(labels(new ConfirmationModal({} as never, 'T', 'M', () => undefined, undefined, { confirm: words.linkEarlierAskYes, cancel: words.linkEarlierAskNo }))).toEqual(['Not now', 'Choose meetings']);
        expect(labels(new ConfirmationModal({} as never, 'T', 'M', () => undefined))).toEqual(['Cancel', 'Confirm']);
    });
});

describe('Next meeting on a raised row', () => {
    it('has the window read its agendas again', async () => {
        installObsidianDomShims();
        const plugin = { t: en, settings: {}, app: {} } as never;
        const again = vi.fn();
        const host = new RaiseHost(plugin, () => undefined, again);
        host.entries.set('k1', { raised: { added: true } as never, person: 'Anna', personPath: '5 People/Anna.md', offerNext: true, note: '' });
        const el = document.createElement('div');
        host.drawRaised(el, 'k1', async () => ({ ok: true, value: undefined }), () => undefined);
        (Array.from(el.querySelectorAll('button')).find((b) => b.textContent === en.rhythm.raiseNextMeeting) as HTMLButtonElement).click();
        (Array.from(el.querySelectorAll('button')).find((b) => b.textContent === en.filing.laterTomorrow) as HTMLButtonElement).click();
        for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
        expect(again).toHaveBeenCalledTimes(1);
    });
});
