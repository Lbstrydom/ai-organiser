/** What the window of a remade note lists. Invented lines. */
import { describe, expect, it } from 'vitest';
import { changeResult, countWords } from '../src/utils/changeResult';
import { computeLineDiff } from '../src/utils/mermaidDiff';
import { appLinesAfter, appLinesOf, keepAppLines, noteWriteId } from '../src/services/meetingPipeline/appLines';
import { clearOldWork, type WorkFiles } from '../src/services/meetingPipeline/meetingRecord';

const say = { due: (d: string) => `due ${d}`, done: 'ticked', open: 'not ticked' };
const of = (a: string, b: string, own: Map<string, number> | null = countWords(a)) => changeResult(computeLineDiff(a, b), own, say);
const none = { added: [], gone: [], changed: [], yours: [] };

describe('the lists', () => {
    it('leaves out what only moved, got other marks, or is a marker or property', () => {
        expect(of('---\naio-x: 1\n---\n- Order the plants\n- **Paint** the shed\n<!-- aio:meeting-glance v=1 write=a -->', '---\naio-x: 2\n---\n- Paint the shed ^aio-aaaaaa\n* Order the [[Plan|plants]]\n<!-- aio:meeting-glance v=1 write=b -->')).toEqual(none);
    });
    it('says what is new, gone and changed', () => {
        const r = of('- The hall is booked for the spring fair\n- Old point about parking', '- The hall is booked for the summer fair\n- Tickets cost the same as last year');
        expect(r).toEqual({ added: ['Tickets cost the same as last year'], gone: ['Old point about parking'], changed: [{ from: 'The hall is booked for the spring fair', to: 'The hall is booked for the summer fair' }], yours: [] });
    });
    it('another due date, tick or owner is a change; another time in the recording is not', () => {
        const note = (owner: string, line: string): string => `### ${owner}\n${line}`;
        expect(of('- [ ] Paint the shed [due:: 2027-01-02] [at:: 01:00]', '- [ ] Paint the shed [due:: 2027-02-02] [at:: 02:00]').changed).toEqual([{ from: 'Paint the shed (due 2027-01-02)', to: 'Paint the shed (due 2027-02-02)' }]);
        expect(of('- [x] Paint the shed', '- [ ] Paint the shed').changed).toEqual([{ from: 'Paint the shed (ticked)', to: 'Paint the shed (not ticked)' }]);
        expect(of(`${note('Nina', '- [ ] Paint the shed')}\n### Ben\n- [ ] Buy nails`, `### Nina\n- [ ] Buy screws and more\n${note('Ben', '- [ ] Paint the shed\n- [ ] Buy nails')}`).changed).toEqual([{ from: 'Paint the shed (Nina)', to: 'Paint the shed (Ben)' }]);
        expect(of('- [ ] Paint the shed [at:: 01:00]', '- [ ] Paint the shed [at:: 02:00]')).toEqual(none);
    });
    it('another number or a "not" comes before other rewording', () => {
        const r = of('- The team likes the blue colour a lot\n- The budget is 5 thousand this year', '- The team likes the green colour a lot\n- The budget is 8 thousand this year');
        expect(r.changed.map((c) => c.to)).toEqual(['The budget is 8 thousand this year', 'The team likes the green colour a lot']);
    });
    it('a duplicate that goes once is listed once; of a split or merged line one half is reworded', () => {
        expect(of('- Bring cake\n- Bring cake', '- Bring cake').gone).toEqual(['Bring cake']);
        const split = of('- Nina books the hall and Ben paints the shed', '- Nina books the hall\n- Ben paints the shed');
        expect([split.changed.length, split.added.length, split.gone.length]).toEqual([1, 1, 0]);
        const merged = of('- Nina books the hall\n- Ben paints the shed', '- Nina books the hall and Ben paints the shed');
        expect([merged.changed.length, merged.added.length, merged.gone.length]).toEqual([1, 0, 1]);
    });
    it('very many changed lines are listed without pairing, and soon', () => {
        const many = (word: string): string => Array.from({ length: 1200 }, (_, i) => `- Point ${i} about the ${word} thing`).join('\n');
        const diff = [...many('old').split('\n').map((content) => ({ type: 'removed' as const, content })), ...many('new').split('\n').map((content) => ({ type: 'added' as const, content }))];
        const r = changeResult(diff, null, say);
        expect([r.gone.length, r.added.length, r.changed.length]).toEqual([1200, 1200, 0]);
    });
});

describe('whose line it was', () => {
    const app = '- Order the plants\n- Paint the shed';
    it('a line the app did not write is named, also when it comes back in other words', () => {
        const r = of(`${app}\n- Ask my sister about the garden key`, '- Order the plants\n- Ask the sister about the garden key', countWords(app));
        expect(r.yours).toEqual(['Ask my sister about the garden key']);
        expect(r.gone).toEqual(['Paint the shed']);
    });
    it('the same words written by the person elsewhere are theirs too', () => {
        expect(of(`${app}\n\n## Plan\n- Paint the shed`, '## Plan\n- Order the plants\n- Paint the shed', countWords(app)).yours).toEqual(['Paint the shed']);
    });
    it('without a record it says that it does not know', () => { expect(of(app, '- Order the plants', null)).toMatchObject({ yours: null, gone: ['Paint the shed'] }); });
});

describe('found by the audit', () => {
    it.each([['title: Garden\nHello there', '---\ntitle: Garden\n---\nHello there'], ['---\ntitle: Garden\n---\nHello there', 'title: Garden\nHello there']])('properties that come or go around unchanged lines: %j', (a, b) => {
        expect(of(a, b).changed).toEqual([]);
    });
    it('many equal tasks that are all ticked are compared soon', () => {
        const all = (tick: string): string => Array.from({ length: 4000 }, () => `- [${tick}] Bring cake`).join('\n');
        const diff = [...all(' ').split('\n').map((content) => ({ type: 'removed' as const, content })), ...all('x').split('\n').map((content) => ({ type: 'added' as const, content }))];
        expect(changeResult(diff, null, say).changed).toHaveLength(4000);
    });
    it('another owner heading above an unchanged task is a change', () => {
        expect(of('### Nina\n- [ ] Paint the shed', '### Ben\n- [ ] Paint the shed').changed).toContainEqual({ from: 'Paint the shed (Nina)', to: 'Paint the shed (Ben)' });
    });
    it('a line of the person that comes back with another date is named as theirs', () => {
        expect(of('- [ ] Paint the shed [due:: 2027-01-02]', '- [ ] Paint the shed [due:: 2027-02-02]', new Map()).yours).toEqual(['Paint the shed']);
    });
    it('a table row reads as its filled cells', () => {
        expect(of('| D1 | The party is in the garden | — |', '| D1 | The party is in the garden, not in the hall | — |', new Map([['d1 the party is in the garden', 1]]))).toMatchObject({ changed: [{ from: 'D1 · The party is in the garden', to: 'D1 · The party is in the garden, not in the hall' }] });
    });
    it('of two equal lines that go, only the one the app did not write is theirs', () => {
        expect(of('- Bring cake\n- Bring cake', '- Buy tea', new Map([['bring cake', 1]]))).toMatchObject({ yours: ['Bring cake'], gone: ['Bring cake'] }); // nothing is listed twice
    });
});

describe('the record of the lines the app wrote', () => {
    const disk = new Map<string, string>();
    let fail = false;
    const files: WorkFiles = {
        list: async () => [...disk.keys()], read: async (n) => disk.get(n) ?? null, remove: async (n) => { disk.delete(n); },
        write: async (n, t) => { if (fail) throw new Error('full'); disk.set(n, t); }, rename: async (a, b) => { disk.set(b, disk.get(a)!); disk.delete(a); },
    };
    let now = new Date('2027-01-01T00:00:00Z');
    const p = { files, now: () => now, log: () => undefined };
    const note = (id: string, ...lines: string[]): string => ['# Plan', `<!-- aio:meeting-glance v=1 write=${id} -->`, ...lines, '<!-- /aio:meeting-glance -->'].join('\n');
    it('keeps what a write added, across a remake, and not what the person wrote between', async () => {
        disk.clear();
        const first = note('w1', '- Order the plants', '- Paint the shed');
        await keepAppLines(p, 'm1', '# Plan', first);
        expect(await appLinesOf(p, 'm1', first)).toEqual(new Map([['order the plants', 1], ['paint the shed', 1]]));
        const edited = `${first}\n- My own point`;
        const second = `${note('w2', '- Order the plants', '- Sell the shed')}\n- My own point`;
        await keepAppLines(p, 'm1', edited, second);
        expect(await appLinesOf(p, 'm1', second)).toEqual(new Map([['order the plants', 1], ['sell the shed', 1]]));
        expect(await appLinesOf(p, 'm1', first)).toBeNull();
    });
    it('a save that failed, a broken file, another version and another meeting count for nothing', async () => {
        disk.clear();
        await keepAppLines(p, 'm1', '# Plan', note('w1', '- Order the plants'));
        fail = true;
        const second = note('w2', '- Paint the shed');
        await keepAppLines(p, 'm1', note('w1', '- Order the plants'), second);
        fail = false;
        expect(await appLinesOf(p, 'm1', second)).toBeNull();
        for (const broken of ['{', JSON.stringify({ v: 2, meetingId: 'm1', writeId: 'w2', lines: {} }), JSON.stringify({ v: 1, meetingId: 'm2', writeId: 'w2', lines: {} }), JSON.stringify({ v: 1, meetingId: 'm1', writeId: 'w2', lines: { a: -1 } })]) {
            disk.set('m1.lines.json', broken);
            expect(await appLinesOf(p, 'm1', second)).toBeNull();
        }
    });
    it('of a line that stood there twice, the app\'s is taken to be the one that went', () => {
        expect(appLinesAfter('- Bring cake\n- Bring cake', '- Bring cake', new Map([['bring cake', 1]])).size).toBe(0);
    });
    it('a marker in a code block is not the note\'s own', () => { expect(noteWriteId('```\n<!-- aio:meeting-glance v=1 write=x -->\n```')).toBeNull(); });
    it('goes 30 days after the note is gone', async () => {
        disk.clear();
        await keepAppLines(p, 'm1', '# Plan', note('w1', '- Order the plants'));
        await clearOldWork(p, () => 'gone');
        expect(disk.size).toBe(1);
        now = new Date('2027-02-15T00:00:00Z');
        await clearOldWork(p, () => 'gone');
        expect(disk.size).toBe(0);
    });
});
