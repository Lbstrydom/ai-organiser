import { describe, it, expect } from 'vitest';
import {
    renderStitchCounts, renderStitchSummary, stitchParts, STITCH_MAX_WINDOW_SEGMENTS, STITCH_MAX_WINDOW_WORDS,
    type StitchPart, type StitchProbe, type StitchSegment,
} from '../src/services/meetingPipeline/speakerStitch';

interface TWord { w: string; t: number; spk: string }
const WORD_MS = 400;
const UTTER_WORDS = 8;
const PERIOD_MS = 4000;

/** A conversation where each speaker utters 8 unique words per turn, back to back, in the given order. */
function truth(totalSec: number, order: (turn: number, tMs: number) => string): TWord[] {
    const out: TWord[] = [];
    let n = 0;
    for (let turn = 0; turn * PERIOD_MS < totalSec * 1000; turn++) {
        const spk = order(turn, turn * PERIOD_MS);
        for (let i = 0; i < UTTER_WORDS; i++) out.push({ w: `w${n++}`, t: turn * PERIOD_MS + i * WORD_MS, spk });
    }
    return out;
}

/** What one diarizing call over [startSec, endSec) would return: words clipped to the part, grouped by speaker and by `maxWords`. */
function makePart(all: TWord[], index: number, startSec: number, endSec: number, labels: Record<string, string>, maxWords: number, withWords = true): StitchPart {
    const inPart = all.filter((x) => x.t >= startSec * 1000 && x.t + WORD_MS <= endSec * 1000);
    const segments: StitchSegment[] = [];
    let cur: TWord[] = [];
    const flush = (): void => {
        if (cur.length === 0) return;
        const words = cur.map((x) => ({ text: `${x.w}.`, startMs: x.t - startSec * 1000, endMs: x.t - startSec * 1000 + WORD_MS }));
        segments.push({ startMs: words[0].startMs, endMs: words[words.length - 1].endMs, speaker: labels[cur[0].spk], text: cur.map((x) => `${x.w}.`).join(' '), ...(withWords ? { words } : {}) });
        cur = [];
    };
    for (const x of inPart) {
        if (cur.length > 0 && (cur[0].spk !== x.spk || cur.length >= maxWords)) flush();
        cur.push(x);
    }
    flush();
    return { index, startSec, segments };
}

const textOf = (lines: { text: string }[]): string[] => lines.flatMap((l) => l.text.split(' ').map((w) => w.replace('.', '')));

describe('speakerStitch', () => {
    const OVERLAP = 60;

    it('maps relabelled speakers back, removes the overlap duplicates, and keeps every word once', () => {
        const all = truth(540, (turn, t) => (t >= 350_000 && t < 400_000 ? 'C' : turn % 2 === 0 ? 'A' : 'B'));
        const p1 = makePart(all, 0, 0, 300, { A: 'Speaker 1', B: 'Speaker 2' }, 8);
        // part 2 numbers its speakers differently, and C is heard only here, outside the overlap
        const p2 = makePart(all, 1, 240, 540, { A: 'Speaker 2', B: 'Speaker 1', C: 'Speaker 3' }, 8);
        const r = stitchParts([p1, p2], OVERLAP);
        const expected = all.filter((x) => x.t + WORD_MS <= 300_000 || x.t >= 240_000).map((x) => x.w);
        expect(textOf(r.lines)).toEqual([...new Set(expected)].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))));
        // A and B keep one label each across the join; C is new
        const spkOf = (word: string): string | undefined => r.lines.find((l) => l.text.split(' ').some((w) => w.replace('.', '') === word))?.speaker;
        const aWord = all.find((x) => x.spk === 'A' && x.t > 20_000 && x.t < 30_000)!.w;
        const aLate = all.find((x) => x.spk === 'A' && x.t > 450_000)!.w;
        expect(spkOf(aWord)).toBe(spkOf(aLate));
        expect(r.report).toMatchObject({ parts: 2, matched: 2, uncertain: 0, absentFromOverlap: 1, unresolvedBoundaries: 0, speakers: 3 });
    });

    it('emits every word exactly once when the two parts segment the same speech differently', () => {
        const all = truth(540, (turn) => (turn % 2 === 0 ? 'A' : 'B'));
        const p1 = makePart(all, 0, 0, 300, { A: 'Speaker 1', B: 'Speaker 2' }, 5);
        const p2 = makePart(all, 1, 240, 540, { A: 'Speaker 1', B: 'Speaker 2' }, 3);
        const r = stitchParts([p1, p2], OVERLAP);
        const words = textOf(r.lines);
        expect(new Set(words).size).toBe(words.length); // no duplicate
        const lost = all.filter((x) => (x.t + WORD_MS <= 300_000 || x.t >= 240_000) && !words.includes(x.w));
        expect(lost).toEqual([]);
    });

    it('timestamps are monotonic with no gap larger than the source gap', () => {
        const all = truth(540, (turn) => (turn % 2 === 0 ? 'A' : 'B'));
        const r = stitchParts([makePart(all, 0, 0, 300, { A: 'Speaker 1', B: 'Speaker 2' }, 6), makePart(all, 1, 240, 540, { A: 'Speaker 2', B: 'Speaker 1' }, 4)], OVERLAP);
        for (let i = 1; i < r.lines.length; i++) {
            expect(r.lines[i].at).toBeGreaterThanOrEqual(r.lines[i - 1].at);
            expect(r.lines[i].at - r.lines[i - 1].at).toBeLessThan(10);
        }
    });

    it('a speaker with too little speech in the overlap stays distinct and is counted uncertain', () => {
        // inside 240..300 only A speaks at length; B has a single turn of three words (1.2 s)
        const all = truth(540, (turn, t) => (t >= 240_000 && t < 300_000 ? (t === 240_000 ? 'B' : 'A') : turn % 2 === 0 ? 'A' : 'B'))
            .filter((x) => !(x.spk === 'B' && x.t >= 241_200 && x.t < 243_200));
        const p1 = makePart(all, 0, 0, 300, { A: 'Speaker 1', B: 'Speaker 2' }, 8);
        const p2 = makePart(all, 1, 240, 540, { A: 'Speaker 1', B: 'Speaker 2' }, 8);
        const r = stitchParts([p1, p2], OVERLAP);
        expect(r.report.uncertain).toBe(1);
        expect(r.report.matched).toBe(1);
        expect(r.report.speakers).toBe(3); // B is not merged with B of part 1
    });

    it('without word timing the join loses nothing and repeats at most one segment, and says so', () => {
        const all = truth(540, (turn) => (turn % 2 === 0 ? 'A' : 'B'));
        const p1 = makePart(all, 0, 0, 300, { A: 'Speaker 1', B: 'Speaker 2' }, 8, false);
        const p2 = makePart(all, 1, 240, 540, { A: 'Speaker 1', B: 'Speaker 2' }, 8, false);
        const r = stitchParts([p1, p2], OVERLAP);
        expect(r.report.unresolvedBoundaries).toBe(1);
        const words = textOf(r.lines);
        const lost = all.filter((x) => (x.t + WORD_MS <= 300_000 || x.t >= 240_000) && !words.includes(x.w));
        expect(lost).toEqual([]);
        const dups = words.length - new Set(words).size;
        expect(dups).toBeLessThanOrEqual(UTTER_WORDS);
        expect(renderStitchSummary(r.report)).toContain('aligned by time only');
    });

    it('chains three parts into one label set', () => {
        const all = truth(780, (turn) => (turn % 2 === 0 ? 'A' : 'B'));
        const labels = [{ A: 'Speaker 1', B: 'Speaker 2' }, { A: 'Speaker 2', B: 'Speaker 1' }, { A: 'Speaker 1', B: 'Speaker 2' }];
        const r = stitchParts([
            makePart(all, 0, 0, 300, labels[0], 8), makePart(all, 1, 240, 540, labels[1], 8), makePart(all, 2, 480, 780, labels[2], 8),
        ], OVERLAP);
        expect(r.report).toMatchObject({ speakers: 2, uncertain: 0, absentFromOverlap: 0, unresolvedBoundaries: 0, matched: 4 });
        const words = textOf(r.lines);
        expect(new Set(words).size).toBe(words.length);
        const a1 = r.lines.find((l) => l.text.startsWith('w0.'))!.speaker;
        const lastA = [...all].reverse().find((x) => x.spk === 'A')!.w;
        expect(r.lines.find((l) => l.text.includes(`${lastA}.`))!.speaker).toBe(a1);
    });

    it('does not let two speakers of one part claim the same earlier speaker', () => {
        // part 2 splits one person (A) into two labels: only the stronger one may be linked
        const all = truth(540, (turn) => (turn % 2 === 0 ? 'A' : 'B'));
        const p1 = makePart(all, 0, 0, 300, { A: 'Speaker 1', B: 'Speaker 2' }, 8);
        const p2 = makePart(all, 1, 240, 540, { A: 'Speaker 1', B: 'Speaker 2' }, 8);
        // relabel half of A's segments in the window as a third speaker
        let n = 0;
        for (const s of p2.segments) if (s.speaker === 'Speaker 1' && s.startMs < 60_000 && n++ % 2 === 0) s.speaker = 'Speaker 3';
        const r = stitchParts([p1, p2], OVERLAP);
        expect(r.report.speakers).toBe(3);
    });

    it('a window with too many segments degrades to the time rule and is counted', () => {
        const dense: StitchSegment[] = Array.from({ length: STITCH_MAX_WINDOW_SEGMENTS + 5 }, (_, i) => ({ startMs: 300_000 + i * 100, endMs: 300_000 + i * 100 + 90, speaker: 'Speaker 1', text: `x${i}` }));
        const p1: StitchPart = { index: 0, startSec: 0, segments: dense };
        const p2: StitchPart = { index: 1, startSec: 300 - OVERLAP, segments: [] };
        const r = stitchParts([p1, p2], OVERLAP);
        expect(r.report.unresolvedBoundaries).toBe(1);
    });

    it('a 6 hour recording stays within the operation bound', () => {
        const probe: StitchProbe = { comparisons: 0 };
        const parts: StitchPart[] = [];
        const all = truth(6 * 3600, (turn) => (turn % 2 === 0 ? 'A' : 'B'));
        const step = 3000 - OVERLAP;
        for (let i = 0; i * step < 6 * 3600; i++) {
            const start = i * step;
            parts.push(makePart(all.filter((x) => x.t >= start * 1000 - 1000 && x.t < (start + 3000) * 1000), i, start, start + 3000, { A: 'Speaker 1', B: 'Speaker 2' }, 8));
        }
        const r = stitchParts(parts, OVERLAP, probe);
        const boundaries = parts.length - 1;
        // per join: the anchor DP over at most (words per window)^2 cells, plus indexed pairing at most 16 comparisons per segment
        const perJoin = STITCH_MAX_WINDOW_WORDS * STITCH_MAX_WINDOW_WORDS + STITCH_MAX_WINDOW_SEGMENTS * 16;
        expect(probe.comparisons).toBeLessThanOrEqual(boundaries * perJoin);
        expect(r.report.speakers).toBe(2);
    });

    it('the summary never says all confirmed when something is unconfirmed', () => {
        const base = { parts: 3, speakers: 4, matched: 4, uncertain: 0, absentFromOverlap: 1, unresolvedBoundaries: 0, modelFallbackParts: 0 };
        expect(renderStitchSummary(base)).not.toContain('all confirmed');
        expect(renderStitchSummary(base)).toContain('1 not heard in an overlap');
        expect(renderStitchSummary({ ...base, absentFromOverlap: 0 })).toContain('all confirmed');
        expect(renderStitchSummary({ ...base, absentFromOverlap: 0, unresolvedBoundaries: 1 })).not.toContain('all confirmed');
        expect(renderStitchCounts(base)).toBe('matched=4 uncertain=0 absent=1 unresolved=0 fallback=0');
    });
});

describe('speakerStitch audit round 2', () => {
    it('without an anchor, speech only the later part heard is kept', () => {
        const p1: StitchPart = { index: 0, startSec: 0, segments: [{ startMs: 0, endMs: 5000, speaker: 'Speaker 1', text: 'early talk only here' }] };
        // the later part starts at 60 s and heard something in the overlap that the earlier part missed
        const p2: StitchPart = { index: 1, startSec: 60, segments: [{ startMs: 1000, endMs: 4000, speaker: 'Speaker 1', text: 'only the second part caught this' }] };
        const r = stitchParts([p1, p2], 60);
        expect(r.lines.map((l) => l.text).join(' ')).toContain('only the second part caught this');
    });
    it('the anchor uses both sides of the same run, even with repeated words', () => {
        const w = (t: string, ms: number) => ({ text: t, startMs: ms, endMs: ms + 300 });
        const run = (base: number, extra: number) => [w('x', base), ...['yes', 'yes', 'yes', 'yes', 'a'].map((t, i) => w(t, base + extra + 400 * (i + 1)))];
        const p1: StitchPart = { index: 0, startSec: 0, segments: [{ startMs: 60_000, endMs: 63_000, speaker: 'Speaker 1', text: 'x yes yes yes yes a', words: run(60_000, 0) }] };
        const p2: StitchPart = { index: 1, startSec: 60, segments: [{ startMs: 0, endMs: 3000, speaker: 'Speaker 1', text: 'x yes yes yes yes a', words: run(0, 0) }] };
        const r = stitchParts([p1, p2], 60);
        expect(r.report.unresolvedBoundaries).toBe(0);
        expect(r.lines.map((l) => l.text).join(' ').split('yes').length - 1).toBeLessThanOrEqual(4);
    });
});

describe('speakerStitch audit round 3', () => {
    it('without an anchor, a later segment that says more than its earlier match is kept', () => {
        const p1: StitchPart = { index: 0, startSec: 0, segments: [{ startMs: 60_000, endMs: 64_000, speaker: 'Speaker 1', text: 'we approved the budget' }] };
        const p2: StitchPart = { index: 1, startSec: 60, segments: [{ startMs: 0, endMs: 6000, speaker: 'Speaker 1', text: 'we approved the budget yesterday afternoon' }] };
        const r = stitchParts([p1, p2], 60);
        expect(r.lines.map((l) => l.text).join(' ')).toContain('yesterday afternoon');
    });
});
