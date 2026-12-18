import type { PromptParts } from './promptParts';
import { stampsFor } from '../meetingPipeline/transcriptFile';

/**
 * The brief layout's one call: the model judges, code places. It returns item ids and short bullets only, never a heading; the parser
 * checks every id and number against the items and the transcript, and code renders the note.
 *
 * The head is the fixed instructions only, byte-equal for every meeting, language and model: the language, this call's limits, the items
 * and the transcript windows are in the tail.
 */
const HEAD = `<task>
You get the checked items of one meeting, each with an id, and the parts of its transcript around them. Return JSON that says what a
busy reader must know first. Never write a heading, and never restate an item word for word.
</task>

<requirements>
- Use only the items and the transcript. Never invent a number, a date, a name or a unit.
- "bullets": the Bottom line, at most the number of bullets in <limits>, each one short sentence (at most 160 characters).
  - {"kind": "upshot", "text": what the meeting came to, "ids": 1 to 4 ids of the decided, open or point items it rests on}.
  - {"kind": "blocking", "text": what still stands in the way, "ids": 1 to 4 ids of open items only (Q, R, O, P ids)}.
  - Never cite an action id (A ids): actions are listed on their own.
  - A number in a bullet must be one that its items or the transcript near them say.
- "worth": ids of the points (N ids) that someone who missed the meeting should know, most important first, at most the number in <limits>.
- "figures": key numbers, at most the number in <limits>, each {"label": what it measures (at most 60 characters), "value": the number with
  its unit exactly as spoken, "at": the transcript time where it was said}, or for a change {"label", "from", "to", "at"}.
- "options": alternatives that were weighed, none or 2 to 3 (at most the number in <limits>), each {"name", "pros": [], "cons": []}, each
  pro or con at most 120 characters and only as stated. Leave pros or cons empty rather than invent one.
- "title": 3 to 8 words saying what the meeting was about (at most 80 characters). No date, no time, no quotation marks.
- Plain text only: no markdown, no links, no lists inside strings. Leave a list empty rather than pad it.
</requirements>

<output_format>
Return only JSON:
{"title": "", "bullets": [{"kind": "upshot", "text": "", "ids": ["D1"]}, {"kind": "blocking", "text": "", "ids": ["Q1"]}], "worth": ["N1"],
 "figures": [{"label": "", "value": "", "at": ""}], "options": [{"name": "", "pros": [], "cons": []}]}
</output_format>`;

export interface BriefLimits { bullets: number; worth: number; figures: number; options: number }

/** The fixed head, for a test that it is the same for every meeting */
export const MEETING_BRIEF_HEAD = HEAD;

/**
 * `items`: one `id: text` line per item, already bounded. `transcript`: the windows of the transcript, as `[time] Speaker: text` lines.
 */
export function buildMeetingBriefPrompt(language: string, items: readonly string[], transcript: string, limits: BriefLimits): PromptParts {
    const { text, stamp, rule } = stampsFor(transcript);
    return {
        stablePrefix: HEAD,
        prompt: `<requirements>
- Write in ${language}.
- Every "at" is the [${stamp}] time as it stands in the transcript.${rule}
</requirements>

<limits>
bullets: ${limits.bullets}, worth: ${limits.worth}, figures: ${limits.figures}, options: ${limits.options}
</limits>

<items>
${items.join('\n')}
</items>

<transcript>
${text}
</transcript>`,
    };
}
