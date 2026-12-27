/** Reading a picture of the person's own handwriting from a Kindle Scribe. */

export const SCRIBE_END = '[end]';

export function buildScribeReadPrompt(kind: 'handwriting' | 'page'): string {
    const what = kind === 'page' ? 'one page of a handwritten notebook' : 'a short handwritten note in the margin of a book';
    return `<task>
Transcribe ${what}. The picture was made on an e-ink tablet.
</task>
<requirements>
- Write exactly what is on the page, in the language it is written in. Do not summarise, correct, complete or explain.
- Keep the order, headings and lists as written.
${kind === 'page' ? '- Leave out the printed page counter at the foot of the page, such as "3 of 22". A page number the person wrote stays.\n' : ''}- Write formulas as Obsidian maths: $...$ in a line, $$...$$ on their own.
- Write a table as a Markdown table.
- Do not describe a drawing or graph; write [drawing] where it stands, and transcribe the words and numbers written on it.
- Where a word cannot be read or you are not sure of it, write [?]. Never guess, and never invent a name or word to fill a gap: an unclear name is [?].
- Words crossed out on the page: write ~~words~~. A crossed-out formula: write (crossed out: $...$), never ~~ around a formula.
- If there is no writing at all, write [drawing] as the whole transcription, still followed by the last line ${SCRIBE_END}.
</requirements>
<output_format>
The transcription as Markdown, with no introduction, followed by a last line that holds only ${SCRIBE_END}
</output_format>`;
}
