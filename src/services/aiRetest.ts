/**
 * Testing what is set up, without a click: when a key or a setting changes what does a job, and once for what has no result on this device.
 *
 * It compares what every job uses, so no field has to ask for a test and a new setting is covered by itself. Only while the settings or the
 * set-up window are open, only for features that are on, and never while somebody is typing: half an address would get the key.
 */
import type AIOrganiserPlugin from '../main';
import { logger } from '../utils/logger';
import { askOf, checkJobs } from './aiCheck';
import type { AiUse } from './aiHeard';
import { AI_JOBS, JOB_FEATURES, type AiJobId } from './aiJobs';
import { lookAtAi } from './aiLines';
import { isFeatureEnabled } from './featureService';

/** The tests of one change, or the first tests of what is set up. The same object from the first news to the last. */
export interface Retest {
    readonly jobs: readonly AiJobId[];
    /** The ones that somebody just changed: said beside the row that was changed. */
    readonly changed: readonly AiJobId[];
    /** Not answered yet. */
    readonly waiting: Set<AiJobId>;
}
type Listener = (run: Retest) => void;
type Uses = ReadonlyMap<AiJobId, AiUse>;

/** A save writes the key and the settings one after the other. */
const QUIET_MS = 600;
/** Some places ask a key before they store it: that answer counts, and nothing is asked twice. */
const JUST_NOW_MS = 10_000;

const markOf = ({ company, address, model, key }: AiUse): string => JSON.stringify([company, address, model, key]);

export class AiRetest {
    private readonly listeners = new Set<Listener>();
    /** What did the jobs when a window opened, or after the last change. */
    private known: Promise<Uses | null> | null = null;
    /** Keys that were stored: entering the same one again asks again, unless it was asked a moment ago (JUST_NOW_MS). */
    private entered = new Set<string>();
    private timer: number | null = null;
    private typing: HTMLElement | null = null;
    /** Something changed while somebody was typing. */
    private wanted = false;
    /** The first tests wait for the same reason. */
    private firstWanted = false;
    private over = false;
    /** What `first()` asked since the start of the plugin: once, also when the result could not be noted. */
    private readonly asked = new Set<string>();
    private doc: Document | null = null;
    private run: { abort: AbortController; news: Retest } | null = null;
    /** The latest tests, down to the note of the last answer. */
    private ended: Promise<void> = Promise.resolve();
    /** One comparison after the other, so that no change is seen twice or missed. */
    private queue: Promise<void> = Promise.resolve();

    constructor(private readonly plugin: AIOrganiserPlugin) {}

    /** A window in which an AI is set up is open. Returns the way to leave; what was changed before that is still tested. */
    open(listener: Listener, doc: Document): () => void {
        if (this.listeners.size === 0) {
            this.known = this.look();
            this.doc = doc;
            doc.addEventListener('input', this.onInput, true);
            doc.addEventListener('focusout', this.onLeave, true);
        }
        this.listeners.add(listener);
        return () => {
            if (!this.listeners.delete(listener) || this.listeners.size > 0) return;
            this.doc?.removeEventListener('input', this.onInput, true);
            this.doc?.removeEventListener('focusout', this.onLeave, true);
            this.typing = null;
            this.firstWanted = false;
            const { known } = this;
            this.known = null;
            if (this.wanted || this.timer !== null) this.compare(known);
        };
    }

    /** A setting or a key was stored on this device. */
    changed(key = ''): void {
        if (this.listeners.size === 0) return;
        if (key) this.entered.add(key);
        this.wanted = true;
        this.wait();
    }

    /** "Your AI" is open: what is set up and was never tested as it is now is tested, once. While other tests run nothing starts; the page looks again when they end. */
    first(): void {
        this.firstWanted = false;
        this.queue = this.queue.then(async () => {
            if (this.run || this.listeners.size === 0) return;
            await this.ended;
            const look = await lookAtAi(this.plugin);
            if (this.typingAgain(() => { this.firstWanted = true; })) return;
            const lines = look?.lines.filter((line) => line.toTest && line.ask && !this.asked.has(line.job + markOf(line.ask.use))) ?? [];
            if (lines.length === 0 || this.listeners.size === 0) return;
            for (const { job, ask } of lines) if (ask) this.asked.add(job + markOf(ask.use));
            this.start(lines.map((line) => line.job), [], new Set(lines.map((line) => line.job)));
        }).catch((error: unknown) => logger.error('AI', 'What is set up could not be tested', error));
    }

    /** What is being tested now, for a page that is drawn meanwhile. */
    get now(): Retest | null {
        return this.run?.news ?? null;
    }

    /** The plugin goes: nothing starts any more. */
    end(): void {
        this.over = true;
        if (this.timer !== null) window.clearTimeout(this.timer);
        this.timer = null;
        this.doc?.removeEventListener('input', this.onInput, true);
        this.doc?.removeEventListener('focusout', this.onLeave, true);
        this.listeners.clear();
        void this.stop();
    }

    /** Resolves when nothing of it is still being noted. */
    stop(): Promise<void> {
        this.run?.abort.abort();
        this.run = null;
        return this.ended;
    }

    private readonly onInput = (event: Event): void => {
        const field = event.target as HTMLElement;
        if (field.matches('textarea, input:not([type="checkbox"], [type="range"], [type="radio"])')) this.typing = field;
    };

    private readonly onLeave = (): void => {
        this.typing = null;
        if (this.wanted) this.wait();
        if (this.firstWanted) this.first();
    };

    /** A key field that was stored with Enter is empty again. */
    private isTyping(): boolean {
        const field = this.typing as HTMLInputElement | null;
        return !!field?.isConnected && !(field.type === 'password' && field.value === '');
    }

    /** Half an address must not be asked: what was wanted waits until the field is left. */
    private typingAgain(later: () => void): boolean {
        if (!this.isTyping()) return false;
        later();
        return true;
    }

    private wait(): void {
        if (this.timer !== null) window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => {
            this.timer = null;
            if (!this.isTyping()) this.compare(null);
        }, QUIET_MS);
    }

    /** `before`: what was known when the last window closed. */
    private compare(before: Promise<Uses | null> | null): void {
        this.wanted = false;
        if (this.timer !== null) window.clearTimeout(this.timer);
        this.timer = null;
        const keys = this.entered;
        this.entered = new Set();
        this.queue = this.queue.then(() => this.testChanged(before, keys))
            .catch((error: unknown) => logger.error('AI', 'What changed could not be tested', error));
    }

    private async testChanged(last: Promise<Uses | null> | null, keys: ReadonlySet<string>): Promise<void> {
        const from = last ?? this.known;
        const uses = await this.look();
        const before = await from;
        // Unknown before or now: nothing is asked on a guess.
        if (!uses) return;
        if (!last && this.known) this.known = Promise.resolve(uses);
        if (!before) return;
        const { settings, aiHeard } = this.plugin;
        const shown = AI_JOBS.filter((job) => JOB_FEATURES[job].length === 0 || JOB_FEATURES[job].some((id) => isFeatureEnabled(settings, id)));
        const jobs = shown.filter((job) => {
            const use = uses.get(job);
            const was = before.get(job);
            return use && (!was || markOf(use) !== markOf(was) || keys.has(use.key));
        });
        if (jobs.length === 0) return;
        // An older test that is still running and is not about something that changed goes on in this one.
        const left = this.run?.news.waiting ?? new Set<AiJobId>();
        const all = shown.filter((job) => jobs.includes(job) || (left.has(job) && uses.has(job)));
        const waiting = new Set<AiJobId>();
        for (const job of all) {
            const heard = await aiHeard.of(uses.get(job) as AiUse);
            if (!heard || Date.now() - heard.at > JUST_NOW_MS) waiting.add(job);
        }
        if (waiting.size === 0) return;
        const again = (): void => {
            for (const key of keys) this.entered.add(key);
            this.wanted = true;
            // Compared with the same as now, or the change would be lost.
            if (!last && this.known) this.known = Promise.resolve(before);
        };
        if (this.typingAgain(again)) return;
        const earlier = this.run?.news.changed ?? [];
        this.start(all, all.filter((job) => jobs.includes(job) || earlier.includes(job)), waiting);
    }

    private start(jobs: readonly AiJobId[], changed: readonly AiJobId[], waiting: Set<AiJobId>): void {
        if (this.over) return;
        void this.stop();
        const run = { abort: new AbortController(), news: { jobs, changed, waiting } };
        this.run = run;
        const show = (): void => {
            for (const listener of this.listeners) {
                // A page that cannot be drawn must not end a test, nor leave one that never ends.
                try { listener(run.news); } catch (error) { logger.error('AI', 'What is being tested could not be shown', error); }
            }
        };
        const tell = (): void => { if (this.run === run) show(); };
        tell();
        // Not waited for: the next change must be able to end it.
        this.ended = checkJobs(this.plugin, [...waiting], run.abort.signal, (job) => { waiting.delete(job); tell(); })
            .then(() => undefined, (error: unknown) => logger.error('AI', 'What changed could not be tested', error)).then(() => {
            if (this.run !== run) return;
            this.run = null;
            waiting.clear();
            show();
        });
    }

    private async look(): Promise<Uses | null> {
        try {
            const found = await Promise.all(AI_JOBS.map(async (job) => [job, (await askOf(this.plugin, job))?.use] as const));
            return new Map(found.filter((entry): entry is [AiJobId, AiUse] => entry[1] !== undefined));
        } catch {
            logger.warn('AI', 'What does the jobs could not be looked up'); // no error text: it could hold an address or a key
            return null;
        }
    }
}
