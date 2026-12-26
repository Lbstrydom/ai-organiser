/**
 * SSOT for how a block inserted at a cursor is separated from the note around it.
 *
 * Pure: used by both the editor helpers (`editorUtils.ts`) and the write seam
 * (`noteMutation.ts`).
 */

export interface StandaloneBlock {
    /** Start of the range to replace; earlier than asked when it sat after indentation. */
    from: number;
    /** End of the range to replace. */
    to: number;
    /** What to splice in: the block plus only the newlines the note does not already have. */
    text: string;
    /** Offset of the block's first character within `text`. */
    blockStart: number;
}

/** The first place a block may be put: below the properties and the note's title, never above them. */
export function belowTitle(content: string): number {
    const head = /^(?:---[ \t]*\r?\n(?:[^\n]*\n)*?---[ \t]*(?:\r?\n|$))?/.exec(content)?.[0].length ?? 0;
    const title = /^(?:[ \t]*\r?\n)* {0,3}#[ \t]+[^\n]*(?:\n|$)/.exec(content.slice(head))?.[0].length ?? 0;
    return head + title;
}

function countNewlines(text: string): number {
    return text.split('\n').length - 1;
}

/**
 * Fit `block` into `content` at `[from, to)` so it stands alone: one blank line separates it
 * from text on either side (existing blank lines count and are never added to), and a block
 * at the end of the note ends with a newline. The block's own surrounding blank lines are
 * dropped. Indentation before `from` never indents the block (Markdown would render it as
 * code): an insert moves to the start of the line, so the indentation stays with what
 * followed it; a replaced selection takes it along. A block opening with `---` is kept off
 * the first line, where Obsidian would read it as frontmatter. Returns null when there is
 * nothing to insert.
 */
export function standaloneBlock(content: string, from: number, to: number, block: string): StandaloneBlock | null {
    const body = block.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
    if (body === '') return null;

    // A cursor that was never placed is at the very top, above the title: an insert moves below it
    if (from === to) from = to = Math.max(from, belowTitle(content));
    let start = from;
    let end = to;
    const lineStart = content.slice(0, from).lastIndexOf('\n') + 1;
    if (content.slice(lineStart, from).trim() === '') {
        start = lineStart;
        if (from === to) end = lineStart;
    }
    const before = content.slice(0, start);
    const after = content.slice(end);

    let lead = '';
    if (before.trim() !== '') {
        const gap = before.slice(before.trimEnd().length);
        lead = '\n'.repeat(Math.max(0, 2 - countNewlines(gap)));
    } else if (before === '' && /^---[ \t]*(?:\r?\n|$)/.test(body)) {
        lead = '\n';
    }

    const trailingGap = after.slice(0, after.length - after.trimStart().length);
    const wanted = after.trim() === '' ? 1 : 2;
    const trail = '\n'.repeat(Math.max(0, wanted - countNewlines(trailingGap)));

    return { from: start, to: end, text: lead + body + trail, blockStart: lead.length };
}
