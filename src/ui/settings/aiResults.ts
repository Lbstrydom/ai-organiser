/** What a test showed, in words: for a line of "Your AI", and beside the row that was just changed. */
import type AIOrganiserPlugin from '../../main';
import type { Translations } from '../../i18n/types';
import { aiFailureText, toldText } from '../../services/aiFailure';
import { readAiFacts } from '../../services/aiJobFacts';
import { companyName, jobNeedText, type AiFacts, type AiJobId, type AiWay } from '../../services/aiJobs';
import { lineOf, type AiLine } from '../../services/aiLines';
import type { Retest } from '../../services/aiRetest';
import { logger } from '../../utils/logger';

/** No answer has no sign: the words say it. */
export const SIGN = { worked: '✓', failed: '✗', 'no-answer': '', missing: '✗', impossible: '✗', 'left-out': '–' } as const;

function byText(t: Translations, now: AiWay | 'azure' | null, inAzure: boolean): string {
    if (now === 'azure') return t.yourAi.byAzure;
    if (!now) return '';
    if (now.takes === 'server' || now.takes === 'consent') return t.yourAi.byHere;
    return (inAzure ? t.yourAi.byChoice : t.yourAi.by).replace('{company}', companyName(now.company, true));
}

/** `short`: why it did not work is said once for several jobs, above them. */
export function lineText(all: Translations, line: AiLine, inAzure: boolean, short = false): string {
    const t = all.yourAi;
    const { state, result, answer, unclear } = line;
    const day = result ? new Date(result.at) : null;
    const today = day?.toDateString() === new Date().toDateString();
    const date = day?.toLocaleDateString() ?? '';
    const by = byText(all, answer.now, inAzure);
    switch (state) {
        // "Stopped" says nothing new about something that worked.
        case 'worked': return `${today ? t.workedToday : t.worked.replace('{date}', date)}. ${by}${unclear && unclear !== 'stopped' ? ` ${t.thisTime} ${toldText(all, unclear)}` : ''}`;
        case 'failed': return `${today ? t.failedToday : t.failed.replace('{date}', date)}. ${result?.failure && !short ? aiFailureText(all, result.failure) : ''}`.trim();
        case 'no-answer': return unclear ? `${t.noAnswer} ${toldText(all, unclear)}` : `${t.setUpOnly} ${by}`;
        // The sign says it is missing. The main job takes nearly every company, so none is listed for it.
        case 'missing': return line.job === 'text' && !answer.azure && answer.ready.length === 0 && answer.add.length > 0
            ? `${all.aiJobs.needsAnyMain}.` : `${jobNeedText(all, answer, true)}.`;
        case 'impossible': return `${t.impossible}. ${answer.azure ? t.impossibleAzure : ''}`;
        default: return `${t.leftOut}.`;
    }
}

/** What a test of these jobs sends, so that it can be said before. */
export function sentText(t: Translations['yourAi'], jobs: readonly AiJobId[]): string {
    const parts = [...new Set(jobs.map((job) => t.sends[job]))];
    const last = parts.pop();
    return parts.length > 0 ? `${parts.join(', ')} ${t.sends.and} ${last}` : last ?? '';
}

/** The latest drawing in a place: an earlier one that is still looking things up gives way. */
const latest = new WeakMap<HTMLElement, object>();

/** One line per job that was tested because of a change. `place` keeps its element, so that a screen reader hears what is new. */
export async function drawResults(plugin: AIOrganiserPlugin, place: HTMLElement, run: Retest): Promise<void> {
    const { t } = plugin;
    if (run.changed.length === 0) return;
    const mine = {};
    latest.set(place, mine);
    let facts: AiFacts;
    let lines: AiLine[];
    try {
        const read = await readAiFacts(plugin);
        if (!read.ok) throw new Error(read.error);
        facts = read.value;
        lines = await Promise.all(run.changed.map((job) => lineOf(plugin, job, facts)));
    } catch {
        logger.warn('Settings', 'What was tested could not be shown'); // no error text: it could hold an address or a key
        // "Testing" or an older result must not stay as if it were true.
        if (latest.get(place) === mine) place.empty();
        return;
    }
    if (latest.get(place) !== mine) return;
    place.empty();
    place.addClass('ai-organiser-tested');
    place.createDiv({ text: run.changed.some((job) => run.waiting.has(job)) ? t.yourAi.testing : t.yourAi.tested, cls: 'ai-organiser-tested-title' });
    for (const line of lines) {
        const asking = run.waiting.has(line.job);
        const row = place.createDiv({ cls: `ai-organiser-tested-line is-${asking ? 'asking' : line.state}` });
        row.createSpan({ text: asking ? '' : SIGN[line.state], cls: 'ai-organiser-your-ai-sign', attr: { 'aria-hidden': 'true' } });
        row.createSpan({ text: `${t.aiJobs.names[line.job]}: ${asking ? t.yourAi.checking : lineText(t, line, !!facts.azure)}` });
    }
}
