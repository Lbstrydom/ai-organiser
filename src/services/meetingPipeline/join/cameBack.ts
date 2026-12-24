/**
 * A note that was joined and is in the inbox again (pure): a sync service brought it back, as it was or with more in it. It is told by its
 * words, and only lines that say something of their own count. A wrong answer loses nothing: what is left out stands in the part, letter by letter.
 */
import { withFences } from '../../../utils/markdownFences';
import { bodyOf } from '../../../utils/frontmatterBlock';

const SHOWN = /!\[\[(?:[^\]|\n]*\/)?([^\]|/\n]+?)( written-\d{12,14}\.png)?((?:\|[^\]\n]*)?)\]\]/g;
/** The picture a line shows, wherever it lies and whether or not it was written on: a service that keeps two versions of a note leaves the picture in one and its marked-up copy in the other. */
const asPicture = (line: string): string => line.replace(SHOWN, '![[$1$3]]');
const wasWrittenOn = (line: string): boolean => / written-\d{12,14}\.png/.test(line);
const plain = (line: string): string => asPicture(line).trim().replace(/\s+/g, ' ');
const EMBED = /!\[\[|!\[[^\]\n]*\]\(/;

/** Lines with a picture, or with three words and more, each once. */
export function tellingLines(text: string): string[] {
    return [...new Set(bodyOf(text).split(/\r?\n/).map(plain).filter((l) => EMBED.test(l) || (l.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) >= 3))];
}

/** The same note: at least half of the telling lines of the shorter one are in the other, and at least two, or its only one. */
export function sameNote(a: readonly string[], b: readonly string[]): boolean {
    const least = Math.min(a.length, b.length);
    if (least === 0) return false;
    const there = new Set(b);
    const both = a.filter((l) => there.has(l)).length;
    return both >= Math.min(2, least) && both * 2 >= least;
}

/** What the content has and the part does not, each line as often as it is more there and as it was written; blanks at its end make no other line. Null: nothing with words or a file in it. */
export function linesBeyond(content: string, part: string): string[] | null {
    const had = new Map<string, number>();
    for (const l of part.split(/\r?\n/).map((x) => x.trimEnd())) had.set(l, (had.get(l) ?? 0) + 1);
    // The marked-up copy shows its picture too; the other way round the copy is news
    const copies = new Set(part.split(/\r?\n/).filter(wasWrittenOn).map(plain));
    const out: string[] = [];
    for (const l of content.split(/\r?\n/)) {
        const [key, empty] = [l.trimEnd(), l.trim() === ''];
        const n = had.get(key) ?? 0;
        if (n > 0 && !empty) had.set(key, n - 1);
        else if (!empty && !wasWrittenOn(l) && EMBED.test(l) && copies.has(plain(l))) continue;
        else if (!empty || (out.length > 0 && out[out.length - 1] !== '')) out.push(empty ? '' : l);
    }
    while (out[out.length - 1] === '') out.pop();
    return out.some((l) => l !== '') ? out : null;
}

/** Whether lines can stand on their own: a row of a table or a line of code cannot. */
export function standAlone(content: string, lines: readonly string[]): boolean {
    const inCode = new Set([...withFences(content.split(/\r?\n/))].filter((l) => l.code).map((l) => l.line));
    return !lines.some((l) => l !== '' && (inCode.has(l) || /^\s*(?:\||```|~~~)/.test(l)));
}
