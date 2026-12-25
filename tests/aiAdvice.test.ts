/** What a person can do for a job that does not work, and which AI to start with. */
import { describe, expect, it } from 'vitest';
import { PLUGIN_SECRET_IDS } from '../src/core/secretIds';
import { adviseStart, doneHere, partsForIt, START_COMPANIES, stateOf, waysOn, type JobLine, type WayOn } from '../src/services/aiAdvice';
import { WANT_IDS, WANTS } from '../src/services/wants';
import { AI_JOBS, answerJob, waysFor, type AiFacts, type AiJobId, type AzureJobState } from '../src/services/aiJobs';

const NOTHING: AiFacts = {
    cloud: 'openai', ownServerIsMain: false, mainReady: false, companyKeys: new Set(), ownKeys: new Map(), ownServerForSearch: false,
    builtInAllowed: false, strictSound: false, chosen: {}, azure: null,
};
const withKeys = (cloud: AiFacts['cloud'], ...keys: string[]): AiFacts => ({ ...NOTHING, cloud, mainReady: true, companyKeys: new Set(keys) });
/** Azure with only the texts set up, as most companies start. */
const azureText = (more: Partial<Record<AiJobId, AzureJobState>> = {}, facts: Partial<AiFacts> = {}): AiFacts => {
    const none: AzureJobState = { by: 'nothing', reason: 'no-endpoint' };
    const azure = Object.fromEntries(AI_JOBS.map((job) => [job, none])) as Record<AiJobId, AzureJobState>;
    return { ...NOTHING, cloud: 'azure-openai', mainReady: true, ...facts,
        azure: { ...azure, text: { by: 'azure' }, pictures: { by: 'azure' }, youtube: { by: 'nothing', reason: 'no-byo-key' }, ...more } };
};
const linesOf = (facts: AiFacts, jobs: readonly AiJobId[] = AI_JOBS, failed: readonly AiJobId[] = []): JobLine[] => jobs.map((job) => {
    const answer = answerJob(job, facts);
    const result = failed.includes(job) ? { at: 1, failure: 'key-refused' as const } : null;
    return { job, answer, result, state: stateOf(answer, result) };
});
const short = (ways: WayOn[]): string[] => ways.map((way) => ('way' in way ? `${way.kind} ${way.way.company}` : way.kind));
const shown = (job: AiJobId, facts: AiFacts, jobs?: readonly AiJobId[], failed?: readonly AiJobId[]): string[] => {
    const lines = linesOf(facts, jobs, failed);
    return short(waysOn(lines.find((line) => line.job === job) as JobLine, facts, lines));
};

describe('what a line says', () => {
    const ready = answerJob('youtube', withKeys('gemini', 'gemini'));
    it('worked, failed and filled in are three things', () => {
        expect([stateOf(ready, { at: 1 }), stateOf(ready, { at: 1, failure: 'busy' }), stateOf(ready, null)]).toEqual(['worked', 'no-answer', 'no-answer']);
    });
    it('missing, impossible in Azure, and left out', () => {
        expect(stateOf(answerJob('recordings', azureText()), null)).toBe('missing');
        expect(stateOf(answerJob('youtube', azureText()), null)).toBe('impossible');
        expect(stateOf(answerJob('youtube', azureText()), null, true)).toBe('left-out');
        expect(stateOf(ready, null, true)).toBe('no-answer'); // it works again, so it is not left out
    });
});

describe('ways on', () => {
    it.each<[string, AiJobId, AiFacts, string[]]>([
        ['Azure with texts only: IT first, then one key, then leave it', 'recordings', azureText(), ['it', 'key openai', 'key groq', 'leave']],
        ['Azure cannot read videos: no request to IT', 'youtube', azureText(), ['key gemini', 'leave']],
        ['strict sound: no other company', 'recordings', azureText({}, { strictSound: true }), ['it', 'leave']],
        ['turned off by the person: Azure can take it back', 'recordings', azureText({ recordings: { by: 'nothing', reason: 'off' } }), ['azure', 'key openai', 'key groq', 'leave']],
        ['the speech service is there, telling speakers apart is not chosen: no request to IT', 'speakers', azureText({ speakers: { by: 'nothing', reason: 'off' } }), ['azure', 'key deepgram', 'leave']],
        ['PDFs in Azure: only IT can add Claude', 'pdf', azureText(), ['it', 'leave']],
        ['a key that is there is offered before a new one', 'recordings', azureText({}, { companyKeys: new Set(['openai']) }), ['it', 'use openai', 'key groq', 'leave']],
        ['texts are filled in: nothing to do', 'text', azureText(), []],
        ['no AI at all', 'text', NOTHING, ['main']],
        ['pictures need another main AI', 'pictures', withKeys('deepseek', 'deepseek'), ['main']],
        ['pictures inside PDFs have a row of their own', 'page-pictures', withKeys('openai', 'openai'), ['page-pictures', 'leave']],
        ['a second key can do it too: a choice', 'recordings', { ...withKeys('openai', 'openai', 'groq'), chosen: { recordings: 'openai' } }, ['use groq']],
        ['the main AI reads PDFs itself, and another company can: a choice', 'pdf', withKeys('claude', 'claude', 'gemini'), ['use gemini']],
        ['the main AI reads PDFs itself, with one key: no choice', 'pdf', withKeys('claude', 'claude'), []],
    ])('%s', (_name, job, facts, expected) => {
        expect(shown(job, facts)).toEqual(expected);
    });
    it('the company that does more of what is missing comes first', () => {
        expect(shown('read-aloud', withKeys('claude', 'claude'), ['read-aloud', 'youtube'])[0]).toBe('key gemini');
        expect(shown('read-aloud', withKeys('claude', 'claude'), ['read-aloud', 'recordings'])[0]).toBe('key openai');
    });
    it('a job that failed offers another key of the same company, then the others, and leaving it out is no answer', () => {
        expect(shown('recordings', withKeys('openai', 'openai'), undefined, ['recordings'])).toEqual(['key openai', 'key groq']);
    });
    it('search can also stay on this computer', () => {
        expect(shown('search', withKeys('claude', 'claude'))).toContain('here');
    });
    it('strict sound: no outside company for any sound, in any situation', () => {
        for (const keys of [[], ['openai', 'gemini', 'groq']]) {
            const facts = azureText({}, { strictSound: true, companyKeys: new Set(keys), ownKeys: new Map([[PLUGIN_SECRET_IDS.DEEPGRAM, null]]) });
            for (const job of ['recordings', 'speakers', 'read-aloud', 'podcast'] as const) expect(shown(job, facts)).toEqual(['it', 'leave']);
        }
    });
});

describe('what IT is asked for', () => {
    it('everything that is missing, each thing once, nothing that Azure cannot do', () => {
        const facts = azureText();
        expect(partsForIt(linesOf(facts), facts)).toEqual(['claude', 'speech', 'search', 'voice', 'page-pictures']);
    });
    it('nothing without Azure', () => {
        expect(partsForIt(linesOf(NOTHING), NOTHING)).toEqual([]);
    });
});

describe('help me choose', () => {
    const can = (company: string, job: AiJobId): boolean => waysFor(job).some((way) => way.company === company);
    /** Every job that a tick of "What do you want to do?" stands for. */
    const START_JOBS = WANT_IDS.flatMap((id) => WANTS[id].job ?? []);
    const every = Array.from({ length: 2 ** START_JOBS.length }, (_unused, n) => START_JOBS.filter((_job, i) => n & (1 << i)));
    it('never needs more keys than the smallest set that does it all', () => {
        for (const ticks of every) {
            const jobs: AiJobId[] = ['text', ...ticks.filter((job) => job !== 'text')];
            const sets = Array.from({ length: 7 }, (_unused, n) => START_COMPANIES.filter((_c, i) => (n + 1) & (1 << i)))
                .filter((set) => jobs.every((job) => set.some((company) => can(company, job))));
            const start = adviseStart(ticks);
            expect(1 + start.later.length).toBe(Math.min(...sets.map((set) => set.length)));
            expect([...start.does, ...start.later.flatMap((l) => l.jobs)].sort()).toEqual([...jobs].sort());
        }
    });
    it('this computer does only what runs there', () => {
        expect(doneHere(['search', 'youtube'])).toEqual(['text', 'search']);
    });
});
