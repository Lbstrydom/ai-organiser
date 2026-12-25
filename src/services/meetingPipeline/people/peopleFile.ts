/**
 * The people file: who was at which meeting, and the answers given for meetings that wait for names. Each computer writes only its own
 * file (`aio-people-<12 hex>.md`) and reads all of them; `meetingPeople.ts` combines them. Pure.
 *
 * It is a note, because notes are what every sync service carries. The data sits as base64 inside an Obsidian comment, with a checksum, so
 * names do not turn up in search, the graph or a model's context. That is encoding, not encryption.
 */
import { Result, err, ok } from '../../../core/result';
import { isRecord } from '../../../utils/typeGuards';
import { decodeDataNote, encodeDataNote, type Sha256 } from '../dataNote';

export { isPeopleFile, peopleFileId } from '../../../core/peopleFiles';
export { canonical, type Sha256 } from '../dataNote';

export type PersonId = string;
export type MeetingId = string;
/** The id an action line carries in its note (`^aio-xxxxxx`) */
export type BlockId = string;
export type AnswerKind = 'named' | 'labels' | 'suggested' | 'planned';

export interface PersonRecord { name: string; aliases: string[]; n: number }
/** `names`: sha256 of each name and alias in lower case, never the name itself */
export interface RemovedRecord { n: number; names: string[] }
export interface MergedRecord { into: PersonId; n: number }
export interface AnswerLabel { label: string; name: string; personId?: PersonId }
export interface Answer {
    id: string;
    n: number;
    /** Every answer for this meeting that was known when this one was given */
    replaces: string[];
    kind: AnswerKind;
    /** YYYY-MM-DD */
    recorded: string;
    /** The speakers the labels belong to (`speakersHash`) */
    speakersSha256?: string;
    present: PersonId[];
    labels: AnswerLabel[];
}
export interface Suggestion { label: string; name: string; quote: string; at: number }
export interface OpenWaiting {
    n: number;
    /** Identifies this wait: a late suggestion for an earlier one is dropped */
    ask: string;
    recorded: string;
    speakersSha256: string;
    asked?: true;
    suggested?: Suggestion[];
    /** The ids of every answer seen for this meeting */
    known: string[];
}
export interface ClosedWaiting { n: number; closed: true }
export type WaitingRecord = OpenWaiting | ClosedWaiting;
/** Written by the importing computer once the note is. `speakersOf`: action id to the speaker labels its owner came from. */
export interface WrittenRecord {
    n: number;
    writeId: string;
    answers: string[];
    speakersOf: Record<BlockId, string[]>;
    /** The names each speaker's actions were filed under, oldest first */
    filed?: { label: string; names: string[] }[];
}

export interface PeopleFile {
    v: 1;
    file: string;
    people: Record<PersonId, PersonRecord>;
    removed: Record<PersonId, RemovedRecord>;
    merged: Record<PersonId, MergedRecord>;
    answers: Record<MeetingId, Answer>;
    waiting: Record<MeetingId, WaitingRecord>;
    written: Record<MeetingId, WrittenRecord>;
}

export const LIMITS = { labels: 64, people: 64, actions: 500, nameChars: 100, ids: 50 } as const;
/** No file larger than this is written: the next change goes to a new file. */
export const MAX_WRITE_CHARS = 1_000_000;
/** A larger file is refused unread. */
export const MAX_READ_BYTES = 5_000_000;

export const emptyPeopleFile = (file: string): PeopleFile => ({ v: 1, file, people: {}, removed: {}, merged: {}, answers: {}, waiting: {}, written: {} });

// ---- text form -----------------------------------------------------------------------------------------------------------------

const INTRO = 'AI Organiser keeps the people you named here. Each computer has its own file. Please don\'t edit it.';
const MARK = 'aio-people';

export const encodePeopleFile = (file: PeopleFile, sha256: Sha256): Promise<string> => encodeDataNote(MARK, INTRO, file, sha256);

/** Strict. Anything else (empty, cut off, merged into garble, a wrong checksum) is `meeting-people-unreadable`, never "no people". */
export async function decodePeopleFile(text: string, sha256: Sha256): Promise<Result<PeopleFile>> {
    if (text.length > MAX_READ_BYTES) return err('meeting-people-unreadable');
    const data = await decodeDataNote(MARK, text, sha256);
    if (!data.ok) return err('meeting-people-unreadable');
    try {
        const file = decodeShape(data.value);
        return file ? ok(file) : err('meeting-people-unreadable');
    } catch {
        return err('meeting-people-unreadable');
    }
}

// ---- shape ----------------------------------------------------------------------------------------------------------------------

const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(v);
const isHash = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const isN = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isName = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= LIMITS.nameChars;
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const listOf = <T>(v: unknown, is: (x: unknown) => x is T, max: number): v is T[] => Array.isArray(v) && v.length <= max && v.every(is);

function mapOf<T>(raw: unknown, read: (v: unknown) => T | null): Record<string, T> | null {
    if (!isRecord(raw)) return null;
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(raw)) {
        const one = isId(k) ? read(v) : null;
        if (one === null) return null;
        out[k] = one;
    }
    return out;
}

const readPerson = (v: unknown): PersonRecord | null => (isRecord(v) && isName(v.name) && isN(v.n) && listOf(v.aliases, isName, 200) ? { name: v.name, aliases: [...v.aliases], n: v.n } : null);
const readRemoved = (v: unknown): RemovedRecord | null => (isRecord(v) && isN(v.n) && listOf(v.names, isHash, 2000) ? { n: v.n, names: [...v.names] } : null);
const readMerged = (v: unknown): MergedRecord | null => (isRecord(v) && isN(v.n) && isId(v.into) ? { into: v.into, n: v.n } : null);

const KINDS: readonly unknown[] = ['named', 'labels', 'suggested', 'planned'];
function readLabel(v: unknown): AnswerLabel | null {
    if (!isRecord(v) || !isName(v.label) || !isName(v.name) || (v.personId !== undefined && !isId(v.personId))) return null;
    return { label: v.label, name: v.name, ...(v.personId === undefined ? {} : { personId: v.personId }) };
}
function readAnswer(v: unknown): Answer | null {
    if (!isRecord(v) || !isId(v.id) || !isN(v.n) || !KINDS.includes(v.kind) || !isDay(v.recorded)) return null;
    if (v.speakersSha256 !== undefined && !isHash(v.speakersSha256)) return null;
    if (!listOf(v.replaces, isId, 1000) || !listOf(v.present, isId, LIMITS.people) || !Array.isArray(v.labels) || v.labels.length > LIMITS.labels) return null;
    const labels = v.labels.map(readLabel);
    if (labels.includes(null)) return null;
    return {
        id: v.id, n: v.n, replaces: [...v.replaces], kind: v.kind as AnswerKind, recorded: v.recorded, ...(v.speakersSha256 === undefined ? {} : { speakersSha256: v.speakersSha256 }),
        present: [...v.present], labels: labels as AnswerLabel[],
    };
}

function readSuggestion(v: unknown): Suggestion | null {
    return isRecord(v) && isName(v.label) && isName(v.name) && typeof v.quote === 'string' && v.quote.length <= 2000 && typeof v.at === 'number' && Number.isFinite(v.at)
        ? { label: v.label, name: v.name, quote: v.quote, at: v.at } : null;
}
function readWaiting(v: unknown): WaitingRecord | null {
    if (!isRecord(v) || !isN(v.n)) return null;
    if (v.closed === true) return { n: v.n, closed: true };
    if (!isId(v.ask) || !isDay(v.recorded) || !isHash(v.speakersSha256) || !listOf(v.known, isId, 1000)) return null;
    let suggested: Suggestion[] | undefined;
    if (v.suggested !== undefined) {
        if (!Array.isArray(v.suggested) || v.suggested.length > LIMITS.labels) return null;
        const all = v.suggested.map(readSuggestion);
        if (all.includes(null)) return null;
        suggested = all as Suggestion[];
    }
    return { n: v.n, ask: v.ask, recorded: v.recorded, speakersSha256: v.speakersSha256, ...(v.asked === true ? { asked: true as const } : {}), ...(suggested ? { suggested } : {}), known: [...v.known] };
}

function readWritten(v: unknown): WrittenRecord | null {
    if (!isRecord(v) || !isN(v.n) || !isId(v.writeId) || !listOf(v.answers, isId, 1000)) return null;
    const speakersOf = mapOf(v.speakersOf, (x) => (listOf(x, isName, LIMITS.labels) ? [...x] : null));
    if (!speakersOf || Object.keys(speakersOf).length > LIMITS.actions) return null;
    const filed = readFiled(v.filed);
    return { n: v.n, writeId: v.writeId, answers: [...v.answers], speakersOf, ...(filed.length > 0 ? { filed } : {}) };
}
/** Only helps to place actions: what is not readable is left out, and the rest of the file still counts. */
function readFiled(v: unknown): NonNullable<WrittenRecord['filed']> {
    if (!Array.isArray(v)) return [];
    return v.slice(0, LIMITS.labels).flatMap((f) => (isRecord(f) && isName(f.label) && listOf(f.names, isName, LIMITS.ids) ? [{ label: f.label, names: [...f.names] }] : []));
}

function decodeShape(raw: unknown): PeopleFile | null {
    if (!isRecord(raw) || raw.v !== 1 || typeof raw.file !== 'string' || !/^[0-9a-f]{12}$/.test(raw.file)) return null;
    const people = mapOf(raw.people, readPerson);
    const removed = mapOf(raw.removed, readRemoved);
    const merged = mapOf(raw.merged, readMerged);
    const answers = mapOf(raw.answers, readAnswer);
    const waiting = mapOf(raw.waiting, readWaiting);
    const written = mapOf(raw.written, readWritten);
    return people && removed && merged && answers && waiting && written ? { v: 1, file: raw.file, people, removed, merged, answers, waiting, written } : null;
}
