import { dataBlockRanges } from './hiddenBlocks';
import { bodyOf } from './frontmatterBlock';

/** The stretches of a note a person does not see in reading view: its properties and its comments. */
function hidden(note: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = [[0, note.length - bodyOf(note).length], ...dataBlockRanges(note)];
    for (const m of note.matchAll(/%%[\s\S]*?(?:%%|$)|<!--[\s\S]*?(?:-->|$)/g)) ranges.push([m.index, m.index + m[0].length]);
    return ranges;
}

/**
 * A piece of a note as a person sees it, on one line. What is hidden is judged on the whole note, because a piece can start inside a comment
 * or the properties. A piece that is not found word for word in the note gives the start of the note.
 */
export function previewText(note: string, piece: string = note): string {
    const found = note.indexOf(piece);
    const [from, to] = found < 0 ? [0, note.length] : [found, found + piece.length];
    let out = '';
    let at = from;
    for (const [a, b] of hidden(note).sort((x, y) => x[0] - y[0])) {
        if (b <= at || a >= to) continue;
        out += note.slice(at, Math.max(at, a)) + ' ';
        at = b;
    }
    const shown = (out + note.slice(at, Math.max(at, to))).replace(/\s+/g, ' ').trim();
    // A piece that is hidden from end to end would leave an empty line: the start of the note says more.
    return shown === '' && piece !== note ? previewText(note) : shown;
}
