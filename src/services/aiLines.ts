/** Every AI job of the features that are on, with who does it and what was heard: what "Your AI", the pages of the settings and the privacy page show. */
import type AIOrganiserPlugin from '../main';
import { logger } from '../utils/logger';
import { momentary, stateOf, type JobLine } from './aiAdvice';
import { askOf, type JobAsk } from './aiCheck';
import type { Unclear } from './aiFailure';
import { readAiFacts } from './aiJobFacts';
import { AI_JOBS, answerJob, JOB_FEATURES, type AiFacts, type AiJobId } from './aiJobs';
import { isFeatureEnabled } from './featureService';

export interface AiLine extends JobLine {
    ask: JobAsk | null;
    /** Why the last question said nothing about the job. */
    unclear?: Unclear;
    /** Set up, and never tested on this device as it is now. */
    toTest: boolean;
}
export interface AiLook { facts: AiFacts; lines: AiLine[] }

export async function lineOf(plugin: AIOrganiserPlugin, job: AiJobId, facts: AiFacts): Promise<AiLine> {
    const answer = answerJob(job, facts);
    const ask = answer.now ? await askOf(plugin, job) : null;
    const result = ask ? await plugin.aiHeard.of(ask.use) : null;
    const silent = ask && await plugin.aiHeard.unclearOf(ask.use);
    const unclear = silent ?? (momentary(result?.failure) ? result?.failure : undefined);
    const state = stateOf(answer, result, plugin.settings.aiJobsLeftOut?.includes(job) ?? false);
    return { job, answer, ask, result, unclear, state, toTest: state === 'no-answer' && !!ask && !silent };
}

/** Null when it cannot be read: calling a job missing because a key could not be read would be wrong. */
export async function lookAtAi(plugin: AIOrganiserPlugin): Promise<AiLook | null> {
    const read = await readAiFacts(plugin);
    if (!read.ok) return null;
    const shown = AI_JOBS.filter((job) => JOB_FEATURES[job].length === 0 || JOB_FEATURES[job].some((id) => isFeatureEnabled(plugin.settings, id)));
    try {
        return { facts: read.value, lines: await Promise.all(shown.map((job) => lineOf(plugin, job, read.value))) };
    } catch {
        logger.warn('Settings', 'What does the jobs could not be looked up'); // no error text: it could hold an address or a key
        return null;
    }
}
