/**
 * Stage 5 of the pipeline: from the transcript to the content the note is rendered from. Provider calls are ports, so the parsing,
 * bounding, grounding and truncation handling are tested without a model.
 *
 * Schemas degrade, they do not hard-fail: unknown fields drop, over-long text truncates, malformed items are dropped and counted. A
 * response that stopped on the length limit is NOT repaired: it is retried once with the input halved, then fails.
 */
import { Result, err, ok } from '../../core/result';
import { tryExtractJson } from '../../utils/responseParser';
import { oneLine } from '../../utils/smallHelpers';
import { getMaxContentCharsForModel, truncateAtBoundary } from '../tokenLimits';
import { GLANCE_BOUNDS, buildMeetingGlancePrompt, buildMeetingSectionsPrompt } from '../prompts/meetingGlancePrompts';
import { SECTIONS_OUT_CHARS } from './glanceSections';
import { parseSections } from './glanceSectionsParse';
import type { LeanMinutes } from './leanMinutes';
import { VOICE_BOUNDS, buildVoiceNotePrompt } from '../prompts/voiceNotePrompts';
import { buildLevels, type LevelsInput, type LevelsMade, type LevelsSource } from './levelsBuild';
import { buildLevelsPrompt } from '../prompts/meetingLevelsPrompts';
import { hasStoredBrief, isLevels, type Layout } from './meetingNoteFormat';
import type { BriefMeetingContent, ClassicMeetingContent, Glance, KeyFact, MeetingAction, MeetingContent, VoiceContent } from './meetingNoteFormat';
import { codeOnlyBrief, buildBrief, type BriefInput, type ExecBriefV1 } from './execBrief';
import { briefRequest, parseBriefReply } from './execBriefParse';
import { joinPromptParts } from '../prompts/promptParts';
import { cleanTitle, validDue } from './meetingNoteFormat';
import { formatClock, linesToPrompt, parseClock, type TranscriptLine } from './transcriptFile';

export interface LlmReply { text: string; truncated: boolean }

export interface GenerateMeetingPorts {
    /** One model call; `err` is a transport or provider failure */
    callLlm(prompt: string, maxTokens: number, signal: AbortSignal): Promise<Result<LlmReply>>;
    /** The minutes core over the whole transcript: JSON actions and the rendered minutes markdown. `lean`: the parts, for minutes that leave out what the summary says */
    minutes(lines: readonly TranscriptLine[], signal: AbortSignal): Promise<Result<{ actions: MeetingAction[]; markdown: string; lean?: LeanMinutes; /** Only for a brief target: the checked reading the brief is made from */ brief?: BriefInput; /** Only for a layout in levels: what goes with the brief input */ levels?: LevelsSource }>>;
    /**
     * The topics call of a note in levels: the whole meeting in one call, its reply as read. An err 'too-long', 'cut-off' or 'unreadable'
     * leaves the note code makes alone, and so does a failed call on the last try. Absent: code alone.
     */
    topics?(system: string, user: string, transcriptChars: number, signal: AbortSignal): Promise<Result<Record<string, unknown>>>;
    /** The note's own kind, which a remake keeps */
    levelsKind?: 'levels' | 'info';
    /** The day of the meeting, YYYY-MM-DD */
    meetingDay?: string;
    /** The output-language setting, for the check of the levels layout */
    noteLanguage?: string;
    /** The deterministic spoken-task cues over the transcript text, merged into a voice note's actions */
    spokenTasks(text: string): string[];
    language: string;
    /** Characters of transcript one call may take; a longer voice note is done in parts of this size */
    inputBudgetChars: number;
    /** The same for a meeting's summary, which reads the meeting in ONE call ({@link summaryBudgetChars}); absent is `inputBudgetChars` */
    summaryBudgetChars?: number;
    log(message: string): void;
    /** The meeting summary layout for this generation; absent is 'classic' (today's glance, unchanged) */
    summaryStyle?: 'sections' | 'classic';
    /**
     * The note layout this generation is for (plan D6): absent or 'classic' is today's path, unchanged. Every other layout is made from
     * `minutes().brief`; without that input it is an error, or, with `briefFallback` (a note written for the first time), the classic note
     * from the same reading. A layout in levels is made by `buildLevels`, which settles its kind: `levels` or `info`.
     */
    layout?: Layout;
    briefFallback?: boolean;
    /** A brief call that fails leaves the brief that code makes alone, instead of failing the making: for the queue's last try, so a call that never works still ends in a note */
    briefLastTry?: boolean;
    /** The model's output limit in tokens, for the brief call; absent is no limit */
    outputLimit?: number;
}

/** What every model got before the budget followed the model; never less than this. */
const SUMMARY_BUDGET_MIN = 60_000;
/** About seven hours of talk: past any real meeting, and a bound on what one call may cost. */
const SUMMARY_BUDGET_MAX = 400_000;

/**
 * Characters of transcript the summary call may take for this model. A summary that does not fit loses the MIDDLE of the meeting, so the
 * budget is what the model can read, not a fixed size. Half the window: four characters a token is an estimate for English, and other
 * languages take up to twice the tokens.
 */
export function summaryBudgetChars(provider: string, model?: string): number {
    return Math.min(SUMMARY_BUDGET_MAX, Math.max(SUMMARY_BUDGET_MIN, Math.floor(getMaxContentCharsForModel(provider, model) / 2)));
}

/** One line of at most `n` characters. A longer text ends at a sentence, else at a word with an ellipsis, never inside a word. */
const cap = (s: unknown, n: number): string => {
    const t = typeof s === 'string' ? oneLine(s) : '';
    if (t.length <= n) return t;
    const cut = truncateAtBoundary(t, n - 1, '').trim();
    return /[.!?]$/.test(cut) ? cut : `${cut}…`;
};
/** The summaries of a note read in parts as one of at most `n` characters. When they do not fit, each part gets the same room, so the end of the note is not the part that is lost. */
const joinSummaries = (parts: readonly string[], n: number): string => {
    const said = parts.filter((x) => x !== '');
    const all = said.join(' ');
    return all.length <= n ? all : said.map((x) => cap(x, Math.floor((n - said.length + 1) / said.length))).join(' ');
};
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const tokensFor = (chars: number): number => Math.ceil((chars / 3.5) * 1.25) + 64;

/** Normalised wording for de-duplication. */
export const normText = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ---- grounding -----------------------------------------------------------------------------------------------------------------

const NUMBER = /\d[\d.,]*\s?(?:%|€|\$|£|k|m|bn)?/gi;

/** Groups of three after a non-zero start, and perhaps a decimal part behind the other mark */
const GROUPED = /^[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*(?:(?!\1)[.,]\d+)?$/;

/** A number in one form however it was written: no grouping marks, a point for the decimals, so 1.5 never reads as 15 */
function canonNumber(said: string): string {
    let s = said.replace(/[^\d.,]/g, '').replace(/[.,]+$/, '');
    const group = GROUPED.exec(s)?.[1];
    if (group) s = s.split(group).join('');
    s = s.replace(',', '.');
    return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

const numbersOf = (t: string): string[] => (t.match(NUMBER) ?? []).map(canonNumber).filter((n) => n !== '');

/**
 * A key fact is kept only if its time exists in the transcript and every number it quotes occurs in the transcript within 60 seconds of
 * that time. The prompt forbids inventing numbers; this enforces it.
 */
export function groundKeyFact(f: KeyFact, lines: readonly TranscriptLine[]): boolean {
    const at = parseClock(f.at);
    if (at === null || lines.length === 0) return false;
    if (!lines.some((l) => Math.abs(l.at - at) <= 60)) return false;
    const near = lines.filter((l) => Math.abs(l.at - at) <= 60).map((l) => l.text).join(' ');
    const heard = new Set(numbersOf(near));
    return numbersOf(f.text).every((n) => heard.has(n));
}

// ---- parsing -------------------------------------------------------------------------------------------------------------------

export function parseGlance(text: string, lines: readonly TranscriptLine[]): { glance: Glance; dropped: number; title?: string } | null {
    const raw = tryExtractJson(text);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const b = GLANCE_BOUNDS;
    let dropped = 0;
    const facts: KeyFact[] = [];
    for (const f of asList(o.key_facts).slice(0, b.keyFacts * 2)) {
        const r = (typeof f === 'object' && f !== null ? f : {}) as Record<string, unknown>;
        const t = cap(r.text, b.keyFactChars);
        const at = typeof r.at === 'string' ? r.at.trim().replace(/^\[|\]$/g, '') : '';
        const clock = parseClock(at);
        const fact: KeyFact = { text: t, at: clock === null ? '' : formatClock(clock) };
        if (t === '' || fact.at === '' || !groundKeyFact(fact, lines)) { dropped++; continue; }
        if (facts.length < b.keyFacts) facts.push(fact);
    }
    const strings = (v: unknown, n: number, chars: number): string[] => asList(v).map((x) => cap(x, chars)).filter((x) => x !== '').slice(0, n);
    return {
        glance: {
            ...(cap(o.purpose, b.purpose) ? { purpose: cap(o.purpose, b.purpose) } : {}),
            ...(cap(o.core_issue, b.coreIssue) ? { coreIssue: cap(o.core_issue, b.coreIssue) } : {}),
            keyFacts: facts,
            options: strings(o.options, b.options, b.optionChars),
            nextSteps: strings(o.next_steps, b.nextSteps, b.nextStepChars),
        },
        dropped,
        ...withTitle(o.title, b.title),
    };
}

/** `{ title }` when the model gave a usable one, else nothing: a missing or unusable title degrades to the import's own. */
const withTitle = (raw: unknown, max: number): { title?: string } => { const t = cleanTitle(raw, max); return t ? { title: t } : {}; };

export function parseVoice(text: string): { summary: string; ideas: string[]; actions: MeetingAction[]; title?: string } | null {
    const raw = tryExtractJson(text);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const b = VOICE_BOUNDS;
    const actions: MeetingAction[] = [];
    for (const a of asList(o.actions)) {
        const r = (typeof a === 'object' && a !== null ? a : {}) as Record<string, unknown>;
        const t = cap(r.text, b.actionChars);
        if (t === '') continue;
        const clock = typeof r.at === 'string' ? parseClock(r.at.replace(/^\[|\]$/g, '')) : null;
        const due = typeof r.due === 'string' ? validDue(r.due.trim()) : undefined;
        actions.push({ text: t, owner: '', ...(due ? { due } : {}), ...(clock !== null ? { at: formatClock(clock) } : {}) });
        if (actions.length >= b.actions) break;
    }
    return {
        summary: cap(o.summary, b.summary),
        ideas: asList(o.ideas).map((x) => cap(x, b.ideaChars)).filter((x) => x !== '').slice(0, b.ideas),
        actions,
        ...withTitle(o.title, b.title),
    };
}

/** De-duplicate by wording, keeping the first (so a model action keeps its time and date over a bare spoken-task cue). */
export function mergeActions(first: readonly MeetingAction[], second: readonly MeetingAction[]): MeetingAction[] {
    const seen = new Set<string>();
    const out: MeetingAction[] = [];
    for (const a of [...first, ...second]) {
        const k = normText(a.text);
        if (k === '' || seen.has(k)) continue;
        seen.add(k);
        out.push(a);
    }
    return out;
}

// ---- one bounded call, with the halving retry --------------------------------------------------------------------------------

/**
 * A transcript that fits is given back as it is. One that does not is cut without losing its ends: a long line is cut to a quarter of the budget, then the opening and
 * the closing lines are kept (60 / 40) and the middle is dropped. Timestamps stay on every line that is kept, so grounding still holds.
 */
export function fitToBudget(lines: readonly TranscriptLine[], budgetChars: number): TranscriptLine[] {
    if (linesToPrompt(lines).length <= budgetChars) return [...lines];
    const cap = Math.max(200, Math.floor(budgetChars / 4));
    const clipped = lines.map((l) => (l.text.length > cap ? { ...l, text: `${l.text.slice(0, cap)}...` } : l));
    if (linesToPrompt(clipped).length <= budgetChars) return clipped;
    const head: TranscriptLine[] = [];
    const tail: TranscriptLine[] = [];
    const size = (l: TranscriptLine): number => linesToPrompt([l]).length + 1;
    let i = 0;
    let j = clipped.length - 1;
    let headUsed = 0;
    while (i <= j && headUsed + size(clipped[i]) <= budgetChars * 0.6) { headUsed += size(clipped[i]); head.push(clipped[i]); i++; }
    let tailUsed = 0;
    while (j >= i && tailUsed + size(clipped[j]) <= budgetChars * 0.4) { tailUsed += size(clipped[j]); tail.push(clipped[j]); j--; }
    return [...head, ...tail.reverse()];
}

async function boundedCall<T>(
    lines: readonly TranscriptLine[], budgetChars: number, p: GenerateMeetingPorts, signal: AbortSignal,
    build: (transcript: string) => string, outChars: number, parse: (text: string) => T | null,
): Promise<Result<T>> {
    // A cancel stops both ends of the call: nothing is sent after it, and a reply that still arrives is not used
    if (signal.aborted) return err('plaud-cancelled');
    const kept = fitToBudget(lines, budgetChars);
    const text = linesToPrompt(kept);
    const left = linesToPrompt(lines).length - text.length;
    if (left > 0) p.log(`${left} characters of the transcript did not fit one call and were left out of the summary`);
    const reply = await p.callLlm(build(text), tokensFor(outChars), signal);
    if (signal.aborted) return err('plaud-cancelled');
    if (!reply.ok) return err(reply.error);
    // A cut-off answer is never kept as if it were whole: retrying on half the transcript would silently drop the other half.
    if (reply.value.truncated) return err('plaud-process-generate-truncated');
    const parsed = parse(reply.value.text);
    return parsed ? ok(parsed) : err('plaud-process-generate-failed');
}

// ---- the two generators ---------------------------------------------------------------------------------------------------------

/** What the topics call may fail with that no new try would change: then the note is code's own */
const NO_TOPICS: ReadonlySet<string> = new Set(['too-long', 'cut-off', 'unreadable']);

/** The note in levels: one call writes its reading layers, code grounds them; without a usable reply, code makes the note alone. */
async function levelsBrief(x: LevelsInput, p: GenerateMeetingPorts, signal: AbortSignal): Promise<Result<LevelsMade>> {
    if (signal.aborted) return err('plaud-cancelled');
    const alone = (why: string): Result<LevelsMade> => {
        p.log(`The note in levels was made without the model (${why})`);
        const made = buildLevels(x, null);
        return made.ok ? made : err('plaud-process-generate-failed');
    };
    if (!p.topics) return alone('no call for it');
    const transcript = linesToPrompt(x.lines);
    const prompt = buildLevelsPrompt({
        language: p.language,
        ...(x.kind ? { kind: x.kind === 'info' ? 'information' as const : 'working' as const } : {}),
        firstReading: x.input.rows.filter((r) => !r.twice).map((r) => `${r.id} | ${r.owner ?? ''} | ${r.text.replace(/\|/g, '/')}`).join('\n'),
        transcript,
    });
    const reply = await p.topics(prompt.system, prompt.user, transcript.length, signal);
    if (signal.aborted) return err('plaud-cancelled');
    if (!reply.ok) {
        if (NO_TOPICS.has(reply.error) || (p.briefLastTry && reply.error === 'plaud-process-generate-failed')) return alone(reply.error);
        return err(reply.error);
    }
    const made = buildLevels(x, reply.value);
    if (!made.ok) return alone('the reply did not pass its last check');
    if (made.value.dropped > 0) p.log(`${made.value.dropped} item(s) of the reading layers dropped: not borne out by the transcript`);
    return made;
}

/**
 * The brief from its input: one bounded call for the judgement (the Bottom line, the picks, figures and options), and code for the rest.
 * A call that cannot be made, or whose reply is cut off or not usable, leaves the brief that code makes alone. A call that fails is an
 * error, as in the classic layout, so the caller tries it again (the reading is on file and is not paid for twice); only on the caller's
 * last try (`briefLastTry`) does it leave the code's brief as well. A cancel stops every path.
 */
export async function generateBrief(input: BriefInput, lines: readonly TranscriptLine[], p: GenerateMeetingPorts, signal: AbortSignal): Promise<Result<{ brief: ExecBriefV1; title?: string }>> {
    // A cancel stops every path, the code-only one included: a cancelled generation never returns a brief
    if (signal.aborted) return err('plaud-cancelled');
    const fallback = (why: string): Result<{ brief: ExecBriefV1 }> => {
        p.log(`The brief was made without the model (${why})`);
        const made = codeOnlyBrief(input);
        if (made.ok) return ok({ brief: made.value });
        p.log(`The brief could not be made from the items alone (${made.error})`);
        return err('plaud-process-generate-failed');
    };
    const request = briefRequest(input, lines, p.language, p.summaryBudgetChars ?? p.inputBudgetChars, p.outputLimit ?? Infinity);
    if (!request.call) return fallback(request.reason === 'output' ? 'the model writes too little for it' : 'the items alone do not fit one call');
    p.log(`The brief call reads ${request.counts.items} items and ${request.counts.windows + request.counts.ends} transcript lines`);
    const reply = await p.callLlm(joinPromptParts(request.stablePrefix, request.prompt), request.maxTokens, signal);
    if (signal.aborted) return err('plaud-cancelled');
    // Only a plain failure of the call: a code that asks something of the person is always theirs to see
    if (!reply.ok) return p.briefLastTry && reply.error === 'plaud-process-generate-failed' ? fallback('the call failed') : err(reply.error);
    if (reply.value.truncated) return fallback('the reply was cut off');
    const parsed = parseBriefReply(reply.value.text, lines, input.rows, request.caps);
    if (!parsed) return fallback('the reply was not usable');
    const made = buildBrief(input, parsed);
    if (!made.ok) return fallback(made.error === 'brief-coverage' ? 'an item would have been lost or shown twice' : 'the brief did not pass its last check');
    const dropped = parsed.dropped + made.value.dropped;
    if (dropped > 0) p.log(`${dropped} brief item(s) dropped: not grounded, not placed, past their cap, not usable or with no words`);
    return ok({ brief: made.value.brief, ...(parsed.title ? { title: parsed.title } : {}) });
}

export function generateMeetingContent(lines: readonly TranscriptLine[], p: GenerateMeetingPorts & { layout?: 'classic' }, signal: AbortSignal): Promise<Result<ClassicMeetingContent>>;
export function generateMeetingContent(lines: readonly TranscriptLine[], p: GenerateMeetingPorts, signal: AbortSignal): Promise<Result<MeetingContent>>;
export async function generateMeetingContent(lines: readonly TranscriptLine[], p: GenerateMeetingPorts, signal: AbortSignal): Promise<Result<MeetingContent>> {
    const minutes = await p.minutes(lines, signal);
    if (!minutes.ok) return err(minutes.error);
    const { layout } = p;
    if (layout !== undefined && hasStoredBrief(layout)) {
        if (signal.aborted) return err('plaud-cancelled');
        const input = minutes.value.brief;
        if (input && isLevels(layout)) {
            const source = minutes.value.levels ?? { actionIds: [], unsure: [], briefParts: [] };
            const made = await levelsBrief({
                input, source, actions: minutes.value.actions, lines,
                ...(p.levelsKind ? { kind: p.levelsKind } : {}), ...(p.meetingDay ? { day: p.meetingDay } : {}), ...(p.noteLanguage ? { noteLanguage: p.noteLanguage } : {}),
            }, p, signal);
            if (!made.ok) return err(made.error);
            const { brief, actions, title } = made.value;
            return ok({ kind: 'meeting', layout: brief.levels?.kind ?? 'levels', brief, actions, ...(title ? { title } : {}) });
        }
        if (input) {
            const brief = await generateBrief(input, lines, p, signal);
            if (!brief.ok) return err(brief.error);
            const content: BriefMeetingContent = { kind: 'meeting', layout, brief: brief.value.brief, actions: minutes.value.actions, ...(brief.value.title ? { title: brief.value.title } : {}) };
            return ok(content);
        }
        // A brief target without its input is never written as a classic note by accident (plan D6 step 2); only a first write may.
        if (!p.briefFallback) return err('meeting-brief-input-missing');
        p.log('The note is written in the classic layout: the reading gave no items for the brief');
    }
    const budget = p.summaryBudgetChars ?? p.inputBudgetChars;
    const { lean } = minutes.value;
    const asLean = lean ? { lean: true as const } : {};
    if (p.summaryStyle === 'sections') {
        // The items stand in the same prompt: they take room from the transcript, and never more than half. One that does not fit stays in the minutes.
        let room = Math.floor(budget / 2);
        const items = lean?.items.filter((i) => { room -= i.id.length + i.text.length + 3; return room >= 0; });
        const left = items && items.length > 0 ? budget - items.reduce((n, i) => n + i.id.length + i.text.length + 3, 0) : budget;
        const sections = await boundedCall(lines, left, p, signal, (t) => buildMeetingSectionsPrompt(t, p.language, items), SECTIONS_OUT_CHARS, (text) => parseSections(text, lines, items));
        if (!sections.ok) return err(sections.error);
        if (sections.value.dropped > 0) p.log(`${sections.value.dropped} summary item(s) dropped: not grounded in the transcript or not usable`);
        const t = sections.value.title;
        return ok({ kind: 'meeting', glance: sections.value.glance, actions: minutes.value.actions, minutes: lean ? lean.render(sections.value.said) : minutes.value.markdown, ...asLean, ...(t ? { title: t } : {}), ...(lean && lean.outline.length > 0 ? { outline: [...lean.outline] } : {}) });
    }
    const b = GLANCE_BOUNDS;
    const outChars = b.title + b.purpose + b.coreIssue + b.keyFacts * b.keyFactChars + b.options * b.optionChars + b.nextSteps * b.nextStepChars;
    const glance = await boundedCall(lines, budget, p, signal, (t) => buildMeetingGlancePrompt(t, p.language), outChars, (text) => parseGlance(text, lines));
    if (!glance.ok) return err(glance.error);
    if (glance.value.dropped > 0) p.log(`${glance.value.dropped} key fact(s) dropped: not grounded in the transcript`);
    const title = glance.value.title;
    return ok({ kind: 'meeting', glance: glance.value.glance, actions: minutes.value.actions, minutes: lean ? lean.render(new Set()) : minutes.value.markdown, ...asLean, ...(title ? { title } : {}), ...(lean && lean.outline.length > 0 ? { outline: [...lean.outline] } : {}) });
}

/** A line too long for one call, as several lines at the same time and speaker, cut between words. Nothing of it is left out. */
function splitLine(line: TranscriptLine, budgetChars: number): TranscriptLine[] {
    const room = Math.max(1, budgetChars - linesToPrompt([{ ...line, text: '' }]).length - 1);
    if (line.text.length <= room) return [line];
    const out: TranscriptLine[] = [];
    let rest = line.text;
    while (rest.length > room) {
        const space = rest.lastIndexOf(' ', room);
        const cut = space > 0 ? space : room;
        out.push({ ...line, text: rest.slice(0, cut) });
        rest = rest.slice(cut).trimStart();
    }
    if (rest !== '') out.push({ ...line, text: rest });
    return out;
}

/** Lines split into parts that each fit one call (a part is never empty). */
export function partition(lines: readonly TranscriptLine[], budgetChars: number): TranscriptLine[][] {
    const parts: TranscriptLine[][] = [];
    let cur: TranscriptLine[] = [];
    let size = 0;
    for (const l of lines.flatMap((line) => splitLine(line, budgetChars))) {
        const n = linesToPrompt([l]).length + 1;
        if (cur.length > 0 && size + n > budgetChars) { parts.push(cur); cur = []; size = 0; }
        cur.push(l);
        size += n;
    }
    if (cur.length > 0) parts.push(cur);
    return parts;
}

export async function generateVoiceContent(lines: readonly TranscriptLine[], p: GenerateMeetingPorts, signal: AbortSignal): Promise<Result<VoiceContent>> {
    const b = VOICE_BOUNDS;
    const outChars = b.title + b.summary + b.ideas * b.ideaChars + b.actions * b.actionChars;
    // A note larger than one call is partitioned; each part is extracted under the same bounds and the results merged deterministically.
    const results: NonNullable<ReturnType<typeof parseVoice>>[] = [];
    for (const part of partition(lines, p.inputBudgetChars)) {
        const one = await boundedCall(part, p.inputBudgetChars, p, signal, (t) => buildVoiceNotePrompt(t, p.language), outChars, parseVoice);
        if (!one.ok) return err(one.error);
        results.push(one.value);
    }
    if (results.length === 0) return err('plaud-process-generate-failed');
    const summary = joinSummaries(results.map((r) => r.summary), b.summary);
    const ideas: string[] = [];
    const seenIdeas = new Set<string>();
    for (const i of results.flatMap((r) => r.ideas)) { const k = normText(i); if (k !== '' && !seenIdeas.has(k)) { seenIdeas.add(k); ideas.push(i); } }
    const modelActions = results.reduce<MeetingAction[]>((acc, r) => mergeActions(acc, r.actions), []);
    // What the deterministic cues find is added, so nothing the old path would have found is lost.
    const cues: MeetingAction[] = p.spokenTasks(lines.map((l) => l.text).join('\n')).map((text) => ({ text: cap(text, b.actionChars), owner: '' }));
    // A partitioned note takes the first part's title: it names how the note opens, which is what the person will recognise.
    const title = results.find((r) => r.title)?.title;
    return ok({ kind: 'voice', summary, ideas: ideas.slice(0, b.ideas), actions: mergeActions(modelActions, cues).slice(0, b.actions), ...(title ? { title } : {}) });
}
