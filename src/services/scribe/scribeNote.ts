/**
 * The note's side of the Scribe import. Pure.
 *
 * Every block the import writes stands between two comment lines that name its ids. An id that is in the note is never
 * written again. Nothing outside the import's own blocks is changed, and an own block is only replaced while its text is
 * still exactly what was written.
 */
import { isRecord } from '../../utils/typeGuards';
import { formatHighlight, type KindleHighlightStyle } from '../kindle/kindleNoteBuilder';
import type { BookItem } from './scribeParse';

/** `id:fp`, or `~id:fp` for a page whose place this block took. */
export interface Mark { id: string; fp: string; superseded?: boolean }

export interface NoteBlock {
    marks: Mark[];
    body: string;
    /** Chapter heading to add with the block when the note does not have it yet. */
    chapter?: string;
}

const OPEN = /^<!-- aio:scribe ((?:~?[0-9a-f]+:[0-9a-f]+)(?:,~?[0-9a-f]+:[0-9a-f]+)*) -->$/;
const CLOSE = '<!-- /aio:scribe -->';

export const openLine = (marks: readonly Mark[]): string =>
    `<!-- aio:scribe ${marks.map((m) => `${m.superseded ? '~' : ''}${m.id}:${m.fp}`).join(',')} -->`;

export const renderBlock = (block: NoteBlock): string => `${openLine(block.marks)}\n${block.body.trim()}\n${CLOSE}`;

export interface FoundBlock {
    marks: Mark[];
    /** Character offsets of the whole block, opening line to the end of the closing line. */
    start: number;
    end: number;
    body: string;
}

export function findBlocks(content: string): FoundBlock[] {
    const out: FoundBlock[] = [];
    let offset = 0;
    let open: { marks: Mark[]; start: number; bodyStart: number } | null = null;
    for (const line of content.split('\n')) {
        const bare = line.replace(/\r$/, '');
        const head = OPEN.exec(bare);
        if (head) {
            open = {
                marks: head[1].split(',').map((part) => {
                    const [id, fp] = part.replace('~', '').split(':');
                    return { id, fp, ...(part.startsWith('~') ? { superseded: true } : {}) };
                }),
                start: offset, bodyStart: offset + line.length + 1,
            };
        } else if (bare === CLOSE && open) {
            out.push({ marks: open.marks, start: open.start, end: offset + line.length, body: content.slice(open.bodyStart, offset).replace(/\r\n/g, '\n').trim() });
            open = null;
        }
        offset += line.length + 1;
    }
    return out;
}

const PAGE_HEADING = /^## Page \d+$/m;

/** The part of a block that shows whether the person changed it: everything but the generated page heading. */
export const writtenText = (body: string): string => body.replace(/\r\n/g, '\n').trim().replace(PAGE_HEADING, '').trim();

/** The ASIN a note records: this plugin's property, a plain one, or the nested one of the Kindle Sync plugin. */
export function asinsOf(front: Record<string, unknown> | undefined): string[] {
    const nested = front?.['kindle-sync'];
    return [front?.kindle_asin, front?.asin, isRecord(nested) ? nested.asin : undefined].filter((v): v is string => typeof v === 'string');
}

/** Whether a note's properties say it is the note of this book or notebook. */
export const namesSource = (front: Record<string, unknown> | undefined, sourceId: string, kind: 'book' | 'notebook'): boolean =>
    kind === 'book' ? asinsOf(front).includes(sourceId.slice('book-'.length)) : front?.kindle_notebook === sourceId;

/** Where a link of a note leads, as Obsidian follows it; null when it leads nowhere. */
export type ResolveLink = (link: string, notePath: string) => string | null;

/** A link to one of a block's own pictures (`<id>.jpg`, `<id>-<n>.jpg`), whatever folder it names. */
const ownPicture = (marks: readonly Mark[]): RegExp => new RegExp(`\\[\\[((?:[^\\[\\]|#\\n]*/)?((?:${marks.map((m) => m.id).join('|')})(?:-\\d+)?\\.jpg))(?=[|\\]])`, 'g');

/** The text with each of its own picture links pointing where `to` says; a link `to` cannot place stays as written. */
const repointed = (text: string, marks: readonly Mark[], to: (link: string, name: string) => string | null): string =>
    text.replace(ownPicture(marks), (whole, link: string, name: string) => { const next = to(link, name); return next === null ? whole : `[[${next}`; });

export interface Written {
    /** Hash of the block's text exactly as the import wrote it */
    written?: string;
    /** Hash of the same text with its picture links naming the file alone, so it holds wherever the pictures are */
    words?: string;
}

export const wordsOf = (body: string, marks: readonly Mark[]): string => repointed(writtenText(body), marks, (_link, name) => name);

/**
 * Whether a block still says what the import wrote. Obsidian rewrites the picture links when the pictures move, and that is no change
 * by the person: only the folder of the block's own pictures is looked past. Anything that cannot be shown to be unchanged is changed.
 */
export async function unchanged(recorded: Written | undefined, block: FoundBlock, at: { notePath: string; recordedPath: string; resolve: ResolveLink }, hash: (text: string) => Promise<string>): Promise<boolean> {
    if (!recorded?.written) return false;
    const text = writtenText(block.body);
    if (recorded.written === (await hash(text))) return true;
    if (recorded.words && recorded.words === (await hash(wordsOf(block.body, block.marks)))) return true;
    // A record from before `words`: the text is tried with the path each picture has now (it stayed, the link was shortened), and with
    // the folder beside the note as the record knows it (the pictures moved).
    const slash = at.recordedPath.lastIndexOf('/');
    const beside = `${at.recordedPath.slice(0, slash + 1)}attachments/${at.recordedPath.slice(slash + 1).replace(/\.md$/, '')}`;
    for (const place of [(link: string) => at.resolve(link, at.notePath), (_link: string, name: string) => `${beside}/${name}`]) {
        if (recorded.written === (await hash(repointed(text, block.marks, place)))) return true;
    }
    return false;
}

export interface NoteUpdate {
    /** New blocks with their place in the file: the ids of every block of the file, in file order. */
    insert: Array<NoteBlock & { index: number }>;
    /** `expected`: the old block's words when they were still exactly what the import wrote; absent: the person changed them. */
    replace: Array<{ oldId: string; block: NoteBlock; expected?: string }>;
    fileIds: string[];
    /** Current page number by block id (notebooks). */
    pageNumbers?: ReadonlyMap<string, number>;
    newReadingLabel: string;
}

const splice = (content: string, at: number, to: number, text: string): string => content.slice(0, at) + text + content.slice(to);

/** The chapter heading in effect at a place in the note. */
const chapterAt = (content: string, at: number): string | undefined =>
    content.slice(0, at).split('\n').map((l) => l.trim()).reverse().find((l) => l.startsWith('## ') && !PAGE_HEADING.test(l));

/** Where the section under this heading ends: before the next heading, else at the end. */
function sectionEnd(content: string, heading: string): number {
    let offset = 0;
    let inside = false;
    for (const line of content.split('\n')) {
        const bare = line.trim();
        if (inside && /^##? /.test(bare) && !PAGE_HEADING.test(bare)) return offset;
        if (bare === heading) inside = true;
        offset += line.length + 1;
    }
    return content.length;
}

/**
 * Put one block before the next block of the file that the note has, else after the previous one, else at the end; a
 * block of a chapter stays under that chapter's heading.
 */
function insertBlock(content: string, block: NoteBlock & { index: number }, fileIds: readonly string[]): string {
    const found = findBlocks(content);
    const at = (id: string): FoundBlock | undefined => found.find((f) => f.marks.some((m) => m.id === id));
    const chapter = block.chapter ? `## ${block.chapter}` : undefined;
    const has = chapter !== undefined && content.split('\n').some((l) => l.trim() === chapter);
    const fits = (place: number): boolean => !has || chapterAt(content, place) === chapter;
    const text = (chapter && !has ? `${chapter}\n\n` : '') + renderBlock(block);
    for (let i = block.index + 1; i < fileIds.length; i++) {
        const next = at(fileIds[i]);
        if (next && fits(next.start)) {
            let place = next.start;
            const owner = chapter && !has ? chapterAt(content, next.start) : undefined;
            if (owner && owner !== '## Highlights') {
                const heading = content.lastIndexOf(`\n${owner}`, next.start);
                if (heading >= 0) place = heading + 1;
            }
            return splice(content, place, place, `${text}\n\n`);
        }
        if (next) break;
    }
    for (let i = block.index - 1; i >= 0; i--) {
        const previous = at(fileIds[i]);
        if (previous && fits(previous.end)) return splice(content, previous.end, previous.end, `\n\n${text}`);
        if (previous) break;
    }
    const end = has ? sectionEnd(content, chapter) : content.length;
    const after = content.slice(end);
    return `${content.slice(0, end).trimEnd()}\n\n${text}\n${after ? `\n${after}` : ''}`;
}

/** Apply an update to the note as it is now. Blocks already there (by id) are skipped, so a second run changes nothing. */
export function applyUpdate(content: string, update: NoteUpdate): string {
    let out = content;
    const has = (id: string): boolean => findBlocks(out).some((f) => f.marks.some((m) => m.id === id));
    for (const { oldId, block, expected } of update.replace) {
        const id = block.marks[0].id;
        if (oldId !== id && has(id)) continue;
        const old = findBlocks(out).find((f) => f.marks.some((m) => m.id === oldId && !m.superseded));
        if (!old) {
            // The person removed the block: the new page is added like any other.
            out = insertBlock(out, { ...block, index: update.fileIds.indexOf(id) }, update.fileIds);
            continue;
        }
        // Applied before: the new words are already in the block.
        if (oldId === id && old.body.includes(block.body.replace(PAGE_HEADING, '').trim())) continue;
        const carried = old.marks.map((m) => ({ ...m, superseded: true })).filter((m) => m.id !== id);
        if (expected !== undefined && writtenText(old.body) === expected) {
            out = splice(out, old.start, old.end, renderBlock({ ...block, marks: [...block.marks, ...carried] }));
        } else {
            // The person's words stay where they are; the new reading goes below, marked.
            const added = `**${update.newReadingLabel}**\n\n${block.body.replace(PAGE_HEADING, '').trim()}`;
            const kept = oldId === id ? block.marks : [...block.marks, ...carried];
            out = splice(out, old.start, old.end, renderBlock({ marks: kept, body: `${old.body}\n\n${added}` }));
        }
    }
    for (const block of update.insert) {
        if (block.marks.every((m) => m.superseded || has(m.id))) continue;
        out = insertBlock(out, block, update.fileIds);
    }
    return update.pageNumbers ? renumber(out, update.pageNumbers) : out;
}

/** `## Page n` of each block follows the page's place in the newest file. Only that exact line, only inside own blocks. */
function renumber(content: string, numbers: ReadonlyMap<string, number>): string {
    let out = content;
    for (const found of findBlocks(content).reverse()) {
        const n = numbers.get(found.marks[0].id);
        if (n === undefined) continue;
        const block = out.slice(found.start, found.end);
        out = splice(out, found.start, found.end, block.replace(PAGE_HEADING, `## Page ${n}`));
    }
    return out;
}

/** An AI answer is data: no comment can close a block, and nothing in it runs when the note is shown. */
export function safeReading(text: string): string {
    return text.replace(/<!--/g, '< !--').replace(/<%/g, '< %').replace(/`\$=/g, '` $=')
        .replace(/^(\s*(?:>\s*)*(?:```+|~~~+))\s*(?:dataviewjs|dataview|js-engine|run-js|customjs|meta-bind-js|button|templater)\b.*$/gim, '$1')
        .trim();
}

/** Neighbouring highlight pieces that are one passage: the same colour, place and day, cut in mid-sentence. */
export function continues(first: BookItem, next: BookItem): boolean {
    return (first.kind === 'highlight' || first.kind === 'underline') && next.kind === first.kind && next.place === first.place
        && next.color === first.color && next.date === first.date && next.chapter === first.chapter
        && !/[.!?…:;]["'”’)\]]*$/.test(first.text) && /^\p{Ll}/u.test(next.text);
}

/** Maths struck through does not draw as struck: it is said in words. Only for a new AI answer, never the person's text. */
export function crossedOutMaths(text: string): string {
    const maths = /(?:^|[^\\])(\${1,2})(?=\S)(?:\\.|[^$\\])*?[^\s$\\]\1(?!\d)/;
    const said = (part: string): string => part.replace(/~~((?:(?!~~)[^`])+?)~~/g, (whole, inner: string) => (maths.test(inner) ? `(crossed out: ${inner.trim()})` : whole));
    let fenced = false;
    return text.split('\n').map((line) => {
        if (/^\s*(?:>\s*)*(?:```|~~~)/.test(line)) { fenced = !fenced; return line; }
        // Code is shown as it was written: only the parts outside it are reworded.
        return fenced ? line : line.split(/(`[^`]*`)/).map((part) => (part.startsWith('`') ? part : said(part))).join('');
    }).join('\n');
}

const placeLabel = (item: BookItem): string => `${item.isLocation ? 'Location' : 'Page'} ${item.place}`;
const quoted = (text: string): string => text.split('\n').map((l) => `> ${l}`).join('\n');

/** The words of one item (or one joined passage) as they stand in the note. */
export function itemBody(item: BookItem, text: string, style: KindleHighlightStyle, pictures?: string, reading?: string): string {
    if (item.kind === 'bookmark') return `- Bookmark, ${placeLabel(item).toLowerCase()} (${item.date})`;
    if (item.kind === 'note') {
        const words = reading ?? item.text;
        return [`> [!note] ${placeLabel(item)}\n${quoted(words || '')}`, pictures ?? ''].filter(Boolean).join('\n\n');
    }
    const page = Number(item.place);
    const whole = Number.isInteger(page);
    return formatHighlight({
        id: '', text: safeReading(text), ...(item.color ? { color: item.color } : {}),
        ...(!item.isLocation && whole ? { page } : { location: item.isLocation || !whole ? item.place : undefined }),
    }, style);
}

/** The words first; the page's picture below them, folded away unless there are no words to show. */
export const pageBody = (number: number, picture: string, reading: string, open: boolean, label: { picture: string; openFull: string }): string =>
    [`## Page ${number}`, reading, `> [!quote]${open ? '+' : '-'} ${label.picture}\n> ![[${picture}]]\n> [[${picture}|${label.openFull}]]`].filter(Boolean).join('\n\n');
