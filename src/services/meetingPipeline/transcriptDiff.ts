/**
 * What an added transcript of the same call has that the recording's own has not: names and numbers written differently, lines the
 * recording misses, and, where our recogniser put two people in one speaker, who said which line. Pure. Everything here is an offer: the
 * person ticks what is right. When in doubt a thing is left out, because a line that comes twice is worse than one that is missing.
 */
import { countBetween, firstFrom, labelOf, shiftNear, timesOf, type Compared, type Pace, type Spoken, type Word } from './transcriptMatch';
import type { TranscriptLine } from './transcriptFile';

export const DIFF = {
    /** Words between two equal ones that may be one thing heard twice */
    gapWords: 4,
    nameChars: 3,
    /** A longer word is kept in the transcript but gets no row: comparing two of them letter by letter has no end */
    maxWordChars: 40,
    /** How alike two spellings of a name are at least (1 = equal), accents and case ignored */
    nameLikeness: 0.45,
    maxFixes: 40,
    lineWords: 5,
    /** A missing line: fewer of its words than this are in ours… */
    linkedShare: 0.3,
    /** …and at its place we have fewer words than this part of its own, not counting those that are somebody's other line */
    roomShare: 0.4,
    /** Clocks of one call differ by this much around a turn */
    slackSeconds: 3,
    /** Fewer words of ours than this before or after a turn: it is outside the recording */
    edgeWords: 10,
    /** From this part on, the recording misses much of the call */
    missesShare: 0.25,
    holeSeconds: 300,
    holeWords: 60,
    maxHoles: 3,
    splitWords: 3,
    splitShare: 0.8,
} as const;

/** One line of the recording's transcript: its second and, when several lines have that second, which of them (from 2 on) */
export interface LineRef { at: number; nth?: number }
export function lineRef(lines: readonly TranscriptLine[], index: number): LineRef {
    const at = Math.floor(lines[index].at);
    let nth = 1;
    for (let i = index - 1; i >= 0 && Math.floor(lines[i].at) === at; i--) nth++;
    return nth > 1 ? { at, nth } : { at };
}

/** `in`: only that line; without it, the whole meeting */
export interface SpellingFix { from: string; to: string; in?: LineRef }
export interface FixRow { fix: SpellingFix; kind: 'name' | 'number'; places: number; at: number; quote: string }

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** 1 for equal, 0 for nothing alike. */
export function likeness(a: string, b: string): number {
    const x = [...fold(a)];
    const y = [...fold(b)];
    if (x.length === 0 || y.length === 0) return 0;
    let row = Array.from({ length: y.length + 1 }, (_, i) => i);
    for (let i = 1; i <= x.length; i++) {
        const next = [i];
        for (let j = 1; j <= y.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
        row = next;
    }
    return 1 - row[y.length] / Math.max(x.length, y.length);
}

const capital = (raw: string): boolean => /^\p{Lu}/u.test(raw);
const hasDigit = (w: Word): boolean => /\p{N}/u.test(w.raw);
const digits = (s: string): string => s.replace(/\D/g, '');
/** The text from one word to another, when they stand in one line */
const span = (s: Spoken, from: Word, to: Word): string | null => (from.line === to.line ? s.lines[from.line].text.slice(from.pos, to.pos + to.raw.length) : null);

/** Words that are names by how the other side writes them: a capital inside a sentence and never in lower case, and the speakers' own names. */
function namesIn(s: Spoken): (w: Word) => boolean {
    const lower = new Set<string>();
    const names = new Set<string>();
    for (const w of s.words) if (!capital(w.raw)) lower.add(w.w); else if (!w.opens) names.add(w.w);
    for (const l of new Set(s.lines.map((x) => x.speaker ?? ''))) for (const m of l.normalize('NFC').matchAll(/\p{Lu}[\p{L}\p{M}]+/gu)) names.add(m[0].toLowerCase());
    return (w) => capital(w.raw) && w.raw.length >= DIFF.nameChars && w.raw.length <= DIFF.maxWordChars && names.has(w.w) && !lower.has(w.w);
}

/** Names and numbers the two sides write differently, at places where the words around them are the same. Most places first. */
export async function differences(ours: Spoken, files: readonly Compared[], pace: Pace = () => undefined): Promise<FixRow[]> {
    const rows = new Map<string, FixRow>();
    const often = new Map<string, number>();
    for (const w of ours.words) often.set(w.w, (often.get(w.w) ?? 0) + 1);
    /** Words an added transcript has too somewhere: there ours is right, so a fix of one cannot hold for the whole meeting */
    const agreed = new Set<string>();
    for (const { match } of files) match.links.forEach((j, i) => { if (j >= 0) agreed.add(ours.words[i].w); });
    for (const { theirs, match } of files) {
        const isName = namesIn(theirs);
        const speaker = (s: Spoken, w: Word): string | undefined => s.lines[w.line].speaker;
        let last = -1;
        for (let i = 0; i < match.links.length; i++) {
            if (i % 512 === 0) await pace();
            if (match.links[i] < 0) continue;
            const before = last;
            last = i;
            if (before < 0) continue;
            const x = ours.words.slice(before + 1, i);
            const y = theirs.words.slice(match.links[before] + 1, match.links[i]);
            if (x.length === 0 || y.length === 0 || x.length > DIFF.gapWords || y.length > DIFF.gapWords) continue;
            if (x.some((w) => speaker(ours, w) !== speaker(ours, x[0])) || y.some((w) => speaker(theirs, w) !== speaker(theirs, y[0]))) continue;
            const found: Array<{ kind: FixRow['kind']; fix: SpellingFix; word: Word; whole: number }> = [];
            const gap: Gap = { before: ours.words[before], after: ours.words[i], x, y };
            const numbers = x.every(hasDigit) && y.every(hasDigit);
            for (const g of numbers ? [gap] : between(gap)) {
                if (g.x.length === 0 || g.y.length === 0 || !g.x.every(hasDigit) || !g.y.every(hasDigit)) continue;
                const fix = numberFix(ours, theirs, g);
                if (fix) found.push({ kind: 'number', fix, word: g.x[0], whole: 1 });
            }
            if (!numbers) {
                const free = new Set(x);
                for (const name of y.filter(isName)) {
                    const like = [...free].filter((w) => !hasDigit(w) && w.raw.length <= DIFF.maxWordChars).map((w) => ({ w, n: likeness(w.raw, name.raw) })).sort((p, q) => q.n - p.n)[0];
                    if (!like || like.n < DIFF.nameLikeness || like.w.w === name.w) continue;
                    free.delete(like.w);
                    const here = agreed.has(like.w.w);
                    found.push({ kind: 'name', word: like.w, whole: here ? 1 : often.get(like.w.w) ?? 1, fix: { from: like.w.raw, to: name.raw, ...(here ? { in: lineRef(ours.lines, like.w.line) } : {}) } });
                }
            }
            for (const { kind, fix, word, whole } of found) {
                // A line that has it twice: which one is meant cannot be said.
                if (fix.in && timesIn(ours.lines[word.line].text, fix.from) !== 1) continue;
                const key = JSON.stringify([fix.from.toLowerCase(), fix.to, fix.in ?? null]);
                if (!rows.has(key)) rows.set(key, { fix, kind, places: whole, at: Math.floor(ours.lines[word.line].at), quote: quoteAround(ours, word) });
            }
        }
    }
    return [...rows.values()].sort((p, q) => q.places - p.places || p.at - q.at).slice(0, DIFF.maxFixes);
}

/** Words of ours and of theirs at one place, and our words on each side, which both have */
interface Gap { before: Word; after: Word; x: readonly Word[]; y: readonly Word[] }
/** A gap split at the words both sides have in it: `Hopeller they ask 115` and `Hoppela they ask 150` differ in two places. */
function between({ before, after, x, y }: Gap): Gap[] {
    const same = (i: number, j: number): boolean => x[i].w === y[j].w && !hasDigit(x[i]);
    /** The most words in the same order from here on */
    const most = (i: number, j: number): number => (i >= x.length || j >= y.length ? 0 : same(i, j) ? 1 + most(i + 1, j + 1) : Math.max(most(i + 1, j), most(i, j + 1)));
    const out: Gap[] = [];
    let i = 0;
    let j = 0;
    let from = { i: 0, j: 0, before };
    while (i < x.length && j < y.length) {
        if (same(i, j)) {
            out.push({ before: from.before, after: x[i], x: x.slice(from.i, i), y: y.slice(from.j, j) });
            from = { i: i + 1, j: j + 1, before: x[i] };
            i++;
            j++;
        } else if (most(i + 1, j) >= most(i, j + 1)) i++; else j++;
    }
    out.push({ before: from.before, after, x: x.slice(from.i), y: y.slice(from.j) });
    return out;
}

/** `about 50` to `about 15`: the word beside the number goes along, so it fits this place only. */
function numberFix(ours: Spoken, theirs: Spoken, { before, after, x, y }: Gap): SpellingFix | null {
    const mine = span(ours, x[0], x[x.length - 1]);
    const other = span(theirs, y[0], y[y.length - 1]);
    if (mine === null || other === null || digits(mine) === digits(other) || !/^[\p{L}\p{N}.,:/ -]+$/u.test(other)) return null;
    const lead = before.line === x[0].line ? span(ours, before, x[x.length - 1]) : null;
    const tail = lead === null && after.line === x[0].line ? span(ours, x[0], after) : null;
    const squash = (s: string): string => s.replace(/\s+/g, ' ');
    const from = squash(lead ?? tail ?? '');
    // Only what the list of fixes can carry and what is found again as whole words.
    if (from === '' || /->|=>|→/.test(from)) return null;
    const to = squash(lead !== null ? lead.slice(0, lead.length - mine.length) + other : other + (tail ?? '').slice(mine.length));
    return { from, to, in: lineRef(ours.lines, x[0].line) };
}
const timesIn = (text: string, part: string): number => ` ${text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')} `.split(` ${part.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `).length - 1;

const QUOTE = 45;
function quoteAround(s: Spoken, w: Word): string {
    const { text } = s.lines[w.line];
    const from = Math.max(0, text.lastIndexOf(' ', Math.max(0, w.pos - QUOTE)));
    const cut = text.indexOf(' ', w.pos + w.raw.length + QUOTE);
    return `${from > 0 ? '…' : ''}${text.slice(from, cut < 0 ? undefined : cut).trim()}${cut < 0 ? '' : '…'}`;
}

export type Where = 'during' | 'before' | 'after';
/** Lines in our time, with their labels as written */
export interface MissingGroup { where: Where; lines: TranscriptLine[]; seconds: number }
export interface Missing { groups: MissingGroup[]; /** Much of the call is not in the recording */ much: boolean }

export async function missingLines(ours: Spoken, files: readonly Compared[], pace: Pace = () => undefined): Promise<Missing> {
    const mine = timesOf(ours);
    const word = ours.words.map((_, i) => i).sort((a, b) => ours.words[a].at - ours.words[b].at);
    const order = { word, at: word.map((i) => ours.words[i].at) };
    const found = new Map<Where, { lines: TranscriptLine[]; seconds: number }>();
    /** When each label already has a line from an earlier transcript: two pastes that overlap give a line once */
    const given = new Map<string, Array<{ from: number; to: number }>>();
    let said = 0;
    let lost = 0;
    for (const { theirs, match } of files) {
        const own = new Map<string, Array<{ from: number; to: number }>>();
        const linkedWords = new Map<number, number>();
        match.links.forEach((j) => { if (j >= 0) { const l = theirs.words[j].line; linkedWords.set(l, (linkedWords.get(l) ?? 0) + 1); } });
        const byTheirs = [...match.pairs].sort((a, b) => a.at - a.shift - (b.at - b.shift));
        let from = 0;
        for (let line = 0; line < theirs.lines.length; line++) {
            if (line % 64 === 0) await pace();
            let to = from;
            while (to < theirs.words.length && theirs.words[to].line === line) to++;
            const count = to - from;
            const start = theirs.words[from]?.at ?? 0;
            const end = theirs.words[to - 1]?.at ?? start;
            from = to;
            if (count === 0) continue;
            const shift = shiftNear(byTheirs, start, (p) => p.at - p.shift);
            const inside = countBetween(mine, -Infinity, start + shift) >= DIFF.edgeWords && countBetween(mine, end + shift, Infinity) >= DIFF.edgeWords;
            if (inside) said += count;
            if (count < DIFF.lineWords || (linkedWords.get(line) ?? 0) >= count * DIFF.linkedShare) continue;
            let room = 0;
            for (let k = firstFrom(order.at, start + shift - DIFF.slackSeconds); k < order.at.length && order.at[k] < end + shift + DIFF.slackSeconds; k++) {
                const j = match.links[order.word[k]];
                if (j < 0 || theirs.words[j].line === line) room++;
            }
            if (room >= count * DIFF.roomShare) continue;
            const where: Where = inside ? 'during' : countBetween(mine, -Infinity, start + shift) < DIFF.edgeWords ? 'before' : 'after';
            const l = theirs.lines[line];
            const who = l.speaker ?? '';
            const mineFrom = start + shift;
            const mineTo = Math.max(end + shift, mineFrom + 1);
            if ((given.get(who) ?? []).some((g) => Math.min(g.to, mineTo) - Math.max(g.from, mineFrom) >= (mineTo - mineFrom) / 2)) continue;
            const spans = own.get(who) ?? [];
            spans.push({ from: mineFrom, to: mineTo });
            own.set(who, spans);
            if (inside) lost += count;
            const group = found.get(where) ?? { lines: [], seconds: 0 };
            group.lines.push({ at: Math.max(0, Math.floor(start + shift)), ...(l.speaker ? { speaker: l.speaker } : {}), text: l.text });
            group.seconds += Math.max(1, end - start);
            found.set(where, group);
        }
        for (const [who, spans] of own) given.set(who, [...(given.get(who) ?? []), ...spans]);
    }
    const groups = (['during', 'before', 'after'] as const).flatMap((where) => {
        const g = found.get(where);
        return g ? [{ where, lines: g.lines.sort((a, b) => a.at - b.at), seconds: Math.round(g.seconds) }] : [];
    });
    return { groups, much: said > 0 && lost >= said * DIFF.missesShare };
}

/** In the added transcript's own time */
export interface Hole { from: number; to: number; seconds: number }

/** Where the added transcript says nothing although the recording has speech: copied from a page that had not loaded it. */
export function holes(ours: Spoken, { theirs, match }: Compared): Hole[] {
    const mine = timesOf(ours);
    const byTheirs = [...match.pairs].sort((a, b) => a.at - a.shift - (b.at - b.shift));
    const shift = (at: number): number => shiftNear(byTheirs, at, (p) => p.at - p.shift);
    const out: Hole[] = [];
    for (let i = 1; i < theirs.words.length; i++) {
        const from = theirs.words[i - 1].at;
        const to = theirs.words[i].at;
        if (to - from > DIFF.holeSeconds && countBetween(mine, from + shift(from), to + shift(to)) >= DIFF.holeWords) out.push({ from: theirs.lines[theirs.words[i - 1].line].at, to: theirs.lines[theirs.words[i].line].at, seconds: to - from });
    }
    return out.sort((a, b) => b.seconds - a.seconds).slice(0, DIFF.maxHoles).sort((a, b) => a.from - b.from);
}

/** Lines of one speaker of ours that the added transcripts give to a person. `speaker`: the label as written */
export interface SplitLine { in: LineRef; label: string; speaker: string }

export function splitSpeaker(ours: Spoken, files: readonly Compared[], label: string, usable: (label: string) => boolean): SplitLine[] {
    const byLine = new Map<number, Map<string, number>>();
    ours.words.forEach((w, i) => {
        if (ours.lines[w.line].speaker !== label) return;
        const to = labelOf(files, i);
        if (to === undefined) return;
        const of = byLine.get(w.line) ?? new Map<string, number>();
        of.set(to, (of.get(to) ?? 0) + 1);
        byLine.set(w.line, of);
    });
    return [...byLine].flatMap(([line, of]) => {
        const total = [...of.values()].reduce((a, b) => a + b, 0);
        const [speaker, words] = [...of].sort((a, b) => b[1] - a[1])[0];
        return total >= DIFF.splitWords && words >= total * DIFF.splitShare && usable(speaker) ? [{ in: lineRef(ours.lines, line), label, speaker }] : [];
    });
}
