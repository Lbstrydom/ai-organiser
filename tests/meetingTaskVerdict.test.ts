/** What is stated as a change, and what stays a question. Two readings, words that are there, a day or a person in those words. */
import { describe, expect, it } from 'vitest';
import type { ActionCheck, ChangeKind, Finds, How, NoteAction, Spoken, TaskCheck } from '../src/services/meetingPipeline/meetingDocs/taskCompare';
import type { TaskRow } from '../src/services/meetingPipeline/meetingDocs/taskList';
import { settleAcrossLists, settleList, withAnswers, type TaskResult } from '../src/services/meetingPipeline/meetingDocs/taskVerdict';
import { action, talk, task } from './helpers/taskListRows';

type Ev = { kind: ChangeKind; how?: How; value?: string; at?: number; words?: string };
/** One task, what was said, and what the two readings made of it. */
function settle(rows: TaskRow[], spoken: Spoken[], events: Ev[], more: { kinds?: ChangeKind[]; task?: string; day?: string | null; more?: boolean; tooMany?: boolean } = {}): TaskResult {
    const finds: Finds = { pairs: new Map(), tasks: new Map([['K1', { kinds: new Set(more.kinds ?? events.map((e) => e.kind)), places: spoken }]]) };
    const check: TaskCheck = {
        item: 'C1', key: 'K1', task: more.task ?? 'K1', more: more.more ?? false,
        events: events.map((e) => ({ kind: e.kind, how: e.how ?? 'agreed', value: e.value ?? '', place: spoken[e.at ?? 0], words: e.words ?? spoken[e.at ?? 0].text })),
    };
    return settleList({ open: rows, all: rows, actions: [] }, finds, new Set(more.tooMany ? ['K1'] : []), [check], [], { talk: spoken, meetingDay: more.day === undefined ? '2027-01-12' : more.day }).tasks[0];
}
const PLAN = (x = {}) => task(1, 'Training plan', { owners: ['Ben Example'], due: '2027-01-20', ...x });
const short = (r: TaskResult) => ({ group: r.group, changes: r.changes.map((c) => c.kind), questions: r.questions.map((q) => q.reason) });

describe('a clear change', () => {
    it.each([
        ['done', PLAN(), 'the training plan is done now', ''],
        ['started', PLAN(), 'we have begun with the training plan', ''],
        ['blocked', PLAN(), 'the training plan cannot go on now', ''],
        ['dropped', PLAN(), 'we do not need the training plan', ''],
        ['date', PLAN(), 'I need until the 3rd of February', '2027-02-03'],
        ['date', PLAN({ due: undefined }), 'it is due on 3 February then', '02-03'],
        ['owner', PLAN(), 'Clara takes the training plan over', 'Clara'],
        ['owner', PLAN({ owners: undefined }), 'Clara takes the training plan over', 'Clara'],
    ] as const)('%s', (kind, row, words, value) => {
        expect(short(settle([row], talk(['Anna', words]), [{ kind, value }]))).toEqual({ group: 'change', changes: [kind], questions: [] });
    });
    it('keeps the words and their time', () => {
        const r = settle([PLAN()], talk(['Anna', 'well'], ['Ben', 'I need until the 3rd of February, sorry']), [{ kind: 'date', value: '2027-02-03', at: 1, words: 'I need until the 3rd of February' }]);
        expect(r.changes[0]).toEqual({ kind: 'date', day: { y: 2027, m: 2, d: 3 }, said: { at: 10, who: 'Ben', text: 'I need until the 3rd of February' } });
    });
    it('a day named in figures and settled in other words', () => {
        const spoken = talk(['Ben', 'I need until the 3rd of February'], ['Clara', 'third of February is fine with me']);
        const r = settle([PLAN()], spoken, [{ kind: 'date', how: 'proposed', value: '02-03' }, { kind: 'date', value: '02-03', at: 1 }]);
        expect(r.changes).toMatchObject([{ kind: 'date', day: { y: 2027, m: 2, d: 3 }, said: { at: 10, who: 'Clara' } }]);
        // Another day, or one that was taken back, proves nothing.
        expect(short(settle([PLAN()], spoken, [{ kind: 'date', how: 'proposed', value: '02-03' }, { kind: 'date', value: '02-04', at: 1 }])).questions).toEqual(['date']);
        expect(short(settle([PLAN()], spoken, [{ kind: 'date', how: 'taken back', value: '02-03' }, { kind: 'date', value: '02-03', at: 1 }])).questions).toEqual(['date']);
    });
    it('is nothing to change when the list says it already', () => {
        const same = (row: TaskRow, kind: ChangeKind, words: string, value = '') => short(settle([row], talk(['Ben', words]), [{ kind, value }])).group;
        expect(same(PLAN(), 'date', 'it stays with 20 January then', '2027-01-20')).toBe('same');
        expect(same(PLAN(), 'owner', 'yes, I will still do it', 'Ben')).toBe('same');
        expect(same(PLAN({ state: 'in-progress' }), 'started', 'we have begun with it already')).toBe('same');
        expect(same(PLAN({ labels: 'Blocked' }), 'blocked', 'it still cannot go on now')).toBe('same');
        for (const row of [PLAN({ bucket: 'Block 2' }), PLAN({ labels: 'Unblocked' }), PLAN({ labels: 'not blocked' })]) expect(same(row, 'blocked', 'it still cannot go on now')).toBe('change');
    });
});

describe('a question, never a change', () => {
    const one = (row: TaskRow, words: string, e: Ev, more = {}, who = 'Anna') => short(settle([row], talk([who, words]), [e], more));
    it.each(['proposed', 'asked'] as const)('%s', (how) => expect(one(PLAN(), 'shall we drop the training plan', { kind: 'dropped', how })).toEqual({ group: 'question', changes: [], questions: [how] }));
    it('invented words, too few words, words of another passage', () => {
        expect(one(PLAN(), 'the training plan is on its way', { kind: 'done', words: 'the training plan is done now' }).questions).toEqual(['words']);
        expect(one(PLAN(), 'yes, done', { kind: 'done' }).questions).toEqual(['words']);
        const r = settle([PLAN()], talk(['Anna', 'the price list is done now'], ['Ben', 'and the training plan']), [{ kind: 'done', at: 1, words: 'the price list is done now' }]);
        expect(short(r).questions).toEqual(['words']);
        expect(r.questions[0].said.text).toBe('and the training plan');
    });
    it('only one reading saw it', () => expect(one(PLAN(), 'the training plan is done now', { kind: 'done' }, { kinds: ['date'] }).questions).toEqual(['one-reading']));
    it('the list does not show the field', () => {
        expect(one(PLAN({ state: null }), 'the training plan is done now', { kind: 'done' }).questions).toEqual(['not-in-list']);
        expect(one(PLAN({ due: null }), 'I need until the 3rd of February', { kind: 'date', value: '2027-02-03' }).questions).toEqual(['not-in-list']);
        expect(one(PLAN({ owners: null }), 'Clara takes the training plan over', { kind: 'owner', value: 'Clara' }).questions).toEqual(['not-in-list']);
    });
    it('a loose or past day, or no day of the meeting', () => {
        expect(one(PLAN(), 'probably by the end of the month', { kind: 'date', value: '2027-01-31' }).questions).toEqual(['date']);
        expect(one(PLAN(), 'it was due on 7 January', { kind: 'date', value: '01-07' }).questions).toEqual(['date']);
        expect(one(PLAN(), 'I need until the 3rd of February', { kind: 'date', value: '02-03' }, { day: null }).questions).toEqual(['date']);
    });
    it('a person who is not certain', () => {
        const mine = (who: string, row = PLAN()) => one(row, 'I will take that one over', { kind: 'owner', value: who }, {}, who);
        expect(mine('Clara')).toMatchObject({ group: 'change' });
        expect(mine('Speaker 2').questions).toEqual(['owner']);
        expect(one(PLAN({ owners: ['Anna Example', 'Anna Other'] }), 'Anna takes the training plan over', { kind: 'owner', value: 'Anna' }, {}, 'Ben').questions).toEqual(['owner']);
        expect(one(PLAN({ owners: ['Anna Example', 'Anna Other'] }), 'Anna takes the training plan over', { kind: 'owner', value: 'Anna Other' }, {}, 'Ben').questions).toEqual(['owner']);
        // "je" is "you" in Dutch, "ja" is "yes" in German: neither makes the speaker the owner.
        for (const words of ['kun je dit deze week misschien doen', 'ja das machen wir diese Woche']) expect(one(PLAN(), words, { kind: 'owner', value: 'Clara' }, {}, 'Clara').questions).toEqual(['owner']);
        // A surname that nobody said is not written down.
        const charlie = (words: string) => settle([PLAN()], talk(['Anna', words]), [{ kind: 'owner', value: 'Charlie Brown' }]).changes.map((c) => c.owner);
        expect(charlie('Charlie takes the training plan over')).toEqual(['Charlie']);
        expect(charlie('Charlie Brown takes the training plan over')).toEqual(['Charlie Brown']);
        expect(one(PLAN(), 'someone should take that one over', { kind: 'owner', value: 'Clara' }).questions).toEqual(['owner']);
    });
    it('two tasks with one name, an uncertain task, too many places', () => {
        const words = talk(['Anna', 'the training plan is done now']);
        const twins = settle([PLAN(), task(2, 'training plan', { bucket: 'North' })], words, [{ kind: 'done' }]);
        expect(short(twins).questions).toEqual(['two-tasks']);
        expect(twins.questions[0].tasks).toEqual(['training plan · North']);
        expect(short(settle([PLAN()], words, [{ kind: 'done' }], { task: 'unsure' })).questions).toEqual(['which-task']);
        expect(short(settle([PLAN()], words, [{ kind: 'done' }], { more: true })).questions).toEqual(['many-places']);
        expect(settle([PLAN(), task(2, 'Other')], words, [{ kind: 'done' }], { task: 'K2' }).group).toBe('not-sure');
    });
});

describe('a task spoken about in more places than were read', () => {
    const words = talk(['Anna', 'it must be out on 22 January'], ['Ben', 'and Clara takes the training plan over']);
    const day: Ev = { kind: 'date', value: '2027-01-22' };
    it.each([['places', { tooMany: true }], ['events', { more: true }]])('what was found is a question the person can answer, never a change (%s)', (_n, more) => {
        const r = settle([PLAN()], words, [day, { kind: 'owner', value: 'Clara', at: 1 }], more);
        expect(r).toMatchObject({ group: 'question', changes: [], questions: [{ kind: 'date', reason: 'many-places', can: 'confirm', day: { d: 22 } }, { kind: 'owner', reason: 'many-places', can: 'confirm', owner: 'Clara' }] });
        const yes = withAnswers(r, new Map([[0, { yes: true }]]));
        expect(yes).toMatchObject({ group: 'change', changes: [{ kind: 'date', day: { y: 2027, m: 1, d: 22 }, confirmed: true }], questions: [{ kind: 'owner' }] });
    });
    it('what is uncertain anyway keeps its own reason', () => expect(short(settle([PLAN()], words, [{ ...day, how: 'proposed' }], { tooMany: true })).questions).toEqual(['proposed']));
    it('without anything found it says where to read, and is never "nothing to change"', () => {
        const r = settle([PLAN()], words, [], { tooMany: true });
        expect(short(r)).toEqual({ group: 'question', changes: [], questions: ['many-places'] });
        expect(r.questions[0].can).toBeUndefined();
        expect(short(settle([PLAN()], words, [], { tooMany: true, task: 'none' })).questions).toEqual(['many-places']);
    });
});

describe('several things said about one task', () => {
    const lines = talk(['Anna', 'Clara takes the training plan over'], ['Ben', 'and it is due on 3 February'], ['Anna', 'no, it stays as it was'], ['Ben', 'it is due on 5 February then'], ['Anna', 'we do not need it any more'], ['Ben', 'shall we make it 9 February']);
    const run = (...events: Ev[]) => settle([PLAN()], lines, events);
    it('a new owner and a new day', () => expect(short(run({ kind: 'owner', value: 'Clara' }, { kind: 'date', value: '2027-02-03', at: 1 })).changes).toEqual(['owner', 'date']));
    it('only the day taken back', () => expect(short(run({ kind: 'owner', value: 'Clara' }, { kind: 'date', value: '2027-02-03', at: 1 }, { kind: 'date', how: 'taken back', at: 2 }))).toEqual({ group: 'change', changes: ['owner'], questions: [] }));
    it('two days: the later one, and the earlier is shown', () => {
        const r = run({ kind: 'date', value: '2027-02-03', at: 1 }, { kind: 'date', value: '2027-02-05', at: 3 });
        expect(r.changes).toMatchObject([{ day: { d: 5 }, before: '2027-02-03' }]);
    });
    it('a proposal after something settled makes both a question', () => expect(short(run({ kind: 'date', value: '2027-02-03', at: 1 }, { kind: 'date', how: 'proposed', value: '2027-02-09', at: 5 }))).toEqual({ group: 'question', changes: [], questions: ['proposed', 'proposed'] }));
    it('a proposal taken back leaves what was agreed before it', () => {
        const day = (how: How, value: string, at: number): Ev => ({ kind: 'date', how, value, at });
        const r = run(day('agreed', '2027-02-03', 1), day('proposed', '2027-02-09', 5), { kind: 'date', how: 'taken back', at: 5 });
        expect(r).toMatchObject({ group: 'change', changes: [{ day: { d: 3 } }], questions: [] });
        // Unless the words name what was agreed.
        expect(short(run(day('agreed', '2027-02-03', 1), day('proposed', '2027-02-09', 5), day('taken back', '2027-02-03', 5))).changes).toEqual([]);
    });
    it('dropped stands above what was said before, and not above what comes after', () => {
        expect(short(run({ kind: 'owner', value: 'Clara' }, { kind: 'dropped', at: 4 }))).toEqual({ group: 'change', changes: ['dropped'], questions: [] });
        expect(short(run({ kind: 'dropped', at: 4 }, { kind: 'date', how: 'proposed', value: '2027-02-09', at: 5 }))).toEqual({ group: 'question', changes: [], questions: ['after-dropped', 'proposed'] });
    });
});

describe('the note\'s actions', () => {
    const rows = [task(1, 'Training plan'), task(2, 'Price list', { state: 'done' }), task(3, 'Labels'), task(4, 'labels')];
    const of = (a: NoteAction, found: string[], check?: Partial<ActionCheck>) => settleList({ open: [], all: rows, actions: [a] }, { tasks: new Map(), pairs: new Map([[a.id, found]]) }, new Set(), [],
        check ? [{ action: a.id, task: found[0], is: 'same work', inAction: a.text, inTask: 'Training plan', ...check }] : [], { talk: [], meetingDay: null }).actions[0];
    const draft = action(1, 'Draft the training plan');
    it('is on the list only as the same work, said by both and shown in both texts', () => {
        expect(of(draft, ['K1'], {})).toMatchObject({ is: 'in-list', row: { key: 'K1' } });
        expect(of(draft, ['K1'], { is: 'part of' })).toMatchObject({ is: 'partly', row: { key: 'K1' } });
        // Only what both readings name, with words that are there.
        expect(of(draft, ['K1'], { is: 'part of', task: 'K3', inTask: 'Labels' })).toMatchObject({ is: 'question' });
        expect(of(draft, ['K1'], { is: 'related to', inTask: 'Plan of training' })).toMatchObject({ is: 'question', rows: [{ key: 'K1' }] });
        expect(of(action(2, 'Print labels'), ['K3'], { is: 'part of', inTask: 'Labels' })).toMatchObject({ is: 'question', rows: [{ key: 'K3' }, { key: 'K4' }] });
        expect(of(draft, ['K1'], { task: 'unsure' })).toMatchObject({ is: 'question' });
        expect(of(draft, ['K1'], { task: 'K3', inTask: 'Labels' })).toMatchObject({ is: 'question' });
        expect(of(draft, ['K1'], { inTask: 'Plan of training' })).toMatchObject({ is: 'question' });
        expect(of(draft, ['K1'], { task: 'none' })).toMatchObject({ is: 'not-in-list' });
        expect(of(draft, [])).toMatchObject({ is: 'not-in-list' });
        expect(of(action(2, 'Print labels'), ['K3'], { inTask: 'Labels' })).toMatchObject({ is: 'question', rows: [{ key: 'K3' }, { key: 'K4' }] });
        expect(of(action(3, 'Send the price list'), ['K2'], { inTask: 'Price list' })).toMatchObject({ is: 'not-in-list', completed: { key: 'K2' } });
    });
    it('in two lists is in neither for certain', () => {
        const r = { tasks: [], actions: [of(draft, ['K1'], {})] };
        expect(settleAcrossLists([r, r]).map((x) => x.actions[0].is)).toEqual(['question', 'question']);
        expect(settleAcrossLists([r])[0].actions[0].is).toBe('in-list');
    });
});

describe('the person\'s answers', () => {
    it('make a change of what they answer, and only of that', () => {
        const r = settle([PLAN()], talk(['Anna', 'probably by the end of the month'], ['Anna', 'shall Clara take the training plan over']), [{ kind: 'date', value: '2027-01-31' }, { kind: 'owner', how: 'asked', value: 'Clara', at: 1 }]);
        expect(r.questions.map((q) => q.can)).toEqual(['day', 'confirm']);
        const day = { y: 2027, m: 1, d: 29 };
        const answered = withAnswers(r, new Map([[0, { day }]]));
        expect(answered).toMatchObject({ group: 'change', changes: [{ kind: 'date', day, confirmed: true }], questions: [{ reason: 'asked' }] });
        expect(withAnswers(r, new Map([[1, { yes: true }]]))).toMatchObject({ changes: [{ kind: 'owner', owner: 'Clara', confirmed: true }] });
        expect(withAnswers(r, new Map([[0, { yes: true }]]))).toMatchObject({ group: 'question', changes: [] });
        expect(withAnswers(r, new Map())).toEqual(r);
    });
    it('cannot settle which task was meant', () => {
        const r = settle([PLAN()], talk(['Anna', 'the training plan is done now']), [{ kind: 'done' }], { task: 'unsure' });
        expect(withAnswers(r, new Map([[0, { yes: true }]]))).toEqual(r);
    });
});

it('puts every open task in exactly one group', () => {
    const rows = [PLAN(), task(2, 'Price list'), task(3, 'Labels')];
    const spoken = talk(['Anna', 'the training plan is done now']);
    const r = settleList({ open: rows, all: rows, actions: [] }, { pairs: new Map(), tasks: new Map([['K1', { kinds: new Set(['done']), places: spoken }]]) }, new Set(),
        [{ item: 'C1', key: 'K1', task: 'K1', more: false, events: [{ kind: 'done', how: 'agreed', value: '', place: spoken[0], words: spoken[0].text }] }], [], { talk: spoken, meetingDay: null });
    expect(r.tasks.map((t) => t.group)).toEqual(['change', 'not-found', 'not-found']);
});
