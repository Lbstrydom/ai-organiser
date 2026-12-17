import { stampsFor } from '../meetingPipeline/transcriptFile';

/**
 * The voice-note prompt: a summary, ideas and actions from one person's recording. Bounded like the glance prompt; the parser enforces
 * the bounds. Every action belongs to the speaker, so there is no owner field.
 */
export const VOICE_BOUNDS = { title: 80, summary: 800, ideas: 20, ideaChars: 200, actions: 30, actionChars: 200 } as const;

export function buildVoiceNotePrompt(transcript: string, language: string): string {
    const b = VOICE_BOUNDS;
    const { text, stamp, rule } = stampsFor(transcript);
    return `<task>
Read this voice note (one person thinking aloud) and return a summary, the ideas worth keeping and the actions they set themselves, as JSON.
</task>

<requirements>
- Write in ${language}.
- Use only what was said. Never invent an action, a date or a number.
- "title": a short title for the note, 3 to 8 words, that says what it is about (at most ${b.title} characters). No date, no time, no quotation marks.
- "summary": at most ${b.summary} characters.
- "ideas": at most ${b.ideas} items, each at most ${b.ideaChars} characters.
- "actions": at most ${b.actions} items, each at most ${b.actionChars} characters, each something the speaker said they will do. "due" is YYYY-MM-DD only when a date was stated, else omit it. "at" is the [${stamp}] time when it was said.
- Leave a list empty rather than padding it.${rule}
</requirements>

<output_format>
Return only JSON:
{"title": "", "summary": "", "ideas": [], "actions": [{"text": "", "due": "YYYY-MM-DD", "at": "${stamp}"}]}
</output_format>

<transcript>
${text}
</transcript>`;
}
