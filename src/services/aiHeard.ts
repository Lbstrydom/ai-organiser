/**
 * What an AI answered the last time it was really used, per job, on this device.
 *
 * The services report with exactly what they were made with, so an answer is never booked on a key that was changed meanwhile. Kept under
 * a hash of job, company, address, model and key: after a change of any of them there is no result, without anybody clearing it.
 * Nothing in here can be turned back into a key, and nothing of it is in the settings.
 */
import { isUnclear, type AiFailure, type Unclear } from './aiFailure';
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
const LASTING: ReadonlySet<AiFailure> = new Set<AiFailure>(['key-refused', 'no-access', 'no-credit', 'model-unknown', 'not-there', 'wrong-answer', 'search-refused', 'no-recordings']);

export const HEARD_KEY = 'ai-organiser-ai-heard';
/** Tests that gave no answer. Apart from the results, because an older version of the plugin reads every entry there as a result. */
export const NO_ANSWER_KEY = 'ai-organiser-ai-no-answer';
/** Far more than the jobs of one person; keeps old keys and models from piling up. */
const KEPT = 60;

type Stored = Record<string, Heard>;
type Silent = Record<string, { at: number; why: Unclear }>;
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
    private unwritable = false;
    /** All tests without an answer, while they could not be written. */
    private silent: Silent | null = null;

    /** `noAnswers`: why the last test of something said nothing, so that it is not tested again by itself. */
    constructor(private readonly storage: HeardStorage, private readonly now: () => number = Date.now, private readonly noAnswers?: HeardStorage) {}

    private silence(): Silent {
        if (this.silent) return this.silent;
        try {
            const value = this.noAnswers?.load();
            const stored = typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.entries(value as Record<string, Partial<Silent[string]> | null>) : [];
            return Object.fromEntries(stored.filter((entry): entry is [string, Silent[string]] => typeof entry[1]?.at === 'number' && isUnclear(entry[1].why)));
        } catch (error) {
            logger.warn('AI', 'The tests without an answer could not be read', error);
            // From here on this session keeps its own, and does not write over what could not be read.
            this.unwritable = true;
            return {};
        }
    }

    private setSilence(mark: string, why: Unclear | null): void {
        const { [mark]: was, ...others } = this.silence();
        if (!was && !why) return;
        const next: Silent = Object.fromEntries([...(why ? [[mark, { at: this.now(), why }] as const] : []), ...Object.entries(others)].slice(0, KEPT));
        try {
            if (!this.noAnswers || this.unwritable) throw new Error('no storage');
            this.noAnswers.save(next);
            this.silent = null;
        } catch {
            this.silent = next;
        }
    }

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
        this.setSilence(await markOf(use), why);
    }

    async unclearOf(use: AiUse): Promise<Unclear | null> {
        return this.silence()[await markOf(use)]?.why ?? null;
    }

    /** `tested`: the answer to a question that was made to prove the job, so it counts whatever was heard before. */
    async note(use: AiUse, failure: AiFailure | null, tested = false): Promise<void> {
        const mark = await markOf(use);
        this.setSilence(mark, null);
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
