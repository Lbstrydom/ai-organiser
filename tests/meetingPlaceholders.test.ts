import { describe, expect, it } from 'vitest';
import { forMeeting, isPlainNote, madeAt, meetingAt, startIn, timesIn, suggestPlaceholders, type PlaceholderFile, type RecordedMeeting } from '../src/services/meetingPipeline/join/placeholders';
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
        expect(madeAt('Files/Pasted image 20310508101106.png')).toBe(new Date(2031, 4, 8, 10, 11, 6).getTime());
        expect(madeAt('Pasted image 20311308101106.png')).toBeNull();
        expect(madeAt('budget 20310508101106.png')).toBeNull();
    });
    it.each(['Pasted image 20310508141106.png', 'Screenshot 2031-05-08 141106.png', 'Screenshot 2031-05-08 at 14.11.06.png', 'Screenshot 2031-05-08 at 2.11.06\u202fPM.png', 'Screenshot 2031-05-08 14.11.06 (2).png',
        'Screenshot_20310508_141106_Teams.jpg', 'Screenshot_20310508-141106.png', 'IMG_20310508_141106.jpg', '20310508_141106.jpg', `Sk/sketch-${new Date(2031, 4, 8, 14, 11, 6).getTime()}.png`])('knows when %s was made', (name) => {
        expect(madeAt(name)).toBe(new Date(2031, 4, 8, 14, 11, 6).getTime());
    });
    it('takes no other number for a time', () => {
        for (const n of ['20310508.png', 'sketch-12.png', 'Screenshot 1.png', '20310508_1411067.jpg', 'PXL_20310508_141106123.jpg']) expect(madeAt(n), n).toBeNull();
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

describe('calls that follow each other', () => {
    const calls = [meeting('ten', { lengthMs: 60 * 60_000 }), meeting('eleven', { start: at(8, 11), lengthMs: 60 * 60_000 })];
    const pasted = (h: number, m: number): string => `Pasted image 20310508${String(h).padStart(2, '0')}${String(m).padStart(2, '0')}00.png`;
    const page = (h: number, m: number): string => `sketch-${at(8, h, m)}.png`;
    const answer = (over: Partial<PlaceholderFile>, ms = calls): string => {
        const s = suggestPlaceholders([note(over)], ms, NOW)[0];
        return s ? `${s.meetingId}${s.sure ? ' sure' : ''}${s.twoCalls ? ' two' : ''}` : 'none';
    };
    it.each([
        ['begun two minutes before the first', { ctime: at(8, 9, 58), mtime: at(8, 10, 40) }, 'ten sure'],
        ['begun while the first still ran, for the second', { ctime: at(8, 10, 58), mtime: at(8, 11, 30) }, 'eleven sure'],
        ['begun and left just before the second', { ctime: at(8, 10, 58), mtime: at(8, 10, 58) }, 'eleven'],
        ['finished just after the first', { ctime: at(8, 10, 20), mtime: at(8, 11, 3) }, 'ten sure'],
        ['written on through both', { ctime: at(8, 10, 5), mtime: at(8, 11, 20) }, 'ten'],
        ['pictures of the first', { ctime: at(8, 10, 5), mtime: at(8, 10, 50), embeds: [pasted(10, 11), pasted(10, 40)] }, 'ten sure'],
        ['a picture at the very border', { ctime: at(8, 17), mtime: at(8, 17), embeds: [pasted(10, 58)] }, 'ten'],
        ['pictures of both', { ctime: at(8, 10, 5), mtime: at(8, 11, 50), embeds: [pasted(10, 11), pasted(10, 30), pasted(11, 30)] }, 'ten two'],
        ['one page, synced in the evening', { ctime: at(8, 17), mtime: at(8, 17), embeds: [page(11, 20)] }, 'eleven sure'],
        ['synced late, the time of the change kept', { ctime: at(8, 17), mtime: at(8, 11, 40) }, 'eleven'],
        ['synced late, no time kept', { ctime: at(8, 17), mtime: at(8, 17) }, 'none'],
        ['a picture of the first, worked on during the second', { ctime: at(8, 10, 5), mtime: at(8, 11, 50), embeds: [pasted(10, 11)] }, 'ten'],
    ])('%s', (_, over, expected) => { expect(answer(over)).toBe(expected); });
    it('one of unknown length ends where the next begins', () => {
        const open = calls.map((c) => ({ ...c, lengthMs: null }));
        expect(answer({ ctime: at(8, 11, 5), mtime: at(8, 11, 40) }, open)).toBe('eleven sure');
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

describe('a picture that was written on, and a note begun with one press', () => {
    const copy = (writtenAt: number): string => `Pasted image 20310508101106.png written-${writtenAt}.png`;
    it('has the time of the picture and of the writing', () => {
        expect(timesIn(copy(at(8, 17)))).toEqual([new Date(2031, 4, 8, 10, 11, 6).getTime(), at(8, 17)]);
        expect(timesIn(`photo.png written-${at(8, 17)}.png`)).toEqual([at(8, 17)]);
    });
    it('a slide of the call written on in the evening goes to the call', () => {
        expect(found(note({ embeds: [copy(at(8, 17))] }), [meeting('a')])).toBe('a:picture');
    });
    it('an older slide written on in the call goes to the call', () => {
        expect(found(note({ embeds: [copy(at(8, 14, 10))] }), [meeting('b', { start: at(8, 14) })])).toBe('b:picture');
    });
    it('goes by the time in its name when sync made the file later', () => {
        expect(found(note({ path: 'Inbox/Meeting 2031-05-08 10-02.md', basename: 'Meeting 2031-05-08 10-02', ctime: at(8, 17), mtime: at(8, 17), frontmatter: { 'aio-for-meeting': true } }), [meeting('a')])).toBe('a:created');
    });
    it('a file alone: the call it was made in, else the only one of that day whose time nobody knows', () => {
        const page = `sketch-${at(8, 10, 20)}.png`;
        expect(meetingAt(page, [meeting('a')], NOW)).toBe('a');
        expect(meetingAt(page, [meeting('a', { start: null, lengthMs: null })], NOW)).toBe('a');
        expect(meetingAt(page, [meeting('a', { start: null, lengthMs: null }), meeting('b', { start: null, lengthMs: null })], NOW)).toBeNull();
        expect(meetingAt('budget.png', [meeting('a')], NOW)).toBeNull();
    });
});
