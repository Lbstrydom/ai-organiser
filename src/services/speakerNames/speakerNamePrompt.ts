/**
 * Prompt for suggesting speaker names from what the conversation says.
 *
 * XML-structured per AGENTS.md. The model sees only transcript text (no
 * audio, no biometrics) and must return nothing rather than guess.
 */

export interface PromptUtterance {
    label: string;
    atMs: number;
    text: string;
}

export const SPEAKER_NAME_PROMPT_VERSION = 1;

function formatClock(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

export function buildSpeakerNamePrompt(
    utterances: PromptUtterance[],
    labels: string[],
    participants: string[]
): string {
    const lines = utterances
        .map((u) => `[${formatClock(u.atMs)}] ${u.label}: ${u.text}`)
        .join('\n');
    const known = participants.length > 0 ? participants.join(', ') : '(none given)';

    return `<task>
Suggest who each speaker label is, using only what people say in this meeting transcript.
</task>

<requirements>
- Suggest a name for a label ONLY when the transcript supports it. If unsure, leave the label out. Never guess.
- basis "self-introduced": the speaker names themselves in the first person ("Hi, I'm Anna", "my name is Anna"). "Thanks, Anna" is not an introduction.
- basis "addressed": someone addresses a person by name and the NEXT speaker replies, so the name belongs to the next speaker, not the one who said it ("Thanks, Anna." then Anna answers). The quote is the line containing the name.
- A name said about someone who is not speaking names nobody; do not suggest it.
- "quote" must be copied word for word from one transcript line (a short span that contains the name). "atMs" is that line's time in milliseconds.
- Use the exact spelling that appears in the quote. Known participants: ${known}.
- At most one name per label, and never the same name for two labels.
</requirements>

<labels>
${labels.join(', ')}
</labels>

<transcript>
${lines}
</transcript>

<output_format>
Return only JSON, no prose:
{"suggestions":[{"label":"Speaker 2","name":"Anna","basis":"self-introduced","quote":"Hi, I'm Anna","atMs":12000}]}
Return {"suggestions":[]} when nothing is supported.
</output_format>`;
}
