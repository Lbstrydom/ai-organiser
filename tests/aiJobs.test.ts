import { describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en';
import { PLUGIN_SECRET_IDS } from '../src/core/secretIds';
import { AI_JOBS, answerJob, azureSupportFor, companyName, jobNeedText, waysFor, type AiFacts, type AiJobId } from '../src/services/aiJobs';

const nobody: AiFacts = {
    cloud: 'openai', ownServerIsMain: false, mainReady: false, companyKeys: new Set(), ownKeys: new Map(),
    ownServerForSearch: false, builtInAllowed: false, strictSound: false, chosen: {}, azure: null,
};
const withKey = (company: 'openai' | 'gemini' | 'claude'): AiFacts => ({ ...nobody, cloud: company, mainReady: true, companyKeys: new Set([company]) });
const inAzure = (over: Partial<AiFacts> = {}): AiFacts => ({
    ...nobody, cloud: 'azure-claude', mainReady: true, ...over,
    azure: Object.fromEntries(AI_JOBS.map((job) => [job, job === 'youtube' ? { by: 'nothing', reason: 'no-byo-key' } : { by: 'nothing', reason: 'no-endpoint' }])) as AiFacts['azure'],
});
const works = (facts: AiFacts): AiJobId[] => AI_JOBS.filter((job) => answerJob(job, facts).ready.length > 0);

describe('what one key can do', () => {
    it.each([
        ['openai', ['text', 'pictures', 'recordings', 'search', 'read-aloud']],
        ['gemini', ['text', 'pictures', 'pdf', 'youtube', 'search', 'read-aloud', 'podcast']],
        ['claude', ['text', 'pictures', 'pdf', 'web-research']],
    ] as const)('%s', (company, jobs) => expect(works(withKey(company))).toEqual(jobs));

    it('says so also when another company is set', () => {
        const answer = answerJob('read-aloud', { ...withKey('openai'), chosen: { 'read-aloud': 'gemini' } });
        expect(answer.now).toBeNull();
        expect(answer.ready.map((w) => w.company)).toEqual(['openai']);
        expect(jobNeedText(en, answer)).toBe('Your key can do it: choose OpenAI for this in the settings');
        expect(jobNeedText(en, answerJob('read-aloud', { ...withKey('openai'), chosen: { 'read-aloud': 'openai-gpt-audio' } }))).toBe('Works with your key');
    });
});

describe('what is not known is not available', () => {
    it('nobody has nothing, and every way stands under what can be added', () => {
        for (const job of AI_JOBS) {
            const answer = answerJob(job, nobody);
            expect({ now: answer.now, ready: answer.ready, add: answer.add, azure: answer.azure }).toEqual({ now: null, ready: [], add: waysFor(job), azure: null });
        }
    });
    it('an unknown job or a stored value of another version', () => {
        for (const job of ['fly' as AiJobId, 'constructor' as AiJobId]) {
            const answer = answerJob(job, inAzure());
            expect(answer).toEqual({ now: null, ready: [], add: [], azure: { support: 'none' } });
            expect(jobNeedText(en, answer)).toBe('Not available');
        }
        expect(answerJob('speakers', { ...nobody, ownKeys: new Map([[PLUGIN_SECRET_IDS.DEEPGRAM, null]]), chosen: { speakers: 'assemblyai' } }).now).toBeNull();
    });
});

describe('company Azure', () => {
    it('YouTube cannot come from IT, a Gemini key can do it', () => {
        const answer = answerJob('youtube', inAzure());
        expect(answer.azure).toEqual({ support: 'none', reason: 'no-byo-key' });
        expect(jobNeedText(en, answer)).toBe('Needs a key from Gemini (Google)');
    });
    it('what Azure can do itself is said first, the outside ways stand beside it', () => {
        const answer = answerJob('recordings', inAzure());
        expect(jobNeedText(en, answer)).toBe('Not set up in your Azure yet');
        expect(answer.add.map((w) => w.company)).toEqual(['openai', 'groq']);
        expect(azureSupportFor('web-research')).toBe('partial');
    });
    it('says what Azure still needs also when a personal key is there', () => {
        const answer = answerJob('recordings', inAzure({ companyKeys: new Set(['openai']) }));
        expect(answer.ready.map((w) => w.company)).toEqual(['openai']);
        expect(jobNeedText(en, answer)).toBe('Not set up in your Azure yet');
    });
    it('texts, pictures and PDFs have no way outside', () => {
        for (const job of ['text', 'pictures', 'pdf'] as const) {
            const { ready, add } = answerJob(job, inAzure({ companyKeys: new Set(['gemini', 'claude', 'openai']) }));
            expect([...ready, ...add].filter((w) => w.company !== 'own-server')).toEqual([]);
        }
    });
    it('with strict sound no outside company is named for sound, whatever keys there are', () => {
        const facts = inAzure({ strictSound: true, companyKeys: new Set(['gemini', 'openai', 'groq']), ownKeys: new Map([[PLUGIN_SECRET_IDS.DEEPGRAM, null]]) });
        for (const job of ['recordings', 'speakers', 'read-aloud', 'podcast'] as const) {
            const { now, ready, add } = answerJob(job, facts);
            expect({ now, ready, add }).toEqual({ now: null, ready: [], add: [] });
        }
        expect(answerJob('youtube', facts).ready).toHaveLength(1); // not sound: the switch is about recordings and voices
    });
});

it('one line says what is needed', () => {
    expect(jobNeedText(en, answerJob('recordings', nobody))).toBe('Needs a key from OpenAI or Groq');
    expect(jobNeedText(en, answerJob('pictures', nobody))).toBe('Needs OpenAI, Gemini (Google), Claude (Anthropic) or AWS Bedrock as your main AI');
    expect(jobNeedText(en, answerJob('search', { ...nobody, builtInAllowed: true }))).toBe('Works on this computer or your own server');
    expect(jobNeedText(en, { now: 'azure', ready: [], add: [], azure: { support: 'full' } })).toBe('Works with your Azure');
    expect(companyName('something-new')).toBe('Something-new');
});
