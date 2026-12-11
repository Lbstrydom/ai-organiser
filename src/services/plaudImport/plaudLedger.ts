/**
 * The Plaud import record: which recordings were imported, linked or hidden, which were shown and are still open, and the
 * write-ahead intents of the two operations that write to the vault. Pure: types, an empty record and a strict decoder.
 * Stored under the data-only key `plaud-ledger`.
 */
import { isPlaudId } from './plaudTypes';

export type EntryState = 'imported' | 'linked' | 'declined';

export interface LedgerEntry {
    state: EntryState;
    /** ISO time of the decision */
    at: string;
    /** Kept so a hidden recording can be listed again without asking the CLI */
    title: string;
    recorded: string;
    duration: string;
    /** The imported note, or the linked inbox note */
    path?: string;
    /** The linked transcript file (or, for an audio link, the audio file) */
    sidecar?: string;
    /** The imported audio file (an audio import) */
    audio?: string;
}

export interface SeenEntry {
    title: string;
    recorded: string;
    duration: string;
    /** ms */
    firstSeenAt: number;
}

export interface PendingImport {
    kind: 'import';
    path: string;
    /** sha256 of the bytes about to be written */
    hash: string;
    at: string;
    title: string;
    recorded: string;
    duration: string;
    /** An audio import: the audio file written first, and the sha256 of its bytes */
    audio?: string;
    audioHash?: string;
    /** The path holds other bytes: the person decides */
    ambiguous?: boolean;
}

export type LinkPhase = 'intent' | 'sidecar-created' | 'note-edited';

export interface PendingLink {
    kind: 'link';
    phase: LinkPhase;
    notePath: string;
    sidecar: string;
    sidecarHash: string;
    /** The file is audio: its hash is of bytes, not of text */
    binary?: true;
    at: string;
    title: string;
    recorded: string;
    duration: string;
    /** The sidecar holds other bytes and the note is not linked: the person decides */
    ambiguous?: boolean;
}

export type Pending = PendingImport | PendingLink;

export interface PlaudLedger {
    v: 1;
    entries: Record<string, LedgerEntry>;
    seen: Record<string, SeenEntry>;
    pending: Record<string, Pending>;
    /** ms of the last successful import */
    lastImportAt?: number;
}

export const emptyLedger = (): PlaudLedger => ({ v: 1, entries: {}, seen: {}, pending: {} });

export type DecodedLedger = { status: 'ok'; ledger: PlaudLedger } | { status: 'corrupt'; reason: string };

const SHA = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PHASES: readonly LinkPhase[] = ['intent', 'sidecar-created', 'note-edited'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isText = (v: unknown): v is string => typeof v === 'string';
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isDate = (v: unknown): v is string => typeof v === 'string' && DATE.test(v);

interface Meta { title: string; recorded: string; duration: string }
function meta(v: Record<string, unknown>): Meta | null {
    return isText(v.title) && isDate(v.recorded) && isText(v.duration) ? { title: v.title, recorded: v.recorded, duration: v.duration } : null;
}

function entry(v: unknown): LedgerEntry | null {
    if (!isObj(v)) return null;
    if (v.state !== 'imported' && v.state !== 'linked' && v.state !== 'declined') return null;
    const m = meta(v);
    if (!m || !isStr(v.at)) return null;
    if (v.path !== undefined && !isStr(v.path)) return null;
    if (v.sidecar !== undefined && !isStr(v.sidecar)) return null;
    if (v.audio !== undefined && !isStr(v.audio)) return null;
    return { state: v.state, at: v.at, ...m, ...(v.path !== undefined ? { path: v.path } : {}), ...(v.sidecar !== undefined ? { sidecar: v.sidecar } : {}), ...(v.audio !== undefined ? { audio: v.audio } : {}) };
}

function seen(v: unknown): SeenEntry | null {
    if (!isObj(v)) return null;
    const m = meta(v);
    return m && isTime(v.firstSeenAt) ? { ...m, firstSeenAt: v.firstSeenAt } : null;
}

function pending(v: unknown): Pending | null {
    if (!isObj(v)) return null;
    const m = meta(v);
    if (!m || !isStr(v.at)) return null;
    if (v.ambiguous !== undefined && typeof v.ambiguous !== 'boolean') return null;
    const amb = v.ambiguous === true ? { ambiguous: true as const } : {};
    if (v.kind === 'import') {
        if (!isStr(v.path) || !(typeof v.hash === 'string' && SHA.test(v.hash))) return null;
        // Both or neither: an intent that names an audio file must also say what its bytes are.
        if ((v.audio === undefined) !== (v.audioHash === undefined)) return null;
        if (v.audio !== undefined && !(isStr(v.audio) && typeof v.audioHash === 'string' && SHA.test(v.audioHash))) return null;
        const audio = v.audio !== undefined ? { audio: v.audio, audioHash: v.audioHash as string } : {};
        return { kind: 'import', path: v.path, hash: v.hash, ...audio, at: v.at, ...m, ...amb };
    }
    if (v.kind === 'link') {
        if (!isStr(v.notePath) || !isStr(v.sidecar) || !(typeof v.sidecarHash === 'string' && SHA.test(v.sidecarHash))) return null;
        if (typeof v.phase !== 'string' || !(PHASES as readonly string[]).includes(v.phase)) return null;
        if (v.binary !== undefined && v.binary !== true) return null;
        return { kind: 'link', phase: v.phase as LinkPhase, notePath: v.notePath, sidecar: v.sidecar, sidecarHash: v.sidecarHash, ...(v.binary === true ? { binary: true as const } : {}), at: v.at, ...m, ...amb };
    }
    return null;
}

function map<T>(raw: unknown, read: (v: unknown) => T | null): Record<string, T> | null {
    if (!isObj(raw)) return null;
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(raw)) {
        const e = read(v);
        // A key that could not be a Plaud id never reaches a command line, and a record holding one is not trusted.
        if (e === null || !isPlaudId(k)) return null;
        out[k] = e;
    }
    return out;
}

/**
 * Absent = a first run (empty); a present null is not. Anything present that is not exactly this shape is corrupt: an empty fallback
 * would forget what was imported and offer every recording again.
 */
export function decodeLedger(raw: unknown): DecodedLedger {
    if (raw === undefined) return { status: 'ok', ledger: emptyLedger() };
    if (raw === null) return { status: 'corrupt', reason: 'the record is empty' };
    if (!isObj(raw)) return { status: 'corrupt', reason: 'not an object' };
    if (raw.v !== 1) return { status: 'corrupt', reason: 'unknown version' };
    const e = map(raw.entries, entry);
    const s = map(raw.seen, seen);
    const p = map(raw.pending, pending);
    if (!e || !s || !p) return { status: 'corrupt', reason: 'an entry is not readable' };
    if (raw.lastImportAt !== undefined && !isTime(raw.lastImportAt)) return { status: 'corrupt', reason: 'the last import time is not readable' };
    return { status: 'ok', ledger: { v: 1, entries: e, seen: s, pending: p, ...(raw.lastImportAt !== undefined ? { lastImportAt: raw.lastImportAt } : {}) } };
}

/** A deep copy: a ledger handed out is never the one the store holds. */
export const cloneLedger = (l: PlaudLedger): PlaudLedger => JSON.parse(JSON.stringify(l)) as PlaudLedger;
