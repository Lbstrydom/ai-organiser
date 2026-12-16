/**
 * Invented meetings for the transcript comparison: made-up words in the proportions of real speech, heard by two "recognisers" that get
 * words wrong independently. Nothing in it comes from a real meeting. Same seed, same meeting.
 */
import type { TranscriptLine } from '../../src/services/meetingPipeline/transcriptFile';

export type Random = () => number;
export function random(seed: number): Random {
    let s = seed;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const VOCABULARY = 4000;
const cumulative: number[] = [];
{
    const weight = Array.from({ length: VOCABULARY }, (_, i) => 1 / (i + 2.7));
    const total = weight.reduce((a, b) => a + b);
    weight.reduce((a, b, i) => (cumulative[i] = a + b / total), 0);
}
const CONSONANTS = 'bdfgklmnprstvz';
const VOWELS = 'aeiou';
/** A word that can be said, without digits or capitals */
const spell = (n: number): string => { let out = ''; let k = n + 70; while (k > 0) { out += CONSONANTS[k % 14] + VOWELS[Math.floor(k / 14) % 5]; k = Math.floor(k / 70); } return out; };
const word = (rnd: Random): string => { const r = rnd(); let lo = 0; let hi = VOCABULARY - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (cumulative[m] < r) lo = m + 1; else hi = m; } return spell(lo); };

/** One word as it was said: when, by whom */
export interface Said { at: number; who: number; word: string }
const STOCK = (() => { const rnd = random(99); return Array.from({ length: 150 }, () => Array.from({ length: 4 + Math.floor(rnd() * 3) }, () => word(rnd))); })();

/** People talking in turns; now and then somebody uses one of the phrases every meeting has. */
export function call(rnd: Random, minutes: number, people: number, from = 0): Said[] {
    const out: Said[] = [];
    let at = from;
    let who = 0;
    while (at < from + minutes * 60) {
        const length = 3 + Math.floor(rnd() ** 2 * 80);
        const words: string[] = [];
        while (words.length < length) { if (rnd() < 0.04) words.push(...STOCK[Math.floor(rnd() * 150)]); else words.push(word(rnd)); }
        words.forEach((w, i) => out.push({ at: at + i * 0.4, who, word: w }));
        at += words.length * 0.4 + rnd() * 1.5;
        if (people > 1) who = (who + 1 + Math.floor(rnd() * (people - 1))) % people;
    }
    return out;
}

export interface Ears { wrong: number; name: (who: number) => string | null; shift?: number; from?: number; to?: number; turn?: number; stamp?: number }
/** What one recogniser writes down. `name` null: it does not hear that person. `stamp`: times only every so many seconds. */
export function hear(rnd: Random, said: readonly Said[], { wrong, name, shift = 0, from = 0, to = Infinity, turn = 30, stamp = 1 }: Ears): TranscriptLine[] {
    const lines: Array<{ at: number; speaker: string; words: string[] }> = [];
    let heard = -Infinity;
    for (const s of said) {
        const speaker = name(s.who);
        if (s.at < from || s.at > to || speaker === null) continue;
        const last = lines[lines.length - 1];
        const line = last && last.speaker === speaker && last.words.length < turn && s.at - heard < 3 ? last : { at: Math.max(0, Math.floor((s.at + shift) / stamp) * stamp), speaker, words: [] };
        if (line !== last) lines.push(line);
        heard = s.at;
        const r = rnd();
        // Seven of ten mistakes are another word, the rest a word that is not written down.
        if (r < wrong * 0.7) line.words.push(word(rnd)); else if (r >= wrong) line.words.push(s.word);
    }
    return lines.filter((l) => l.words.length > 0).map(({ at, speaker, words }) => ({ at, speaker, text: words.join(' ') }));
}

export const PEOPLE = ['Anna Berg', 'Carl Ek', 'Mia Lund', 'David Holm'];
export const ours = (who: number): string => `Speaker ${who + 1}`;
export const named = (who: number): string => PEOPLE[who] ?? `Person ${'ABCDEFGH'[who]}`;

/** Names and terms put into a call: how each is written rightly, and how our recogniser writes it (in turn, when there are several) */
export interface Term { right: string; wrong: string[]; times: number }
const mark = (i: number): string => `qq${'abcdefgh'[i]}qq`;
/** The call with each term said a number of times, spread over it. */
export function withTerms(said: readonly Said[], terms: readonly Term[]): Said[] {
    const out = said.map((s) => ({ ...s }));
    const total = terms.reduce((n, x) => n + x.times, 0);
    let k = 0;
    for (let round = 0; k < total; round++) terms.forEach((x, i) => { if (round < x.times) { out[Math.floor(((k + 0.5) / total) * out.length)].word = mark(i); k++; } });
    return out;
}
/** Each term as one side writes it down. */
export function spelled(lines: readonly TranscriptLine[], terms: readonly Term[], side: 'right' | 'wrong'): TranscriptLine[] {
    const count = terms.map(() => 0);
    return lines.map((l) => ({ ...l, text: l.text.replace(/qq([a-h])qq/g, (_all, c: string) => { const i = 'abcdefgh'.indexOf(c); const x = terms[i]; return side === 'right' ? x.right : x.wrong[count[i]++ % x.wrong.length]; }) }));
}
