// @vitest-environment happy-dom
/** The readers of the weekly review: each source in its own state, one report read, agenda notes in groups, nothing written. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
    report: { state: 'ok', items: [] } as unknown,
    reads: 0,
    service: null as unknown,
    index: { ok: true, value: { people: [] as Array<{ path: string; name: string }> } } as unknown,
    chunks: [] as number[],
};
vi.mock('../src/services/rhythm/reportItems', () => ({ readReport: vi.fn(async () => { state.reads++; return state.report; }) }));
vi.mock('../src/services/projects/projectService', () => ({ getProjectService: () => state.service }));
vi.mock('../src/services/rhythm/personNotes', () => ({ personIndex: () => state.index }));
vi.mock('../src/services/rhythm/agendaRows', () => ({
    agendaFactsFor: vi.fn(async (_p: unknown, _i: unknown, people: Array<{ path: string; name: string }>) => { state.chunks.push(people.length); return people.map((p) => ({ path: p.path, name: p.name, text: `${p.name}: 1 topic to raise`, waiting: [] })); }),
}));

import { loadReview, AGENDA_CHUNK } from '../src/services/rhythm/weeklyReviewService';

const NOW = new Date(2026, 11, 20, 10).getTime();
const item = (n: number, day: string, o: Record<string, unknown> = {}) => ({ id: `aio-${n}`, text: `Waiting for Anna Berg: x${n}`, ticked: false, day, source: null, waiting: { name: 'Anna Berg' }, line: n, ...o });

function plugin(over: Record<string, unknown> = {}) {
    const writes: string[] = [];
    const cache = new Map<string, unknown>();
    const vault = {
        getAbstractFileByPath: (p: string) => ({ path: p }),
        modify: () => { writes.push('modify'); }, process: () => { writes.push('process'); }, create: () => { writes.push('create'); },
    };
    const metadataCache = {
        getFileCache: (f: { path: string }) => (cache.has(f.path) ? cache.get(f.path) : {}),
        getFirstLinkpathDest: (link: string) => (link === 'Plan' ? { path: '1 Projects/Alpha/Plan.md' } : null),
    };
    return { writes, cache, p: { settings: { sweepReportPath: 'Report.md', peopleNotesFolder: '5 People', ...over }, t: { rhythm: {} }, app: { vault, metadataCache } } as never };
}

const project = (n: number, o: Record<string, unknown> = {}) => ({ aioId: `id-${n}`, notePath: `1 Projects/P${n}/P${n}.md`, folder: `1 Projects/P${n}`, rootKind: 'projects', status: 'active', ...o });

beforeEach(() => {
    state.report = { state: 'ok', items: [] }; state.reads = 0; state.chunks = [];
    state.service = { index: () => ({ projects: [project(1), project(2)], duplicates: new Map() }), resolveSourceProject: () => ({ kind: 'none' }) };
    state.index = { ok: true, value: { people: [{ path: '5 People/Anna Berg.md', name: 'Anna Berg' }] } };
});

describe('loadReview: audit fixes', () => {
    it('a project note whose file or cache is unavailable is not claimed to have no next action: it is left out and counted as unchecked', async () => {
        const { p, cache } = plugin();
        cache.set('1 Projects/P1/P1.md', null);
        const r = await loadReview(p, [], NOW);
        expect(r.projects).toMatchObject({ state: 'ok', value: { unchecked: 1 } });
        const rows = (r.projects as { value: { rows: Array<{ notePath: string }> } }).value.rows;
        expect(rows.map((x) => x.notePath)).toEqual(['1 Projects/P2/P2.md']);
    });
    it('the report and the agendas are read at the same time, not one after the other', async () => {
        const order: string[] = [];
        const reports = (await import('../src/services/rhythm/reportItems')).readReport as unknown as ReturnType<typeof vi.fn>;
        const agendas = (await import('../src/services/rhythm/agendaRows')).agendaFactsFor as unknown as ReturnType<typeof vi.fn>;
        let releaseReport: () => void = () => undefined;
        reports.mockImplementationOnce(() => new Promise((res) => { order.push('report'); releaseReport = () => res({ state: 'ok', items: [] }); }));
        agendas.mockImplementationOnce(async (_p: unknown, _i: unknown, people: Array<{ path: string; name: string }>) => { order.push('agendas'); releaseReport(); return people.map((x) => ({ path: x.path, name: x.name, text: 't', waiting: [] })); });
        const r = await loadReview(plugin().p, [], NOW);
        expect(order).toEqual(['report', 'agendas']);
        expect(r.agendas.state).toBe('ok');
    });
});

describe('loadReview', () => {
    it('reads the report once and gives each source its own state', async () => {
        state.report = { state: 'ok', items: [item(1, '2026-12-01'), item(2, '2026-12-19')] };
        const { p } = plugin();
        const r = await loadReview(p, [], NOW);
        expect(state.reads).toBe(1);
        expect(r.today).toBe('2026-12-20');
        expect(r.waiting).toEqual({ state: 'ok', value: [expect.objectContaining({ id: 'aio-1' })] });
        expect(r.projects.state).toBe('ok');
        expect(r.agendas).toEqual({ state: 'ok', value: [expect.objectContaining({ name: 'Anna Berg', day: null })] });
    });
    it('a failed report is a failure, never an empty list; projects say the report could not be read', async () => {
        state.report = { state: 'failed', error: 'sweep-report-too-large' };
        const r = await loadReview(plugin().p, [], NOW);
        expect(r.waiting).toEqual({ state: 'failed', error: 'sweep-report-too-large' });
        expect(r.projects).toMatchObject({ state: 'ok', value: { reportFailed: true } });
        expect(r.agendas.state).toBe('ok');
    });
    it('a deleted or unset report leaves the waiting step out; projects and agendas use the notes alone', async () => {
        state.report = { state: 'absent' };
        const r = await loadReview(plugin().p, [], NOW);
        expect(r.waiting).toEqual({ state: 'absent' });
        expect(r.projects).toMatchObject({ state: 'ok', value: { reportFailed: false } });
    });
    it('no project service, no project marked, no people folder: those steps are absent', async () => {
        state.service = null;
        expect((await loadReview(plugin().p, [], NOW)).projects).toEqual({ state: 'absent' });
        state.service = { index: () => ({ projects: [], duplicates: new Map() }) };
        expect((await loadReview(plugin().p, [], NOW)).projects).toEqual({ state: 'absent' });
        expect((await loadReview(plugin({ peopleNotesFolder: '' }).p, [], NOW)).agendas).toEqual({ state: 'absent' });
    });
    it('an unreadable people folder is a failure with its code', async () => {
        state.index = { ok: false, error: 'people-folder-missing' };
        expect((await loadReview(plugin().p, [], NOW)).agendas).toEqual({ state: 'failed', error: 'people-folder-missing' });
    });
    it('projects: own checkbox, a report line from its folder, a set-aside note', async () => {
        state.report = { state: 'ok', items: [item(1, '2026-12-19', { source: 'Plan', waiting: null, text: 'Send the deck' })] };
        state.service = {
            index: () => ({ projects: [project(1, { notePath: '1 Projects/Alpha/Alpha.md', folder: '1 Projects/Alpha' }), project(2), project(3), project(4)], duplicates: new Map() }),
            resolveSourceProject: (path: string) => (path === '1 Projects/Alpha/Plan.md' ? { kind: 'project', aioId: 'id-1' } : { kind: 'none' }),
        };
        const w = plugin();
        w.cache.set('1 Projects/P2/P2.md', { listItems: [{ task: ' ' }] });
        const r = await loadReview(w.p, ['1 Projects/P3/P3.md'], NOW);
        expect(r.projects).toMatchObject({ state: 'ok', value: { rows: [expect.objectContaining({ aioId: 'id-4' })] } });
    });
    it('a person with a return date is dated', async () => {
        const w = plugin();
        w.cache.set('5 People/Anna Berg.md', { frontmatter: { 'aio-later': '2026-12-30' } });
        expect((await loadReview(w.p, [], NOW)).agendas).toMatchObject({ value: [{ day: '2026-12-30' }] });
    });
    it('agenda notes are read in groups of 25, and nothing is written', async () => {
        state.index = { ok: true, value: { people: Array.from({ length: 60 }, (_, i) => ({ path: `5 People/P${i}.md`, name: `P${i}` })) } };
        const w = plugin();
        await loadReview(w.p, [], NOW);
        expect(state.chunks).toEqual([AGENDA_CHUNK, AGENDA_CHUNK, 10]);
        expect(w.writes).toEqual([]);
    });
});
