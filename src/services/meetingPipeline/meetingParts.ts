/**
 * The parts of a meeting: the matters it dealt with, in the order it first took them up, each with the stretches of the recording it
 * filled (a matter the meeting came back to is one part with two spans) and a short factual version of it. Pure.
 *
 * The first reading lists them (only while Full or brief by part is on). The person's choice per part (full or brief) is kept in the
 * note's own frontmatter (`aio-parts`), with the part's id, spans and title, so every computer that has the note keeps it. A later reading
 * may cut the meeting a little differently: `reconcile` gives its parts the stored ids by time, and a part is brief only when everything
 * in it was chosen brief. Anything unclear is full: brief must never hide what the person wanted to keep.
 */
import { formatClock, parseClock } from './transcriptFile';
import { FRONTMATTER, propertyOf, withProperty } from './agendaLink';
import { isRecord } from '../../utils/typeGuards';

/** The frontmatter key that holds the parts with the person's choices. */
export const PARTS_KEY = 'aio-parts';
/** More parts than this is no list a person chooses from; the reading is asked for at most this many. */
export const MAX_PARTS = 30;
export const MAX_SPANS = 3;
export const MAX_TITLE = 80;
/** A short version longer than this, or of more than two sentences, is no short version: the part stays full. */
export const MAX_BRIEF = 400;
/** A span may end a little after the last line: the last words are said after their time stamp. */
const SLACK_S = 60;

export type PartChoice = 'full' | 'brief';
/** Seconds from the start, `start <= end`; the spans of one part are sorted and do not overlap. */
export type Span = readonly [number, number];

/** A part as the reading gave it. `brief`: one or two complete sentences, or null when the reading gave none that is usable. */
export interface MeetingPart { id: string; title: string; spans: Span[]; brief: string | null }

/** A part as the note keeps it. */
export interface StoredPart { id: string; choice: PartChoice; title: string; spans: Span[] }

/** What the note holds: nothing, something that is not a list of parts (left as it is), or the parts. */
export type StoredParts = { kind: 'absent' } | { kind: 'invalid' } | { kind: 'valid'; parts: StoredPart[] };

/** A part of this reading with its lasting id. `readId`: the id the reading gave it, which the items of the reading name. */
export interface ReconciledPart {
    id: string; readId: string; title: string; spans: Span[]; brief: string | null;
    /** The reading has a usable short version of it */
    briefable: boolean;
    /** The choice that is kept: brief only when everything in this part was chosen brief */
    choice: PartChoice;
    /** What this note shows: the choice, and full when there is no short version */
    level: PartChoice;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
const READ_ID = /^T\d{1,3}$/;
/** Two parts share less than this (unless one is shorter): not the same part */
const MIN_SHARED_S = 30;
const STORED_ID = /^T\d{1,3}$/;
const numberOf = (id: string): number => Number(id.slice(1));

/** The spans sorted, those that touch or overlap joined. */
// @duplicate-justification: target=src/services/meetingPipeline/execBriefParse.ts:mergedWindows reason=that one builds ±60 s windows around points; this joins given spans with no padding
export function normalSpans(spans: readonly Span[]): Span[] {
    const sorted = [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out: Array<[number, number]> = [];
    for (const [s, e] of sorted) {
        const last = out[out.length - 1];
        if (last && s <= last[1]) last[1] = Math.max(last[1], e);
        else out.push([s, e]);
    }
    return out;
}

const lengthOf = (spans: readonly Span[]): number => spans.reduce((n, [s, e]) => n + (e - s), 0);
/** The seconds two lists of spans share. */
export function overlapOf(a: readonly Span[], b: readonly Span[]): number {
    let n = 0;
    for (const [s1, e1] of a) for (const [s2, e2] of b) n += Math.max(0, Math.min(e1, e2) - Math.max(s1, s2));
    return n;
}

/** Words with a dot inside or a few known short forms that are never words of their own: "e.g", "i.e", "approx", "vs", "etc", "Mr" */
const ABBREVIATION = /^(?:\p{L}\.)+\p{L}?$|^(?:approx|vs|etc|mr|mrs|ms|dr|cf|incl|excl)$/iu;

/**
 * One or two complete sentences, whole or not at all: a sentence is never cut, since a cut can drop a "not". More than two sentences,
 * longer than {@link MAX_BRIEF}, or without an end: null.
 */
export function briefOf(v: unknown): string | null {
    const text = oneLine(str(v));
    if (text === '' || text.length > MAX_BRIEF || !/[.!?…。！？]["')\]」』]*$/u.test(text)) return null;
    // A sentence ends at . ! ? … and a space before the next word, whatever its case, or at 。！？ anywhere; a short abbreviation
    // ("e.g. this", "approx. 5") does not end one. In doubt it counts: a part with more sentences is not briefable, so it stays full.
    // Only a full stop can follow a short form: "no!" or "no?" always ends a sentence
    const ends = [...text.matchAll(/(\S*?)([.!?…])["')\]]*\s+(?=\S)/gu)].filter((m) => m[2] !== '.' || !ABBREVIATION.test(m[1])).length
        + (text.slice(0, -1).match(/[。！？]/gu)?.length ?? 0);
    return ends <= 1 ? text : null;
}

/**
 * The parts the reading listed, checked: an id T1…, a title, one to three spans inside the meeting (`endSeconds`: the time of its last
 * line). A part that fails is left out; at most {@link MAX_PARTS}. Undefined when the reading gave none that is usable.
 */
export function readParts(raw: unknown, endSeconds: number): MeetingPart[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const seen = new Set<string>();
    const out: MeetingPart[] = [];
    for (const p of raw) {
        if (out.length >= MAX_PARTS) break;
        if (!isRecord(p)) continue;
        const id = oneLine(str(p.id));
        const title = oneLine(str(p.title));
        if (!READ_ID.test(id) || seen.has(id) || title === '' || title.length > MAX_TITLE) continue;
        const spans: Span[] = [];
        for (const s of Array.isArray(p.spans) ? p.spans.slice(0, MAX_SPANS) : []) {
            if (!Array.isArray(s) || s.length !== 2) continue;
            const start = parseClock(str(s[0]));
            const end = parseClock(str(s[1]));
            if (start === null || end === null || start > end || end > endSeconds + SLACK_S) continue;
            spans.push([start, end]);
        }
        if (spans.length === 0) continue;
        seen.add(id);
        out.push({ id, title, spans: normalSpans(spans), brief: briefOf(p.brief) });
    }
    return out.length > 0 ? out : undefined;
}

/** The parts the record keeps, as written by {@link readParts}; anything else is none. */
export function partsOfReading(v: unknown): MeetingPart[] | undefined {
    if (!Array.isArray(v) || v.length === 0 || v.length > MAX_PARTS) return undefined;
    const out: MeetingPart[] = [];
    for (const p of v) {
        if (!isRecord(p) || typeof p.id !== 'string' || !READ_ID.test(p.id) || typeof p.title !== 'string' || p.title === '' || !Array.isArray(p.spans)) return undefined;
        const spans = p.spans.filter((s): s is [number, number] => Array.isArray(s) && s.length === 2 && s.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0) && s[0] <= s[1]);
        if (spans.length === 0 || spans.length !== p.spans.length) return undefined;
        out.push({ id: p.id, title: p.title, spans: normalSpans(spans), brief: typeof p.brief === 'string' ? briefOf(p.brief) : null });
    }
    return out;
}

// ---- the note's frontmatter ----------------------------------------------------------------------------------------------------

const spanText = ([s, e]: Span): string => `${formatClock(s)}-${formatClock(e)}`;
const CLOCK = String.raw`(?:\d+:)?\d{1,2}:\d{2}`;
const ENTRY = new RegExp(String.raw`^(T\d{1,3}) (full|brief) (${CLOCK}-${CLOCK}(?:,${CLOCK}-${CLOCK}){0,2}) (\S.*)$`);

/** One stored part as its line of the list: `T2 brief 12:00-1:05:00,3:10:00-3:20:00 Monthly figures` */
export function entryOf(p: StoredPart): string {
    return `${p.id} ${p.choice} ${p.spans.map(spanText).join(',')} ${oneLine(p.title).slice(0, MAX_TITLE)}`;
}

/** A YAML scalar as written in a block list: double quoted with its escapes, single quoted, or plain. Null when it is none of these. */
function scalarOf(item: string): string | null {
    const t = item.trim();
    if (t.startsWith('"')) {
        const m = /^"((?:[^"\\]|\\.)*)"$/.exec(t);
        if (!m) return null;
        let bad = false;
        const out = m[1].replace(/\\(.)/g, (_, c: string) => { if (c === '"' || c === '\\') return c; bad = true; return ''; });
        return bad ? null : out;
    }
    if (t.startsWith("'")) {
        const m = /^'((?:[^']|'')*)'$/.exec(t);
        return m ? m[1].replace(/''/g, "'") : null;
    }
    // A plain scalar may not hold what YAML reads as something else
    return /^[[\]{}&*!|>%@`]|: | #/.test(t) ? null : t;
}

function entryParts(item: string): StoredPart | null {
    const text = scalarOf(item);
    const m = text === null ? null : ENTRY.exec(text);
    if (!m) return null;
    const spans: Span[] = [];
    for (const pair of m[3].split(',')) {
        const [a, b] = pair.split('-');
        const s = parseClock(a);
        const e = parseClock(b);
        if (s === null || e === null || s > e) return null;
        spans.push([s, e]);
    }
    return { id: m[1], choice: m[2] as PartChoice, spans: normalSpans(spans), title: m[4].trim() };
}

/** The parts the note keeps. A value that is not exactly a block list of parts with unique ids is `invalid`, never read in part. */
export function partsOf(note: string): StoredParts {
    const p = propertyOf(FRONTMATTER.exec(note)?.[1] ?? '', PARTS_KEY);
    if (!p) return { kind: 'absent' };
    if (p.rest.length === 0) return p.first === '' || p.first === '[]' ? { kind: 'absent' } : { kind: 'invalid' };
    if (p.first !== '') return { kind: 'invalid' };
    const parts: StoredPart[] = [];
    for (const line of p.rest) {
        if (line.trim() === '') continue;
        const item = /^[ \t]*-[ \t]+(.*?)[ \t]*$/.exec(line);
        const part = item ? entryParts(item[1]) : null;
        if (!part || !STORED_ID.test(part.id) || parts.some((x) => x.id === part.id) || parts.length >= MAX_PARTS) return { kind: 'invalid' };
        parts.push(part);
    }
    return parts.length === 0 ? { kind: 'absent' } : { kind: 'valid', parts };
}

/** The note with `aio-parts` set to these parts, each one double-quoted line, so no title is read as anything but text. */
export function withParts(note: string, parts: readonly StoredPart[]): string {
    const quoted = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    return withProperty(note, PARTS_KEY, `${PARTS_KEY}:\n${parts.map((p) => `  - ${quoted(entryOf(p))}\n`).join('')}`);
}

// ---- a new reading against the kept parts ---------------------------------------------------------------------------------------

/** A stored full part that lies in a new part by more than this, or by more than half of its own length, keeps the new part full. */
const FULL_JITTER_S = 15;
/** Brief parts must cover this much of a new part for it to be brief. */
const BRIEF_COVER = 0.9;

/**
 * The parts of this reading with their lasting ids and levels. Without kept parts, each keeps the reading's id and is full.
 *
 * Identity: pairs of a kept and a read part are taken by how long they share (largest first; ties by the kept part's earlier start, then
 * its lower number), each part once; a read part keeps its partner's id when they share at least half of the shorter one. Others get a new
 * id after the highest there is.
 *
 * Level, decided apart from identity: brief only when no kept full part lies in it (more than {@link FULL_JITTER_S} seconds or half of
 * that part) and kept brief parts cover {@link BRIEF_COVER} of it. So a merge with full content, new talk or a doubt is full.
 */
export function reconcile(stored: readonly StoredPart[] | null, read: readonly MeetingPart[]): ReconciledPart[] {
    const plain = (r: MeetingPart, id: string, choice: PartChoice): ReconciledPart => ({
        id, readId: r.id, title: r.title, spans: r.spans, brief: r.brief, briefable: r.brief !== null, choice, level: r.brief !== null ? choice : 'full',
    });
    if (stored === null || stored.length === 0) return read.map((r) => plain(r, r.id, 'full'));
    const pairs: Array<{ s: StoredPart; r: MeetingPart; shared: number }> = [];
    for (const s of stored) for (const r of read) { const shared = overlapOf(s.spans, r.spans); if (shared > 0) pairs.push({ s, r, shared }); }
    pairs.sort((a, b) => b.shared - a.shared || a.s.spans[0][0] - b.s.spans[0][0] || numberOf(a.s.id) - numberOf(b.s.id));
    const idOf = new Map<MeetingPart, string>();
    const used = new Set<string>();
    for (const { s, r, shared } of pairs) {
        if (idOf.has(r) || used.has(s.id)) continue;
        // The same part: they share at least half of the shorter one, and at least 30 seconds unless the shorter one is shorter than that
        const shorter = Math.min(lengthOf(s.spans), lengthOf(r.spans));
        if (shared < 0.5 * shorter || shared < Math.min(MIN_SHARED_S, shorter)) continue;
        idOf.set(r, s.id);
        used.add(s.id);
    }
    // A new part takes the lowest number no kept part has, so the ids stay within T1…T999 however often the meeting is read again
    const taken = new Set([...stored.map((s) => numberOf(s.id)), ...[...idOf.values()].map(numberOf)]);
    const fresh = (): string => { let n = 1; while (taken.has(n)) n++; taken.add(n); return `T${n}`; };
    return read.map((r) => {
        const length = lengthOf(r.spans);
        const fullIn = stored.some((s) => s.choice === 'full' && (() => { const shared = overlapOf(s.spans, r.spans); return shared > FULL_JITTER_S || (shared > 0 && shared > 0.5 * lengthOf(s.spans)); })());
        const briefCover = overlapOf(normalSpans(stored.filter((s) => s.choice === 'brief').flatMap((s) => s.spans)), r.spans);
        const choice: PartChoice = !fullIn && length > 0 && briefCover >= BRIEF_COVER * length ? 'brief' : 'full';
        return plain(r, idOf.get(r) ?? fresh(), choice);
    });
}

/** The parts as the note keeps them: id, choice, spans and title. */
export const storedOf = (parts: readonly ReconciledPart[]): StoredPart[] => parts.map((p) => ({ id: p.id, choice: p.choice, title: p.title, spans: p.spans }));
