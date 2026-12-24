/**
 * The words behind each action and decision (pure). The model gives a quote and a time with every item; this looks the quote up in the
 * transcript and keeps the transcript's own words, time and speaker, or none of them. An item is never dropped for a quote that was not
 * found: a missed action costs more than one to check. A quote that IS found proves only that the words were said, not that the owner
 * or the state is right.
 *
 * Not `groundQuote` (glanceSectionsParse.ts): that one drops what does not match and stays inside one line near the stated time. Here a
 * miss keeps the item, a quote may run over several lines, and the whole meeting is searched.
 */
import type { Action, Decision, MinutesJSON } from '../prompts/minutesPrompts';
import { dueFor, isMyName, isNobody, validDue } from '../meetingPipeline/meetingNoteFormat';
import { formatClock, parseClock, type TranscriptLine } from '../meetingPipeline/transcriptFile';
import { isRecord } from '../../utils/typeGuards';
import { readParts, type MeetingPart } from '../meetingPipeline/meetingParts';
import { looseTimeOf, unsaidEdgeDay } from './looseTime';
import { escapeRegExp } from '../../utils/smallHelpers';

export type ActionState = 'agreed' | 'waiting';
/** What the words say about the owner: their own promise, a question put to them (which proves no yes), or neither. */
export type OwnerGround = 'promised' | 'asked' | 'unclear';

export interface ActionEvidence {
    state: ActionState;
    ownerGround: OwnerGround;
    /** The transcript's own words, their time and the label of that line; all absent when the quote was not found */
    quote?: string;
    at?: string;
    speaker?: string;
    /** The person confirmed this label, or the platform's transcript gave it. A name only a model suggested is false. */
    speakerConfirmed?: boolean;
    /** Only for a layout in levels: its owner was not at the meeting; a time was said that is no day */
    away?: true;
    dueSaid?: true;
    /** With levels: somebody waits for it, or it holds up other work */
    awaited?: true;
    /** The subject it serves and what exists when it is done (only when the prompt asked for meaning) */
    subject?: string;
    result?: string;
}

/** `agenda`: the agenda point it belongs to, 1 is the first, as the reading said; checked against the agenda by the reader of it */
export interface SetApart { text: string; owner?: string; at?: string; agenda?: number; /** The reading's id of the part it belongs to (only when the parts were asked) */ part?: string }

export interface MeetingSubject { id: string; title: string; kind?: 'decision' | 'problem' | 'goal'; ended?: string }

/** One entry of the person's own notes after the meeting (`noteChanges/myNotes.ts`): `day` YYYY-MM-DD, or '' when they wrote none */
export interface NoteSource { id: string; day: string; text: string }

/** What the person's notes added after the meeting, as its own line: under the decision it is `about`, else with what the meeting was told */
/**
 * A line the person's notes added says the matter itself. The note never explains itself: a line that opens by saying where it came from
 * ("A later note records …", "According to my notes, …", "The meeting itself …") or says "the note says that …" is refused. Only that
 * provenance wording: "after the meeting" or "since the meeting" inside a statement is timing, and stays.
 */
const NOTE = String.raw`(?:(?:later|earlier|personal|own|follow-up|meeting)\s+)?(?:notes?|transcript|recording|minutes)`;
const TELLS = String.raw`(?:records?|recorded|says?|said|adds?|added|mentions?|mentioned|states?|stated|shows?|showed|notes?|noted|reports?|reported|clarifies|clarified|confirms?|confirmed)`;
const SELF_REFERENCE = new RegExp([
    String.raw`^\W*(?:(?:a|an|the|this|that|your|my|his|her|their)\s+)?${NOTE}\s+${TELLS}\b`,
    String.raw`^\W*(?:according\s+to|per|in|from)\s+(?:(?:a|the|this|your|my)\s+)?${NOTE}\b`,
    String.raw`^\W*the\s+meeting\s+itself\b`,
    String.raw`\b${NOTE}\s+${TELLS}\s+that\b`,
].join('|'), 'i');
/**
 * The line as it may stand: the model's words, or, when they speak about where they came from, the note's own sentence that holds the
 * quote (all of the note only when no one sentence holds it), so a note about several matters never lends the others to this one.
 */
export function matterOnly(text: string, noteText: string, quote: unknown = ''): string {
    if (!SELF_REFERENCE.test(text)) return text;
    const sentences = noteText.replace(/([.!?])\s+/g, '$1\n').split(/\n+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s !== '');
    // The smallest run of sentences next to each other that holds the quote whole (a quote may cross a split, as after "Dr."): first its
    // words in order, else all its words; all of the note only when that run is all of it, or nothing smaller holds them.
    const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w !== '');
    const said = words(str(quote));
    if (said.length > 0) {
        const inOrder = ` ${said.join(' ')} `;
        for (const holds of [(run: string[]) => ` ${run.join(' ')} `.includes(inOrder), (run: string[]) => said.every((w) => run.includes(w))]) {
            for (let size = 1; size < sentences.length; size++) {
                for (let i = 0; i + size <= sentences.length; i++) {
                    const run = sentences.slice(i, i + size);
                    if (holds(words(run.join(' ')))) return run.join(' ');
                }
            }
        }
    }
    return noteText.replace(/\s+/g, ' ').trim();
}

/** Where an item's words were found: the transcript wins over the notes */
type Provenance = { from: 'transcript'; proof: Proof } | { from: 'notes'; note: NoteSource } | { from: 'unproven' };

export interface NotedLater { text: string; /** the day of the note it was found in, or '' */ day: string; /** the id of a decision, open question, risk or idea of these minutes */ about?: string; /** it named an item these minutes do not hold */ aboutUnknown?: true }

export interface SettledMinutes {
    /** A normal MinutesJSON: main actions and decided decisions only, numbered A1…, D1… */
    json: MinutesJSON;
    evidence: Record<string, ActionEvidence>;
    /** The time of a decision whose words were found, by decision id */
    decisionTimes: Record<string, string>;
    /** A risk has no time in the reading; one a remake carried keeps the time its words were found at, by the risk's own id (`priorMatters.ts`) */
    riskTimes?: Record<string, string>;
    /** `open`: questions without an answer; `later`: what was put off */
    apart: {
        small: SetApart[]; proposed: SetApart[]; dropped: SetApart[]; open: SetApart[]; later: SetApart[];
        /** Work said for one person who was not at the meeting: what the meeting was told (only when who was there is known) */
        told?: SetApart[];
    };
    /** Action ids whose words were not found */
    unproven: string[];
    /** Ids of actions and decisions that are listed although the answer did not say clearly that they were agreed: listed is not agreed */
    unstated: string[];
    /** Ids of actions of which it is not clear who does them */
    ownerOpen: string[];
    /** Ids of decisions the meeting was told about but did not make (only when the reading was asked) */
    announced?: string[];
    purpose?: string;
    subjects: MeetingSubject[];
    /** Items whose words were found only in the person's notes, by id, with the day of that note ('' when it has none). Only with notes. */
    added?: Record<string, string>;
    /** What the notes added that is no item of the meeting: never an action, never a change to a meeting item. Only with notes. */
    noted?: NotedLater[];
    counts: { read: number; main: number; small: number; proposed: number; dropped: number; joined: number; unproven: number; unusable: number };
    /** The parts of the meeting, when they were asked and the reading gave usable ones; items then carry `part`, the id of theirs */
    parts?: MeetingPart[];
    /** A second check of the transcript was taken into this reading (`secondCheck.ts`) */
    checked?: true;
    /** What the reading said of each agenda point (`agenda_points`, asked with the functions), when it said something usable (`agendaSaidOf`) */
    agendaSaid?: AgendaSaid[];
}

/** Of one agenda point (1 is the first): whether the meeting talked about it and, when it did, the time of the line where it took it up */
export interface AgendaSaid { point: number; discussed: boolean; at?: string }

/** No agenda of one meeting has more points than this (`MAX_MEETING_AGENDA_POINTS`) */
const MAX_AGENDA_SAID = 40;

/**
 * What the reading said of the agenda points, kept only where it can be checked: a point number from 1 to `points`, said once (the first
 * entry counts), and, for a point talked about, the time stamp of a line of the transcript. A point said to be talked about with no such
 * time is left out: it is not known, rather than taken on the model's word. Anything else is left out; none: an empty list.
 */
export function agendaSaidOf(raw: unknown, points: number, lines: readonly TranscriptLine[]): AgendaSaid[] {
    const stamps = new Set(lines.map((l) => formatClock(l.at)));
    const out: AgendaSaid[] = [];
    // The first answer for a point is its answer, kept or not: a later one never stands in for an answer that could not be checked
    const seen = new Set<number>();
    for (const e of list(raw)) {
        if (!isRecord(e)) continue;
        const point = agendaRef(e.point);
        if (point === null || point < 1 || point > points || seen.has(point)) continue;
        seen.add(point);
        if (typeof e.discussed !== 'boolean') continue;
        if (!e.discussed) { out.push({ point, discussed: false }); continue; }
        const at = parseClock(str(e.at));
        if (at !== null && stamps.has(formatClock(at))) out.push({ point, discussed: true, at: formatClock(at) });
    }
    return out;
}

export interface EvidenceOptions {
    /** Labels whose name a person confirmed or a meeting platform supplied; absent: none */
    confirmedSpeakers?: ReadonlySet<string>;
    /** Everyone who may be named, so a sentence that names two people is not taken as a request to one */
    participants?: readonly string[];
    /** The names of the person whose notes these are: what they took on is always an action */
    myNames?: readonly string[];
    /** The day of the meeting (YYYY-MM-DD): a due date with a wrong year is put right by it */
    day?: string;
    /** The person's notes after the meeting. A quote is looked up in the transcript first and in these only when it is not there; nothing
     * found only here becomes an action, and nothing here changes an item the meeting gave. Absent or empty: settled as before. */
    notes?: readonly NoteSource[];
    /** The parts of the meeting were asked: keep them, and the part of every item. Absent: settled as before. */
    parts?: true;
    /** How many agenda points the meeting has, when whether each was talked about was asked: keep what can be checked (`agendaSaidOf`), of
     * those points only. Absent or 0: settled as before. */
    agendaPoints?: number;
    /** For a layout in levels: note an action whose time is no day. Absent: settled as before. */
    levels?: true;
}

const MAX_QUOTE = 300;
const MAX_PIECES = 3;
/** Places looked at for one quote. Words that occur more often than this prove nothing. */
const MAX_TRIES = 20_000;
const MAX_LINES = 4;
const WINDOW_S = 60;
const MIN_WORDS = 4;
/** Fewer words than that occur everywhere. They count only as a whole sentence this close to the stated time: "I will." */
const SHORT_WINDOW_S = 5;
const SENTENCE_END = /[.!?…。！？]$/;

// ---- the transcript as one searchable text -------------------------------------------------------------------------------------

const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Scripts written without spaces between words: a space there means nothing, and words cannot be counted by it. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const WORD = /[\p{L}\p{N}\p{M}]/u;
const APOSTROPHE = /['’‘ʼ`´]/;

interface Folded { text: string; /** position in the source of every folded character */ from: number[] }

/** Lower case, without punctuation, one space between words, and none in scripts that have none. */
function fold(source: string): Folded {
    const out: string[] = [];
    const from: number[] = [];
    let gap = false;
    let last = '';
    let i = 0;
    for (const ch of source) {
        const at = i;
        i += ch.length;
        const code = ch.charCodeAt(0);
        const word = (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57) || (code > 127 && WORD.test(ch));
        if (!word) { if (!APOSTROPHE.test(ch)) gap = true; continue; }
        if (gap && last !== '' && !(UNSPACED.test(ch) && UNSPACED.test(last))) { out.push(' '); from.push(at); }
        gap = false;
        last = ch;
        for (const c of ch.toLowerCase()) for (let k = 0; k < c.length; k++) { out.push(c[k]); from.push(at); }
    }
    return { text: out.join(''), from };
}

interface Index {
    lines: readonly TranscriptLine[];
    labels: readonly string[];
    raw: string;
    /** start of every line in `raw` */
    rawStart: number[];
    folded: Folded;
    /** start of every line in the folded text */
    start: number[];
}

function buildIndex(lines: readonly TranscriptLine[]): Index {
    const rawStart: number[] = [];
    const parts: string[] = [];
    let n = 0;
    for (const l of lines) {
        const t = l.text.normalize('NFC');
        rawStart.push(n);
        parts.push(t);
        n += t.length + 1;
    }
    const raw = parts.join('\n');
    const folded = fold(raw);
    const start: number[] = [];
    let p = 0;
    for (const s of rawStart) {
        while (p < folded.from.length && folded.from[p] < s) p++;
        // The space in front of a line's first word carries that word's position.
        start.push(folded.text[p] === ' ' ? p + 1 : p);
    }
    return { lines, labels: [...new Set(lines.flatMap((l) => (l.speaker ? [l.speaker.normalize('NFC')] : [])))], raw, rawStart, folded, start };
}

/** The last index whose value is at or below `x` (values ascend). */
function at(values: readonly number[], x: number): number {
    let lo = 0;
    let hi = values.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (values[mid] <= x) lo = mid; else hi = mid - 1;
    }
    return lo;
}

/** A hit in the middle of a word is no hit, except in scripts without spaces. */
function wholeWords(text: string, start: number, end: number): boolean {
    const cut = (a: string | undefined, b: string): boolean => a !== undefined && a !== ' ' && !(UNSPACED.test(a) || UNSPACED.test(b));
    return !cut(text[start - 1], text[start]) && !cut(text[end], text[end - 1]);
}

interface Place { start: number; end: number; line: number; spans: Array<[number, number]> }

/** The place with the smallest `distance`, the first of equals. A search that cannot be finished finds nothing. */
function nearestPlace(ix: Index, pieces: readonly string[], from: number, to: number, distance: (line: number) => number, fits: (start: number, end: number) => boolean = () => true): Place | null {
    const { text } = ix.folded;
    let best: Place | null = null;
    let tries = 0;
    for (let p = text.indexOf(pieces[0], from); p >= 0 && p < to; p = text.indexOf(pieces[0], p + 1)) {
        if (++tries > MAX_TRIES) return null;
        let end = p + pieces[0].length;
        if (!wholeWords(text, p, end) || !fits(p, end)) continue;
        const line = at(ix.start, p);
        if (best && distance(line) >= distance(best.line)) continue;
        const limit = line + MAX_LINES < ix.start.length ? ix.start[line + MAX_LINES] : text.length;
        const spans: Array<[number, number]> = [[p, end]];
        let found = end <= limit;
        for (const piece of pieces.slice(1)) {
            let q = text.slice(end, limit).indexOf(piece);
            while (q >= 0 && !wholeWords(text, end + q, end + q + piece.length)) {
                const next = text.slice(end + q + 1, limit).indexOf(piece);
                q = next < 0 ? -1 : q + 1 + next;
            }
            if (q < 0) { found = false; break; }
            spans.push([end + q, end + q + piece.length]);
            end += q + piece.length;
        }
        if (found) best = { start: p, end, line, spans };
    }
    return best;
}

interface Proof { quote: string; at: string; line: number; /** where the words stand */ from: number; to: number; speaker?: string; /** the whole sentences the words stand in; empty when more than one person speaks in them, for then they are nobody's promise */ context: string }

const STAMP = /\[?\b(?:\d+:\d{1,2}|\d{1,3}):\d{2}\b\]?/g;

/** A stamp as seconds; a model also counts on in minutes (`104:36`). */
function seconds(stamp: string): number | null {
    const long = /^(\d{3}):(\d{2})$/.exec(stamp);
    return long ? Number(long[1]) * 60 + Number(long[2]) : parseClock(stamp);
}

function prove(ix: Index, rawQuote: unknown, times: unknown, owner = ''): Proof | null {
    if (typeof rawQuote !== 'string' || ix.lines.length === 0) return null;
    // The model may copy a line with its stamp and speaker: those are not words anyone said.
    let said = rawQuote.normalize('NFC').replace(/\[(?:\d+:\d{1,2}|\d{1,3}):\d{2}\]/g, ' ').replace(/\s+/g, ' ').trim();
    for (const label of ix.labels) said = said.split(`${label}: `).join(' ').trim();
    if (said === '' || said.length > MAX_QUOTE) return null;
    const pieces = said.split(/…|\.{3,}/).map((s) => fold(s).text).filter((s) => s !== '');
    if (pieces.length === 0 || pieces.length > MAX_PIECES) return null;
    const words = (s: string): number => s.split(' ').reduce((n, w) => n + (UNSPACED.test(w) ? w.length / 2 : 1), 0);
    if (pieces.some((s) => words(s) < 2)) return null;
    const short = pieces.reduce((n, s) => n + words(s), 0) < MIN_WORDS;
    if (short && pieces.length > 1) return null;

    const stated = list(typeof times === 'string' ? [times] : times)
        .map((t) => (typeof t === 'string' ? seconds((t.match(STAMP)?.[0] ?? '').replace(/[[\]]/g, '')) : null)).find((t) => t !== null) ?? null;
    const distance = (line: number): number => (stated === null ? 0 : Math.abs(ix.lines[line].at - stated));

    const rawEnd = (foldedEnd: number): number => {
        const p = ix.folded.from[foldedEnd - 1];
        return p + ((ix.raw.codePointAt(p) ?? 0) > 0xffff ? 2 : 1);
    };
    const wholeSentence = (s: number, e: number): boolean => {
        const [first, last] = [at(ix.start, s), at(ix.start, e - 1)];
        if (ix.lines.slice(first, last + 1).some((l) => l.speaker !== ix.lines[first].speaker)) return false;
        const before = ix.raw.slice(ix.rawStart[first], ix.folded.from[s]).trimEnd();
        const after = /^[^\n]*/.exec(ix.raw.slice(rawEnd(e)))?.[0].trimStart() ?? '';
        // Where a line ends without a full stop, the same person may go on in the next one: "I will / not take this on."
        const runsOn = (i: number, j: number): boolean => ix.lines[i] !== undefined && ix.lines[j] !== undefined && ix.lines[i].speaker === ix.lines[j].speaker;
        return (before === '' ? !runsOn(first - 1, first) || SENTENCE_END.test(ix.lines[first - 1].text.trimEnd()) : SENTENCE_END.test(before))
            && (after === '' ? !runsOn(last, last + 1) : /^[.!?…。！？]/.test(after));
    };
    const endOf = (line: number): number => (line + 1 < ix.start.length ? ix.start[line + 1] : ix.folded.text.length);
    const linesNear = (time: number, window: number): number[] => ix.lines.map((l, i) => (Math.abs(l.at - time) <= window ? i : -1)).filter((i) => i >= 0);
    /** The quote in the lines around `time` */
    const around = (time: number): Place | null => {
        const near = linesNear(time, WINDOW_S);
        if (near.length === 0) return null;
        return nearestPlace(ix, pieces, ix.start[near[0]], endOf(near[near.length - 1]), distance);
    };
    /** Every line near `time` with the short answer as a sentence of its own. Twice in one line is one place: same person, same time. */
    const answers = (time: number): Place[] => linesNear(time, SHORT_WINDOW_S).map((i) => nearestPlace(ix, pieces, ix.start[i], endOf(i), () => 0, wholeSentence)).filter((p) => p !== null);
    /** "I will." may be said twice within seconds: then the one at the very time counts, and when that is not a single one, none does. */
    const answerAt = (time: number): Place | null => {
        let found = answers(time);
        if (found.length > 1) found = found.filter((p) => Math.floor(ix.lines[p.line].at) === time);
        else if (found.length === 0 && time < 3600) {
            // A model leaves out the hour of a late time. Only when a single place in the later hours fits is it clear which one was meant.
            for (let t = time + 3600; t <= ix.lines[ix.lines.length - 1].at + SHORT_WINDOW_S; t += 3600) found.push(...answers(t));
        }
        return found.length === 1 ? found[0] : null;
    };

    // "Dora will do / the north bed": too short and no whole sentence, but it names the one the task is for, and nothing near says no
    const namingOwner = (time: number): Place | null => {
        const who = fold(owner.split(/[\s,]+/)[0] ?? '').text;
        if (who.length < 3 || !pieces[0].split(' ').includes(who)) return null;
        const found = linesNear(time, SHORT_WINDOW_S).map((i) => nearestPlace(ix, pieces, ix.start[i], endOf(i), () => 0)).filter((p) => p !== null);
        const next = found.length === 1 ? `${ix.lines[found[0].line].text} ${ix.lines[found[0].line + 1]?.text ?? ''}` : '';
        return found.length === 1 && !/\b(?:not|never|no|cannot)\b|n['’]t\b/i.test(next) ? found[0] : null;
    };

    let hit: Place | null;
    if (short) hit = stated === null ? null : answerAt(Math.floor(stated)) ?? namingOwner(Math.floor(stated));
    else hit = (stated === null ? null : around(stated)) ?? nearestPlace(ix, pieces, 0, ix.folded.text.length, distance);
    if (!hit) return null;

    const quote = hit.spans.map(([s, e]) => ix.raw.slice(ix.folded.from[s], rawEnd(e)).replace(/\s+/g, ' ')).join(' … ').slice(0, MAX_QUOTE);
    const line = ix.lines[hit.line];
    const oneVoice = ix.lines.slice(hit.line, at(ix.start, hit.end - 1) + 1).every((l) => l.speaker === line.speaker);
    return {
        quote, at: formatClock(line.at), line: hit.line, from: hit.start, to: hit.end, ...(line.speaker ? { speaker: line.speaker } : {}),
        context: !oneVoice ? '' : sentences(ix.raw, ix.folded.from[hit.start], rawEnd(hit.end), ix.rawStart[hit.line]),
    };
}

/** The sentences `[from, to)` stands in, not reaching before its own line. */
function sentences(raw: string, from: number, to: number, lineStart: number): string {
    let s = from;
    while (s > lineStart && !/[.!?\n]/.test(raw[s - 1])) s--;
    let e = to;
    while (e < raw.length && raw[e] !== '\n' && !/[.!?]/.test(raw[e])) e++;
    if (e < raw.length && raw[e] !== '\n') e++;
    return raw.slice(s, e).trim();
}

// ---- who the words speak for ---------------------------------------------------------------------------------------------------

const LABEL_SUFFIX = /\s*\((?:speaker|participant|guest|voice)\s*\d+\)$/i;
/** The name in a label: `Anna (Speaker 2)` is Anna; `Speaker 2` is nobody. */
const nameOf = (label: string | undefined): string => {
    const n = (label ?? '').replace(LABEL_SUFFIX, '').trim();
    return /^(?:speaker|participant|guest|voice)\s*\d*$/i.test(n) ? '' : n;
};
const key = (s: string): string => fold(s.normalize('NFC')).text;
const first = (name: string): string => key(name).split(' ')[0] ?? '';

/** Same person: the same name, or a first name that only one of the people has. */
function same(a: string, b: string, people: readonly string[]): boolean {
    const [x, y] = [key(a), key(b)];
    if (x === '' || y === '') return false;
    if (x === y) return true;
    if (x.includes(' ') && y.includes(' ')) return false;
    return first(a) === first(b) && new Set(people.map(key).filter((p) => p.split(' ')[0] === first(a) && p.includes(' '))).size <= 1;
}

/** A refusal, a doubt or a withdrawal anywhere in the sentences makes them no ground at all. */
const DOUBT = /\b(?:not|never|no|nor|cannot|unless|instead|maybe|perhaps|might|if)\b|n['’]t\b/i;
/** Someone else's words being told */
const TOLD = /\b(?:said|says|say|told|tells|asked|asks|thought|promised|wrote)\b|["“”«»]/i;
// English only. Other languages simply never match, so they stay `unclear` until they have rules of their own.
const PROMISE = /\bI(?:['’]ll| will| shall|['’]m going to| am going to)\s+(?!(?:see|think|say|admit|try to remember)\b)(?!be\b(?!\s+\w+ing\b))\w+/i;

/** A request put to someone */
const REQUEST = /\b(?:can|could|would|will) you\b|\bplease\b/i;
/** The words themselves take the task on or ask someone for it */
export const commits = (e: ActionEvidence): boolean => e.ownerGround !== 'unclear' || (e.quote !== undefined && !DOUBT.test(e.quote) && (PROMISE.test(e.quote) || REQUEST.test(e.quote)));

/** Somebody else who will do something in the same words: then the promise may be about another task. A name nobody listed counts too. */
const OTHERS_WILL = /\b(?:you|he|she|they|we|somebody|someone)(?:['’]ll| will| shall|['’]re going to| are going to|['’]s going to| is going to)\b/i;
const othersWill = (words: string, who: string, people: readonly string[]): boolean => OTHERS_WILL.test(words)
    || [...words.matchAll(/(?<![\p{L}\p{N}])(\p{Lu}[\p{L}-]+)(?:['’]ll| will| shall)(?![\p{L}\p{N}])/gu)].some((m) => first(m[1]) !== first(who))
    || people.some((p) => !same(p, who, people) && first(p) !== '' && new RegExp(`(?<![\\p{L}\\p{N}])(?:${escapeRegExp(p)}|${escapeRegExp(p.trim().split(/\s+/)[0])})(?:['’]ll| will| shall| can| should| must|['’]s going to| is going to)(?![\\p{L}\\p{N}])`, 'iu').test(words));

/** Something hoped for, not asked of anyone, with or without a day: "it would be nice if…", "I wish…" */
const WISH = /\b(?:would be (?:nice|lovely|cool)\b|would be (?:great|good) if (?:I|we)\b|I wish\b|in an ideal world\b)/i;
const ASKS_YOU = /\bif you (?:could|would|can)\b/i;
const isWish = (quote: string): boolean => WISH.test(quote) && !PROMISE.test(quote) && !REQUEST.test(quote) && !ASKS_YOU.test(quote);

/** A decision whose own words say it was only put forward, and not that it was agreed */
const PUT_FORWARD = /^(?:it (?:was|is) )?(?:proposed|suggested|recommended)\b/i;
/** "Ben proposed to…": who put it forward, then the words for it, at the start; "the supplier Ben recommended to…" further in is not it */
const PUT_BY = /^(?:\p{Lu}[\p{L}'-]* ){1,2}(?:proposed|suggested|recommended) (?:that|to|not)\b/u;
export const onlyPutForward = (text: string): boolean => (PUT_FORWARD.test(text) || PUT_BY.test(text)) && !/\b(?<!not )(?<!never )(?<!not yet )(?:agreed|approved|accepted|decided|confirmed|adopted)\b/i.test(text);

/** Who the proven words speak for. Worked out here, not by the model; only the positive rules count, everything else is `unclear`. */
export function ownerGround(context: string, owner: string, speaker: string | undefined, confirmed: boolean, people: readonly string[], quote = ''): OwnerGround {
    const who = owner.trim();
    if (who === '' || /^(?:tbc|tbd|unassigned|unknown)$/i.test(who) || DOUBT.test(context) || TOLD.test(context)) return 'unclear';
    const by = nameOf(speaker);
    // The promise in the very words, else the one in the sentences around them
    const words = context !== '' && PROMISE.test(quote) ? quote : context;
    if (confirmed && by !== '' && same(by, who, people) && PROMISE.test(words) && !othersWill(words, who, people)) return 'promised';

    if (by !== '' && same(by, who, people)) return 'unclear';
    const name = `(?:${[...new Set([who, who.split(/\s+/)[0]])].map(escapeRegExp).join('|')})`;
    const toOwner = [
        new RegExp(`^(?:(?:so|ok|okay|hey|and|then|well),?\\s+)*${name}\\s*,?\\s+(?:please|(?:can|could|would|will) you)(?=\\s)`, 'iu'),
        new RegExp(`^(?:(?:so|ok|okay|hey|and|then|well),?\\s+)*(?:can|could|would|will) you\\s.*,\\s*(?:please,?\\s*)?${name}\\s*[?.!]?$`, 'iu'),
    ];
    for (const s of context.match(/[^.!?]+[.!?]*/g) ?? []) {
        if (!toOwner.some((re) => re.test(s.trim()))) continue;
        const spoken = ` ${key(s)} `;
        const other = people.some((p) => !same(p, who, people) && first(p) !== '' && (spoken.includes(` ${first(p)} `) || spoken.includes(` ${key(p)} `)));
        if (!other) return 'asked';
    }
    return 'unclear';
}

// ---- a person named for the task -------------------------------------------------------------------------------------------------

/** Capitalised within a sentence, but no person */
const NO_PERSON = /^(?:mon|tues|wednes|thurs|fri|satur|sun)day$|^(?:january|february|march|april|may|june|july|august|september|october|november|december)$/i;
const CAPITAL = String.raw`\p{Lu}[\p{L}\p{M}-]+`;
const WILL = String.raw`(?:['’]ll|\s+will|\s+shall|['’]s\s+going\s+to|\s+is\s+going\s+to)`;
/** "Maria will prepare": something to do, not a state or a guess */
const NAMED_WILL = new RegExp(`(?<![\\p{L}\\p{N}'’-])(${CAPITAL}(?:[ ]${CAPITAL}){0,3})${WILL}\\s+(?!(?:be\\b(?!\\s+\\w+ing\\b)|(?:have|need|know|see|want|like|get|think|come|love|agree|stay|remain|become|probably|likely|hopefully)\\b))\\p{Ll}`, 'gu');
/** Before the name: someone else with them, a condition, an opinion, or an article, which no person has */
const NOT_PLAIN = /\b(?:the|an?|our|your|their|his|her|my|and|or|if|when|whether|until|unless|before|after|once|while|what|which|who|how|why|where|think|thought|hope|guess|believe|suppose|assume)\s+$/i;
/** Someone else does something in the same sentences; "and we'll go through it" is everybody. */
const ALSO_WILL = /\b(?:I|you|he|she|they|somebody|someone)(?:['’]ll| will| shall|['’]m going to| am going to|['’]re going to| are going to|['’]s going to| is going to)\b/i;

interface Heard { people: readonly string[]; raw: string; isName: (word: string) => boolean; /** every whole name the talk has with this first name */ wholeNames: (first: string) => readonly string[] }

/** A word is a name when the talk has it with a capital inside a sentence and never without one. */
function heard(ix: Index, all: readonly string[]): Heard {
    const people = all.map(nameOf).filter((p) => p !== '');
    const inside = new Set((ix.raw.match(new RegExp(`(?<=[\\p{L}\\p{N},;][ ])${CAPITAL}`, 'gu')) ?? []).map(key));
    const small = new Set((ix.raw.match(/(?<![\p{L}\p{N}'’-])\p{Ll}[\p{L}\p{M}-]+/gu) ?? []).map(key));
    const known = new Set(people.flatMap((p) => key(p).split(' ')));
    const isName = (w: string): boolean => /^\p{Lu}/u.test(w) && (known.has(key(w)) || (!NO_PERSON.test(w) && inside.has(key(w)) && !small.has(key(w))));
    const whole = new Map<string, Set<string>>();
    for (const m of ix.raw.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(${CAPITAL})(?=[ ](${CAPITAL}))`, 'gu'))) {
        if (!isName(m[2])) continue;
        const there = whole.get(key(m[1])) ?? new Set<string>();
        whole.set(key(m[1]), there.add(`${key(m[1])} ${key(m[2])}`));
    }
    return { people, raw: ` ${ix.folded.text} `, isName, wholeNames: (name) => [...(whole.get(name) ?? [])] };
}

/** The person a spoken name means: someone of the meeting, or the name as it was said. Null when it can be more than one. */
function personOf(name: string, h: Heard): string | null {
    if (key(name).includes(' ')) return h.people.find((p) => key(p) === key(name)) ?? name;
    const alike = h.people.filter((p) => first(p) === first(name));
    // A person without a surname in the list may be the one whose surname was said; two entries in the list are two people.
    if (new Set(alike.map(key)).size > 1 || new Set([...alike.map(key).filter((p) => p.includes(' ')), ...h.wholeNames(key(name)).filter((n) => !alike.some((p) => key(p).startsWith(`${n} `)))]).size > 1) return null;
    return alike[0] ?? name;
}

/** The one name that the words give the task to ("Maria will prepare the slides"); '' when they do not say it plainly. English only. */
function namedFor(words: string, h: Heard): string {
    if (DOUBT.test(words) || TOLD.test(words) || ALSO_WILL.test(words) || words.includes('?')) return '';
    const names: string[] = [];
    for (const m of words.matchAll(NAMED_WILL)) {
        // A department in capitals ("HQS will close it") is no person who promises
        if (/^\p{Lu}{2,}$/u.test(m[1])) continue;
        // "On Monday Maria will": only the name counts
        const said = m[1].split(' ');
        let from = said.length;
        while (from > 0 && h.isName(said[from - 1])) from--;
        if (from === said.length) return '';
        const before = `${words.slice(0, m.index)}${said.slice(0, from).map((w) => `${w} `).join('')}`;
        if (NOT_PLAIN.test(before)) return '';
        names.push(said.slice(from).join(' '));
    }
    return new Set(names.map(key)).size === 1 ? names[0] : '';
}

const SEVERAL = /[,/&+]|\s(?:and|or)\s/i;
/**
 * Who does it. The person the words name comes before the answer's owner, also when they were not there; a surname nobody said is left
 * out. `open`: it is not clear who is meant, or the words and the answer name different people, so the note says to check it.
 * Only plain words change the answer ("Maria will prepare"). Whether "I asked Maria" gives her the task depends on the rest of the talk, which the model read.
 */
function settleOwner(given: string, proof: Proof | null, h: Heard): { owner: string; open: boolean; named: boolean } {
    const as = (owner: string, open = false, named = false): { owner: string; open: boolean; named: boolean } => ({ owner, open, named });
    const asked = nameOf(given);
    const said = proof ? namedFor(proof.context, h) : '';
    if (said !== '') {
        const person = personOf(said, h);
        if (person === null) return as('', true);
        if (isNobody(given) || key(asked) === key(person)) return as(isNobody(given) ? person : given, false, true);
        const agrees = !SEVERAL.test(asked) && first(asked) === first(person) && !(key(asked).includes(' ') && key(person).includes(' '));
        // The answer may know the surname from elsewhere in the talk.
        return as(agrees && key(asked).includes(' ') && h.raw.includes(` ${key(asked)} `) ? given : person, !agrees, true);
    }
    // Someone of the meeting, several people or a department: that is the answer's to say.
    const words = asked.split(/\s+/);
    if (isNobody(given) || h.people.some((p) => key(p) === key(asked)) || !words.every((w) => /^\p{Lu}[\p{L}\p{M}.'’-]*$/u.test(w))) return as(given);
    const speaker = nameOf(proof?.speaker);
    if (speaker !== '' && first(speaker) === first(asked)) return as(given);
    if (!h.isName(words[0])) return as(given);
    if (words.length === 1) { const person = personOf(asked, h); return person === null ? as('', true) : as(given); }
    return as(h.raw.includes(` ${key(asked)} `) || !h.raw.includes(` ${key(words[0])} `) || h.people.some((p) => first(p) === first(asked)) ? given : words[0]);
}

// ---- settling ------------------------------------------------------------------------------------------------------------------

const confidence = (v: unknown): 'high' | 'medium' | 'low' => (v === 'high' || v === 'low' ? v : 'medium');
const agendaRef = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

/** Objects only, and text where text belongs: the validator and the renderer read these fields without asking. */
function cleanList<T>(v: unknown, texts: readonly string[]): T[] {
    return list(v).filter(isRecord).filter((o) => str(o.text ?? o.name) !== '').map((o) => {
        const out: Record<string, unknown> = { ...o };
        for (const k of ['id', 'text', 'name', ...texts]) if (k in out && typeof out[k] !== 'string') out[k] = typeof out[k] === 'number' ? String(out[k]) : '';
        return out as T;
    });
}

function cleanJson(o: Record<string, unknown>): MinutesJSON {
    const texts = ['owner', 'impact', 'mitigation', 'reason', 'role', 'organisation', 'confidence'];
    const metadata = isRecord(o.metadata) ? { ...o.metadata } : {};
    for (const k of ['title', 'date', 'start_time', 'end_time', 'timezone', 'chair', 'minute_taker', 'location', 'meeting_context', 'output_audience', 'confidentiality_level']) {
        if (typeof metadata[k] !== 'string') metadata[k] = '';
    }
    if (typeof metadata.quorum_present !== 'boolean') metadata.quorum_present = null;
    return {
        metadata: metadata as unknown as MinutesJSON['metadata'],
        participants: cleanList(o.participants, texts),
        agenda: list(o.agenda).filter((a): a is string => typeof a === 'string'),
        decisions: [],
        actions: [],
        risks: cleanList(o.risks, texts),
        notable_points: cleanList(o.notable_points, texts),
        open_questions: cleanList(o.open_questions, texts),
        deferred_items: cleanList(o.deferred_items, texts),
        ...(isRecord(o.gtd_processing) ? { gtd_processing: o.gtd_processing as unknown as MinutesJSON['gtd_processing'] } : {}),
    };
}

function readSubjects(v: unknown): { purpose?: string; subjects: MeetingSubject[] } {
    if (!isRecord(v)) return { subjects: [] };
    const seen = new Set<string>();
    const subjects: MeetingSubject[] = [];
    for (const s of list(v.subjects).filter(isRecord)) {
        const id = str(s.id);
        const title = str(s.title);
        if (id === '' || title === '' || seen.has(id)) continue;
        seen.add(id);
        const ended = str(s.ended);
        subjects.push({ id, title, ...(s.kind === 'decision' || s.kind === 'problem' || s.kind === 'goal' ? { kind: s.kind } : {}), ...(ended ? { ended } : {}) });
    }
    const purpose = str(v.purpose);
    return { ...(purpose ? { purpose } : {}), subjects };
}

/**
 * Where an action goes. The model's word alone never takes a commitment off the list: apart is only what it calls exactly `small`, what
 * serves nothing, has no time and belongs to a named other person. What I took on, what has a time (`due`: a day, or the words that were
 * said) and what nobody took on stay actions.
 */
export const isSmall = (a: Record<string, unknown>, owner: string, due: string, myNames: readonly string[] = []): boolean =>
    a.weight === 'small' && (a.serves === '' || (Array.isArray(a.serves) && a.serves.length === 0))
    && due === '' && !isNobody(owner) && !isMyName(owner, myNames);

/** `unowned`: the meeting said it must be done and nobody took it on. */
/** A point has no owner field of its own, so the words say that the work is going on and whose it is */
export const underwayText = (text: string, owner: string, due = ''): string => {
    const who = [owner && !/^tbc$/i.test(owner) ? owner : '', /^\d{4}-\d{2}-\d{2}$/.test(due) ? `due ${due}` : ''].filter((x) => x !== '').join(', ');
    return `Under way: ${text}${who ? ` (${who})` : ''}`;
};

type ItemState = ActionState | 'unowned' | 'proposed' | 'underway' | 'withdrawn' | 'done';
/** Which state stands when the same item, from the same words, came back with two: taken back wins, a mere idea loses, and "done" loses
 * to an open task, since a task listed once too often is struck out and a lost one is not seen. */
const STRENGTH: Record<ItemState, number> = { proposed: 0, underway: 1, done: 2, unowned: 3, agreed: 4, waiting: 5, withdrawn: 6 };
/** A missing or unknown state is null. The item is then listed like an agreed one and named in `unstated`: one too many is seen and struck out, a missed one is not seen. */
const stateOf = (v: unknown): ItemState | null => {
    const s = str(v).toLowerCase();
    return Object.prototype.hasOwnProperty.call(STRENGTH, s) ? s as ItemState : null;
};

interface Candidate { item: Record<string, unknown>; text: string; owner: string; /** a day, or '' */ due: string; state: ItemState; stated: boolean; small: boolean; proof: Proof | null; ownerOpen: boolean; /** a time was said that is no day */ dueSaid: boolean }

const DAY = /(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g;
/**
 * The day of an action, also out of "2026-12-19 (Saturday)". A note can hold one day only, so a time that is none ("Friday", two days)
 * gives `words`: they go behind the text, because a time that was said must not get lost in silence.
 */
function dueOf(item: Record<string, unknown>, meeting?: string): { day: string; words: string } {
    const said = str(item.due_date);
    const days = [...new Set(said.match(DAY) ?? [])];
    let day = days.length === 1 ? dueFor(days[0], meeting) ?? '' : '';
    // A day picked inside a loose period is no day that was said
    const loose = day !== '' ? looseTimeOf(str(item.quote)) : '';
    // A period, or no time at all, written as the month's edge: no day, and nothing was said that could be written instead
    const unsaid = day !== '' && str(item.quote) !== '' && unsaidEdgeDay(day, `${str(item.quote)} ${str(item.text)}`, meeting);
    if (loose !== '' || unsaid) day = '';
    const words = day !== '' || (unsaid && loose === '') ? '' : loose !== '' ? loose : said.replace(/\b(?:date|day)?\s*(?:tbc|tbd)\b/gi, '').replace(/\(\s*\)/g, '').trim();
    return { day, words: /[\p{L}\p{N}]/u.test(words) && !/^(?:none|unknown|n\/a|null)$/i.test(words) ? words : '' };
}
const withWords = (text: string, words: string): string =>
    (words === '' || ` ${key(text)} `.includes(` ${key(words)} `) ? text : `${text.replace(/[.\s]+$/, '')} (${words})`);
/** Two items of one wording, owner and line are still two when they have other dates, or other states from other words ("not Monday; I'll send it Friday"). */
function sameItem(a: Candidate, b: Candidate): boolean {
    if (a.due !== '' && b.due !== '' && a.due !== b.due) return false;
    return a.state === b.state || !a.proof || !b.proof || (a.proof.from < b.proof.to && b.proof.from < a.proof.to);
}

/** The usable items of a list with their proof. The same words for the same owner from the same line are one, whatever order they came in. */
function candidates(ix: Index, v: unknown, counts: SettledMinutes['counts'], o: { decisions?: true; myNames?: readonly string[]; people?: readonly string[]; day?: string } = {}): Candidate[] {
    const out: Candidate[] = [];
    const byTwin = new Map<string, number[]>();
    const names = o.decisions ? null : heard(ix, o.people ?? []);
    for (const item of list(v)) {
        const said = isRecord(item) ? str(item.text) : '';
        if (!isRecord(item) || said === '') { counts.unusable++; continue; }
        const given = stateOf(item.state);
        // A decision that nobody owns is no state of a decision.
        let state = o.decisions && (given === 'unowned' || given === 'underway') ? null : given;
        const due = dueOf(item, o.day);
        const text = o.decisions ? said : withWords(said, due.words);
        const proof = prove(ix, item.quote, item.source_timecodes, str(item.owner));
        const who = names ? settleOwner(state === 'unowned' ? '' : str(item.owner), proof, names) : { owner: str(item.owner), open: false, named: false };
        if (who.named && state === 'unowned') state = 'agreed';
        const owner = who.owner;
        const next: Candidate = {
            item, text, owner, due: due.day, state: state ?? 'agreed', stated: state !== null, small: isSmall(item, owner, due.day || due.words, o.myNames),
            proof, ownerOpen: who.open, dueSaid: due.words !== '',
        };
        const twin = next.proof ? `${key(text)}|${key(next.owner || 'TBC')}|${next.proof.line}` : null;
        const alike = twin === null ? [] : byTwin.get(twin) ?? [];
        const was = alike.find((i) => sameItem(out[i], next));
        if (was === undefined) {
            if (twin !== null) byTwin.set(twin, [...alike, out.length]);
            out.push(next);
            continue;
        }
        counts.joined++;
        const there = out[was];
        const stronger = STRENGTH[next.state] - STRENGTH[there.state];
        if (stronger > 0 || (stronger === 0 && there.small && !next.small)) out[was] = next;
        // Said once is said.
        if (stronger === 0 && (next.stated || there.stated)) out[was] = { ...out[was], stated: true };
    }
    return out;
}

/** `raw` is the model's answer as read. Never throws; what is not usable is left out or repaired, and counted. */
export function settleEvidence(raw: unknown, lines: readonly TranscriptLine[], opts: EvidenceOptions = {}): SettledMinutes {
    const o = isRecord(raw) ? raw : {};
    const ix = buildIndex(lines);
    const json = cleanJson(o);
    const { purpose, subjects } = readSubjects(o.understanding);
    const people = [...new Set([...(opts.participants ?? []), ...lines.map((l) => nameOf(l.speaker))].map((p) => p.trim()).filter((p) => p !== ''))];
    const out: SettledMinutes = {
        json, evidence: {}, decisionTimes: {}, apart: { small: [], proposed: [], dropped: [], open: [], later: [] }, unproven: [], unstated: [], ownerOpen: [], ...(purpose ? { purpose } : {}), subjects,
        counts: { read: list(o.actions).length, main: 0, small: 0, proposed: 0, dropped: 0, joined: 0, unproven: 0, unusable: 0 },
    };
    const notes = opts.notes ?? [];
    const notesIx = notes.length > 0 ? buildIndex(notes.map((n) => ({ at: 0, text: n.text }))) : null;
    /**
     * Where an item's words stand, one rule for every list: the transcript first (`proof`, already looked up there), the notes only when
     * the words are not in it. Words in both belong to the meeting.
     */
    const sourceOf = (proof: Proof | null, quote: unknown): Provenance => {
        if (proof) return { from: 'transcript', proof };
        const p = notesIx ? prove(notesIx, quote, null) : null;
        return p ? { from: 'notes', note: notes[p.line] } : { from: 'unproven' };
    };
    const noted: NotedLater[] = [];
    const added: Record<string, string> = {};
    /** The part the model gave an item, only when the parts were asked */
    const partOf = (item: Record<string, unknown>): { part?: string } => { const id = opts.parts ? str(item.part).trim() : ''; return id !== '' ? { part: id } : {}; };
    const aside = (where: SetApart[], text: string, owner: string, proof: Proof | null, ref: unknown = null, from: Record<string, unknown> = {}): void => {
        const agenda = agendaRef(ref);
        where.push({ text, ...(owner && !/^tbc$/i.test(owner) ? { owner } : {}), ...(proof ? { at: proof.at } : {}), ...(agenda !== null && agenda > 0 ? { agenda } : {}), ...partOf(from) });
    };

    const later: Array<{ text: string; note: NoteSource; about: string; unknown?: boolean; quote: unknown }> = [];
    /** The ids these minutes give what an added line may be about, by the id the model gave it: decisions, open questions, risks, ideas */
    const idOf = new Map<string, string>();
    const nameAs = (given: unknown, id: string): void => { const k = str(given); if (k !== '' && !idOf.has(k)) idOf.set(k, id); };
    for (const { item: a, text, owner, due, state, stated, small, proof, ownerOpen, dueSaid } of candidates(ix, o.actions, out.counts, { myNames: opts.myNames ?? [], people, day: opts.day })) {
        // Notes never make an action: words found only in them make a line of what the person added.
        const source = sourceOf(proof, a.quote);
        if (source.from === 'notes') { later.push({ text, note: source.note, about: '', quote: a.quote }); continue; }
        const confirmed = proof?.speaker !== undefined && (opts.confirmedSpeakers?.has(proof.speaker) ?? false);
        const ground = proof ? ownerGround(proof.context, owner, proof.speaker, confirmed, people, proof.quote) : 'unclear';
        // A wish is no task, whatever the reading calls it (layouts in levels)
        const wished = opts.levels === true && !!proof && (state === 'agreed' || state === 'unowned') && isWish(proof.quote);
        // Called an idea, but the owner's own words promise it: it stays, and is named as not clearly agreed.
        const promisedIdea = state === 'proposed' && ground === 'promised';
        // Work already going on is no new task: it is told among the points, unless the owner's own words promise something.
        if (state === 'underway' && ground !== 'promised') {
            json.notable_points.push({ id: `N${json.notable_points.length + 1}`, agenda_item_ref: agendaRef(a.agenda_item_ref), text: underwayText(text, owner, due), confidence: confidence(a.confidence), ...partOf(a) } as MinutesJSON['notable_points'][number]);
            continue;
        }
        // Done while the meeting sat: no task, and not dropped. A small one (a link sent) is housekeeping and is not told at all.
        // A promise, or a thing with a day, stays a task whatever the state says. Only the short page asks for "done".
        // Done there and then ("I'll do it immediately"): a small one with no later day is over, promise or not
        const said = proof?.quote ?? '';
        const atOnce = str(a.weight) === 'small' && (!due || (opts.day !== undefined && due <= opts.day))
            && /\b(?:immediately|right now|as we speak)(?:\s+now)?[\s.!…]*$/i.test(said)
            // "immediately after the call", "as soon as we hang up": a promise for later
            && !/\b(?:after|as soon as|once|when|afterwards)\b/i.test(said) && !/\b(?:not|never|cannot)\b|n['’]t\b/i.test(said);
        const done = state === 'done' && opts.levels === true && (atOnce || (ground !== 'promised' && !due));
        if (done) {
            if (str(a.weight) !== 'small') json.notable_points.push({ id: `N${json.notable_points.length + 1}`, agenda_item_ref: agendaRef(a.agenda_item_ref), text: `${text.replace(/[.\s]+$/, '')} (done in the meeting)`, confidence: confidence(a.confidence), ...partOf(a) } as MinutesJSON['notable_points'][number]);
            continue;
        }
        const idea = state === 'proposed' || wished;
        if (state === 'withdrawn' || (idea && !promisedIdea)) {
            aside(idea ? out.apart.proposed : out.apart.dropped, text, owner, proof, a.agenda_item_ref, a);
            if (idea) nameAs(a.id, `O${out.apart.proposed.length}`);
            continue;
        }
        if (small && !promisedIdea) { aside(out.apart.small, text, owner, proof, a.agenda_item_ref, a); continue; }
        const id = `A${json.actions.length + 1}`;
        const action: Action = {
            id, agenda_item_ref: agendaRef(a.agenda_item_ref), text, owner: owner || 'TBC', due_date: due || 'TBC', status: str(a.status) || 'new',
            confidence: confidence(a.confidence), source_timecodes: proof ? [proof.at] : [], ...partOf(a),
        };
        json.actions.push(action);
        const subject = subjects.find((s) => s.id === str(a.serves) || (Array.isArray(a.serves) && str(a.serves[0]) === s.id))?.id;
        const result = str(a.result);
        out.evidence[id] = {
            state: state === 'waiting' ? 'waiting' : 'agreed',
            ownerGround: state === 'waiting' ? 'unclear' : ground,
            ...(proof ? { quote: proof.quote, at: proof.at, ...(proof.speaker ? { speaker: proof.speaker, speakerConfirmed: confirmed } : {}) } : {}),
            ...(subject ? { subject } : {}), ...(result ? { result } : {}),
            ...(opts.levels && dueSaid ? { dueSaid: true as const } : {}),
            ...(opts.levels && (a.awaited === true || str(a.awaited).toLowerCase() === 'yes') ? { awaited: true as const } : {}),
        };
        if (!proof) out.unproven.push(id);
        if (!stated || promisedIdea || (state === 'done' && opts.levels !== true)) out.unstated.push(id);
        if (ownerOpen) out.ownerOpen.push(id);
    }


    for (const { item: d, text, owner, state, stated, proof } of candidates(ix, o.decisions, out.counts, { decisions: true, day: opts.day })) {
        // Before its state: a decision found only in the notes is no state of the meeting's. Proposed or taken back there, it is a line of
        // what the person added; agreed there, it stands marked as added.
        const source = sourceOf(proof, d.quote);
        if (source.from === 'notes' && (state === 'proposed' || state === 'withdrawn')) { later.push({ text, note: source.note, about: '', quote: d.quote }); continue; }
        const putForward = state === 'proposed' || (opts.levels === true && state !== 'withdrawn' && onlyPutForward(text));
        if (putForward || state === 'withdrawn') {
            aside(putForward ? out.apart.proposed : out.apart.dropped, text, owner, proof, d.agenda_item_ref, d);
            if (putForward) nameAs(d.id, `O${out.apart.proposed.length}`);
            continue;
        }
        const id = `D${json.decisions.length + 1}`;
        nameAs(d.id, id);
        if (source.from === 'notes') added[id] = source.note.day;
        const said = str(d.due_date);
        const day = dueFor(said, opts.day);
        // A day that cannot be meant leaves the date, not the note.
        const refused = day === undefined && validDue(said) !== undefined;
        const decision: Decision = {
            id, agenda_item_ref: agendaRef(d.agenda_item_ref), text: refused ? withWords(text, said) : text, owner, due_date: refused ? '' : day ?? said, verbatim_quote: str(d.verbatim_quote),
            confidence: confidence(d.confidence), source_timecodes: proof ? [proof.at] : [], ...partOf(d),
        };
        json.decisions.push(decision);
        if (proof) out.decisionTimes[id] = proof.at;
        if (d.made === 'elsewhere') (out.announced ??= []).push(id);
        if (!stated) out.unstated.push(id);
    }

    // The same rule for open questions and risks: words found only in the notes are no item of the meeting's but a line the person added.
    // A risk gives no quote, so it stays as the meeting's, as before.
    const meetings = <T extends { id?: unknown; text?: unknown }>(items: readonly T[], letter: string): Array<{ item: T; proof: Proof | null }> => {
        const kept: Array<{ item: T; proof: Proof | null }> = [];
        for (const item of items) {
            const raw = item as unknown as Record<string, unknown>;
            const proof = prove(ix, raw.quote, raw.source_timecodes);
            const source = sourceOf(proof, raw.quote);
            if (source.from === 'notes') { if (str(item.text) !== '') later.push({ text: str(item.text), note: source.note, about: '', quote: raw.quote }); continue; }
            kept.push({ item, proof });
            nameAs(item.id, `${letter}${kept.length}`);
        }
        return kept;
    };
    const questions = meetings(json.open_questions, 'Q');
    json.open_questions = questions.map((q) => q.item);
    json.risks = meetings(json.risks, 'R').map((r) => r.item);
    for (const { item: q, proof } of questions) aside(out.apart.open, str(q.text), '', proof, (q as unknown as Record<string, unknown>).agenda_item_ref, q as unknown as Record<string, unknown>);
    for (const d of json.deferred_items) aside(out.apart.later, str(d.reason) ? `${str(d.text).replace(/[.\s]+$/, '')}: ${str(d.reason)}` : str(d.text), '', null, (d as unknown as Record<string, unknown>).agenda_item_ref, d as unknown as Record<string, unknown>);

    if (notesIx) {
        // What the notes added after the meeting: its words must stand in a note, and `about` must name a decision of these minutes.
        for (const n of list(o.added)) {
            const text = isRecord(n) ? str(n.text) : '';
            if (text === '' || !isRecord(n)) { out.counts.unusable++; continue; }
            const source = sourceOf(prove(ix, n.quote, n.source_timecodes), n.quote);
            // Words the meeting said are the meeting's, wherever the model put them: never an addition of the person.
            if (source.from === 'transcript') continue;
            if (source.from === 'unproven') { out.counts.unusable++; continue; }
            const about = idOf.get(str(n.about)) ?? '';
            // An id nothing here has ("D9") says the line is about something, only not about anything these minutes hold
            later.push({ text, note: source.note, about, unknown: about === '' && /^[A-Z]{1,2}-?\d+$/i.test(str(n.about)), quote: n.quote });
        }
        for (const l of later) noted.push({ text: matterOnly(l.text, l.note.text, l.quote), day: l.note.day, ...(l.about !== '' ? { about: l.about } : l.unknown ? { aboutUnknown: true as const } : {}) });
        out.added = added;
        out.noted = noted;
    }

    // A point of the agenda the reading gave back; when it gave none back, any point the reader may hold (it checks against its own agenda)
    // The points are the meeting's own agenda as the runtime read it, never the list the reply echoes back
    const agendaSaid = opts.agendaPoints ? agendaSaidOf(o.agenda_points, Math.min(opts.agendaPoints, MAX_AGENDA_SAID), lines) : [];
    if (agendaSaid.length > 0) out.agendaSaid = agendaSaid;
    if (opts.parts) {
        const end = lines.length > 0 ? lines[lines.length - 1].at : 0;
        const parts = readParts(o.parts, end);
        if (parts) out.parts = parts;
    }
    const { apart, counts } = out;
    Object.assign(counts, { main: json.actions.length, small: apart.small.length, proposed: apart.proposed.length, dropped: apart.dropped.length, unproven: out.unproven.length });
    return out;
}

/**
 * Which item each one was: same text and owner, else same text when only one is left on both sides. Items that read the same are told apart
 * by their order, and only while there are as many as before; otherwise nobody can say which one is gone, and none of them is matched.
 */
function matchItems<T extends { text: string; owner?: string }>(before: readonly T[], after: readonly T[]): Map<T, T> {
    const out = new Map<T, T>();
    const group = (all: readonly T[], k: (x: T) => string): Map<string, T[]> => {
        const m = new Map<string, T[]>();
        for (const x of all) { const there = m.get(k(x)); if (there) there.push(x); else m.set(k(x), [x]); }
        return m;
    };
    const pair = (k: (x: T) => string, b: readonly T[], a: readonly T[]): void => {
        const was = group(b, k);
        for (const [name, items] of group(a, k)) { const old = was.get(name); if (old?.length === items.length) items.forEach((x, i) => out.set(x, old[i])); }
    };
    const full = (x: T): string => JSON.stringify([key(x.text), x.owner ?? '']);
    pair(full, before, after);
    const used = new Set(out.values());
    const names = new Set(before.map(full));
    const single = (all: readonly T[]): T[] => [...group(all, (x) => key(x.text)).values()].filter((l) => l.length === 1).flat();
    pair((x) => key(x.text), single(before.filter((b) => !used.has(b))), single(after.filter((x) => !out.has(x) && !names.has(full(x)))));
    return out;
}

/**
 * Evidence again beside the items it belongs to, after a step that may have removed, changed or renumbered them (the optional audit).
 * An item keeps its evidence only while its text is the same; anything else has none, and its time goes too.
 */
export function rejoinEvidence(json: MinutesJSON, settled: SettledMinutes): SettledMinutes {
    const actionBefore = matchItems(settled.json.actions, json.actions);
    const decisionBefore = matchItems(settled.json.decisions, json.decisions);
    const evidence: Record<string, ActionEvidence> = {};
    const decisionTimes: Record<string, string> = {};
    const unproven: string[] = [];
    const unstated: string[] = [];
    const ownerOpen: string[] = [];
    // A new or changed item has no state from the reading either.
    const noteState = (id: string, was: { id: string } | undefined): void => { if (!was || settled.unstated.includes(was.id)) unstated.push(id); };
    const nextActions = json.actions.map((a) => {
        const was = actionBefore.get(a);
        const e: ActionEvidence = (was && settled.evidence[was.id]) ?? { state: 'agreed', ownerGround: 'unclear' };
        // Another owner than the words were weighed for: the words stay, the ground does not.
        evidence[a.id] = was && was.owner !== a.owner ? { ...e, ownerGround: 'unclear' } : e;
        if (e.at === undefined) unproven.push(a.id);
        noteState(a.id, was);
        if (was && was.owner === a.owner && settled.ownerOpen.includes(was.id)) ownerOpen.push(a.id);
        return { ...a, source_timecodes: e.at !== undefined ? [e.at] : [] };
    });
    const nextDecisions = json.decisions.map((d) => {
        const was = decisionBefore.get(d);
        const time = was ? settled.decisionTimes[was.id] : undefined;
        if (time !== undefined) decisionTimes[d.id] = time;
        noteState(d.id, was);
        return { ...d, source_timecodes: time !== undefined ? [time] : [] };
    });
    // What the notes added stays with the item it was about while that item is still there; else it stands on its own. Decisions and
    // risks are read from the minutes this step was given; open questions and ideas are kept apart from them, so they are all still there.
    const nowOf = new Map<string, string>();
    for (const d of json.decisions) { const was = decisionBefore.get(d); if (was) nowOf.set(was.id, d.id); }
    const riskBefore = matchItems(settled.json.risks, json.risks);
    json.risks.forEach((r, i) => { const was = riskBefore.get(r); if (was) nowOf.set(`R${settled.json.risks.indexOf(was) + 1}`, `R${i + 1}`); });
    settled.apart.open.forEach((_, i) => nowOf.set(`Q${i + 1}`, `Q${i + 1}`));
    settled.apart.proposed.forEach((_, i) => nowOf.set(`O${i + 1}`, `O${i + 1}`));
    const notesPart: Pick<SettledMinutes, 'added' | 'noted'> = settled.added === undefined && settled.noted === undefined ? {} : {
        added: Object.fromEntries(Object.entries(settled.added ?? {}).flatMap(([id, day]) => (nowOf.has(id) ? [[nowOf.get(id)!, day]] : []))),
        noted: (settled.noted ?? []).map(({ about, ...n }) => (about === undefined ? n : nowOf.has(about) ? { ...n, about: nowOf.get(about)! } : { ...n, aboutUnknown: true as const })),
    };
    return {
        ...settled, json: { ...json, actions: nextActions, decisions: nextDecisions }, evidence, decisionTimes, unproven, unstated, ownerOpen, ...notesPart,
        counts: { ...settled.counts, main: nextActions.length, unproven: unproven.length },
    };
}

/** The decisions with their time behind the text, for the rendering only: stored and returned decisions stay as they are. */
export function withDecisionTimes(json: MinutesJSON, times: Record<string, string>): MinutesJSON {
    return { ...json, decisions: json.decisions.map((d) => (times[d.id] ? { ...d, text: `${d.text} (${times[d.id]})` } : d)) };
}
