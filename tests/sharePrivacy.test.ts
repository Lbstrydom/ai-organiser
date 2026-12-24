/** Private lines start unticked in a shared meeting note, and the topic that holds one with them. Invented note. */
import { describe, expect, it } from 'vitest';
import { codeFlags, decodePrivacy, privateByWords, shareLines, takeOutPrivate } from '../src/services/meetingPipeline/sharePrivacy';
import { rowState, shareSnapshot, type ShareSnapshot } from '../src/services/meetingPipeline/shareVersion';

const labels = { sections: { inShort: 'In short', topics: 'Topics', actions: 'Actions' } as never, nobody: 'Nobody', unnamed: 'Me', away: 'away', due: 'due {date}', dateNeeded: 'date needed', done: 'done', why: 'Why', formatDate: (d: string) => d };
const item = (text: string) => ({ type: 'item' as const, ordered: false, level: 0, list: 0, start: 1, runs: [{ text }] });
const snap = (): ShareSnapshot => shareSnapshot({ kind: 'meeting', layout: 'levels', title: 'Garden', leftOut: [], sections: [
    { id: 'inShort', blocks: [item('The hedge is planted in spring.'), item('The shed login is shared with Ben.')] },
    { id: 'topics', blocks: [
        { type: 'box', tone: '', title: [{ text: 'Hedge' }], blocks: [item('Ben orders the plants.'), item('Carla was slow with the quote.')] },
        { type: 'box', tone: '', title: [{ text: 'Pond' }], blocks: [item('The pond waits a year.')] },
    ] },
] }, labels);
const idOf = (s: ShareSnapshot, text: string): string => s.rows.find((r) => r.runs[0].text === text)!.id;

describe('private lines', () => {
    it.each([
        ['The password is on the shed door', 'login'], ['Send it to ben@example.org', 'contact'], ['Her bonus depends on it', 'pay'],
        ['Write your personal goals', 'goals'], ['The hedge costs 400 euros', null],
    ])('%s: %s', (text, why) => { expect(privateByWords(text)).toBe(why); });

    it('takes a flagged line out, and the whole folded topic that holds one', () => {
        const s = snap();
        const lines = shareLines(s);
        const flags = codeFlags(lines);
        const criticism = lines.findIndex((l) => l.text.startsWith('Carla')) + 1;
        for (const [id, why] of decodePrivacy(`{"private":[{"n":${criticism},"reason":"criticism"}]}`, lines)!) flags.set(id, why);
        const { out, reasons } = takeOutPrivate(s, new Set(), flags);
        expect(rowState(s, out, idOf(s, 'The shed login is shared with Ben.'))).toBe('none');
        expect(rowState(s, out, idOf(s, 'The hedge is planted in spring.'))).toBe('all');
        expect(rowState(s, out, idOf(s, 'Hedge'))).toBe('none');
        expect(rowState(s, out, idOf(s, 'Pond'))).toBe('all');
        expect(reasons.get(idOf(s, 'Hedge'))).toBe('holds');
    });

    it('counts nothing as checked when the reply is not the shape asked for', () => {
        expect(decodePrivacy('I see no problem.', [])).toBeNull();
        expect(decodePrivacy('{"private":[{"n":9}]}', [])).toBeNull();
        expect(decodePrivacy('{"private":[]}', [])?.size).toBe(0);
    });
});
