/** A reply that writes its times as hours:minutes, and a topic whose only fault is its time. Invented data. */
import { describe, expect, it } from 'vitest';
import { buildLevels, type LevelsInput } from '../src/services/meetingPipeline/levelsBuild';
import { inTalkTime } from '../src/services/meetingPipeline/replyTimes';

const LINES = [
    { at: 30, speaker: 'Anna', text: 'Welcome everyone, we have the whole hour for the harbour plan.' },
    { at: 2410, speaker: 'Ben', text: 'The crane supplier cannot deliver the second crane before autumn.' },
    { at: 3010, speaker: 'Anna', text: 'The night shift needs four more drivers for the harbour terminal.' },
    { at: 3540, speaker: 'Ben', text: 'Thanks, that is all for today.' },
];
const x: LevelsInput = {
    input: { rows: [], later: [], agenda: [], header: { attendees: ['Anna', 'Ben'], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Anna'] },
    source: { actionIds: [], unsure: [], briefParts: [] }, actions: [], lines: LINES as never,
};
const topics = (a: string, b: string) => JSON.stringify({ topics: [
    { title: 'Crane', at: a, bullets: [{ lead: 'Ben', text: 'The crane supplier cannot deliver the second crane before autumn.', at: a, ids: [] }] },
    { title: 'Drivers', at: b, bullets: [{ lead: 'Anna', text: 'The night shift needs four more drivers.', at: b, ids: [] }] },
] });
const kept = (reply: string) => {
    const r = buildLevels(x, JSON.parse(reply));
    return r.ok ? r.value.brief.levels!.topics.map((t) => t.title) : [];
};

describe('the times of a reply', () => {
    it('reads hours:minutes as such when the words stand there', () => {
        expect(kept(inTalkTime(topics('00:40', '00:50'), LINES))).toEqual(['Crane', 'Drivers']);
        expect(inTalkTime(topics('00:40', '00:50'), LINES)).toContain('"0:40:00"');
    });
    it('changes the time fields only, never a title or a sentence that looks like a time', () => {
        const reply = JSON.stringify({ ...JSON.parse(topics('00:40', '00:50')), title: '09:00', note: 'at 00:30', source_timecodes: ['00:40'], spans: [['00:40', '00:50']] });
        const got = JSON.parse(inTalkTime(reply, LINES));
        expect([got.title, got.note, got.topics[0].at, got.source_timecodes, got.spans]).toEqual(['09:00', 'at 00:30', '0:40:00', ['0:40:00'], [['0:40:00', '0:50:00']]]);
    });
    it('leaves minutes:seconds as written', () => {
        const reply = topics('40:10', '50:10');
        expect(inTalkTime(reply, LINES)).toBe(reply);
    });
    it('leaves early times as written when the words stand early', () => {
        const early = [{ at: 40, speaker: 'Ben', text: 'The crane supplier cannot deliver the second crane before autumn.' }, { at: 3540, speaker: 'Anna', text: 'Thanks.' }];
        const reply = topics('00:40', '00:50');
        expect(inTalkTime(reply, early)).toBe(reply);
    });
    it('keeps the words of a line that fails on its time only, without the time', () => {
        const r = buildLevels(x, JSON.parse(topics('03:00', '04:00')));
        expect(r.ok && r.value.brief.levels!.topics.map((t) => [t.title, t.bullets.map((b) => b.at)])).toEqual([['Crane', [undefined]], ['Drivers', [undefined]]]);
    });
    it('still drops what the talk does not hold at all', () => {
        const reply = JSON.stringify({ topics: [{ title: 'Penguins', at: '03:00', bullets: [{ text: 'Penguins fly over Mars every Tuesday afternoon.', at: '03:00', ids: [] }] }] });
        expect(kept(reply)).toEqual([]);
    });
});
