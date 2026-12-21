/**
 * What was chosen in the naming window for a meeting that was not confirmed, kept in this computer's local storage so that closing the
 * window by accident loses nothing. Never in a note and never synced. Small (a few meetings, a month at most), and dropped when the meeting's
 * names are settled.
 */
import { isRecord } from '../../utils/typeGuards';
import { logger } from '../../utils/logger';

export const DRAFT_KEY = 'ai-organiser-names-draft';
const MAX_DRAFTS = 20;
const MAX_AGE_MS = 30 * 86_400_000;
const MAX_ITEMS = 500;

/** A person as the window holds them: a kept one by id, or a typed name */
export interface DraftPerson { id?: string; name: string }
export interface Draft {
    /** The speakers the labels belong to: other speakers, another draft */
    sha: string;
    at: number;
    slots: Array<[string, DraftPerson]>;
    ticked: DraftPerson[];
}
export interface DraftPorts { load(): unknown; save(value: unknown): void; now(): number }

const person = (v: unknown): DraftPerson | null => {
    if (!isRecord(v) || typeof v.name !== 'string' || v.name === '') return null;
    return typeof v.id === 'string' ? { id: v.id, name: v.name } : { name: v.name };
};

/** `null`: the storage could not be read. That is not "no drafts": nothing may be written over what could not be read. */
function readAll(p: DraftPorts): Record<string, Draft> | null {
    let raw: unknown = null;
    try { raw = p.load(); } catch (e) { logger.warn('MeetingNames', `The naming drafts could not be read (${e instanceof Error ? e.message : 'unknown'})`); return null; }
    const out: Record<string, Draft> = {};
    if (!isRecord(raw)) return out;
    const now = p.now();
    for (const [meeting, d] of Object.entries(raw)) {
        if (!isRecord(d) || typeof d.sha !== 'string' || typeof d.at !== 'number' || now - d.at > MAX_AGE_MS) continue;
        const slots = (Array.isArray(d.slots) ? d.slots : []).flatMap((s): Array<[string, DraftPerson]> => {
            const who = Array.isArray(s) && typeof s[0] === 'string' ? person(s[1]) : null;
            return who ? [[(s as [string, unknown])[0], who]] : [];
        }).slice(0, MAX_ITEMS);
        const ticked = (Array.isArray(d.ticked) ? d.ticked : []).flatMap((t) => person(t) ?? []).slice(0, MAX_ITEMS);
        out[meeting] = { sha: d.sha, at: d.at, slots, ticked };
    }
    return out;
}

/** false: it could not be stored */
function writeAll(p: DraftPorts, all: Record<string, Draft>): boolean {
    const newest = Object.entries(all).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_DRAFTS);
    try { p.save(newest.length === 0 ? null : Object.fromEntries(newest)); return true; } catch (e) {
        logger.warn('MeetingNames', `The naming draft could not be kept (${e instanceof Error ? e.message : 'unknown'})`);
        return false;
    }
}

export function loadDraft(p: DraftPorts, meeting: string, sha: string): Draft | null {
    const d = readAll(p)?.[meeting];
    return d && d.sha === sha ? d : null;
}

/** Stored as it is, also when nothing is chosen: that is what the window showed (the caller decides when there is no draft). false: it could not be kept (the storage cannot be read or written). */
export function saveDraft(p: DraftPorts, meeting: string, sha: string, slots: Array<[string, DraftPerson]>, ticked: DraftPerson[]): boolean {
    const all = readAll(p);
    if (all === null) return false;
    // Never a truncated draft: that would lose choices without a word.
    if (slots.length > MAX_ITEMS || ticked.length > MAX_ITEMS) return false;
    all[meeting] = { sha, at: p.now(), slots, ticked };
    return writeAll(p, all);
}

export function clearDraft(p: DraftPorts, meeting: string): void {
    const all = readAll(p);
    if (all === null || !(meeting in all)) return;
    delete all[meeting];
    writeAll(p, all);
}
