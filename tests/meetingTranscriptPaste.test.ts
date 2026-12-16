import { describe, expect, it } from 'vitest';
import { err } from '../src/core/result';
import { joinSplitHeaders, parseMeetingTranscript } from '../src/services/meetingPipeline/meetingTranscriptParse';

const PASTE = { merge: false, split: true } as const;
const read = (text: string): unknown => { const r = parseMeetingTranscript(text, 'text', PASTE); return r.ok ? r.value.lines : r.error; };
const turn = (who: string, time: string, words: string): string => `${who}\n${time}\n${words}\n`;

describe('a transcript copied from the Teams page', () => {
    const lines = [{ at: 3, speaker: 'Berg, Anna', text: 'Shall we start?' }, { at: 9, speaker: 'Ek, Carl', text: 'Yes, let us begin now.' }, { at: 4538, speaker: 'Berg, Anna', text: 'That was all.' }];
    it('is read when the name, the time and the words have lines of their own', () => {
        expect(read([turn('Berg, Anna', '0:03', 'Shall we start?'), turn('Ek, Carl', '0:09', 'Yes, let us\nbegin now.'), turn('Berg, Anna', '1:15:38', 'That was all.')].join('\n'))).toEqual(lines);
    });
    it('is read with the initials and the time in words that a screen reader gets', () => {
        expect(read('BA\nBerg, Anna\n0 minutes 3 seconds\n0:03\nShall we start?\nEC\nEk, Carl\n0 minutes 9 seconds\n0:09\nYes, let us begin now.\nBA\nBerg, Anna\n1 hour 15 minutes 38 seconds\n1:15:38\nThat was all.')).toEqual(lines);
        expect(read('Berg, Anna\n3 seconds\nShall we start?\nEk, Carl\n9 seconds\nYes, let us begin now.\nBerg, Anna\n1 hour 15 minutes 38 seconds\nThat was all.')).toEqual(lines);
    });
    it('keeps a short line that is no initials', () => {
        expect(read('Berg, Anna\n0:03\nShall we start?\nOK\nEk, Carl\n0:09\nYes.')).toEqual([{ at: 3, speaker: 'Berg, Anna', text: 'Shall we start? OK' }, { at: 9, speaker: 'Ek, Carl', text: 'Yes.' }]);
    });
    it('is no other text: a Meet text, a list of times, one name only', () => {
        for (const text of ['Kickoff - Transcript\n00:00:00\nAnna Berg: One.\nCarl Ek: Two.\n00:05:00\nAnna Berg: Three.\n', '10:00\nCoffee\n11:00\nLunch\n12:00\nTalk\n', 'Berg, Anna\n0:03\nHello.\n', 'Just words.\nAnd more.', '']) expect(joinSplitHeaders(text)).toBeNull();
    });
    it('is read when one space stands between the name and the time, under a heading of its own', () => {
        const saved = 'Weekly meeting - transcript\nDate: Wednesday, 9:00 AM - 10:00 AM (ran to 1:15:40)\n\nEk, Carl started transcription\n\nBerg, Anna 0:03\nShall we start?\n\nEk, Carl 0:09\nYes, let us\nbegin now.\n\nBerg, Anna 1:15:38\nThat was all.\n\nEk, Carl stopped transcription\n';
        expect(read(saved)).toEqual(lines);
        expect(parseMeetingTranscript(saved, 'text')).toEqual(err('meeting-transcript-unreadable'));
        // Speech that ends in a time stays speech.
        expect(read('Berg, Anna 0:03\nThe train leaves\nStockholm 10:30\nand then we eat.\n\nEk, Carl 0:09\nFine.')).toEqual([{ at: 3, speaker: 'Berg, Anna', text: 'The train leaves Stockholm 10:30 and then we eat.' }, { at: 9, speaker: 'Ek, Carl', text: 'Fine.' }]);
    });
    it('keeps speech that ends in a time and stands alone as speech, when the time does not fit between the turns around it', () => {
        const line = (who: string, at: string, says: string): string => `${who} ${at}\n${says}\n\n`;
        const around = (middle: string): string => line('Berg, Anna', '0:03', 'We leave from') + middle + line('Ek, Carl', '0:09', 'Fine.') + line('Berg, Anna', '0:12', 'Good.') + line('Ek, Carl', '0:15', 'Yes.');
        const speakers = (text: string): unknown => { const r = parseMeetingTranscript(text, 'text', PASTE); return r.ok ? r.value.lines.map((l) => l.speaker) : r.error; };
        expect(speakers(around(line('Stockholm', '10:30', 'and then we eat.')))).toEqual(['Berg, Anna', 'Ek, Carl', 'Berg, Anna', 'Ek, Carl']);
        // Someone who speaks once is still a speaker.
        expect(speakers(around(line('Lind, Eva', '0:06', 'Me too.')))).toEqual(['Berg, Anna', 'Lind, Eva', 'Ek, Carl', 'Berg, Anna', 'Ek, Carl']);
        // Both times fit, and they are out of order: not guessed, so a real speaker is never lost to a place.
        expect(speakers(line('Berg, Anna', '0:03', 'We leave from') + line('Stockholm', '0:10', 'and then we eat.') + line('Ek, Carl', '0:09', 'Fine.') + line('Berg, Anna', '0:12', 'Good.'))).toBe('meeting-transcript-unreadable');
        // A time that cannot fit does not take the place of someone who speaks once.
        expect(speakers(line('Berg, Anna', '0:03', 'We leave from') + line('Stockholm', '10:30', 'and then we eat.') + line('Ek, Carl', '0:09', 'Fine.') + line('Berg, Anna', '0:12', 'Good.'))).toEqual(['Berg, Anna', 'Ek, Carl', 'Berg, Anna']);
        // Nobody twice: in order it is read, out of order it is not guessed.
        expect(speakers(line('Berg, Anna', '0:03', 'One.') + line('Ek, Carl', '0:09', 'Two.'))).toEqual(['Berg, Anna', 'Ek, Carl']);
        expect(parseMeetingTranscript(line('Berg, Anna', '0:03', 'We leave from') + line('Stockholm', '10:30', 'then we eat.') + line('Ek, Carl', '0:09', 'Fine.'), 'text', PASTE).ok).toBe(false);
    });
    it('keeps every cue of a file apart when asked to', () => {
        const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Anna Berg>One.</v>\n\n00:00:03.000 --> 00:00:04.000\n<v Anna Berg>Two.</v>\n';
        const r = parseMeetingTranscript(vtt, 'vtt', PASTE);
        expect(r.ok && r.value.lines).toEqual([{ at: 1, speaker: 'Anna Berg', text: 'One.' }, { at: 3, speaker: 'Anna Berg', text: 'Two.' }]);
        const pasted = parseMeetingTranscript(vtt, 'text', PASTE);
        expect(pasted.ok && pasted.value.lines).toHaveLength(2);
    });
});
