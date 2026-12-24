/**
 * A note that was joined and is in the inbox again (pure): a sync service brought it back, as it was or with more in it. It is told by its
 * words, and only lines that say something of their own count. A wrong answer loses nothing: what is left out stands in the part, letter by letter.
 */
import { withFences } from '../../../utils/markdownFences';
import { writtenLinks } from '../../../utils/embedLinks';
import { writtenOn } from '../../sketch/sketchPage';
import { bodyOf } from '../../../utils/frontmatterBlock';

/** A line with each picture as `nameOf` says, and a marked-up copy as its original: a service that keeps two versions of a note leaves the picture in one and the copy in the other. `copy`: it shows such a copy. */
function pictured(line: string, nameOf: (name: string) => string): { text: string; copy: boolean } {
    let [text, copy] = [line, false];
    for (const l of writtenLinks(line).filter((x) => x.embed).sort((a, b) => b.start - a.start)) {
        const name = nameOf(l.name);
        const original = writtenOn(name)?.original;
        copy ||= original !== undefined;
        text = `${text.slice(0, l.start)}![[${original ?? name}]]${text.slice(l.end)}`;
    }
    return { text: text.trim().replace(/\s+/g, ' '), copy };
}
/** To know a note again the name of a picture is enough, wherever it lies */
const plain = (line: string): string => pictured(line, (name) => name.slice(name.lastIndexOf('/') + 1)).text;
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

/** What the content has and the part does not, each line as often as it is more there and as it was written; blanks at its end make no other line. `fileOf`: the path of the file a name means, for a picture whose marked-up copy is there already. Null: nothing with words or a file in it. */
export function linesBeyond(content: string, part: string, fileOf: (name: string) => string = (name) => name): string[] | null {
    const had = new Map<string, number>();
    for (const l of part.split(/\r?\n/).map((x) => x.trimEnd())) had.set(l, (had.get(l) ?? 0) + 1);
    const taken = (from: Map<string, number>, key: string): boolean => { const n = from.get(key) ?? 0; if (n > 0) from.set(key, n - 1); return n > 0; };
    const lines = content.split(/\r?\n/).map((l) => ({ l, empty: l.trim() === '', there: l.trim() !== '' && taken(had, l.trimEnd()) }));
    // A marked-up copy that is left over shows its picture too, once; the other way round the copy is news
    const copies = new Map<string, number>();
    for (const [l, n] of had) {
        const p = n > 0 && EMBED.test(l) ? pictured(l, fileOf) : null;
        if (p?.copy) copies.set(p.text, (copies.get(p.text) ?? 0) + n);
    }
    const isShown = (l: string): boolean => { const p = pictured(l, fileOf); return !p.copy && taken(copies, p.text); };
    const out: string[] = [];
    for (const { l, empty, there } of lines) {
        if (there || (copies.size > 0 && EMBED.test(l) && isShown(l))) continue;
        if (!empty || (out.length > 0 && out[out.length - 1] !== '')) out.push(empty ? '' : l);
    }
    while (out[out.length - 1] === '') out.pop();
    return out.some((l) => l !== '') ? out : null;
}

/** Whether lines can stand on their own: a row of a table or a line of code cannot. */
export function standAlone(content: string, lines: readonly string[]): boolean {
    const inCode = new Set([...withFences(content.split(/\r?\n/))].filter((l) => l.code).map((l) => l.line));
    return !lines.some((l) => l !== '' && (inCode.has(l) || /^\s*(?:\||```|~~~)/.test(l)));
}
