/**
 * The "At a glance" prompt: a short, bounded extraction over a timestamped transcript. The bounds are stated here and enforced again
 * by the parser, so a model that ignores them cannot grow the note. Numbers and times must come from the transcript; the code drops
 * any key fact it cannot find there.
 */
export const GLANCE_BOUNDS = { title: 80, purpose: 300, coreIssue: 300, keyFacts: 8, keyFactChars: 200, options: 6, optionChars: 200, nextSteps: 8, nextStepChars: 200 } as const;

export function buildMeetingGlancePrompt(transcript: string, language: string): string {
    const b = GLANCE_BOUNDS;
    return `<task>
Read the meeting transcript and return a short "at a glance" summary as JSON.
</task>

<requirements>
- Write in ${language}.
- Use only what the transcript says. Never invent a number, a date, a name or a risk rating.
- "title": a short title for the meeting, 3 to 8 words, that says what it was about (at most ${b.title} characters). No date, no time, no quotation marks.
- "purpose": one sentence on what the meeting was for (at most ${b.purpose} characters), or omit it.
- "core_issue": the main problem discussed (at most ${b.coreIssue} characters), or omit it.
- "key_facts": at most ${b.keyFacts} facts, each at most ${b.keyFactChars} characters, each with "at" = the [mm:ss] time in the transcript where it was said. A fact with a number must use the number exactly as spoken.
- "options": at most ${b.options} options that were weighed, each at most ${b.optionChars} characters. Leave empty if none.
- "next_steps": at most ${b.nextSteps} agreed next steps, each at most ${b.nextStepChars} characters. Leave empty if none.
- Leave a list empty rather than padding it.
</requirements>

<output_format>
Return only JSON:
{"title": "", "purpose": "", "core_issue": "", "key_facts": [{"text": "", "at": "mm:ss"}], "options": [], "next_steps": []}
</output_format>

<transcript>
${transcript}
</transcript>`;
}
