/**
 * Markdown region helpers shared by the attachment helper and the agent index.
 */

/**
 * Mark the lines that are not Markdown body: leading YAML frontmatter and fenced code. A fence is
 * closed only by a fence of the same character that is at least as long as the opening one and has
 * no text after it (CommonMark), so a `~~~` line inside a backtick fence does not end it.
 */
export function nonBodyLines(lines: readonly string[]): boolean[] {
    return scanRegions(lines).mask;
}

/** How many leading lines are YAML frontmatter (0 when there is none or it is never closed). */
export function frontmatterLineCount(lines: readonly string[]): number {
    if (lines.length === 0 || lines[0].trim() !== '---') return 0;
    for (let j = 1; j < lines.length; j++) {
        if (lines[j].trim() === '---' || lines[j].trim() === '...') return j + 1;
    }
    return 0;
}

/** True when the text ends inside a fenced block that was never closed. */
export function endsInOpenFence(lines: readonly string[]): boolean {
    return scanRegions(lines).openFence;
}

// A fence may sit inside a block quote or a list item, so up to a few indent levels, `>` markers and one list marker
// may precede it.
const FENCE_LINE = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/;

const CLOSING_FENCE = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/;

function scanRegions(lines: readonly string[]): { mask: boolean[]; openFence: boolean } {
    const out = new Array<boolean>(lines.length).fill(false);
    let i = 0;
    i = frontmatterLineCount(lines);
    out.fill(true, 0, i);
    let fence: { ch: string; len: number } | null = null;
    for (; i < lines.length; i++) {
        // A note saved with CRLF endings arrives split on \n with the \r still on the line.
        const line = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
        const m = line.match(FENCE_LINE);
        if (!fence) {
            // A backtick fence cannot have a backtick in its info string (that is inline code).
            if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
                fence = { ch: m[1][0], len: m[1].length };
                out[i] = true;
            }
            continue;
        }
        out[i] = true;
        const close = line.match(CLOSING_FENCE);
        if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
    }
    return { mask: out, openFence: fence !== null };
}
