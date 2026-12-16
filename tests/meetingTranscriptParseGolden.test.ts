/** What the parser gives an ordinary import, pinned to the output from before pasting and unmerged cues existed (`main` at a424de5f). */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { parseMeetingTranscript, type TranscriptFormat } from '../src/services/meetingPipeline/meetingTranscriptParse';

const cues = (lines: Array<[string, string]>): string => `WEBVTT\n\n${lines.map(([who, what], i) => `00:00:${String(i * 4).padStart(2, '0')}.000 --> 00:00:${String(i * 4 + 3).padStart(2, '0')}.000\n${who}${what}`).join('\n\n')}\n`;
const CASES: Record<string, [string, TranscriptFormat]> = {
    'teams vtt, merged turns': [cues([['<v Anna Berg>', 'One.</v>'], ['<v Anna Berg>', 'Two &amp; three.</v>'], ['<v Carl Ek>', 'Four ![x](y).</v>']]), 'vtt'],
    'zoom vtt': [cues([['Anna Berg: ', 'One.'], ['Anna Berg: ', 'Two.'], ['Carl Ek: ', 'Three.']]), 'vtt'],
    'vtt without names': [cues([['', 'One.'], ['', 'Two.']]), 'vtt'],
    'teams docx': ['Weekly\nDecember 10, 2026\n\nAnna Berg   0:03\nOne.\nTwo.\n\nCarl Ek\t1:02\nThree.\n', 'docx'],
    'meet': ['Kickoff - Transcript\n00:00:00\nAnna Berg: One.\nCarl Ek: Two.\n00:05:00\nAnna Berg: Three.\n', 'docx'],
    'name and time on lines of their own is refused': ['Berg, Anna\n0:03\nShall we start?\nEk, Carl\n0:09\nYes, let us begin now.\nBerg, Anna\n0:14\nFirst the budget.\n', 'text'],
    'notes are refused': ['Agenda\nFirst the budget, then the trip.\nThen lunch.\n', 'text'],
    'empty': ['  \n', 'text'],
    'a long turn is cut': [cues(Array.from({ length: 12 }, () => ['<v Anna Berg>', `${'word '.repeat(60).trim()}</v>`] as [string, string])), 'vtt'],
};
const FIXTURE = resolve(__dirname, 'fixtures/meetingTranscriptParse.golden.json');

it('reads every export exactly as before', () => {
    const got = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(CASES).map(([name, [text, format]]) => [name, parseMeetingTranscript(text, format)]))));
    expect(got).toEqual(JSON.parse(readFileSync(FIXTURE, 'utf8')));
});
