/**
 * What an AI answered the last time it was really used, per job, on this device.
 *
 * The services report with exactly what they were made with, so an answer is never booked on a key that was changed meanwhile. Kept under
 * a hash of job, company, address, model and key: after a change of any of them there is no result, without anybody clearing it.
 * Nothing in here can be turned back into a key, and nothing of it is in the settings.
 */
import type { AiFailure, Unclear } from './aiFailure';
import type { AiJobId } from './aiJobs';
import { logger } from '../utils/logger';
import { createContentHash } from './vector/hashUtils';

/** What does a job, down to the key. Never stored, never logged. */
export interface AiUse {
    readonly job: AiJobId;
    readonly company: string;
    readonly address: string;
    readonly model: string;
    readonly key: string;
}

export interface Heard {
    at: number;
    /** Absent when it answered. */
    failure?: AiFailure;
}

export type HeardListener = (use: AiUse, failure: AiFailure | null) => void;

let listener: HeardListener | null = null;

/** The plugin listens while it is loaded. Returns the way to stop, which leaves a later listener alone. */
export function listenToAi(next: HeardListener): () => void {
    listener = next;
    return () => { if (listener === next) listener = null; };
}

/** An AI answered (`null`) or did not. Never throws: a note about a call must not break the call. */
export function heard(use: AiUse, failure: AiFailure | null): void {
    try {
        listener?.(use, failure);
    } catch (error) {
        logger.warn('AI', 'What an AI answered could not be noted', error);
    }
}

/** Only these take back that something worked: they stay until somebody changes something. */
const LASTING: ReadonlySet<AiFailure> = new Set<AiFailure>(['key-refused', 'no-access', 'no-credit', 'model-unknown', 'not-there', 'wrong-answer', 'search-refused']);

export const HEARD_KEY = 'ai-organiser-ai-heard';
/** Far more than the jobs of one person; keeps old keys and models from piling up. */
const KEPT = 60;

type Stored = Record<string, Heard>;
export interface HeardStorage {
    load: () => unknown;
    save: (value: unknown) => void;
}

const markOf = (use: AiUse): Promise<string> =>
    createContentHash(JSON.stringify([use.job, use.company, use.address, use.model, use.key]));

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

export class AiHeardStore {
    /** What could not be written: it counts until the plugin stops, and goes along with the next write. */
    private unsaved: Stored = {};
    /** The last reading failed. Writing then would put the few results of now in the place of all the earlier ones. */
    private unreadable = false;
    /** Why the last test said nothing. About a moment, so it is not stored. */
    private readonly unclear = new Map<string, Unclear>();

    constructor(private readonly storage: HeardStorage, private readonly now: () => number = Date.now) {}

    private read(): Stored {
        return { ...this.stored(), ...this.unsaved };
    }

    private stored(): Stored {
        let value: unknown;
        try {
            value = this.storage.load();
            this.unreadable = false;
        } catch (error) {
            this.unreadable = true;
            logger.warn('AI', 'The results of the AI checks could not be read', error);
        }
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
        return Object.fromEntries(Object.entries(value as Record<string, Partial<Heard> | null>)
            .filter((entry): entry is [string, Heard] => typeof entry[1]?.at === 'number'));
    }

    /** The last result for exactly this company, address, model and key. */
    async of(use: AiUse): Promise<Heard | null> {
        const mark = await markOf(use);
        return this.read()[mark] ?? null;
    }

    /** A test of exactly this ended without an answer that says anything. What was heard before stays. */
    async noteUnclear(use: AiUse, why: Unclear): Promise<void> {
        this.unclear.set(await markOf(use), why);
    }

    async unclearOf(use: AiUse): Promise<Unclear | null> {
        return this.unclear.get(await markOf(use)) ?? null;
    }

    /** `tested`: the answer to a question that was made to prove the job, so it counts whatever was heard before. */
    async note(use: AiUse, failure: AiFailure | null, tested = false): Promise<void> {
        const mark = await markOf(use);
        this.unclear.delete(mark);
        // Read and written without a pause in between, so two answers at once cannot undo each other.
        const all = this.read();
        const before = all[mark];
        const at = this.now();
        if (failure && !tested && before && !before.failure && !LASTING.has(failure)) return;
        if (before && (before.failure ?? null) === failure && sameDay(before.at, at)) return;
        delete all[mark];
        // The new one comes first, so it stays also when others were heard in the same moment.
        const newest = Object.fromEntries([[mark, failure ? { at, failure } : { at }] as const, ...Object.entries(all)].sort((a, b) => b[1].at - a[1].at).slice(0, KEPT));
        if (this.unreadable) {
            this.unsaved = newest;
            return;
        }
        try {
            this.storage.save(newest);
            this.unsaved = {};
        } catch (error) {
            this.unsaved = newest;
            logger.warn('AI', 'The result of an AI check could not be kept', error);
        }
    }
}
