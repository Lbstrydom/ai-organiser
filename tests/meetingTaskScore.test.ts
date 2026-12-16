/** The count used for the measurement with a real model finds planted errors, and the made-up meetings hold together. */
import { describe, expect, it } from 'vitest';
import type { ListResult, TaskResult } from '../src/services/meetingPipeline/meetingDocs/taskVerdict';
import { nameKey } from '../src/services/meetingPipeline/meetingDocs/taskCompare';
import { MEETINGS } from './fixtures/taskCompare/meetings';
import { actionsOf, rowsOf, score, talkOf, truthOf } from './helpers/taskCompareScore';

const m = MEETINGS[0];
const said = { at: 0, who: '', text: 'x' };
/** What a perfect comparison of the first meeting gives. */
function perfect(): ListResult {
    const truth = truthOf(m);
    const tasks = rowsOf(m).filter((r) => r.state.form !== 'value' || r.state.value !== 'done').map((row): TaskResult => {
        const t = truth.get(nameKey(row.name));
        const changes = (t?.changes ?? []).map((c): TaskResult['changes'][number] => {
            const [kind, ...rest] = c.split(' ');
            const [y, mo, d] = rest.join(' ').split('-').map(Number);
            return { kind: kind as 'date', said, ...(kind === 'date' ? { day: { y, m: mo, d } } : kind === 'owner' ? { owner: rest.join(' ') } : {}) };
        });
        return { row, changes, questions: (t?.open ?? []).map((o) => ({ kind: o.split(' ')[0] as 'date', reason: 'proposed' as const, said })), at: [], group: !t ? 'not-found' : changes.length > 0 ? 'change' : t.open.length > 0 ? 'question' : 'same' };
    });
    const rows = rowsOf(m);
    return { tasks, actions: actionsOf(m).map(({ action, task }) => { const row = rows.find((r) => nameKey(r.name) === task); return row ? { action, is: 'in-list', row } : { action, is: 'not-in-list' }; }) };
}
const at = (r: ListResult, name: string): TaskResult => { const t = r.tasks.find((x) => x.row.name === name); if (!t) throw new Error(name); return t; };

describe('counting a comparison', () => {
    it('finds nothing wrong with the right answer', () => {
        expect(score(m, perfect())).toMatchObject({ right: 5, realChanges: 5, mentions: 7, shown: 7, wrongChange: [], wrongMatch: [], missedChange: [], missedMention: [], missedQuestion: [], questions: [], wrongInList: [], missedInList: [], miscounted: [] });
    });

    it('finds every planted error', () => {
        const r = perfect();
        at(r, 'Supplier contract renewal').group = 'change';
        at(r, 'Supplier contract renewal').changes = [{ kind: 'done', said }];
        Object.assign(at(r, 'Training plan for new starters').changes[0], { day: { y: 2027, m: 2, d: 4 } });
        Object.assign(at(r, 'Supplier price list'), { group: 'not-found', changes: [] });
        Object.assign(at(r, 'Forklift inspection'), { group: 'question', changes: [], questions: [{ kind: 'blocked', reason: 'proposed', said }] });
        r.actions = r.actions.map((a, i) => (i === 1 ? { action: a.action, is: 'in-list', row: at(r, 'Budget sheet Q1').row } : a));
        const s = score(m, r);
        expect([s.wrongChange, s.wrongMatch, s.wrongInList.length]).toEqual([expect.arrayContaining(['Supplier contract renewal: done', 'Training plan for new starters: date 2027-02-04']), ['Supplier contract renewal'], 1]);
        expect(s.missedChange).toEqual(expect.arrayContaining(['Supplier price list: done [not-found]']));
        expect([s.missedMention, s.questions.length]).toEqual([['Supplier price list'], 1]);
    });

    it('says when something left open became nothing, or another question', () => {
        const r = perfect();
        const t = r.tasks.find((x) => x.group === 'question');
        if (!t) throw new Error('no question');
        t.questions[0].kind = t.questions[0].kind === 'done' ? 'started' : 'done';
        expect(score(m, r).missedQuestion).toHaveLength(1);
        Object.assign(t, { group: 'same', questions: [] });
        expect(score(m, r).missedQuestion).toHaveLength(1);
    });

    it('says when a task is not there, or there twice', () => {
        const r = perfect();
        const silent = r.tasks.find((t) => t.group === 'not-found');
        const asked = r.tasks.find((t) => t.group === 'question');
        const without = { ...r, tasks: r.tasks.filter((t) => t !== silent && t !== asked) };
        expect(score(m, without)).toMatchObject({ miscounted: { length: 2 }, missedQuestion: { length: 1 } });
        expect(score(m, { ...r, tasks: [...r.tasks, r.tasks[0]] }).miscounted).toHaveLength(1);
    });

    it('misses no action that is not there, and knows two people with one first name apart', () => {
        const r = perfect();
        expect(score(m, { ...r, actions: [] }).miscounted).toHaveLength(r.actions.length);
        const t = r.tasks.find((x) => x.changes.some((c) => c.kind === 'owner'));
        const change = t?.changes.find((c) => c.kind === 'owner');
        if (!t || !change) throw new Error('no owner change');
        change.owner = `${(change.owner ?? '').split(' ')[0]} Somebody`;
        expect(score(m, r).wrongChange).toHaveLength(1);
    });

    it.each(MEETINGS.map((x) => [x.id, x] as const))('%s: every answer names a task of its list, and every name is there once', (_id, x) => {
        const names = rowsOf(x).map((r) => nameKey(r.name));
        expect(new Set(names).size).toBe(names.length);
        for (const name of truthOf(x).keys()) expect(names).toContain(name);
        for (const a of actionsOf(x)) if (a.task !== null) expect(names).toContain(a.task);
        expect(talkOf(x).length).toBeGreaterThan(20);
    });

    it('has the size that was planned', () => {
        const count = (ms: typeof MEETINGS, of: (x: (typeof MEETINGS)[number]) => number): number => ms.reduce((n, x) => n + of(x), 0);
        const changes = (x: (typeof MEETINGS)[number]): number => [...truthOf(x).values()].reduce((n, t) => n + t.changes.length, 0);
        expect(count(MEETINGS, (x) => rowsOf(x).length)).toBeGreaterThan(400);
        expect(count(MEETINGS.filter((x) => x.locked), changes)).toBeGreaterThanOrEqual(25);
        expect(Math.round((talkOf(MEETINGS[8]).at(-1)?.at ?? 0) / 360) / 10).toBeGreaterThan(3.5);
    });
});
