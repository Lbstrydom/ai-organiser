/**
 * The detail sections of a long PDF, folded under their titles in a note, and opened again for every reader that needs
 * the plain text (a model, an index, read aloud, export). Folded by code, never by a model. Pure.
 */
import { FenceTracker } from './markdownFences';

/** The summary of pages `from` to `to`. */
export interface PartText { from: number; to: number; text: string }

export interface FoldTitles {
    /** "Page {from}", for text that has no heading of its own */
    page: string;
    /** "Pages {from}–{to}" */
    pages: string;
}

/** A callout type of its own, so that only these blocks are ever opened again. Obsidian draws it as a note. */
const FOLD = '> [!aio-section]-';
const FOLD_LINE = /^> \[!aio-section\]- ?(.*)$/;
const SECTION_HEADING = /^ {0,3}#{1,2}[ \t]+(.*)$/;
/** "(p. 4)", "(pp. 4–6)", "(p. 4, 9)" */
const PAGE_REFERENCE = /\(pp?\.\s*(\d+(?:\s*[–—,-]\s*\d+)*)\)/g;

interface Section { title: string | null; lines: string[] }

function sectionsOf(text: string): Section[] {
    const fences = new FenceTracker();
    const sections: Section[] = [{ title: null, lines: [] }];
    for (const line of text.split(/\r?\n/)) {
        const heading = fences.next(line) ? null : SECTION_HEADING.exec(line);
        if (heading) sections.push({ title: heading[1].replace(/(^|[ \t])#+[ \t]*$/, '').trim(), lines: [] });
        else sections[sections.length - 1].lines.push(line);
    }
    return sections;
}

function withoutBlankEnds(lines: readonly string[]): string[] {
    const first = lines.findIndex(l => l.trim() !== '');
    if (first === -1) return [];
    let end = lines.length;
    while (lines[end - 1].trim() === '') end--;
    return lines.slice(first, end);
}

/** The heading with the pages its section cites, when the heading does not say them itself. */
function titled(title: string, body: readonly string[], part: PartText): string {
    if (/\bpp?\.\s*\d/.test(title)) return title;
    const cited = [...body.join('\n').matchAll(PAGE_REFERENCE)]
        .flatMap(match => (match[1].match(/\d+/g) ?? []).map(Number))
        .filter(page => page >= part.from && page <= part.to);
    if (!cited.length) return title;
    const first = Math.min(...cited);
    const last = Math.max(...cited);
    return `${title} (${first === last ? `p. ${first}` : `pp. ${first}–${last}`})`.trim();
}

/** Every section of every part, in order, each folded under its title with nothing left out. */
export function foldSections(parts: readonly PartText[], titles: FoldTitles): string {
    return parts.flatMap(part => sectionsOf(part.text).flatMap(({ title, lines }) => {
        const body = withoutBlankEnds(lines);
        if (title === null && !body.length) return [];
        const untitled = (part.from === part.to ? titles.page : titles.pages)
            .replace('{from}', String(part.from)).replace('{to}', String(part.to));
        const name = title ? titled(title, body, part) : untitled;
        return [[`${FOLD} ${name}`, ...body.map(line => (line ? `> ${line}` : '>'))].join('\n')];
    })).join('\n\n');
}

/** The folded sections as headings with their text open. The same string when there are none. */
export function unfoldSections(markdown: string): string {
    if (!markdown.includes(FOLD)) return markdown;
    let inside = false;
    return markdown.split(/\r?\n/).map(line => {
        const fold = FOLD_LINE.exec(line);
        if (fold) {
            inside = true;
            return `## ${fold[1]}`;
        }
        inside = inside && line.startsWith('>');
        return inside ? line.replace(/^> ?/, '') : line;
    }).join('\n');
}
