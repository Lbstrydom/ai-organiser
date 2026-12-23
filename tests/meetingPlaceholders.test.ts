import { describe, expect, it } from 'vitest';
import { forMeeting, isPlainNote, pastedAt, startIn, suggestPlaceholders, type PlaceholderFile, type RecordedMeeting } from '../src/services/meetingPipeline/join/placeholders';
import { answerText } from '../src/services/meetingPipeline/join/answerText';

const at = (day: number, h: number, m = 0): number => new Date(2031, 4, day, h, m).getTime();
const NOW = at(8, 18);
const note = (over: Partial<PlaceholderFile> = {}): PlaceholderFile => ({ path: 'Inbox/Untitled.md', basename: 'Untitled', ctime: at(1, 9), mtime: at(1, 9), frontmatter: undefined, embeds: [], ...over });
const meeting = (id: string, over: Partial<RecordedMeeting> = {}): RecordedMeeting => ({ meetingId: id, day: '2031-05-08', start: at(8, 10), lengthMs: 45 * 60_000, ...over });
const found = (n: PlaceholderFile, ms: RecordedMeeting[], now = NOW): string | null => {
    const s = suggestPlaceholders([n], ms, now)[0];
    return s ? `${s.meetingId}:${s.by}${s.sameDay ? ':day' : ''}` : null;
};

describe('times in names', () => {
    it('reads a paste time and refuses an impossible one', () => {
        expect(pastedAt('Files/Pasted image 20310508101106.png')).toBe(new Date(2031, 4, 8, 10, 11, 6).getTime());
        expect(pastedAt('Pasted image 20311308101106.png')).toBeNull();
        expect(pastedAt('budget 20310508101106.png')).toBeNull();
    });
    it('reads the start of a recording only when the day is the meeting\'s', () => {
        for (const n of ['2031-05-08 10-00 Planning.m4a', '2031-05-08 10:00:07', 'Audio/2031-05-08 Recording 10-00.mp3']) expect(startIn(n, '2031-05-08'), n).toBe(at(8, 10));
        expect(startIn('2031-05-08 Planning', '2031-05-08')).toBeNull();
        expect(startIn('2031-05-07 10-00 Planning', '2031-05-08')).toBeNull();
        expect(startIn('2031-05-08 1000-page report', '2031-05-08')).toBeNull();
    });
});

describe('which note belongs to which meeting', () => {
    const picture = { embeds: ['Pasted image 20310508101106.png'] };
    it.each([
        ['made during the recording', { ctime: at(8, 10, 5), mtime: at(8, 10, 5) }, 'a:created'],
        ['made ten minutes before', { ctime: at(8, 9, 50), mtime: at(8, 9, 50) }, 'a:created'],
        ['made earlier than that', { ctime: at(8, 9, 49), mtime: at(8, 9, 49) }, null],
        ['finished within the hour after', { ctime: at(8, 8), mtime: at(8, 11, 45) }, 'a:changed'],
        ['touched later', { ctime: at(8, 8), mtime: at(8, 11, 46) }, null],
        ['an older note touched during it', { ctime: at(2, 8), mtime: at(8, 10, 5) }, null],
        ['a picture pasted during it, in a note that synced late', { ctime: at(8, 17), mtime: at(8, 17), ...picture }, 'a:picture'],
    ])('%s', (_, over, expected) => { expect(found(note(over), [meeting('a')])).toBe(expected); });

    it('goes to the meeting its picture says, not to the one it was changed in', () => {
        const n = note({ ctime: at(8, 10, 5), mtime: at(8, 14, 10), ...picture });
        expect(found(n, [meeting('b', { start: at(8, 14) }), meeting('a')])).toBe('a:picture');
    });
    it('between two meetings it goes to the one that ran', () => {
        const n = note({ ctime: at(8, 11, 2), mtime: at(8, 11, 2) });
        expect(found(n, [meeting('a'), meeting('b', { start: at(8, 11) })])).toBe('b:created');
    });
    it('a recording known by its day alone takes a note of that day only when no timed one fits', () => {
        const day = meeting('d', { start: null, lengthMs: null });
        const n = note({ ctime: at(8, 15), mtime: at(8, 15) });
        expect(found(n, [day])).toBe('d:created:day');
        expect(found(n, [day, meeting('a', { start: at(8, 14, 50) })])).toBe('a:created');
        expect(found(note({ ctime: at(2, 9), mtime: at(8, 15) }), [day])).toBeNull();
    });
    it('gives the same answer whatever the order', () => {
        const n = note({ ctime: at(8, 15), mtime: at(8, 15) });
        const ms = ['c', 'a', 'b'].map((id) => meeting(id, { start: null }));
        expect(found(n, ms)).toBe(found(n, [...ms].reverse()));
    });
    it('asks nothing for an old meeting, and nothing about a note that belongs to none', () => {
        const n = note({ ctime: at(8, 10, 5), mtime: at(8, 10, 5) });
        expect(found(n, [meeting('a')], new Date(2031, 4, 23).getTime())).toBeNull();
        expect(found({ ...n, frontmatter: { 'aio-for-meeting': false } }, [meeting('a')])).toBeNull();
        expect(found({ ...n, frontmatter: { 'aio-for-meeting': true } }, [meeting('a')])).toBe('a:created');
    });
});

describe('the answer in the note', () => {
    it('is read as a word or a yes/no', () => {
        expect([true, 'true', ' False ', false, 'maybe', null, undefined].map((v) => forMeeting({ 'aio-for-meeting': v }))).toEqual([true, true, false, false, null, null, null]);
    });
    it('a note another feature owns is no plain note', () => {
        expect(isPlainNote(undefined)).toBe(true);
        expect(isPlainNote({ tags: ['x'], 'aio-later': '2031-06-01', 'aio-for-meeting': true })).toBe(true);
        for (const k of ['source', 'plaud-id', 'aio-meeting-id', 'aio-notes-of']) expect(isPlainNote({ [k]: 'x' }), k).toBe(false);
    });
    it.each(['Budget is tight\n- [ ] call Ann\n', '---\ntags: [a]\n---\nText\n', '---\r\ntitle: X\r\n---\r\nText\r\n', '', 'aio-for-meeting: is in the text\n'])('is one property and the rest stays: %j', (text) => {
        const yes = answerText(text, true);
        expect(yes.ok).toBe(true);
        if (!yes.ok) return;
        const no = answerText(yes.value, false);
        expect(no.ok && no.value.match(/^aio-for-meeting:.*$/gm)).toHaveLength(text.startsWith('aio') ? 2 : 1);
        const off = answerText(yes.value, null);
        expect(off.ok && off.value).toBe(text);
    });
});
