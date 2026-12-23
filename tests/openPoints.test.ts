import { describe, it, expect } from 'vitest';
import { meetingNote, uuid, type NoteOf } from './helpers/seriesWorld';
import { levelsNote } from './helpers/levelsNote';
import { buildOpenList, openCount, readMeetingNote, type OpenList, type ReadNote, type Standing, threeMonthsBefore } from '../src/services/rhythm/openPoints';
import { repeatsLine, tellsMatter } from '../src/services/meetingPipeline/execBrief';
import type { ActionLine } from '../src/services/meetingPipeline/meetingActions';

const day = (i: number) => `2026-12-${String(i).padStart(2, '0')}`;
const read = (id: number, o: NoteOf) => readMeetingNote({ path: `${id}.md`, title: `M${id}`, day: day(id) }, uuid(id), meetingNote({ id, ...o }));
const none = { unread: [], decisionsUnknown: false };
const list = (notes: ReadNote[], standing: (n: ReadNote, l: ActionLine) => Standing | null = () => null): OpenList => buildOpenList(notes, standing, none)!;
const texts = (rows: OpenList['rows']) => rows.map((r) => r.text);
const NINA = ['### Nina', ''];

describe('what a note says is open', () => {
    it('a note in levels as the app writes it: open points without their time, and the actions with owner and date', async () => {
        const n = await readMeetingNote({ path: 'a.md', title: 'a', day: day(10) }, uuid(1), levelsNote());
        const l = list([n]);
        expect(l.rows.filter((r) => r.kind === 'point').map((r) => r.text)).toEqual(['Who pays for the water']);
        const acts = l.rows.filter((r) => r.kind === 'action');
        expect(acts.map((r) => r.text).sort()).toEqual(['Ask for a quote on the fence', 'Book the hall', 'Order the hedge plants', 'Tidy the shed']);
        expect(acts.find((r) => r.text === 'Book the hall')).toMatchObject({ owner: '' });
        expect(acts.find((r) => r.text === 'Order the hedge plants')).toMatchObject({ due: '2026-12-18' });
        expect(acts.every((r) => /^\^aio-[a-z0-9]{6}$/.test(r.anchor))).toBe(true);
        expect(l.rows[0].anchor).toBe('Still open');
    });
    it('an information meeting: only the questions that were not answered', async () => {
        const n = await readMeetingNote({ path: 'a.md', title: 'a', day: day(10) }, uuid(1), levelsNote({ layout: 'info' }));
        expect(list([n]).rows.filter((r) => r.kind === 'point').map((r) => [r.text, r.under])).toEqual([['Who pays for the water', []]]);
        const own = await readMeetingNote({ path: 'a.md', title: 'a', day: day(10) }, uuid(1), '---\naio-meeting-id: x\n---\n## Questions and answers\n\n- Who waters it (01:30)\n  - The neighbour\n- Who mows it\n  - Not answered\n');
        expect(texts(list([own]).rows)).toEqual(['Who mows it']);
    });
    it('the older layouts, a label kept, lines under a point, and a point the person ticked', async () => {
        const n = await readMeetingNote({ path: 'a.md', title: 'a', day: day(10) }, uuid(1), '## Minutes\n### Decisions\n- Plant in spring\n### Open questions\n- Who pays (01:30)\n- [x] Who came\n### Risks\n- The roof leaks\n## Still open\n- Risk: The gate sticks (02:00)\n  - 12 December: looked at\n#### More\n- Options weighed:\n  - Hedge\n  - Fence\n## Next\n- Something else\n');
        expect(list([n]).rows.map((r) => [r.text, r.under, r.anchor])).toEqual([['Who pays', [], 'Open questions'], ['Risk: The gate sticks', ['12 December: looked at'], 'Still open'], ['Options weighed:', ['Hedge', 'Fence'], 'Still open']]);
        expect(n.decided).toEqual(['Plant in spring']);
    });
});

describe('which actions are left', () => {
    const lines = [...NINA, '- [ ] Order plants [due:: 2026-12-20] ^aio-aaaaaa', '- [x] Call the shop ^aio-bbbbbb', '- [ ] Ask for a quote ^aio-cccccc', '- [ ] Paint the fence ^aio-dddddd', '- [ ] No id at all'];
    it('ticked, dismissed and done in Google are gone; sent and not done stays and says so', async () => {
        const n = await read(10, { actions: lines });
        const l = list([n], (_n, a) => (a.blockId === 'aio-aaaaaa' ? 'sent' : a.blockId === 'aio-cccccc' ? 'dismissed' : a.blockId === 'aio-dddddd' ? 'done' : null));
        expect(l.rows.map((r) => [r.text, r.owner, r.due, r.sent])).toEqual([['Order plants', 'Nina', '2026-12-20', true], ['No id at all', 'Nina', undefined, false]]);
    });
});

describe('the meetings before it', () => {
    it('silence never closes a point: what nobody mentioned again stands under the earlier meetings, and counts', async () => {
        const l = list([await read(16, { open: ['Who pays for the water'] }), await read(9, { open: ['Risk: The permit may slip'], actions: [...NINA, '- [ ] Order plants'] })]);
        expect(texts(l.rows)).toEqual(['Who pays for the water']);
        expect(texts(l.earlier)).toEqual(['Risk: The permit may slip', 'Order plants']);
        expect(openCount(l)).toBe(3);
    });
    it('the same matter stands once, under the newer words, with the older ones and their day', async () => {
        const l = list([await read(16, { open: ['Risk: The building permit may slip to spring'] }), await read(9, { open: ['The building permit may slip to spring'] }), await read(2, { open: ['Risk: The building permit may slip to spring'] })]);
        expect(l.earlier).toEqual([]);
        expect(l.rows[0].older.map((o) => o.from.day)).toEqual([day(9), day(2)]);
        expect(openCount(l)).toBe(1);
    });
    it('two people with the same action are two rows', async () => {
        const l = list([await read(16, { actions: [...NINA, '- [ ] Order the plants for spring'] }), await read(9, { actions: ['### Ben', '', '- [ ] Order the plants for spring'] })]);
        expect([l.rows.length, l.earlier.length]).toEqual([1, 1]);
    });
    it('a newer action that is done closes only the very same line; one like it is shown beside the older row', async () => {
        const l = list([
            await read(16, { actions: [...NINA, '- [x] Order the plants for spring', '- [x] Send the revised garden schedule to the board'] }),
            await read(9, { actions: [...NINA, '- [ ] Order the plants for spring', '- [ ] Send the garden schedule to the board members'] })]);
        expect(texts(l.earlier)).toEqual(['Send the garden schedule to the board members']);
        expect(l.earlier[0].told).toMatchObject([{ kind: 'done', text: 'Send the revised garden schedule to the board', from: { day: day(16) } }]);
    });
    it('a newer line that says no more than the older one closes it, whatever the date; a shorter or other one does not', async () => {
        const l = list([await read(16, { actions: [...NINA, '- [x] Order plants [due:: 2026-12-20]'] }), await read(9, { actions: [...NINA, '- [ ] Order plants [due:: 2026-12-12]', '- [ ] Order plants for the north bed'] })]);
        expect(texts(l.earlier)).toEqual(['Order plants for the north bed']);
        const ben = list([await read(16, { actions: [...NINA, '- [x] Order plants'] }), await read(9, { actions: ['### Ben', '', '- [ ] Order plants'] })]);
        expect(texts(ben.earlier)).toEqual(['Order plants']);
    });
    it('a decision of a newer meeting is shown and closes nothing; one of an older or the same meeting is not shown', async () => {
        const said = 'The hedge is planted along the north wall';
        const open = 'Where the hedge is planted along the wall';
        const l = list([await read(16, { decided: [said] }), await read(9, { open: [open], decided: [said] })]);
        expect(l.earlier[0].told).toHaveLength(1);
        expect(l.earlier[0].told[0]).toMatchObject({ kind: 'decided', text: said });
        expect(list([await read(16, { open: [open] }), await read(9, { decided: [said] })]).rows[0].told).toEqual([]);
    });
    it('where a row stands in a long note changes nothing: the last of many is matched as well', async () => {
        const many = Array.from({ length: 70 }, (_, i) => `alpha${i} matter${i} number${i}`);
        const l = list([await read(16, { open: ['Risk: The building permit may slip'] }), await read(9, { open: [...many, 'The building permit may slip'] })]);
        expect([l.rows[0].older.length, l.earlier.length]).toEqual([1, 70]);
    });
    it('rows after the first 60 are all shown, in the last note and in an earlier one', async () => {
        const many = (w: string) => Array.from({ length: 75 }, (_, i) => `${w}${i} matter${i} number${i}`);
        const l = list([await read(16, { open: many('alpha') }), await read(9, { open: many('beta') })]);
        expect([l.rows.length, l.earlier.length, openCount(l)]).toEqual([75, 75, 150]);
    });
});

describe('a series of many months', () => {
    const at = (d: string, o: NoteOf) => readMeetingNote({ path: `${d}.md`, title: d, day: d }, uuid(Number(d.replace(/-/g, '').slice(2))), meetingNote({ ...o, id: 1, day: d }));
    it('a point not raised in the three months before the last meeting is old; one repeated since is not, and keeps its first day', async () => {
        const l = list([await at('2026-12-16', { open: ['Who pays'] }), await at('2026-09-16', { open: ['The permit may slip'] }), await at('2026-09-15', { open: ['The fence leans over'] }), await at('2026-03-04', { open: ['The permit may slip', 'The fence leans over'] })]);
        expect([texts(l.earlier), texts(l.old), openCount(l)]).toEqual([['The permit may slip'], ['The fence leans over'], 2]);
        expect(l.earlier[0].older.map((o) => o.from.day)).toEqual(['2026-03-04']);
    });
    it('the search for likely lines misses none: whatever the comparison calls one matter is one row', async () => {
        const said = ['The building permit may slip to spring', 'Risk: The permit for the building slips', 'Who pays', 'Who pays for the water', 'New pump', 'Order the new pump before winter', 'The hedge along the wall is not planted', 'Hedge along the north wall not planted', '3 benches', 'We need 3 benches for the terrace', 'It is on', 'Garden plans booked for March', 'The garden plan is to be booked', 'Budget not agreed', 'Not agreed: The budget'];
        let grouped = 0;
        for (const a of said) for (const b of said) {
            const strip = (s: string) => s.replace(/^Not agreed: /, '');
            const [x, y] = [strip(a), strip(b)];
            const one = repeatsLine(x, y) || repeatsLine(y, x) || (tellsMatter(x, y) && tellsMatter(y, x));
            const l = list([await read(16, { open: [a] }), await read(9, { open: [b] })]);
            expect([a, b, l.rows[0].older.length]).toEqual([a, b, one ? 1 : 0]);
            if (one && a !== b) grouped++;
        }
        expect(grouped).toBeGreaterThan(5);
    });
    it('three months back from a day a shorter month does not have', () => {
        expect(['2026-05-31', '2026-01-31', '2026-12-16', '2028-05-31'].map(threeMonthsBefore)).toEqual(['2026-02-28', '2025-10-31', '2026-09-16', '2028-02-29']);
    });
    it('a point the person ticked in a newer note does not come back from an older one', async () => {
        const l = list([await at('2026-12-16', { open: ['[x] The permit may slip'] }), await at('2026-12-09', { open: ['The permit may slip', 'Who pays'] })]);
        expect([texts(l.rows), texts(l.earlier)]).toEqual([[], ['Who pays']]);
    });
    it('the same line ticked in one place and open in another is open, whichever stands first', async () => {
        for (const open of [['[x] The permit may slip', 'The permit may slip'], ['The permit may slip', '[x] The permit may slip']]) expect(texts(list([await at('2026-12-16', { open })]).rows)).toEqual(['The permit may slip']);
    });
    it('"Not agreed" and "Proposed" are one word for one thing: one row, and taken off it stays off', async () => {
        const l = list([await at('2026-12-16', { open: ['Proposed: A weekly call'] }), await at('2026-12-09', { open: ['Not agreed: A weekly call'] })]);
        expect([l.rows.length, l.rows[0].older.length, l.earlier.length]).toEqual([1, 1, 0]);
        const [a, b] = [await at('2026-12-16', { open: ['Proposed: A weekly call'] }), await at('2026-12-16', { open: ['Not agreed: A weekly call'] })];
        expect(a.points[0].key).toBe(b.points[0].key);
    });
});

describe('taken off the list', () => {
    const off = (keys: string[]) => ({ props: `aio-taken-off:\n${keys.map((k) => `  - ${k}`).join('\n')}` });
    it('a row that is taken off is not counted, and any change of its words, owner or date brings it back', async () => {
        const o: NoteOf = { open: ['Who pays'], actions: [...NINA, '- [ ] Order plants [due:: 2026-12-20] ^aio-aaaaaa'] };
        const keys = list([await read(16, o)]).rows.map((r) => r.key);
        expect(keys.map((k) => /^[pa]-[0-9a-f]{12}$/.test(k))).toEqual([true, true]);
        const l = list([await read(16, { ...o, ...off(keys) })]);
        expect([openCount(l), l.takenOff.length]).toEqual([0, 2]);
        for (const line of ['- [ ] Order plants now [due:: 2026-12-20] ^aio-aaaaaa', '- [ ] Order plants [due:: 2026-12-21] ^aio-aaaaaa']) expect(openCount(list([await read(16, { ...o, ...off(keys), actions: [...NINA, line] })]))).toBe(1);
        expect(openCount(list([await read(16, { ...o, ...off(keys), actions: ['### Ben', '', '- [ ] Order plants [due:: 2026-12-20] ^aio-aaaaaa'] })]))).toBe(1);
    });
    it('the same words at a later meeting are a new row', async () => {
        const key = list([await read(9, { open: ['Budget not agreed'] })]).rows[0].key;
        const l = list([await read(16, { open: ['Budget not agreed'] }), await read(9, { open: ['Budget not agreed'], ...off([key]) })]);
        expect([l.rows.length, l.takenOff.length]).toEqual([1, 1]);
    });
    it('only the newer of two alike rows taken off: the older one with other words stands again, the very same line goes with it', async () => {
        const newer = 'The building permit may slip to spring';
        const key = list([await read(16, { open: [newer] })]).rows[0].key;
        const l = list([await read(16, { open: [newer], ...off([key]) }), await read(9, { open: ['The building permit may slip to late spring'] }), await read(2, { open: [newer] })]);
        expect(texts(l.earlier)).toEqual(['The building permit may slip to late spring']);
        expect(l.takenOff).toHaveLength(1);
    });
});
