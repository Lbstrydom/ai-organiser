/**
 * What the page "Your AI" says about a job and what a person can do about it, best way first. Pure: facts and answers in, plain values out.
 * The words are in `i18n` (`yourAi`); what can do a job is in `aiJobs.ts`.
 */
import type { AiFailure } from './aiFailure';
import type { Heard } from './aiHeard';
import { azurePartOf, waysFor, type AiFacts, type AiJobAnswer, type AiJobId, type AiWay } from './aiJobs';

/** `failed` was asked and did not do it; `no-answer` everything is filled in, and no test has said anything about it yet; `impossible` the company's Azure cannot do it, and IT cannot add it. */
export type JobState = 'worked' | 'failed' | 'no-answer' | 'missing' | 'impossible' | 'left-out';

/** Passing by itself: heard in real use, it says no more than a test that was too early. */
export const momentary = (failure: AiFailure | undefined): failure is 'busy' | 'no-connection' => failure === 'busy' || failure === 'no-connection';

export function stateOf(answer: AiJobAnswer, result: Heard | null, leftOut = false): JobState {
    // "Busy" and "no answer" say nothing about the job.
    if (answer.now) return !result || momentary(result.failure) ? 'no-answer' : result.failure ? 'failed' : 'worked';
    if (leftOut) return 'left-out';
    return answer.azure?.support === 'none' || (!answer.azure && answer.ready.length + answer.add.length === 0) ? 'impossible' : 'missing';
}

/** One thing a person can do for a job. */
export type WayOn =
    /** The same Azure resource answered at another address. */
    | { kind: 'found' }
    /** Ask IT to add it; the page also leads to the fields for what IT answers. */
    | { kind: 'it' }
    /** Give the job back to the company's Azure. */
    | { kind: 'azure' }
    /** A key that is there already. */
    | { kind: 'use'; way: AiWay }
    /** A new key, only for what the person asks for. */
    | { kind: 'key'; way: AiWay }
    /** Another main AI, or its missing key. */
    | { kind: 'main' }
    /** The free model that runs in the plugin, or the person's own server: chosen with its own explanation, at its own row. */
    | { kind: 'here' }
    /** Pictures inside PDFs: the key and the consent belong together, at their own row. */
    | { kind: 'page-pictures' }
    | { kind: 'leave' };

export interface JobLine {
    job: AiJobId;
    answer: AiJobAnswer;
    state: JobState;
    result: Heard | null;
    /** An address was found for it during this check. */
    found?: boolean;
}

/** The person wants it and it cannot be done, or was asked and did not do it. */
export const isOpen = (line: JobLine): boolean => line.state === 'missing' || line.state === 'impossible' || line.state === 'failed';

/** What this person can do for one job. `lines` are all jobs that are shown: a company that does more of the open ones comes first. */
export function waysOn(line: JobLine, facts: AiFacts, lines: readonly JobLine[]): WayOn[] {
    const { job, answer, state } = line;
    const now = answer.now;
    const ways: WayOn[] = [];
    if (line.found) ways.push({ kind: 'found' });
    const reason = answer.azure?.reason;
    if (answer.azure && now !== 'azure') {
        // Outside by choice, or turned off: Azure itself may have all it needs. What is missing there shows after the change.
        const outside = now !== null || reason === 'off' || reason === 'no-byo-key';
        if (outside && (now || answer.azure.support !== 'none') && (azurePartOf(job) || job === 'search' || job === 'speakers' || job === 'web-research')) ways.push({ kind: 'azure' });
        else if (!now && answer.azure.support !== 'none' && job !== 'text') ways.push({ kind: 'it' });
    }
    // The main AI does these itself.
    if (job === 'text' || job === 'pictures') return isOpen(line) ? [...ways, { kind: 'main' }] : ways;
    // The key that is there was refused, or has no credit: another one of the same company comes first.
    if (state === 'failed' && now && now !== 'azure' && job !== 'page-pictures') {
        if (now.company === facts.cloud && job === 'pdf') ways.push({ kind: 'main' });
        else if (now.takes === 'key' || now.takes === 'main-key' || now.takes === 'own-key') ways.push({ kind: 'key', way: now });
    }
    if (state === 'failed' && now === 'azure') ways.push({ kind: 'it' });
    if (job === 'page-pictures') return isOpen(line) ? [...ways, { kind: 'page-pictures' }, { kind: 'leave' }] : ways;

    const takesKey = (way: AiWay): boolean => way !== now && (way.takes === 'key' || way.takes === 'main-key' || way.takes === 'own-key');
    for (const way of answer.ready.filter(takesKey)) if (now !== 'azure' || state === 'failed') ways.push({ kind: 'use', way });
    if (!isOpen(line)) return ways;
    const others = lines.filter((other) => other.job !== job && isOpen(other));
    const helps = (way: AiWay): number => others.filter((other) => other.answer.add.some((w) => w.company === way.company && takesKey(w))).length;
    ways.push(...answer.add.filter(takesKey).map((way) => ({ way, helps: helps(way) })).sort((a, b) => b.helps - a.helps).map(({ way }): WayOn => ({ kind: 'key', way })));
    if (job === 'search' && !(now && now !== 'azure' && now.takes === 'consent')) ways.push({ kind: 'here' });
    if (state !== 'failed') ways.push({ kind: 'leave' });
    return ways;
}

/** What IT is asked for; several jobs can need the same thing. */
export type ItPart = 'speech' | 'voice' | 'search' | 'claude' | 'page-pictures';
const PART: Partial<Record<AiJobId, ItPart>> = {
    recordings: 'speech', speakers: 'speech', 'read-aloud': 'voice', podcast: 'voice', search: 'search', pdf: 'claude', 'web-research': 'claude', 'page-pictures': 'page-pictures',
};

/** Everything that is missing in Azure and that IT can add, each once. */
export function partsForIt(lines: readonly JobLine[], facts: AiFacts): ItPart[] {
    const parts = lines.filter((line) => !line.answer.now && waysOn(line, facts, lines).some((way) => way.kind === 'it')).map((line) => PART[line.job]);
    return [...new Set(parts.filter((part): part is ItPart => part !== undefined))];
}

/** Companies whose key a new person can get in a few minutes. */
export const START_COMPANIES = ['gemini', 'openai', 'claude'] as const;
export type StartCompany = (typeof START_COMPANIES)[number];

export interface Start {
    company: StartCompany;
    does: AiJobId[];
    /** What waits, and for whose key. */
    later: Array<{ company: StartCompany; jobs: AiJobId[] }>;
}

const does = (company: string, job: AiJobId): boolean => waysFor(job).some((way) => way.company === company);

/** The start that needs the fewest keys for these jobs, and does most of them with the first one. */
export function adviseStart(ticked: readonly AiJobId[]): Start {
    const jobs: AiJobId[] = ['text', ...ticked.filter((job) => job !== 'text')];
    const options = START_COMPANIES.map((company): Start => {
        const later: Start['later'] = [];
        let open = jobs.filter((job) => !does(company, job));
        while (open.length > 0) {
            const count = (c: StartCompany): number => open.filter((job) => does(c, job)).length;
            const next = START_COMPANIES.filter((c) => c !== company && count(c) > 0).sort((a, b) => count(b) - count(a))[0];
            if (!next) break;
            later.push({ company: next, jobs: open.filter((job) => does(next, job)) });
            open = open.filter((job) => !does(next, job));
        }
        return { company, does: jobs.filter((job) => does(company, job)), later };
    });
    return options.sort((a, b) => a.later.length - b.later.length || b.does.length - a.does.length)[0];
}

/** What the person's own computer can do of these jobs. */
export function doneHere(ticked: readonly AiJobId[]): AiJobId[] {
    return ['text' as AiJobId, ...ticked.filter((job) => job !== 'text')].filter((job) => does('own-server', job));
}
