/**
 * The people file: who was at which meeting, and the answers given for meetings that wait for names. Each computer writes only its own
 * file (`aio-people-<12 hex>.md`) and reads all of them; `meetingPeople.ts` combines them. Pure.
 *
 * It is a note, because notes are what every sync service carries. The data sits as base64 inside an Obsidian comment, with a checksum, so
 * names do not turn up in search, the graph or a model's context. That is encoding, not encryption.
 */
import { Result, err, ok } from '../../../core/result';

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
export interface WrittenRecord { n: number; writeId: string; answers: string[]; speakersOf: Record<BlockId, string[]> }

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

const FILE_NAME = /^aio-people-([0-9a-f]{12})(?![0-9a-f]).*\.md$/i;
const nameOf = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);

/**
 * A people file or a sync service's conflict copy of one, by its name alone, wherever it is. Every reader of vault files that feeds a
 * model, an index, an export or a picker leaves these out.
 */
export const isPeopleFile = (path: string): boolean => FILE_NAME.test(nameOf(path));
/** The computer's file id in a people file's name; conflict copies have their original's. */
export const peopleFileId = (path: string): string | null => FILE_NAME.exec(nameOf(path))?.[1].toLowerCase() ?? null;

export const emptyPeopleFile = (file: string): PeopleFile => ({ v: 1, file, people: {}, removed: {}, merged: {}, answers: {}, waiting: {}, written: {} });

/** JSON with sorted keys: equal content is equal text, whatever the order it was built in. */
export function canonical(value: unknown): string {
    return JSON.stringify(value, (_k, v: unknown) => (typeof v === 'object' && v !== null && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : v));
}

// ---- text form -----------------------------------------------------------------------------------------------------------------

const INTRO = 'AI Organiser keeps the people you named here. Each computer has its own file. Please don\'t edit it.';
const LINE = 120;

function toBase64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

function fromBase64(b64: string): string | null {
    try {
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
}

export type Sha256 = (text: string) => Promise<string>;

export async function encodePeopleFile(file: PeopleFile, sha256: Sha256): Promise<string> {
    const json = canonical(file);
    const b64 = toBase64(json);
    const lines: string[] = [];
    for (let i = 0; i < b64.length; i += LINE) lines.push(b64.slice(i, i + LINE));
    return `${INTRO}\n\n%%\naio-people 1 ${await sha256(json)}\n${lines.join('\n')}\n%%\n`;
}

/** Strict. Anything else (empty, cut off, merged into garble, a wrong checksum) is `meeting-people-unreadable`, never "no people". */
export async function decodePeopleFile(text: string, sha256: Sha256): Promise<Result<PeopleFile>> {
    if (text.length > MAX_READ_BYTES) return err('meeting-people-unreadable');
    // Line endings may have been changed on the way (git): the checksum is over the data, not over the lines.
    const m = /^[^%]*%%\r?\naio-people 1 ([0-9a-f]{64})\r?\n([A-Za-z0-9+/=\r\n]+)%%\s*$/.exec(text);
    const json = m ? fromBase64(m[2].replace(/[\r\n]/g, '')) : null;
    if (!m || json === null || (await sha256(json)) !== m[1]) return err('meeting-people-unreadable');
    try {
        const file = decodeShape(JSON.parse(json));
        return file ? ok(file) : err('meeting-people-unreadable');
    } catch {
        return err('meeting-people-unreadable');
    }
}

// ---- shape ----------------------------------------------------------------------------------------------------------------------

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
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
    return { label: v.label, name: v.name, ...(v.personId === undefined ? {} : { personId: v.personId as string }) };
}
function readAnswer(v: unknown): Answer | null {
    if (!isRecord(v) || !isId(v.id) || !isN(v.n) || !KINDS.includes(v.kind) || !isDay(v.recorded)) return null;
    if (v.speakersSha256 !== undefined && !isHash(v.speakersSha256)) return null;
    if (!listOf(v.replaces, isId, 1000) || !listOf(v.present, isId, LIMITS.people) || !Array.isArray(v.labels) || v.labels.length > LIMITS.labels) return null;
    const labels = v.labels.map(readLabel);
    if (labels.includes(null)) return null;
    return {
        id: v.id, n: v.n, replaces: [...v.replaces], kind: v.kind as AnswerKind, recorded: v.recorded, ...(v.speakersSha256 === undefined ? {} : { speakersSha256: v.speakersSha256 as string }),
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
    return speakersOf && Object.keys(speakersOf).length <= LIMITS.actions ? { n: v.n, writeId: v.writeId, answers: [...v.answers], speakersOf } : null;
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
