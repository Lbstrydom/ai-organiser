/**
 * Two transcripts of one call, compared by their words: the recording's own, whose speakers are `Speaker 1`, `Speaker 2`, and one that
 * Teams, Zoom or Meet made, whose speakers have names. Pure and local: no model is asked and nothing is sent.
 *
 * Three words in a row that occur once on each side are a pair. A pair counts when its neighbours agree on the time difference, so the two
 * clocks may differ, jump or drift. Separate minutes with such pairs, not their number, say that it is the same call: two meetings that
 * open with the same words share many pairs, but only in a minute or two.
 */
import type { TranscriptLine } from './transcriptFile';

/** The limits of the comparison, with the reason for each. Tried on invented meetings with 10 to 40% wrong words, and on one real call. */
export const MATCH = {
    /** Nobody speaks slower for long: a pause after a line does not stretch its words */
    maxSecondsPerWord: 0.6,
    /** When the transcript itself does not say how fast people talk: too few lines follow each other closely */
    secondsPerWord: 0.4,
    /** More than this beyond the usual pace: the line ends in a pause */
    pause: 1.25,
    cellSeconds: 60,
    /** How far two recognisers' clocks differ within one line */
    shiftSeconds: 20,
    /** Meet stamps only every few minutes */
    shiftSecondsCoarse: 60,
    /** Pairs in a pair's cell and the eight around it, itself included */
    support: 5,
    minMinutes: 5,
    shortMinutes: 10,
    minMinutesShort: 3,
    /** A minute both sides talk in */
    sharedWords: 30,
    /** Equal words taken along on each side of a pair */
    reach: 10,
    /** Below this, what a speaker shares with a name proves nothing… */
    littleWords: 40,
    littleLines: 3,
    /** …unless it is one long turn */
    plentyWords: 80,
    clearShare: 0.8,
    /** A second speaker with the same name: a room, or one person split in two */
    sharedLabelWords: 10,
    maxWords: 100_000,
} as const;

export interface Word {
    /** In lower case: what is compared */
    w: string;
    raw: string;
    /** Index of its line */
    line: number;
    /** Where it stands in the line's text */
    pos: number;
    /** Estimated, in seconds */
    at: number;
    /** First of a sentence, where a capital says nothing */
    opens: boolean;
}
export interface Spoken { lines: readonly TranscriptLine[]; words: readonly Word[] }

/** Gives the window its turn back now and then; throws {@link Stopped} when the work was cancelled. */
export type Pace = () => Promise<void> | void;
export class Stopped extends Error { constructor() { super('stopped'); } }

/** At most `sliceMs` of work at a time. */
export function pacer(signal: AbortSignal, sliceMs = 20, now: () => number = () => performance.now(), rest: () => Promise<void> = () => new Promise((r) => { window.setTimeout(r, 0); })): Pace {
    let since = now();
    return () => {
        if (signal.aborted) throw new Stopped();
        if (now() - since < sliceMs) return;
        return rest().then(() => { since = now(); if (signal.aborted) throw new Stopped(); });
    };
}
/** Asked once in so many steps: looking at the clock has a price too. */
const EVERY = 512;

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
/** Scripts written without spaces: each character is a word. */
const CHARS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]\p{M}*|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]+/gu;
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const SENTENCE_END = /(?:^|[.!?…:])["'”’)\]]*\s*$/;

/** Seconds a word takes in this transcript: the middle one of the lines that the next line follows without a pause. */
function paceOf(groups: ReadonlyArray<{ count: number; gap: number }>): number {
    const each = groups.filter((g) => g.count >= 8 && g.gap >= g.count * 0.2 && g.gap <= g.count * MATCH.maxSecondsPerWord).map((g) => g.gap / g.count).sort((a, b) => a - b);
    return each.length >= 5 ? each[each.length >> 1] : MATCH.secondsPerWord;
}

/** The words of the lines with a time for each. Lines that share one time share the span to the next later one. */
export async function spoken(source: readonly TranscriptLine[], pace: Pace = () => undefined): Promise<Spoken> {
    const lines = source.map((l) => ({ ...l, text: l.text.normalize('NFC') }));
    const words: Word[] = [];
    const groups: Array<{ first: number; count: number; gap: number; at: number }> = [];
    for (let from = 0; from < lines.length;) {
        let to = from + 1;
        while (to < lines.length && lines[to].at === lines[from].at) to++;
        const first = words.length;
        for (let line = from; line < to; line++) {
            const { text } = lines[line];
            let n = 0;
            for (const m of text.matchAll(WORD)) {
                if (++n % EVERY === 0) await pace();
                const opens = SENTENCE_END.test(text.slice(Math.max(0, m.index - 8), m.index));
                if (!NO_SPACES.test(m[0])) { words.push({ w: m[0].toLowerCase(), raw: m[0], line, pos: m.index, at: 0, opens }); continue; }
                for (const c of m[0].matchAll(CHARS)) words.push({ w: c[0].toLowerCase(), raw: c[0], line, pos: m.index + c.index, at: 0, opens });
            }
            if (line % 16 === 0) await pace();
        }
        const at = lines[from].at;
        const next = lines[to]?.at ?? 0;
        groups.push({ first, count: words.length - first, gap: next > at ? next - at : Infinity, at });
        from = to;
    }
    const each = paceOf(groups);
    for (const { first, count, gap, at } of groups) {
        const span = gap <= count * Math.min(each * MATCH.pause, MATCH.maxSecondsPerWord) ? gap : count * each;
        for (let i = 0; i < count; i++) words[first + i].at = at + (span * i) / count;
    }
    return { lines, words };
}

/** `at`: in our time; `shift`: our time minus theirs */
export interface Pair { ours: number; theirs: number; at: number; shift: number }
export interface Match {
    /** The pairs that count, by our time */
    pairs: Pair[];
    /** For each of our words the same word of theirs, or -1. In order on both sides */
    links: Int32Array;
    /** The part of our recording it covers, in seconds */
    stretch: { from: number; to: number };
}

async function onlyOnce(words: readonly Word[], pace: Pace): Promise<Map<string, number>> {
    const seen = new Map<string, number>();
    for (let i = 0; i + 2 < words.length; i++) {
        const key = `${words[i].w} ${words[i + 1].w} ${words[i + 2].w}`;
        seen.set(key, seen.has(key) ? -1 : i);
        if (i % EVERY === 0) await pace();
    }
    return seen;
}

/** Index of the first entry at or after `at`. */
export function firstFrom(sorted: ArrayLike<number>, at: number): number {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < at) lo = mid + 1; else hi = mid; }
    return lo;
}
export const countBetween = (sorted: ArrayLike<number>, from: number, to: number): number => firstFrom(sorted, to) - firstFrom(sorted, from);
export const timesOf = (s: Spoken): Float64Array => Float64Array.from(s.words, (w) => w.at).sort();

/** Our time minus theirs around a moment of ours: the middle one of the five nearest pairs. */
export function shiftNear(pairs: readonly Pair[], at: number, key: (p: Pair) => number = (p) => p.at): number {
    let lo = 0;
    let hi = pairs.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (key(pairs[mid]) < at) lo = mid + 1; else hi = mid; }
    let from = lo;
    let to = lo;
    while (to - from < 5 && (from > 0 || to < pairs.length)) {
        if (to >= pairs.length || (from > 0 && at - key(pairs[from - 1]) <= key(pairs[to]) - at)) from--; else to++;
    }
    const near = pairs.slice(from, to).map((p) => p.shift).sort((a, b) => a - b);
    return near[(near.length - 1) >> 1] ?? 0;
}

/** Pairs in the same order on both sides: the longest such run. People talking at once are written down in another order by each side. */
function inOrder(pairs: readonly Pair[]): Pair[] {
    const sorted = [...pairs].sort((a, b) => a.ours - b.ours);
    const tails: number[] = [];
    const before = new Int32Array(sorted.length).fill(-1);
    sorted.forEach((p, i) => {
        let lo = 0;
        let hi = tails.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[tails[mid]].theirs < p.theirs) lo = mid + 1; else hi = mid; }
        before[i] = lo > 0 ? tails[lo - 1] : -1;
        tails[lo] = i;
    });
    const out: Pair[] = [];
    for (let i = tails[tails.length - 1] ?? -1; i >= 0; i = before[i]) out.push(sorted[i]);
    return out.reverse();
}

function link(ours: Spoken, theirs: Spoken, pairs: readonly Pair[]): Int32Array {
    const links = new Int32Array(ours.words.length).fill(-1);
    const chain = inOrder(pairs);
    const speakerA = (i: number): string | undefined => ours.lines[ours.words[i].line].speaker;
    const speakerB = (j: number): string | undefined => theirs.lines[theirs.words[j].line].speaker;
    // The last words linked so far: nothing may cross them.
    let a = -1;
    let b = -1;
    chain.forEach((p, n) => {
        const next = chain[n + 1];
        const fits = (i: number, j: number): boolean => i > a && j > b && i < ours.words.length && j < theirs.words.length && ours.words[i].w === theirs.words[j].w;
        if (p.ours > a && p.theirs > b) {
            let back = 0;
            while (back < MATCH.reach && fits(p.ours - back - 1, p.theirs - back - 1) && speakerA(p.ours - back - 1) === speakerA(p.ours) && speakerB(p.theirs - back - 1) === speakerB(p.theirs)) back++;
            for (let k = back; k > 0; k--) links[p.ours - k] = p.theirs - k;
        }
        const end = { ours: p.ours + 2, theirs: p.theirs + 2 };
        for (let k = 0; k < 3 + MATCH.reach; k++) {
            const i = p.ours + k;
            const j = p.theirs + k;
            if (i <= a && j <= b) continue;
            if (!fits(i, j)) break;
            if (k > 2 && (speakerA(i) !== speakerA(end.ours) || speakerB(j) !== speakerB(end.theirs))) break;
            if (next && k > 2 && (i >= next.ours || j >= next.theirs)) break;
            links[i] = j;
            a = i;
            b = j;
        }
    });
    return links;
}

const minutesWithWords = (s: Spoken): number => new Set(s.words.map((w) => Math.floor(w.at / 60))).size;

/** Null: not the same call. `coarse`: their times are minutes apart (Meet). */
export async function matchCall(ours: Spoken, theirs: Spoken, coarse = false, pace: Pace = () => undefined): Promise<Match | null> {
    const a = await onlyOnce(ours.words, pace);
    const b = await onlyOnce(theirs.words, pace);
    const shiftCell = coarse ? MATCH.shiftSecondsCoarse : MATCH.shiftSeconds;
    const all: Array<Pair & { cell: [number, number] }> = [];
    const cells = new Map<string, number>();
    let looked = 0;
    for (const [key, i] of a) {
        if (++looked % EVERY === 0) await pace();
        const j = b.get(key);
        if (i < 0 || j === undefined || j < 0) continue;
        const at = ours.words[i].at;
        const shift = at - theirs.words[j].at;
        const cell: [number, number] = [Math.floor(at / MATCH.cellSeconds), Math.floor(shift / shiftCell)];
        cells.set(cell.join(), (cells.get(cell.join()) ?? 0) + 1);
        all.push({ ours: i, theirs: j, at, shift, cell });
    }
    const supported = ([m, s]: [number, number]): boolean => {
        let n = 0;
        for (let x = m - 1; x <= m + 1; x++) for (let y = s - 1; y <= s + 1; y++) n += cells.get(`${x},${y}`) ?? 0;
        return n >= MATCH.support;
    };
    const kept = new Map<string, boolean>();
    const pairs: Pair[] = [];
    for (const { cell, ...p } of all) {
        const key = cell.join();
        if (!kept.has(key)) kept.set(key, supported(cell));
        if (kept.get(key)) pairs.push(p);
    }
    pairs.sort((x, y) => x.at - y.at || x.ours - y.ours);
    await pace();

    const matched = new Set(pairs.map((p) => Math.floor(p.at / 60)));
    const least = Math.min(minutesWithWords(ours), minutesWithWords(theirs));
    const short = least < MATCH.shortMinutes;
    if (matched.size < (short ? MATCH.minMinutesShort : MATCH.minMinutes)) return null;
    if (short) { if (matched.size * 2 < least) return null; } else {
        const mine = timesOf(ours);
        const other = timesOf(theirs);
        const last = Math.max(...matched);
        let shared = 0;
        let agreed = 0;
        for (let m = Math.min(...matched); m <= last; m++) {
            const shift = shiftNear(pairs, m * 60 + 30);
            if (countBetween(mine, m * 60, m * 60 + 60) < MATCH.sharedWords || countBetween(other, m * 60 - shift, m * 60 + 60 - shift) < MATCH.sharedWords) continue;
            shared++;
            if (matched.has(m)) agreed++;
            if (m % 32 === 0) await pace();
        }
        if (agreed * 2 < shared) return null;
    }
    const links = link(ours, theirs, pairs);
    await pace();
    return { pairs, links, stretch: { from: pairs[0].at, to: pairs[pairs.length - 1].at } };
}

// ---- who is who -------------------------------------------------------------------------------------------------------------------

export type Verdict = 'clear' | 'shared' | 'mixed' | 'unnamed' | 'little';
export interface SpeakerMatch {
    /** Our `Speaker N` */
    label: string;
    verdict: Verdict;
    /** Their labels as written, most words first; for *little* none */
    theirs: string[];
    /** Our lines that agree with the first */
    places: number;
    /** They speak only where the added transcripts say nothing */
    outside: boolean;
    /** Our other speakers with the same name */
    with: string[];
}
export interface Compared { theirs: Spoken; match: Match }

/** The label the added transcripts give a word of ours; none when they do not agree. */
export function labelOf(files: readonly Compared[], word: number): string | undefined {
    let label: string | undefined;
    for (const f of files) {
        const j = f.match.links[word];
        if (j < 0) continue;
        const says = f.theirs.lines[f.theirs.words[j].line].speaker;
        // A line without a name neither votes nor stands in the way.
        if (says === undefined) continue;
        if (label !== undefined && says !== label) return undefined;
        label = says;
    }
    return label;
}

/**
 * Who each speaker of ours is, over all added transcripts together. `nameOf` gives the display name of a label, or null when it is no
 * name (`Speaker 2`, an address, a phone number). The first rule that fits decides.
 */
export function judgeSpeakers(ours: Spoken, files: readonly Compared[], nameOf: (label: string) => string | null): SpeakerMatch[] {
    const votes = new Map<string, Map<string, { words: number; lines: Set<number> }>>();
    const within = new Map<string, boolean>();
    /** Where the two agree; an added transcript with a hole covers nothing inside it */
    const times = files.map((f) => f.match.pairs.map((p) => p.at));
    const labels = new Set<string>();
    for (const f of files) for (const l of f.theirs.lines) if (l.speaker) labels.add(l.speaker);
    ours.words.forEach((w, i) => {
        const speaker = ours.lines[w.line].speaker;
        if (!speaker) return;
        if (!votes.has(speaker)) { votes.set(speaker, new Map()); within.set(speaker, false); }
        if (!within.get(speaker) && times.some((t) => countBetween(t, w.at - MATCH.cellSeconds, w.at + MATCH.cellSeconds) > 0)) within.set(speaker, true);
        const label = labelOf(files, i);
        if (!label) return;
        const of = votes.get(speaker)!;
        const v = of.get(label) ?? { words: 0, lines: new Set<number>() };
        v.words++;
        v.lines.add(w.line);
        of.set(label, v);
    });
    const ranked = new Map([...votes].map(([s, of]) => [s, [...of].sort((x, y) => y[1].words - x[1].words || x[0].localeCompare(y[0]))]));
    const key = (label: string): string | null => nameOf(label)?.toLowerCase() ?? null;
    return [...ranked].map(([label, of]): SpeakerMatch => {
        const words = of.reduce((n, [, v]) => n + v.words, 0);
        const lines = new Set(of.flatMap(([, v]) => [...v.lines])).size;
        const theirs = of.map(([l]) => l);
        const places = of[0]?.[1].lines.size ?? 0;
        const say = (verdict: Verdict, more: Partial<SpeakerMatch> = {}): SpeakerMatch => ({ label, verdict, theirs, places, outside: !within.get(label), with: [], ...more });
        if (words < MATCH.littleWords || (lines < MATCH.littleLines && words < MATCH.plentyWords)) return say('little', { theirs: [] });
        if (of[0][1].words < words * MATCH.clearShare) return say('mixed', { theirs: theirs.slice(0, 2) });
        const name = key(of[0][0]);
        if (name === null) return say('unnamed', { theirs: theirs.slice(0, 1) });
        const same = [...ranked].filter(([s, other]) => s !== label && other[0]?.[0] === of[0][0] && other[0][1].words >= MATCH.sharedLabelWords).map(([s]) => s);
        const twice = [...labels].some((l) => l !== of[0][0] && key(l) === name);
        return same.length > 0 || twice ? say('shared', { theirs: theirs.slice(0, 1), with: same }) : say('clear', { theirs: theirs.slice(0, 1) });
    });
}
