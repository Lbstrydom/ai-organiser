import { describe, expect, it } from 'vitest';
import { countsAsNextAction, daysBetween, oldWaitingLines, orderAgendas, planSteps, projectsMoving, projectsWithoutNextAction, stepSlice, type ProjectCandidate } from '../src/services/rhythm/weeklyReviewModel';
import type { ReportItem } from '../src/services/inboxSweep/sweepReport';

const line = (n: number, day: string, o: Partial<ReportItem> = {}): ReportItem => ({ id: `aio-${n}`, text: `Waiting for Anna Berg: thing ${n}`, ticked: false, day, source: null, waiting: { name: 'Anna Berg' }, line: n, ...o });
const TODAY = '2026-12-20';

describe('steps', () => {
    it('a step without a source is left out and the rest keep their order', () => {
        expect(planSteps({ inbox: true, setAside: false, meetings: true, waiting: false, projects: true, agendas: true })).toEqual(['inbox', 'meetings', 'projects', 'agendas']);
    });
});

describe('old waiting lines', () => {
    it('older than 14 days only, unticked, oldest first, with or without a name', () => {
        const items = [
            line(1, '2026-12-06'),                              // 14 days: not old
            line(2, '2026-12-05'),                              // 15 days: old
            line(3, '2026-11-28', { waiting: { name: null }, text: 'Waiting: the offer' }),
            line(4, '2026-11-01', { ticked: true }),            // ticked
            line(5, '2026-11-02', { waiting: null, text: 'Book the room' }), // not a waiting line
            line(6, '2026-12-05'),
        ];
        expect(oldWaitingLines(items, TODAY).map((i) => i.id)).toEqual(['aio-3', 'aio-2', 'aio-6']);
    });
    it('days between two real days; nothing for an impossible one', () => {
        expect(daysBetween('2026-12-05', TODAY)).toBe(15);
        expect(daysBetween('2026-02-30', TODAY)).toBeNull();
    });
});

const P = (n: number, o: Partial<ProjectCandidate> = {}): ProjectCandidate => ({ aioId: `id-${n}`, notePath: `1 Projects/P${n}/P${n}.md`, folder: `1 Projects/P${n}`, rootKind: 'projects', status: 'active', duplicate: false, setAside: false, ownOpenCheckbox: false, ...o });

describe('projects with no next action in the notes', () => {
    it('one case per rule', () => {
        const all = [
            P(1),                                                   // listed
            P(2, { ownOpenCheckbox: true }),                        // own open checkbox
            P(3, { status: 'Done' }),                               // closed status
            P(4, { status: 'on hold' }),
            P(5, { rootKind: 'archive' }),                          // archive root
            P(6, { folder: '1 Projects/Old/Archive/P6' }),          // archive folder
            P(7, { duplicate: true }),                              // duplicated id
            P(8, { setAside: true }),                               // set aside with a date
            P(9),                                                   // moving through the report
            P(10, { status: '' }),                                  // no status: listed
        ];
        expect(projectsWithoutNextAction(all, new Set(['id-9'])).map((p) => p.aioId)).toEqual(['id-1', 'id-10']);
    });
    it('a report line keeps a project moving, but a project or someday line and a ticked one do not; a waiting line does', () => {
        const items = [
            line(1, TODAY, { source: 'a', text: 'Send the deck', waiting: null }),
            line(2, TODAY, { source: 'b', text: 'Project: Launch', waiting: null }),
            line(3, TODAY, { source: 'c', text: 'Someday: learn Rust', waiting: null }),
            line(4, TODAY, { source: 'd', text: 'Call Ben', waiting: null, ticked: true }),
            line(5, TODAY, { source: 'e', text: 'Waiting for Ben Olsen: figures' }),
            line(6, TODAY, { source: null, text: 'No source', waiting: null }),
        ];
        const asked: string[] = [];
        const moving = projectsMoving(items, (s) => { asked.push(s); return `id-${s}`; });
        expect([...moving].sort()).toEqual(['id-a', 'id-e']);
        expect(asked.sort()).toEqual(['a', 'e']);
        expect(countsAsNextAction('Project: x')).toBe(false);
    });
    it('each source is resolved once however many lines come from it', () => {
        let n = 0;
        projectsMoving([line(1, TODAY, { source: 'a', waiting: null, text: 'x' }), line(2, TODAY, { source: 'a', waiting: null, text: 'y' }), line(3, TODAY, { source: 'a', waiting: null, text: 'z' })], () => { n++; return 'id-a'; });
        expect(n).toBe(1);
    });
});

describe('agendas and rows', () => {
    it('dated people first, soonest first, then the others by name', () => {
        const rows = [{ path: 'c', name: 'Cara', text: '', day: null }, { path: 'a', name: 'Anna', text: '', day: '2026-12-30' }, { path: 'b', name: 'Ben', text: '', day: '2026-12-22' }, { path: 'd', name: 'Abe', text: '', day: null }];
        expect(orderAgendas(rows).map((r) => r.name)).toEqual(['Ben', 'Anna', 'Abe', 'Cara']);
    });
    it('five rows, then the rest behind Show 5 more', () => {
        expect(stepSlice([1, 2, 3, 4, 5, 6, 7], 5)).toEqual({ rows: [1, 2, 3, 4, 5], more: 2 });
        expect(stepSlice([1, 2], 5)).toEqual({ rows: [1, 2], more: 0 });
    });
});
