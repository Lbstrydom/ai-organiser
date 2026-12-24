/** Links and embeds as they are written in a note, Obsidian's form and the Markdown one; and one picture shown in the place of another (pure). */
import { blankCode } from './markdownFences';

// In a table the bar before a size is written `\|`: the backslash is not of the name
const WIKI = /(!?)\[\[([^\]|#^\n]+?)(?:\\?[|#^][^\]\n]*)?\]\]/g;
// A name may have brackets of its own: `Report (1).pdf`
const MARKDOWN = /(!?)\[[^\]\n]*\]\((?:<([^>\n]+)>|((?:[^()<\n]|\([^()\n]*\))+?))(?:\s+"[^"\n]*")?\)/g;

export interface WrittenLink {
    start: number;
    end: number;
    embed: boolean;
    wiki: boolean;
    /** The file as it is meant, without `%20` and the like */
    name: string;
    /** The file as it is written */
    written: string;
}

/** Every link outside code: an example in a code block is no link. */
export function writtenLinks(whole: string): WrittenLink[] {
    const text = blankCode(whole);
    return ([[WIKI, true], [MARKDOWN, false]] as const).flatMap(([form, wiki]) => [...text.matchAll(form)].map((m): WrittenLink => {
        const written = m[2] ?? m[3];
        let name = written.trim();
        try { name = decodeURIComponent(name); } catch { /* a percent sign of its own */ }
        return { start: m.index, end: m.index + m[0].length, embed: m[1] === '!', wiki, name, written };
    }));
}

/** Character ranges of the parts the app writes: from an `<!-- aio:` line to its closing line. */
export function appRanges(whole: string): Array<[number, number]> {
    // A mark in a code block is an example of one
    const text = blankCode(whole);
    const out: Array<[number, number]> = [];
    const open = new Map<string, number>();
    for (const m of text.matchAll(/^<!-- aio:([\w-]+)[^\n]*-->[^\n]*$|<!-- \/aio:([\w-]+)/gm)) {
        if (m[1] !== undefined) { if (!open.has(m[1])) open.set(m[1], m.index); continue; }
        const from = open.get(m[2]);
        if (from === undefined) continue;
        open.delete(m[2]);
        out.push([from, m.index]);
    }
    return out.sort((a, b) => a[0] - b[0]);
}

/** A path as the target of a Markdown link: what would end it, or start a place in the file, is written as a code. */
export const asDestination = (path: string, angled: boolean): string => (angled ? path.replace(/[%#?<>]/g, encodeURIComponent) : encodeURI(path).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`));

/** Whether Obsidian's own form of a link can hold the path: `#`, `^`, `|` and brackets mean something else in it. */
export const fitsWiki = (path: string): boolean => !/[#^|[\]]/.test(path);

/** The note with each embed of one picture showing another instead, its size and form as they were. A part the app writes is left alone. Null: it is not shown. */
export function swapEmbeds(note: string, isIt: (name: string) => boolean, to: string): string | null {
    const ranges = appRanges(note);
    const found = writtenLinks(note).filter((l) => l.embed && isIt(l.name) && !ranges.some(([a, b]) => l.start > a && l.start < b));
    if (found.length === 0) return null;
    let out = note;
    for (const l of found.sort((a, b) => b.start - a.start)) {
        const link = note.slice(l.start, l.end);
        const at = link.indexOf(l.written, l.wiki ? 0 : link.indexOf('](') + 2);
        const angled = link[at - 1] === '<';
        if (l.wiki && !fitsWiki(to)) {
            out = `${out.slice(0, l.start)}![${/\|([^|\]]*)\]\]$/.exec(link)?.[1] ?? ''}](${asDestination(to, false)})${out.slice(l.end)}`;
            continue;
        }
        const target = l.wiki ? to : asDestination(to, angled);
        out = out.slice(0, l.start) + link.slice(0, at) + target + link.slice(at + l.written.length) + out.slice(l.end);
    }
    return out;
}
