// @vitest-environment happy-dom
/** The weekly review on the waiting page: off changes nothing, six steps with a fixed number, heading focus, one-line empties, failed sources, nothing written by walking. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => {
    const m = await import('./mocks/obsidian');
    class DomItemView {
        contentEl: HTMLElement = document.createElement('div');
        app = {
            workspace: { openLinkText: (...a: unknown[]) => { calls.created.push(a); }, getLeaf: () => ({ openFile: (f: { path: string }, st?: unknown) => { calls.open.push([f.path, st]); return Promise.resolve(); } }) },
            vault: { getAbstractFileByPath: (p: string) => (existing.has(p) ? Object.assign(new m.TFile(), { path: p }) : null) },
            metadataCache: { getFirstLinkpathDest: (link: string) => (existing.has(`${link}.md`) ? { path: `${link}.md` } : null) },
        };
        constructor(public leaf: unknown) {}
        register(): void { /* no-op */ }
        registerEvent(): void { /* no-op */ }
    }
    return { ...m, ItemView: DomItemView };
});

const existing = new Set<string>();
const calls = { created: [] as unknown[][], open: [] as unknown[][], tick: [] as string[], bring: [] as string[], load: 0, writes: 0 };
let rhythm = true;
let data: unknown;
vi.mock('../src/services/rhythm/rhythmGate', () => ({ weeklyRhythmOn: () => rhythm }));
let gate: Promise<void> | null = null;
const asides: string[][] = [];
vi.mock('../src/services/rhythm/weeklyReviewService', () => ({ loadReview: vi.fn(async (_p: unknown, aside: string[]) => { calls.load++; asides.push(aside); if (gate) await gate; return data; }) }));
vi.mock('../src/services/rhythm/reportItems', () => ({ tickReportItem: vi.fn(async (_p: unknown, id: string) => { calls.tick.push(id); return { ok: true, value: undefined }; }) }));
vi.mock('../src/services/filing/laterNote', () => ({ bringBack: vi.fn(async (_p: unknown, paths: string[]) => { calls.bring.push(...paths); return { items: [], errors: [], warnings: [], isPartial: false }; }), firstFailure: () => null, setLater: vi.fn(async () => { calls.writes++; return { ok: true, value: undefined }; }) }));

import { ProcessView } from '../src/ui/views/ProcessView';
import { WaitingStore, type WaitingRead } from '../src/services/process/waitingStore';
import { getTranslations } from '../src/i18n';
import type { ProcessItem } from '../src/services/process/processProjection';
import { flush } from './helpers/testUtils';

type Opts = { text?: string; cls?: string; attr?: Record<string, string> };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}) { const e = document.createElement(tag); if (o.text) e.textContent = o.text; if (o.cls) e.className = o.cls; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.appendChild(e); return e; };
proto.createDiv = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('div', o); };
proto.createSpan = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('span', o); };
proto.empty = function (this: HTMLElement) { this.replaceChildren(); };
proto.addClass = function (this: HTMLElement, c: string) { this.classList.add(c); };
proto.setText = function (this: HTMLElement, t: string) { this.textContent = t; };
(globalThis as unknown as { activeDocument: Document }).activeDocument = document;

const meeting = (i: number): ProcessItem => ({ sourceId: `m${i}`, group: 'meetings', title: `Meeting ${i}`, actions: ['reviewActions', 'open'], route: { type: 'meeting-review', path: `0 Inbox/m${i}.md` }, path: `0 Inbox/m${i}.md` });
const base = { newRecordings: 0, processing: 0, reading: 0, signedOut: false };
const line = (n: number, day = '2026-12-01') => ({ id: `aio-${n}`, text: `Waiting for Anna Berg: thing ${n}`, ticked: false, day, source: `Note ${n}`, waiting: { name: 'Anna Berg' }, line: n });
const goodData = (o: Record<string, unknown> = {}) => ({
    today: '2026-12-20',
    waiting: { state: 'ok', value: [line(1), line(2)] },
    projects: { state: 'ok', value: { rows: [{ aioId: 'i1', notePath: '1 Projects/Alpha/Alpha.md', folder: '1 Projects/Alpha' }], reportFailed: false, unchecked: 0 } },
    agendas: { state: 'ok', value: [{ path: '5 People/Anna Berg.md', name: 'Anna Berg', text: 'Anna Berg: 2 topics to raise', day: '2026-12-30' }, { path: '5 People/Ben Olsen.md', name: 'Ben Olsen', text: 'Ben Olsen: 1 topic to raise', day: null }] },
    ...o,
});

let lastStore: WaitingStore | null = null;
let readNow: WaitingRead | null = null;
async function open(read?: Partial<WaitingRead>) {
    const full: WaitingRead = { groups: [{ group: 'meetings', items: [meeting(1)] }], ...base, setAside: [{ path: '2 Areas/Later.md', title: 'Later note', until: '2027-01-10' }], inbox: { meetings: 1, captures: 0, other: 2 }, ...read };
    readNow = full;
    const store = new WaitingStore({ read: () => Promise.resolve(readNow as WaitingRead), timers: { set: (fn) => { fn(); return 1; }, clear: () => undefined } });
    lastStore = store;
    const view = new ProcessView({} as never, { t: getTranslations('en'), waitingStore: store, settings: {} } as never);
    await view.onOpen();
    await flush(20);
    const el = (view as unknown as { contentEl: HTMLElement }).contentEl;
    document.body.append(el);
    return { view, el };
}
const press = async (el: HTMLElement, label: string): Promise<void> => { (Array.from(el.querySelectorAll('button')).find((b) => b.textContent === label) as HTMLButtonElement).click(); await flush(20); };
const buttons = (el: HTMLElement): string[] => Array.from(el.querySelectorAll('button')).map((b) => b.textContent ?? '');
const heading = (el: HTMLElement): string => el.querySelector('.ai-organiser-review-heading')?.textContent ?? '';

beforeEach(() => { existing.clear(); calls.created = []; rhythm = true; data = goodData(); calls.open = []; calls.tick = []; calls.bring = []; calls.load = 0; calls.writes = 0; document.body.replaceChildren(); });

describe('off', () => {
    it('the page has no review button and loads nothing', async () => {
        rhythm = false;
        const { el } = await open();
        expect(buttons(el)).not.toContain('Start the weekly review');
        expect(el.querySelector('.ai-organiser-review')).toBeNull();
        expect(calls.load).toBe(0);
    });
});

describe('the steps', () => {
    it('six steps with their number, ending with Finish; the heading has the focus after Next and Back', async () => {
        const { el } = await open();
        await press(el, 'Start the weekly review');
        expect(heading(el)).toBe('Inbox');
        expect(el.textContent).toContain('Step 1 of 6');
        const seen = [heading(el)];
        for (let i = 2; i <= 6; i++) {
            await press(el, 'Next');
            expect(document.activeElement).toBe(el.querySelector('.ai-organiser-review-heading'));
            expect(el.textContent).toContain(`Step ${i} of 6`);
            seen.push(heading(el));
        }
        expect(seen).toEqual(['Inbox', 'Set aside', 'Meetings to decide', 'Waiting for others', 'Projects with no next action in your notes', 'Agendas']);
        await press(el, 'Next');
        expect(heading(el)).toBe('That is everything.');
        expect(el.textContent).toContain('Still open: 2 things waiting in your inbox, 1 note set aside, 1 meeting waiting for a decision, 2 things you wait for, 1 project with no next action in your notes, 2 agendas with something to raise.');
        await press(el, 'Back');
        expect(heading(el)).toBe('Agendas');
        await press(el, 'Next');
        await press(el, 'Finish');
        expect(el.querySelector('.ai-organiser-review')).toBeNull();
        expect(buttons(el)).toContain('Start the weekly review');
    });

    it('walking every step, Back and Finish write nothing and call nothing', async () => {
        const { el } = await open();
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 6; i++) await press(el, 'Next');
        await press(el, 'Back');
        await press(el, 'Next');
        await press(el, 'Finish');
        expect(calls).toMatchObject({ tick: [], bring: [], writes: 0, open: [] });
    });

    it('a step whose source does not exist is left out and the numbers count what is there', async () => {
        data = goodData({ waiting: { state: 'absent' }, agendas: { state: 'absent' } });
        const { el } = await open({ inbox: null, groups: [] });
        await press(el, 'Start the weekly review');
        expect(el.textContent).toContain('Step 1 of 2');
        expect(heading(el)).toBe('Set aside');
    });

    it('an empty step is one line and no list', async () => {
        data = goodData({ waiting: { state: 'ok', value: [] } });
        const { el } = await open({ inbox: { meetings: 0, captures: 0, other: 0 }, setAside: [] });
        await press(el, 'Start the weekly review');
        expect(el.querySelector('.ai-organiser-review-body')!.textContent).toBe('Your inbox is empty.');
        expect(el.querySelector('ul')).toBeNull();
        await press(el, 'Next');
        expect(el.querySelector('.ai-organiser-review-body')!.textContent).toBe('Nothing is set aside.');
    });

    it('five rows, then Show 5 more', async () => {
        data = goodData({ waiting: { state: 'ok', value: Array.from({ length: 7 }, (_, i) => line(i + 1)) } });
        const { el } = await open();
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 3; i++) await press(el, 'Next');
        expect(el.querySelectorAll('ul li')).toHaveLength(5);
        await press(el, 'Show 2 more');
        expect(el.querySelectorAll('ul li')).toHaveLength(7);
        expect(buttons(el).some((b) => b.startsWith('Show '))).toBe(false);
    });
});

describe('sources that fail', () => {
    it('a failed report is said so with Try again, never an empty list; the end says it could not be checked', async () => {
        data = goodData({ waiting: { state: 'failed', error: 'sweep-report-too-large' }, projects: { state: 'ok', value: { rows: [], reportFailed: true, unchecked: 0 } } });
        const { el } = await open();
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 3; i++) await press(el, 'Next');
        expect(el.textContent).toContain('Your task report could not be read.');
        expect(el.querySelector('ul')).toBeNull();
        const before = calls.load;
        data = goodData();
        await press(el, 'Try again');
        expect(calls.load).toBe(before + 1);
        expect(el.querySelectorAll('ul li')).toHaveLength(2);
    });
    it('projects say the report could not be read; the end says waiting could not be checked', async () => {
        data = goodData({ waiting: { state: 'failed', error: 'x' }, projects: { state: 'ok', value: { rows: [], reportFailed: true, unchecked: 0 } } });
        const { el } = await open();
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 4; i++) await press(el, 'Next');
        expect(el.textContent).toContain('Your task report could not be read, so some of these may have a next action there.');
        await press(el, 'Next');
        await press(el, 'Next');
        expect(el.textContent).toContain('Waiting for others: could not be checked, Projects: task report could not be read, 2 agendas');
    });
});

describe('failures of the other sources and of the whole read', () => {
    it('failed projects and failed agendas say so with Try again, and the end screen does not claim nothing is open', async () => {
        data = goodData({ waiting: { state: 'ok', value: [] }, projects: { state: 'failed', error: 'unknown' }, agendas: { state: 'failed', error: 'people-folder-missing' } });
        const { el } = await open();
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 4; i++) await press(el, 'Next');
        expect(heading(el)).toBe('Projects with no next action in your notes');
        expect(el.textContent).toContain('Your projects could not be read.');
        expect(buttons(el)).toContain('Try again');
        expect(el.querySelector('ul')).toBeNull();
        await press(el, 'Next');
        expect(el.textContent).toContain('Your people notes could not be read.');
        expect(buttons(el)).toContain('Try again');
        await press(el, 'Next');
        expect(el.textContent).toContain('1 meeting waiting for a decision, Projects: could not be checked, Agendas: could not be checked.');
        expect(el.textContent).not.toContain('Nothing is still open');
    });
    it('projects that could not be checked are said so and counted at the end, never listed as having no next action', async () => {
        data = goodData({ waiting: { state: 'ok', value: [] }, projects: { state: 'ok', value: { rows: [], reportFailed: false, unchecked: 2 } } });
        const { el } = await open();
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 4; i++) await press(el, 'Next');
        expect(el.textContent).toContain('2 projects could not be checked yet');
        expect(buttons(el)).toContain('Try again');
        await press(el, 'Next'); await press(el, 'Next');
        expect(el.textContent).toContain('2 projects not checked');
    });
    it('a read that throws shows a failure with Try again instead of looking for ever', async () => {
        const { view, el } = await open();
        const svc = await import('../src/services/rhythm/weeklyReviewService');
        (svc.loadReview as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'));
        await press(el, 'Start the weekly review');
        expect(el.textContent).toContain('The review could not be read.');
        expect(el.textContent).not.toContain('Looking');
        await press(el, 'Try again');
        expect(heading(el)).toBe('Inbox');
        void view;
    });
});

describe('rows', () => {
    it('Done ticks that line, reads again and keeps the focus in the list', async () => {
        const { el } = await open();
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 3; i++) await press(el, 'Next');
        const before = calls.load;
        data = goodData({ waiting: { state: 'ok', value: [line(2)] } });
        await press(el, 'Done');
        expect(calls.tick).toEqual(['aio-1']);
        expect(calls.load).toBe(before + 1);
        expect(el.querySelectorAll('ul li')).toHaveLength(1);
        expect(document.activeElement).toBe(el.querySelector('ul li button'));
    });
    it('Open goes to the source note; an agenda opens at its heading; Bring back acts on that note', async () => {
        const { el } = await open();
        await press(el, 'Start the weekly review');
        await press(el, 'Next');
        await press(el, 'Bring back');
        expect(calls.bring).toEqual(['2 Areas/Later.md']);
        await press(el, 'Next'); await press(el, 'Next'); await press(el, 'Next'); await press(el, 'Next');
        // Agendas: the person with a date first, then the one with none
        expect(Array.from(el.querySelectorAll('.ai-organiser-action-row-title')).map((e) => e.textContent)).toEqual(['Anna Berg: 2 topics to raise', 'Ben Olsen: 1 topic to raise']);
        expect(Array.from(el.querySelectorAll('.ai-organiser-action-row .setting-item-description')).map((e) => e.textContent)).toEqual(['Next meeting 30 December', 'No date yet']);
        existing.add('5 People/Anna Berg.md');
        await press(el, 'Open');
        expect(calls.open.at(-1)).toEqual(['5 People/Anna Berg.md', { eState: { subpath: '#Agenda' } }]);
    });
    it('Go through them shows the ordinary page and Back to the review returns to the same step', async () => {
        const { el } = await open();
        await press(el, 'Start the weekly review');
        await press(el, 'Go through them');
        expect(el.querySelector('.ai-organiser-review')).toBeNull();
        const list = el.querySelector('ul.ai-organiser-action-rows');
        expect(list).not.toBeNull();
        // Named by its heading, not by aria-label (Obsidian shows that as a hint box over the whole list)
        expect(list?.hasAttribute('aria-label')).toBe(false);
        expect(document.getElementById(list?.getAttribute('aria-labelledby') ?? '')?.textContent).toContain('Meetings');
        await press(el, 'Back to the review');
        expect(heading(el)).toBe('Inbox');
    });
});

describe('cluster G review fixes', () => {
    it('1: the focus request is used up once: a later snapshot keeps the focused button and the scroll place', async () => {
        const { el, view } = await open();
        await press(el, 'Start the weekly review');
        await press(el, 'Next');
        expect(document.activeElement).toBe(el.querySelector('.ai-organiser-review-heading'));
        const next = Array.from(el.querySelectorAll('button')).find((b) => b.textContent === 'Next') as HTMLButtonElement;
        next.focus();
        el.scrollTop = 120;
        view.refresh();
        await flush(20);
        expect((document.activeElement as HTMLElement).dataset.reviewKey).toBe('nav|next');
        expect(document.activeElement?.textContent).toBe('Next');
        expect(el.scrollTop).toBe(120);
        void lastStore;
    });
    it('1: a focused row button stays on the same row and button after a background redraw', async () => {
        const { el, view } = await open();
        await press(el, 'Start the weekly review');
        await press(el, 'Next');
        const b = el.querySelectorAll('ul li')[0].querySelectorAll('button')[1] as HTMLButtonElement;
        b.focus();
        view.refresh();
        await flush(20);
        expect(document.activeElement?.textContent).toBe('Bring back');
    });
    it('2: a failed meetings group shows the failure with Try again and the end says it could not be checked', async () => {
        const { el } = await open({ groups: [{ group: 'meetings', items: [], error: 'unknown' }] });
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 2; i++) await press(el, 'Next');
        expect(heading(el)).toBe('Meetings to decide');
        expect(el.textContent).toContain('Your meetings could not be read.');
        expect(el.textContent).not.toContain('No meeting is waiting');
        expect(buttons(el)).toContain('Try again');
        for (let i = 0; i < 4; i++) await press(el, 'Next');
        expect(el.textContent).toContain('Meetings: could not be checked');
    });
    it('3: the step is kept by what it is: a step that appears before it does not move the person, one that goes moves to the next', async () => {
        const { el, view } = await open({ groups: [] });
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 2; i++) await press(el, 'Next');
        expect(heading(el)).toBe('Waiting for others');
        expect(el.textContent).toContain('Step 3 of 5');
        // Meetings appear before it after a read: still on Waiting for others, now step 4 of 6.
        readNow = { groups: [{ group: 'meetings', items: [meeting(1)] }], ...base, setAside: [], inbox: { meetings: 0, captures: 0, other: 0 } };
        view.refresh();
        await flush(20);
        expect(heading(el)).toBe('Waiting for others');
        expect(el.textContent).toContain('Step 4 of 6');
        // The waiting step goes: the next step that exists is shown.
        data = goodData({ waiting: { state: 'absent' } });
        view.refresh();
        await flush(20);
        expect(heading(el)).toBe('Projects with no next action in your notes');
    });
    it('4: step 1 says what waits by kind, counts nothing twice, and offers Go through them; failed groups are said', async () => {
        const hb = (i: number): ProcessItem => ({ sourceId: `h${i}`, group: 'handbacks', title: `H${i}`, actions: ['review'], route: { type: 'handback', path: `h${i}.md` } });
        const { el } = await open({
            groups: [{ group: 'meetings', items: [meeting(1)] }, { group: 'handbacks', items: [hb(1), hb(2)] }, { group: 'held', items: [], error: 'unknown' }],
            inbox: { meetings: 3, captures: 0, other: 0 },
        });
        await press(el, 'Start the weekly review');
        const body = el.querySelector('.ai-organiser-review-body')!.textContent!;
        expect(body).toContain('2 AI hand-backs');
        expect(body).not.toContain('meeting');
        expect(body).toContain('Held tasks: could not be checked');
        expect(body).not.toContain('Your inbox is empty');
        expect(buttons(el)).toContain('Go through them');
    });
    it('4: the step exists without an inbox folder when those groups exist, and is left out when nothing is there to look at', async () => {
        const hb = (i: number): ProcessItem => ({ sourceId: `h${i}`, group: 'handbacks', title: `H${i}`, actions: ['review'], route: { type: 'handback', path: `h${i}.md` } });
        const a = await open({ inbox: null, groups: [{ group: 'meetings', items: [meeting(1)] }, { group: 'handbacks', items: [hb(1)] }] });
        await press(a.el, 'Start the weekly review');
        expect(heading(a.el)).toBe('Inbox');
        document.body.replaceChildren();
        const b = await open({ inbox: null, groups: [] });
        await press(b.el, 'Start the weekly review');
        expect(heading(b.el)).toBe('Set aside');
    });
    it('5: the end screen never says nothing is open: with nothing counted and nothing failed it says only that it is everything', async () => {
        data = goodData({ waiting: { state: 'ok', value: [] }, projects: { state: 'ok', value: { rows: [], reportFailed: false, unchecked: 0 } }, agendas: { state: 'ok', value: [] } });
        const { el } = await open({ inbox: { meetings: 0, captures: 0, other: 0 }, setAside: [], groups: [{ group: 'meetings', items: [] }] });
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 6; i++) await press(el, 'Next');
        expect(heading(el)).toBe('That is everything.');
        expect(el.querySelector('.ai-organiser-review-body')!.textContent).toBe('');
    });
    it('the end counts every step that is left, and says which could not be read', async () => {
        data = goodData({ waiting: { state: 'ok', value: [] }, projects: { state: 'ok', value: { rows: [], reportFailed: true, unchecked: 0 } }, agendas: { state: 'ok', value: [] } });
        const { el } = await open();
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 6; i++) await press(el, 'Next');
        const end = el.querySelector('.ai-organiser-review-body')!.textContent;
        expect(end).toBe('Still open: 2 things waiting in your inbox, 1 note set aside, 1 meeting waiting for a decision, Projects: task report could not be read.');
    });
    it('6: Open on a missing note creates nothing and a note that exists opens; a report link resolves first', async () => {
        const { el } = await open();
        await press(el, 'Start the weekly review');
        await press(el, 'Next');
        await press(el, 'Open note');
        expect(calls.open).toEqual([]);
        expect(calls.created).toEqual([]);
        existing.add('2 Areas/Later.md');
        await press(el, 'Open note');
        expect(calls.open.at(-1)).toEqual(['2 Areas/Later.md', undefined]);
        for (let i = 0; i < 2; i++) await press(el, 'Next');
        existing.add('Note 1.md');
        await press(el, 'Open note');
        expect(calls.open.at(-1)).toEqual(['Note 1.md', undefined]);
        expect(calls.created).toEqual([]);
    });
});

describe('step 1 counts the meetings that step 3 does not show', () => {
    const row = (id: string, route: ProcessItem['route'], o: Partial<ProcessItem> = {}): ProcessItem => ({ sourceId: id, group: 'meetings', title: id, actions: ['open'], route, ...o });
    const startAt1 = async (read: Partial<WaitingRead>) => {
        const { el } = await open({ inbox: null, ...read });
        await press(el, 'Start the weekly review');
        return { el, body: el.querySelector('.ai-organiser-review-body')!.textContent!, step: heading(el) };
    };
    it('a meeting waiting for names is counted, not "empty"', async () => {
        const r = await startAt1({ groups: [{ group: 'meetings', items: [row('n1', { type: 'names', meetingId: 'm1' })] }] });
        expect(r.step).toBe('Inbox');
        expect(r.body).toContain('1 meeting waiting for names');
        expect(r.body).not.toContain('Your inbox is empty');
        expect(buttons(r.el)).toContain('Go through them');
    });
    it('a meeting to file is counted', async () => {
        const r = await startAt1({ groups: [{ group: 'meetings', items: [row('f1', { type: 'file-note', path: 'x.md' }, { path: 'x.md' })] }] });
        expect(r.body).toContain('1 note to file');
        expect(buttons(r.el)).toContain('Go through them');
    });
    it('a meeting listed twice (open note) is counted', async () => {
        const r = await startAt1({ groups: [{ group: 'meetings', items: [row('o1', { type: 'open-note', path: 'a.md' }), row('o2', { type: 'open-note', path: 'b.md' })] }] });
        expect(r.body).toContain('2 meeting notes');
        expect(buttons(r.el)).toContain('Go through them');
    });
    it('rows step 3 shows, uncounted rows and notes the filing group lists are not counted again', async () => {
        const r = await startAt1({ groups: [
            { group: 'meetings', items: [row('d1', { type: 'meeting-review', path: 'd.md' }), row('u1', { type: 'names', meetingId: 'u' }, { uncounted: true }), row('f1', { type: 'file-note', path: 'x.md' }, { path: 'x.md' })] },
            { group: 'filing', items: [{ sourceId: 'x', group: 'filing', title: 'x', actions: ['file'], route: { type: 'file-note', path: 'x.md' }, path: 'x.md' }] },
        ] });
        expect(r.body).toBe('Waiting: 1 note to file.Go through them');
    });
    it('a failed meetings group is not "empty" in step 1', async () => {
        const r = await startAt1({ groups: [{ group: 'meetings', items: [], error: 'unknown' }] });
        expect(r.body).not.toContain('Your inbox is empty');
        expect(r.body).toContain('Meetings: could not be checked');
    });
});


describe('a project source that failed in part', () => {
    it('a report that could not be read still offers Try again', async () => {
        data = goodData({ projects: { state: 'ok', value: { rows: [], reportFailed: true, unchecked: 0 } } });
        const { el } = await open();
        await press(el, 'Start the weekly review');
        for (let i = 0; i < 4; i++) await press(el, 'Next');
        expect(heading(el)).toBe('Projects with no next action in your notes');
        expect(buttons(el)).toContain('Try again');
    });
});

describe('reading the review while snapshots keep arriving', () => {
    it('reads one at a time: snapshots during a read ask for one more read, which sees the newest set-aside notes', async () => {
        const { el, view } = await open();
        asides.length = 0; calls.load = 0;
        let release!: () => void;
        gate = new Promise<void>((r) => { release = r; });
        await press(el, 'Start the weekly review');
        expect(calls.load).toBe(1);
        // Three snapshots while the first read is still under way (the first read has not finished: no data yet)
        for (const until of ['2027-01-11', '2027-01-12', '2027-01-13']) { readNow = { ...(readNow as WaitingRead), setAside: [{ path: `2 Areas/${until}.md`, title: until, until }] }; lastStore!.request({ immediate: true }); await flush(20); }
        expect(calls.load).toBe(1);
        gate = null;
        release();
        await flush(20);
        expect(calls.load).toBe(2);
        expect(asides.at(-1)).toEqual(['2 Areas/2027-01-13.md']);
        expect((view as unknown as { reviewReading: boolean }).reviewReading).toBe(false);
    });
});

describe('the inbox line of the review', () => {
    it('adds up parts that use the same words, each thing counted once', async () => {
        const { inboxWaiting } = await import('../src/ui/views/weeklyReviewSteps');
        const filingItems = Array.from({ length: 16 }, (_, i) => ({ sourceId: `f${i}`, group: 'filing', title: `F${i}`, actions: [], route: { type: 'file-note', path: `0 Inbox/f${i}.md` }, path: `0 Inbox/f${i}.md` }));
        const meetingToFile = { sourceId: 'm1', group: 'meetings', title: 'M', actions: [], route: { type: 'file-note', path: '0 Inbox/m1.md' }, path: '0 Inbox/m1.md' };
        const snap = {
            groups: [{ group: 'meetings', items: [meetingToFile] }, { group: 'filing', items: filingItems }],
            parts: { recordings: 0, meetings: 1, captures: 0, handbacks: 0, held: 0, filing: 16, backToday: 0 },
            inbox: null,
        };
        const out = inboxWaiting(snap as never, getTranslations('en'));
        expect(out?.parts).toEqual(['17 notes to file']);
        expect(out?.total).toBe(17);
    });
});
