/**
 * The meeting record: what was found when a whole meeting was read in one call, kept beside the generated content (never in the vault's
 * notes, never in a log). While it is `open` a new try with the same input goes on from it and does not read the meeting again; once the
 * content was made it is `done`, so Regenerate reads anew. Nothing depends on it: a record that cannot be saved or read costs one call.
 *
 * The files are written aside and renamed, so half a file never counts.
 */
import type { SettledMinutes } from '../minutes/minutesEvidence';
import { isRecord } from '../../utils/typeGuards';
import { partsOfReading, type MeetingPart } from './meetingParts';

/** Raise it when the same answer would be settled differently: a record of another version is not used. */
const RECORD_VERSION = 5;
const DAY_MS = 86_400_000;
export const KEEP_DAYS = 30;

/** The pipeline's own folder, by file name. Every call may throw. */
export interface WorkFiles {
    list(): Promise<string[]>;
    read(name: string): Promise<string | null>;
    write(name: string, text: string): Promise<void>;
    /** `to` does not exist */
    rename(from: string, to: string): Promise<void>;
    remove(name: string): Promise<void>;
}

export interface WorkAdapter {
    exists(path: string): Promise<boolean>;
    mkdir(path: string): Promise<void>;
    list(path: string): Promise<{ files: string[] }>;
    read(path: string): Promise<string>;
    write(path: string, text: string): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    remove(path: string): Promise<void>;
}

export function workFiles(adapter: WorkAdapter, dir: string): WorkFiles {
    const at = (name: string): string => `${dir}/${name}`;
    return {
        list: async () => ((await adapter.exists(dir)) ? (await adapter.list(dir)).files.map((f) => f.slice(f.lastIndexOf('/') + 1)) : []),
        read: async (name) => ((await adapter.exists(at(name))) ? adapter.read(at(name)) : null),
        write: async (name, text) => { if (!(await adapter.exists(dir))) await adapter.mkdir(dir); await adapter.write(at(name), text); },
        rename: (from, to) => adapter.rename(at(from), at(to)),
        remove: async (name) => { if (await adapter.exists(at(name))) await adapter.remove(at(name)); },
    };
}

const ASIDE = '.new';
/** The whole text under `name`, or what was there is gone: never a part of it. */
export async function writeWhole(files: WorkFiles, name: string, text: string): Promise<void> {
    await files.write(name + ASIDE, text);
    await files.remove(name);
    await files.rename(name + ASIDE, name);
}

export function parseObject(text: string | null): Record<string, unknown> | null {
    if (text === null) return null;
    try { const v = JSON.parse(text) as unknown; return isRecord(v) ? v : null; } catch { return null; }
}
/** What went wrong, without its message: one could repeat what was read. */
export const kindOf = (e: unknown): string => (e instanceof Error ? e.name : 'unknown');

/** What the note is made from is there. The rest is covered by version and checksum. */
function usable(v: unknown): v is SettledMinutes {
    if (!isRecord(v) || !isRecord(v.json) || !isRecord(v.evidence) || !isRecord(v.apart)) return false;
    const { json, apart } = v;
    return Object.values(v.evidence).every(isRecord) && [json.actions, json.decisions, apart.small, apart.proposed, apart.dropped, apart.open, apart.later].every((l) => Array.isArray(l) && l.every((x) => isRecord(x) && typeof x.text === 'string'))
        && [v.unproven, v.unstated, v.ownerOpen, v.subjects].every(Array.isArray);
}

const recordName = (meetingId: string): string => `${meetingId}.record.json`;

export interface RecordPorts {
    files: WorkFiles;
    sha(text: string): Promise<string>;
    now(): Date;
    log(message: string): void;
}

export class MeetingRecords {
    constructor(private readonly p: RecordPorts) {}

    /**
     * What was found for this very input, when the content was not made from it yet. `input`: everything the model was given. `done`:
     * also when content was made from it (a remake that only changes which parts are told in full: the same reading serves again).
     */
    async take(meetingId: string, input: string, opts: { done?: true } = {}): Promise<SettledMinutes | null> {
        try {
            const r = parseObject(await this.p.files.read(recordName(meetingId)));
            const states = opts.done ? ['open', 'done'] : ['open'];
            if (!r || r.v !== RECORD_VERSION || !states.includes(String(r.state)) || r.input !== (await this.p.sha(input)) || !usable(r.settled)) return null;
            // Exactly what was written here, or nothing
            if (r.sha256 !== (await this.p.sha(JSON.stringify(r.settled)))) return null;
            return r.settled;
        } catch (e) { this.p.log(`The meeting record could not be read (${kindOf(e)})`); return null; }
    }

    /** The parts of the meeting as its last reading gave them, whatever its state; null when there is no intact record or it has none. */
    async readingParts(meetingId: string): Promise<MeetingPart[] | null> {
        try {
            const r = parseObject(await this.p.files.read(recordName(meetingId)));
            if (!r || r.v !== RECORD_VERSION || !usable(r.settled) || r.sha256 !== (await this.p.sha(JSON.stringify(r.settled)))) return null;
            return partsOfReading(r.settled.parts) ?? null;
        } catch (e) { this.p.log(`The meeting record could not be read (${kindOf(e)})`); return null; }
    }

    async keep(meetingId: string, input: string, settled: SettledMinutes): Promise<void> {
        try {
            const text = JSON.stringify(settled);
            const head = JSON.stringify({ v: RECORD_VERSION, meetingId, state: 'open', input: await this.p.sha(input), sha256: await this.p.sha(text) });
            await writeWhole(this.p.files, recordName(meetingId), `${head.slice(0, -1)},"settled":${text}}`);
        } catch (e) { this.p.log(`The meeting record could not be saved (${kindOf(e)})`); }
    }

    /** The content was made from it: the next reading is a new one. */
    async done(meetingId: string): Promise<void> {
        const name = recordName(meetingId);
        try {
            const r = parseObject(await this.p.files.read(name));
            if (!r || r.state !== 'open') return;
            await writeWhole(this.p.files, name, JSON.stringify({ ...r, state: 'done', doneAt: this.p.now().toISOString() }));
        } catch (e) {
            this.p.log(`The meeting record could not be closed (${kindOf(e)})`);
            // Left open it would stand in for a new reading
            try { await this.p.files.remove(name); } catch { /* it cannot be reached at all */ }
        }
    }
}

export type NoteState = 'there' | 'gone' | 'unknown';
const OWN = /^([\w-]+)\.(record|written|lines)\.json$/;

/**
 * Let go of what is no longer needed: a record 30 days after it was used, and every file once the meeting's note has been gone for 30 days.
 * The first look that misses the note only notes the day; a note that is back (moved, restored) clears it. Only these three kinds of file.
 */
export async function clearOldWork(p: Omit<RecordPorts, 'sha'>, noteState: (meetingId: string) => NoteState): Promise<void> {
    const now = p.now();
    const past = (since: unknown): boolean => typeof since === 'string' && now.getTime() - Date.parse(since) > KEEP_DAYS * DAY_MS;
    let names: string[];
    try { names = await p.files.list(); } catch (e) { p.log(`Old meeting records could not be listed (${kindOf(e)})`); return; }
    for (const name of names) {
        try {
            const target = name.slice(0, -ASIDE.length);
            if (name.endsWith(ASIDE) && OWN.test(target)) {
                // A stop just before the rename: the new file is whole and the old one is gone, so the last step is made up for.
                if (!names.includes(target) && parseObject(await p.files.read(name))) await p.files.rename(name, target);
                else await p.files.remove(name);
                continue;
            }
            const own = OWN.exec(name);
            if (!own) continue;
            const r = parseObject(await p.files.read(name));
            if (!r) { await p.files.remove(name); continue; }
            if (own[2] === 'record' && past(r.doneAt)) { await p.files.remove(name); continue; }
            const state = noteState(own[1]);
            if (state === 'gone' && past(r.goneSince)) { await p.files.remove(name); continue; }
            if (state === 'gone' && typeof r.goneSince !== 'string') await writeWhole(p.files, name, JSON.stringify({ ...r, goneSince: now.toISOString() }));
            if (state === 'there' && r.goneSince !== undefined) await writeWhole(p.files, name, JSON.stringify({ ...r, goneSince: undefined }));
        } catch (e) { p.log(`An old meeting record could not be checked (${kindOf(e)})`); }
    }
}
