/**
 * What a Scribe PDF holds: a book's annotations or a notebook's pages. Pure.
 *
 * A layout that is not recognised is refused, never guessed. A book whose items do not add up to the counts the file itself
 * declares is `complete: false`: what was read can be imported, but the file is never offered for removal.
 */
import type { KindleHighlightColor } from '../kindle/kindleTypes';
import { BLANK_INK_SHARE, type DocImage, type DocInk, type DocPage, type DocText, type ScribeDocument } from './scribeDocument';

export type ItemKind = 'highlight' | 'underline' | 'bookmark' | 'note';

export interface InkPart {
    page: number;
    /** PDF box around the strokes on that page. */
    box: [number, number, number, number];
    strokes: number[][];
}

export interface BookItem {
    kind: ItemKind;
    /** The book's page or location label, as printed. */
    place: string;
    isLocation: boolean;
    color?: KindleHighlightColor;
    date: string;
    chapter?: string;
    text: string;
    ink: InkPart[];
}

export interface NotebookPage {
    /** 1-based, as in the file. */
    number: number;
    /** What the page is: its picture, or for another layout its pictures, words and strokes. */
    key: string;
    blank: boolean;
    thumb?: string;
}

export interface ParsedBook {
    kind: 'book';
    title: string;
    author: string;
    asin: string;
    items: BookItem[];
    /** Number of items the file declares; `complete` when that many were read. */
    declared: number;
    complete: boolean;
}

export interface ParsedNotebook {
    kind: 'notebook';
    pages: NotebookPage[];
    complete: boolean;
}

export type Parsed = ParsedBook | ParsedNotebook | { kind: 'unknown' };

const ITEM = /^(Page|Location)\s+([\w.-]+)\s*\|\s*(Highlight|Underline|Bookmark|Note)\s*(?:\(([^)]*)\))?$/;
const DATE = /^\d{1,2}\s+\p{L}{3,}\.?\s+\d{4}$/u;
const FOOTER = /^(\d+) of (\d+)$/;
const ASIN = /[?&]asin=([A-Z0-9]{10})/;
const COLORS: readonly KindleHighlightColor[] = ['yellow', 'blue', 'pink', 'orange'];

interface Line { page: number; x: number; y: number; h: number; text: string }

/** Text of one page as lines, top to bottom. */
function linesOf(texts: readonly DocText[], page: number): Line[] {
    const lines: Line[] = [];
    for (const t of [...texts].sort((a, b) => b.y - a.y || a.x - b.x)) {
        const last = lines[lines.length - 1];
        if (last && Math.abs(last.y - t.y) < 3) {
            last.text = `${last.text}${/\s$/.test(last.text) || /^\s/.test(t.text) ? '' : ' '}${t.text}`;
            last.x = Math.min(last.x, t.x);
        } else lines.push({ page, x: t.x, y: t.y, h: t.h, text: t.text });
    }
    return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() }));
}

/** The page number at the foot of an export page: a bare number on the right, near the bottom. */
const isPageNumber = (l: Line, page: DocPage): boolean => l.y < 80 && l.x > page.width * 0.75 && /^\d+$/.test(l.text);

const boxOf = (inks: readonly DocInk[]): [number, number, number, number] => [
    Math.min(...inks.map((i) => i.rect[0])), Math.min(...inks.map((i) => i.rect[1])),
    Math.max(...inks.map((i) => i.rect[2])), Math.max(...inks.map((i) => i.rect[3])),
];

type Event = { y: number } & ({ line: Line } | { ink: DocInk });

function parseBook(doc: ScribeDocument, asin: string): ParsedBook {
    const first = linesOf(doc.pages[0].texts, 0);
    const byIndex = first.findIndex((l) => /^by\s+/i.test(l.text));
    const titleLines = first.slice(0, byIndex < 0 ? 0 : byIndex).filter((l) => l.x > doc.pages[0].width * 0.15 && !isPageNumber(l, doc.pages[0]));
    let declared = 0;
    const items: BookItem[] = [];
    let chapter: string | undefined;
    let open: (Omit<BookItem, 'date' | 'ink'> & { body: string[]; inks: Map<number, DocInk[]> }) | null = null;
    let afterSummary = false;
    let stray = false;

    const close = (date: string): void => {
        if (!open) return;
        const { body, inks, ...rest } = open;
        items.push({
            ...rest, date,
            text: body.join(' ').replace(/\s+/g, ' ').trim(),
            ink: [...inks.entries()].map(([page, list]) => ({ page, box: boxOf(list), strokes: list.flatMap((i) => i.strokes) })),
        });
        open = null;
    };

    doc.pages.forEach((page, index) => {
        const events: Event[] = [
            ...linesOf(page.texts, index).filter((l) => !isPageNumber(l, page)).map((line) => ({ y: line.y, line })),
            ...page.inks.map((ink) => ({ y: (ink.rect[1] + ink.rect[3]) / 2, ink })),
        ];
        // Stable: strokes keep the order they were written in when they sit at the same height.
        events.sort((a, b) => b.y - a.y);
        const inkOrder = new Map(page.inks.map((ink, i) => [ink, i]));
        for (const event of events) {
            if ('ink' in event) {
                if (!open || open.kind !== 'note') stray = true;
                if (!open) continue;
                const list = open.inks.get(index) ?? [];
                list.push(event.ink);
                list.sort((a, b) => (inkOrder.get(a) ?? 0) - (inkOrder.get(b) ?? 0));
                open.inks.set(index, list);
                continue;
            }
            const { line } = event;
            const count = open ? null : /^Annotations \((\d+)\)$/.exec(line.text);
            if (count) { declared = Number(count[1]); afterSummary = true; continue; }
            if (!afterSummary || (!open && /^•/.test(line.text))) continue;
            const head = ITEM.exec(line.text);
            if (head) {
                // An item with no date line is not closed: it is dropped, and the count shows that something was missed.
                const colour = head[4]?.trim().toLowerCase() as KindleHighlightColor | undefined;
                open = {
                    kind: head[3].toLowerCase() as ItemKind, place: head[2], isLocation: head[1] === 'Location',
                    ...(colour && COLORS.includes(colour) ? { color: colour } : {}),
                    ...(chapter ? { chapter } : {}),
                    text: '', body: [], inks: new Map(),
                };
                continue;
            }
            if (open) {
                if (DATE.test(line.text) && line.x < page.width * 0.075) close(line.text);
                else open.body.push(line.text);
                continue;
            }
            if (line.x < page.width * 0.056) chapter = line.text;
        }
    });

    return {
        kind: 'book',
        title: titleLines.map((l) => l.text).join(' ') || 'Kindle book',
        author: byIndex < 0 ? '' : first[byIndex].text.replace(/^by\s+/i, ''),
        asin, items, declared,
        complete: declared > 0 && items.length === declared && !stray,
    };
}

const footerOf = (page: DocPage): DocText | undefined => page.texts.find((t) => t.y < page.height * 0.08 && FOOTER.test(t.text.trim()));

/** Position-independent words and strokes of a page that is not one picture. */
function otherContent(page: DocPage, footer: DocText | undefined): string {
    const words = page.texts.filter((t) => t !== footer).map((t) => t.text).join(' ');
    const strokes = page.inks.flatMap((i) => i.strokes).map((s) => s.map((v) => Math.round(v)).join(',')).join(';');
    return `${words}|${strokes}`;
}

function parseNotebook(doc: ScribeDocument): ParsedNotebook {
    const pages = doc.pages.map((page, index): NotebookPage => {
        const footer = footerOf(page);
        const only: DocImage | undefined = page.images.length === 1 && page.inks.length === 0 && page.texts.every((t) => t === footer) ? page.images[0] : undefined;
        if (only) return { number: index + 1, key: only.hash, thumb: only.thumb, blank: only.inkShare < BLANK_INK_SHARE };
        const other = otherContent(page, footer);
        return {
            number: index + 1,
            key: `${page.images.map((i) => i.hash).join('+')}|${other}`,
            blank: other === '|' && page.images.every((i) => i.inkShare < BLANK_INK_SHARE),
        };
    });
    const complete = doc.pages.every((page, index) => {
        const foot = FOOTER.exec(footerOf(page)?.text.trim() ?? '');
        return !!foot && Number(foot[1]) === index + 1 && Number(foot[2]) === doc.pages.length;
    });
    return { kind: 'notebook', pages, complete };
}

export function parseScribeDocument(doc: ScribeDocument): Parsed {
    if (doc.pages.length === 0) return { kind: 'unknown' };
    const firstText = linesOf(doc.pages[0].texts, 0).map((l) => l.text).join('\n');
    const asin = ASIN.exec(firstText.replace(/\n/g, ''))?.[1];
    if (asin && /Annotations \(\d+\)/.test(firstText)) return parseBook(doc, asin);
    if (doc.pages.every((page) => footerOf(page) !== undefined && page.images.length + page.inks.length > 0)) return parseNotebook(doc);
    return { kind: 'unknown' };
}
