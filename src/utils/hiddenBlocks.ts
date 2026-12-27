/**
 * The blocks the plugin keeps in a note for itself: the data behind a transcript and the player of a narration. They are not the person's
 * text, so nothing that reads a note for a model, an index, a summary property or a preview gets them.
 */
const BLOCKS = /<!--\s*AIO-NARRATION:START\s*-->[\s\S]*?<!--\s*AIO-NARRATION:END\s*-->|<!-- ai-organiser-transcript-json[\s\S]*?-->/g;

/** The note without them; the same string when it has none. */
export function withoutDataBlocks(text: string): string {
    return text.includes('<!--') ? text.replace(BLOCKS, '') : text;
}

/** The note with them blanked: every line and position stays where it was. */
export function blankDataBlocks(text: string): string {
    return text.includes('<!--') ? text.replace(BLOCKS, (block) => block.replace(/[^\r\n]/g, ' ')) : text;
}

/** Where they are, as start and end positions. */
export const dataBlockRanges = (text: string): [number, number][] =>
    Array.from(text.matchAll(BLOCKS), (m) => [m.index, m.index + m[0].length]);

/**
 * For a job that rewrites the text of a note: `text` goes to the model, and `back` puts the blocks around the answer,
 * those that stood before the first words above it and the others below it.
 */
export function setAsideDataBlocks(text: string): { text: string; back: (answer: string) => string } {
    const found = text.match(BLOCKS);
    if (!found) return { text, back: (answer) => answer };
    const above: string[] = [];
    const below: string[] = [];
    let at = 0;
    let words = false;
    for (const [start, end] of dataBlockRanges(text)) {
        words ||= text.slice(at, start).trim() !== '';
        (words ? below : above).push(text.slice(start, end));
        at = end;
    }
    return { text: withoutDataBlocks(text).trim(), back: (answer) => [...above, answer.trim(), ...below].join('\n\n') };
}
