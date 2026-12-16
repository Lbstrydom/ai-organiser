/** The meeting record and the written action lines as files: whole or not at all, and gone when they are no longer needed. */
import { describe, expect, it } from 'vitest';
import { MeetingRecords, clearOldWork, workFiles, writeWhole, type NoteState, type WorkFiles } from '../src/services/meetingPipeline/meetingRecord';
import { evidenceOf, keepWrittenLines, linesAsWritten } from '../src/services/meetingPipeline/writtenActions';
import { renderActions, type MeetingAction } from '../src/services/meetingPipeline/meetingNoteFormat';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T00:00:00Z');
function disk(from: Record<string, string> = {}) {
    const at = new Map(Object.entries(from));
    const log: string[] = [];
    let day = 0;
    const files: WorkFiles = {
        list: async () => [...at.keys()], read: async (n) => at.get(n) ?? null, write: async (n, t) => { at.set(n, t); }, remove: async (n) => { at.delete(n); },
        rename: async (a, b) => { if (at.has(b)) throw new Error('exists'); at.set(b, at.get(a)!); at.delete(a); },
    };
    return { at, log, files, ports: { files, now: () => new Date(T0 + day * DAY), log: (m: string) => { log.push(m); }, sha: async (t: string) => `#${t.length}:${t.slice(0, 20)}` }, on: (d: number) => { day = d; } };
}
const SETTLED = settleEvidence({ actions: [{ text: 'Water the beans', owner: 'Anna', state: 'agreed' }], decisions: [] }, []);

describe('the record', () => {
    it('is taken for the same input until it was used', async () => {
        const d = disk();
        const r = new MeetingRecords(d.ports);
        await r.keep('m1', 'input', SETTLED);
        expect(await r.take('m1', 'input')).toEqual(SETTLED);
        expect(await r.take('m1', 'other')).toBeNull();
        expect(await r.take('m2', 'input')).toBeNull();
        await r.done('m1');
        expect(await r.take('m1', 'input')).toBeNull();
    });

    it.each([['no actions', { json: { decisions: [] } }], ['no lists', { apart: {} }], ['odd evidence', { evidence: { A1: 'yes' } }], ['odd actions', { json: { actions: ['x'], decisions: [] } }], ['a text that is none', { json: { actions: [{ text: 7 }], decisions: [] } }]])('one of another shape counts as none, also with the right checksum: %s', async (_n, part) => {
        const d = disk();
        const r = new MeetingRecords(d.ports);
        await r.keep('m1', 'input', { ...SETTLED, ...part } as unknown as typeof SETTLED);
        expect(d.at.size).toBe(1);
        expect(await r.take('m1', 'input')).toBeNull();
    });

    it('one that cannot be closed is removed, so that it never stands in for a new reading', async () => {
        const d = disk();
        const r = new MeetingRecords(d.ports);
        await r.keep('m1', 'input', SETTLED);
        d.files.write = async () => { throw new Error('disk full'); };
        await r.done('m1');
        expect(d.at.size).toBe(0);
    });

    it('a stop between writing and renaming leaves no record that counts', async () => {
        const d = disk({ 'a.json': 'old' });
        d.files.rename = async () => { throw new Error('closed'); };
        await expect(writeWhole(d.files, 'a.json', 'new')).rejects.toThrow();
        expect(d.at.has('a.json')).toBe(false);
    });

    it('works on a folder that is not there yet', async () => {
        const made: string[] = [];
        const at = new Map<string, string>();
        const f = workFiles({
            exists: async (p) => at.has(p) || made.includes(p), mkdir: async (p) => { made.push(p); }, list: async () => ({ files: [...at.keys()] }), read: async (p) => at.get(p)!,
            write: async (p, t) => { at.set(p, t); }, rename: async (a, b) => { at.set(b, at.get(a)!); at.delete(a); }, remove: async (p) => { at.delete(p); },
        }, 'dir');
        expect(await f.list()).toEqual([]);
        expect(await f.read('x.json')).toBeNull();
        await writeWhole(f, 'x.json', 'text');
        expect([made, await f.list(), await f.read('x.json')]).toEqual([['dir'], ['x.json'], 'text']);
    });
});

describe('letting go', () => {
    const OTHER = { 'm1.json': '{}', 'm1.receipt.json': '{}', 'm1.part-0.json': '{}' };
    const look = (d: ReturnType<typeof disk>, state: NoteState) => clearOldWork(d.ports, () => state);

    it('a used record goes after 30 days, the written lines stay while the note is there; nothing else is touched', async () => {
        const d = disk(OTHER);
        const r = new MeetingRecords(d.ports);
        await r.keep('m1', 'input', SETTLED);
        await r.done('m1');
        await keepWrittenLines(d.ports, 'm1', 'w1', []);
        d.on(30);
        await look(d, 'there');
        expect(d.at.has('m1.record.json')).toBe(true);
        d.on(31);
        await look(d, 'there');
        expect([...d.at.keys()].sort()).toEqual([...Object.keys(OTHER), 'm1.written.json'].sort());
    });

    it('both go once the note has been gone for 30 days; a note that is back starts again', async () => {
        const d = disk(OTHER);
        const r = new MeetingRecords(d.ports);
        await r.keep('m1', 'input', SETTLED);
        await keepWrittenLines(d.ports, 'm1', 'w1', []);
        await look(d, 'gone');
        d.on(20);
        await look(d, 'there');
        expect(await r.take('m1', 'input')).toEqual(SETTLED);
        for (const day of [40, 60]) { d.on(day); await look(d, 'gone'); expect(d.at.size).toBe(5); }
        d.on(71);
        await look(d, 'gone');
        expect([...d.at.keys()]).toEqual(Object.keys(OTHER));
    });

    it('while the vault is loading nothing goes and no day is noted', async () => {
        const d = disk({ 'm1.written.json': '{"v":1,"goneSince":"2025-01-01T00:00:00Z"}' });
        const before = [...d.at];
        await look(d, 'unknown');
        expect([...d.at]).toEqual(before);
    });

    it('what a stop left half done goes', async () => {
        const d = disk({ 'm1.record.json.new': '{"v', 'm1.record.json': '{"v', 'other.new': 'x' });
        await look(d, 'there');
        expect([...d.at.keys()]).toEqual(['other.new']);
    });

    it('a stop just before the rename is made up for, half a file is not', async () => {
        const whole = disk({ 'm1.written.json.new': '{"v":1,"lines":[]}' });
        await look(whole, 'there');
        expect([...whole.at]).toEqual([['m1.written.json', '{"v":1,"lines":[]}']]);
        const half = disk({ 'm1.written.json.new': '{"v":1,"li' });
        await look(half, 'there');
        expect(half.at.size).toBe(0);
        const both = disk({ 'm1.written.json.new': '{"v":1,"lines":["new"]}', 'm1.written.json': '{"v":1,"lines":[]}' });
        await look(both, 'there');
        expect([...both.at]).toEqual([['m1.written.json', '{"v":1,"lines":[]}']]);
    });
});

describe('the lines as written', () => {
    const evidence = { state: 'agreed' as const, ownerGround: 'unclear' as const };
    const actions: MeetingAction[] = [
        { text: 'Water the beans', owner: 'Ben', at: '00:10', evidence }, { text: 'Water the beans', owner: 'Anna', at: '00:10', evidence: { ...evidence, quote: 'hers' } },
        { text: 'Fix the gate', owner: 'TBC', due: '2026-12-20', evidence }, { text: 'No words', owner: 'Ben' }, { text: ' ', owner: 'Ben', evidence },
    ];
    const ids = ['aaaaaa', 'bbbbbb', 'cccccc', 'dddddd', 'eeeeee'];
    const note = `# T\n\n${renderActions(actions, { writeId: 'w', myNames: [], grouped: true, newId: () => ids.shift()! })}\n<!-- aio:meeting-minutes -->\n- [ ] Water the beans [at:: 00:10] ^aio-zzzzzz\n`;

    it('each line is tied to its own action, also when two read the same', () => {
        expect(linesAsWritten(note, actions, []).map((l) => [l.id, l.person, l.text, l.evidence.quote])).toEqual([
            ['aio-aaaaaa', 'Ben', 'Water the beans', undefined], ['aio-bbbbbb', 'Anna', 'Water the beans', 'hers'], ['aio-cccccc', 'Unassigned', 'Fix the gate', undefined],
        ]);
    });
    it('also when their order in the note is another one', () => {
        const mine = renderActions(actions, { writeId: 'w', myNames: ['Anna'], grouped: true });
        expect(linesAsWritten(mine, actions, ['Anna']).map((l) => [l.person, l.evidence.quote])).toEqual([['Anna', 'hers'], ['Ben', undefined], ['Unassigned', undefined]]);
    });
    it('a line the person changed or ticked is not one of them', () => {
        const changed = note.replace('Fix the gate', 'Fix the door').replace('- [ ] Water the beans [at:: 00:10] ^aio-aaaaaa', '- [x] Water the beans [at:: 00:10] ^aio-aaaaaa');
        expect(linesAsWritten(changed, actions, []).map((l) => l.id)).toEqual(['aio-bbbbbb']);
    });
    it('are kept once per write', async () => {
        const d = disk();
        await keepWrittenLines(d.ports, 'm1', 'w1', linesAsWritten(note, actions, []));
        const first = d.at.get('m1.written.json');
        await keepWrittenLines(d.ports, 'm1', 'w1', []);
        expect(d.at.get('m1.written.json')).toBe(first);
        await keepWrittenLines(d.ports, 'm1', 'w2', []);
        expect(JSON.parse(d.at.get('m1.written.json')!).lines).toEqual([]);
    });
    it('evidence of another shape counts as none', () => {
        for (const e of [undefined, null, 'x', {}, { state: 'agreed' }, { state: 'done', ownerGround: 'unclear' }, { ...evidence, quote: 3 }, { ...evidence, speakerConfirmed: 'yes' }]) expect(evidenceOf({ text: 'a', owner: 'b', evidence: e as never })).toBeNull();
        expect(evidenceOf(actions[0])).toEqual(evidence);
    });
});
