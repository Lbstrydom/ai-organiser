import { GLANCE_TAGS, SECTIONS_ASKS, SECTIONS_BOUNDS } from '../meetingPipeline/glanceSections';
import { stampsFor } from '../meetingPipeline/transcriptFile';
import type { MinutesItem } from '../meetingPipeline/leanMinutes';

/**
 * The "At a glance" prompt: a short, bounded extraction over a timestamped transcript. The bounds are stated here and enforced again
 * by the parser, so a model that ignores them cannot grow the note. Numbers and times must come from the transcript; the code drops
 * any key fact it cannot find there.
 */
export const GLANCE_BOUNDS = { title: 80, purpose: 300, coreIssue: 300, keyFacts: 8, keyFactChars: 200, options: 6, optionChars: 200, nextSteps: 8, nextStepChars: 200 } as const;

export function buildMeetingGlancePrompt(transcript: string, language: string): string {
    const b = GLANCE_BOUNDS;
    const { text, stamp, rule } = stampsFor(transcript);
    return `<task>
Read the meeting transcript and return a short "at a glance" summary as JSON.
</task>

<requirements>
- Write in ${language}.
- Use only what the transcript says. Never invent a number, a date, a name or a risk rating.
- "title": a short title for the meeting, 3 to 8 words, that says what it was about (at most ${b.title} characters). No date, no time, no quotation marks.
- "purpose": one sentence on what the meeting was for (at most ${b.purpose} characters), or omit it.
- "core_issue": the main problem discussed (at most ${b.coreIssue} characters), or omit it.
- "key_facts": at most ${b.keyFacts} facts, each at most ${b.keyFactChars} characters, each with "at" = the [${stamp}] time in the transcript where it was said. A fact with a number must use the number exactly as spoken.
- "options": at most ${b.options} options that were weighed, each at most ${b.optionChars} characters. Leave empty if none.
- "next_steps": at most ${b.nextSteps} agreed next steps, each at most ${b.nextStepChars} characters. Leave empty if none.
- Leave a list empty rather than padding it.${rule}
</requirements>

<output_format>
Return only JSON:
{"title": "", "purpose": "", "core_issue": "", "key_facts": [{"text": "", "at": "${stamp}"}], "options": [], "next_steps": []}
</output_format>

<transcript>
${text}
</transcript>`;
}

/** Only with the items of the minutes: each matter is told in one place of the note. */
const ONE_HOME = `
- <items> lists what the rest of the note holds: actions (A), decisions (D), risks (R), open questions (Q), things put off (P) and points
  of the talk (N). They were checked, so never contradict them. The reader reads your summary first and the items below it, and each
  matter stands in the note once.
- So do not write a decision, a risk or a context in your own words: give the ids of the items, and the note shows their text there
  instead of below. "decision": "points" is 1 to 4 ids of decisions, the ones that matter most first; when there are no more than 4 in all,
  one section holds them all, and its heading fits them together. "risk": "items" is 1 or 2 ids of
  risks, open questions or things put off, about one matter, and no "text". "context": "items" is 1 or 2 ids of points of the talk, and
  no "text". You still write the "heading", and it fits exactly those items.
- "figures", "options" and "sequence" are in your own words. Use one only when it shows something the plain items do not: numbers side by side,
  a choice, or an order.
- The actions stand right below your summary with their owners and dates. Do not repeat them.
- "options" is only for alternatives that were still open at the end. What was settled is a decision.
- The "subtitle" says in one sentence how the meeting came out, not what was talked about. Do not repeat it in a heading.`;
/** The shape of the answer, with and without the items of the minutes. */
const FORMAT = (stamp: string, withItems: boolean): string => {
    const figures = `{"kind": "figures", "heading": "", "at": "${stamp}", "figures": [{"label": "", "value": "", "at": "${stamp}"}, {"label": "", "from": "", "to": "", "at": "${stamp}"}]`;
    const options = `{"kind": "options", "heading": "", "at": "${stamp}", "options": [{"name": "", "pros": [], "cons": []}]`;
    return withItems
        ? `  {"kind": "decision", "heading": "", "tag": "Decision", "at": "${stamp}", "points": ["D2", "D1"]},
  {"kind": "risk", "heading": "", "tag": "Schedule risk", "at": "${stamp}", "items": ["R1"]},
  ${figures}},
  ${options}}`
        : `  {"kind": "risk", "heading": "", "tag": "Schedule risk", "at": "${stamp}", "text": ""},
  ${figures}},
  ${options}}`;
};

/**
 * The "sections" prompt (glance v2): the model picks the few sections that fit this meeting, from a fixed set of kinds and tags. The
 * bounds and the tag list come from the stored contract, and the parser enforces them again; the code, not the model, orders sections.
 * `items`: what the minutes below the summary hold. The summary then agrees with them and says which it tells in full, so the note does not tell them twice.
 */
export function buildMeetingSectionsPrompt(transcript: string, language: string, items: readonly MinutesItem[] = []): string {
    const b = SECTIONS_BOUNDS;
    const { text, stamp, rule } = stampsFor(transcript);
    return `<task>
Read the meeting transcript and return a short summary of it as JSON: a title, one subtitle sentence, and the few sections that best
capture what this meeting was about.
</task>

<requirements>
- Write in ${language}.
- Use only what the transcript says. Never invent a number, a date, a name, a unit, a role or a risk rating.
- "title": 3 to 8 words saying what the meeting was about (at most ${b.title} characters). No date, no time, no quotation marks.
- "subtitle": one sentence on what was discussed and what changed (at most ${SECTIONS_ASKS.subtitle} characters).
- "sections": 2 to ${b.sections} sections, choosing only the kinds that fit this meeting. Each kind at most once, except where two
  separate topics truly need it. Leave a kind out rather than pad it. Kinds:
  - "decision": what was decided. "points": 1 to ${b.points.max} short points (each at most ${SECTIONS_ASKS.point} characters). Only decisions
    actually reached, not proposals.
  - "risk": the main problem, blocker or risk discussed. "text": at most ${b.text} characters.
  - "figures": key numbers. "figures": 1 to ${b.figures.max} items, each {"label": what it measures (at most ${b.figures.label}
    characters), "value": the number with its unit exactly as spoken, e.g. "140 MW"} or, for a change, {"label", "from": old, "to": new}
    (each value at most ${SECTIONS_ASKS.figureValue} characters, only the number and its unit), and "at" = the [${stamp}] time where that number was said.
  - "options": alternatives that were weighed. "options": 2 to ${b.options.max} items {"name", "pros": [], "cons": []}, each pro or con
    at most ${b.options.chars} characters and only as stated in the meeting. Leave pros or cons empty rather than invent one.
  - "sequence": stages of a process or plan in order. "steps": 2 to ${b.steps.max} items {"title", "detail"}. Stages, not tasks: no
    owners and no deadlines (those belong to the actions list).
  - "context": background needed to understand the meeting. "text": at most ${b.text} characters.
- Every section has "at" = the [${stamp}] time in the transcript where it is discussed.
- Every section has a "heading" (at most ${SECTIONS_ASKS.heading} characters) that names the specific topic, such as "Engine
  delivery moves to 2030", and may have one "tag" from exactly this list: ${GLANCE_TAGS.join(', ')}. Use no other tag.
- Plain text only: no markdown, no links, no lists inside strings.${rule}${items.length > 0 ? ONE_HOME : ''}
</requirements>

<output_format>
Return only JSON:
{"title": "", "subtitle": "", "sections": [
${FORMAT(stamp, items.length > 0)}
]}
</output_format>

<transcript>
${text}
</transcript>${items.length > 0 ? `\n\n<items>\n${items.map((i) => `${i.id}: ${i.text}`).join('\n')}\n</items>` : ''}`;
}
