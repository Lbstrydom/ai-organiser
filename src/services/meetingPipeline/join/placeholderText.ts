/**
 * What is in a placeholder note, and how it stands in the meeting's My notes file (pure). The body goes in whole, as typed, between two
 * marks that hold the hash of its bytes: the same note joined twice stands there once, whatever it was called meanwhile. The open tasks in
 * it are the person's own actions; their identity is the meeting and their words, so a rename, an added line or a second try makes no second one.
 */
import { err, ok, type Result } from '../../../core/result';
import { oneLine } from '../../../utils/smallHelpers';
import { FenceTracker, withFences } from '../../../utils/markdownFences';
import { normText } from '../generateMeetingContent';
import { asDestination, fitsWiki } from '../../../utils/embedLinks';
import { checksum } from '../meetingDocs/ownedBlock';
import { bodyOf, splitFrontmatter } from '../../../utils/frontmatterBlock';
import { actionText, applyActionChanges, type NewAction } from '../noteChanges/applyActionChanges';
import { actionsHeadingFor, actionsSection, layoutOf, parseMeetingActions } from '../meetingActions';
import { MINUTES_OPEN, NO_ACTIONS, fencedLines } from '../meetingNoteFormat';
import { toOrderOne } from '../meetingNoteOrder';
import { FOR_MEETING_KEY } from './placeholders';

export interface TypedTask { text: string; due?: string }

const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+(.*\S)\s*$/;
const DUE = /\s*(?:📅\s*(\d{4}-\d{2}-\d{2})|\[due::\s*(\d{4}-\d{2}-\d{2})\s*\])/u;
const EMBED_ONLY = /^\s*(?:[-*+]\s+)?(?:!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\))(?:\s*(?:!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)))*\s*$/;

/** A line's task, outside code: open tasks only. A finished one is a fact about the past and stays a line of the note. */
export function typedTask(line: string): TypedTask | null {
    const raw = TASK.exec(line)?.[1];
    if (raw === undefined) return null;
    const due = DUE.exec(raw);
    const text = actionText(withoutUnreadable(raw.replace(DUE, '')));
    return onlyGaps(text) ? null : { text, ...(due ? { due: due[1] ?? due[2] } : {}) };
}

export const isEmbedOnly = (line: string): boolean => EMBED_ONLY.test(line);

/** What nobody could read on a handwritten page is a gap to a reader, not a word. */
const UNREADABLE = /\[unreadable\]/gi;
export const withoutUnreadable = (line: string): string => line.replace(UNREADABLE, '…');
const onlyGaps = (line: string): boolean => line.replace(/[…\s\-*+]/g, '') === '';

export interface PlaceholderParts { body: string; properties: Array<[string, string]>; tasks: TypedTask[]; /** Lines with words that are no task */ lines: number }

/** Pictures and files in a text. */
export const embedCount = (body: string): number => (body.match(/!\[\[|!\[[^\]\n]*\]\(/g) ?? []).length;

export function readPlaceholderText(text: string): PlaceholderParts {
    const body = bodyOf(text);
    const tasks: TypedTask[] = [];
    let lines = 0;
    for (const { line, code } of withFences(body.split(/\r?\n/))) {
        const task = code ? null : typedTask(line);
        if (task) { if (!tasks.some((t) => sameTask(t.text, task.text))) tasks.push(task); }
        else if (line.trim() !== '' && !isEmbedOnly(line)) lines++;
    }
    return { body, properties: propertiesOf(text), tasks, lines };
}

/** The person's own properties, each as it is written; ours says only that the note waited. */
function propertiesOf(text: string): Array<[string, string]> {
    const head = splitFrontmatter(text);
    if (!head) return [];
    const out: Array<[string, string]> = [];
    for (const line of head.lines) {
        const key = /^([^\s#:][^:]*):(.*)$/.exec(line);
        if (key) out.push([key[1].trim(), key[2].trim()]);
        else if (out.length > 0 && line.trim() !== '') { const last = out[out.length - 1]; last[1] = oneLine(`${last[1]} ${line.trim().replace(/^- /, last[1] === '' ? '' : ', ')}`); }
    }
    return out.filter(([k]) => k !== FOR_MEETING_KEY && k !== 'aio-later');
}

const sameTask = (a: string, b: string): boolean => normText(a) === normText(b) && normText(a) !== '' || a === b;

export const taskBlockId = (meetingId: string, text: string): string => `aio-${checksum(`${meetingId}\n${normText(text) || text}`).slice(0, 6)}`;

// ---- in My notes ------------------------------------------------------------------------------------------------------------------

const OPEN = /^%% aio-note ([0-9a-f]{12}) %%$/;
const closeLine = (id: string): string => `%% aio-note-end ${id} %%`;
const flat = (t: string): string => t.replace(/\r\n/g, '\n').replace(/\s+$/, '');
/** All that is kept of a note: its properties and its body, the links as they are written in the notes file. */
export const archiveContent = (properties: PlaceholderParts['properties'], body: string): string =>
    flat(`${properties.length > 0 ? `${properties.map(([k, v]) => `- ${k}: ${v}`).join('\n')}\n\n` : ''}${body}`);
/** The mark is the hash of all of it, so a part that was changed by hand no longer fits its own mark. */
export const archiveId = (content: string): string => checksum(flat(content));

/** Where the part stands as it was added: line numbers of its two marks. Null: not there, not whole, or changed since. */
function wholePart(bare: readonly string[], lines: readonly string[], id: string): { open: number; close: number } | null {
    for (let open = bare.indexOf(`%% aio-note ${id} %%`); open >= 0; open = bare.indexOf(`%% aio-note ${id} %%`, open + 1)) {
        const close = bare.indexOf(closeLine(id), open);
        if (close >= 0 && archiveId(lines.slice(open + 1, close).join('\n')) === id) return { open, close };
    }
    return null;
}
const bareLines = (lines: readonly string[]): string[] => lines.map((l) => l.replace(/\r$/, '').trim());

/** Whether the file holds this part whole: its mark, the words as they were written, and its end. */
export const holdsArchive = (file: string, id: string): boolean => { const lines = file.split('\n'); return wholePart(bareLines(lines), lines, id) !== null; };

/** The words of every joined note's part, and whether they are as they were written. */
export function archivedParts(file: string): Array<{ id: string; content: string; whole: boolean }> {
    const lines = file.split('\n');
    const bare = bareLines(lines);
    return bare.flatMap((l, open) => {
        const id = OPEN.exec(l)?.[1];
        const close = id === undefined ? -1 : bare.indexOf(closeLine(id), open);
        if (id === undefined || close < 0) return [];
        const content = flat(lines.slice(open + 1, close).join('\n'));
        return [{ id, content, whole: archiveId(content) === id }];
    });
}

/** The file with other words in one part, at its place and under its heading. As it was when the part is not whole. */
export function withArchiveContent(file: string, id: string, content: string): string {
    const lines = file.split('\n');
    const part = wholePart(bareLines(lines), lines, id);
    if (!part) return file;
    const eol = lines[part.open].endsWith('\r') ? '\r' : '';
    const next = archiveId(content);
    return [...lines.slice(0, part.open), ...[`%% aio-note ${next} %%`, ...content.split('\n'), closeLine(next)].map((l) => l + eol), ...lines.slice(part.close + 1)].join('\n');
}

/** The file without one joined note's part, from its heading to its end mark. As it was when the part is not whole, or the person worked in it. */
export function withoutArchive(file: string, id: string): string {
    const lines = file.split('\n');
    const bare = bareLines(lines);
    const part = wholePart(bare, lines, id);
    if (!part) return file;
    const { open, close } = part;
    const start = open > 0 && bare[open - 1].startsWith('## ') ? open - 1 : open;
    const before = lines.slice(0, start);
    while (before.length > 0 && before[before.length - 1].trim() === '' && bare[close + 1] === '') before.pop();
    return [...before, ...lines.slice(close + 1)].join('\n');
}

/** The body of a handwritten page's part: the page, and its words as the person let them stand. Nothing in them can be taken for a mark of the app. */
export const pageContent = (path: string, words: string): string => flat(`![[${path}]]\n\n${words.replace(/<!--/g, '<! --').replace(/^\s*%%/gm, '% %').trim()}`);

/** The marks of the parts that hold this page and that nobody changed since: using the page again takes their place. */
export function partsOfPage(file: string, path: string, heading: string): string[] {
    const lines = file.split('\n');
    const bare = bareLines(lines);
    return bare.flatMap((l, i) => { const id = OPEN.exec(l)?.[1]; return id !== undefined && bare[i - 1] === `## ${heading}` && bare[i + 1] === `![[${path}]]` && wholePart(bare, lines, id) ? [id] : []; });
}

/** The part that is added to My notes. The words are written as they are: only a link that would lead elsewhere was rewritten before (`relink`). */
export function archiveSection(title: string, content: string, headings: { from: string; again: string }, again: boolean): string {
    const heading = (again ? headings.again : headings.from).replace('{title}', () => oneLine(title));
    const id = archiveId(content);
    return `## ${heading}\n%% aio-note ${id} %%\n${content}\n${closeLine(id)}`;
}

export interface ArchiveLine { line: string; /** In a joined note's part */ from: string | null; code: boolean }

/** The lines of a My notes body, each with the joined note it stands in. A part whose end mark is gone ends at the next one or the end. */
export function archiveLines(body: string): ArchiveLine[] {
    const out: ArchiveLine[] = [];
    let id: string | null = null;
    // Each note is read on its own: a code block left open in one says nothing about the next
    let fence = new FenceTracker();
    for (const line of body.split(/\r?\n/)) {
        const open = OPEN.exec(line.trim())?.[1];
        if (open !== undefined) { id = open; fence = new FenceTracker(); continue; }
        if (id !== null && line.trim() === closeLine(id)) { id = null; fence = new FenceTracker(); continue; }
        const code = fence.next(line);
        out.push({ line: id === null ? line : withoutUnreadable(line), from: id, code: code && id !== null });
    }
    return out;
}

/** The open tasks typed in the notes that were joined to this meeting. */
export function archivedTasks(file: string): TypedTask[] {
    const out: TypedTask[] = [];
    for (const l of archiveLines(bodyOf(file))) {
        const task = l.from === null || l.code ? null : typedTask(l.line);
        if (task && !out.some((t) => sameTask(t.text, task.text))) out.push(task);
    }
    return out;
}

// ---- in the meeting note ----------------------------------------------------------------------------------------------------------

/**
 * The note with the typed tasks among its actions, the person's own. One that is there already, by its id or in the same words, is not
 * added: each matter once. A note without a list yet is given back as it is: its first write takes the tasks from My notes.
 */
export function withTypedTasks(note: string, meetingId: string, tasks: readonly TypedTask[], myNames: readonly string[]): Result<{ text: string; added: string[] }> {
    const listed = tasks.length === 0 ? null : actionsSection(toOrderOne(note, myNames)) !== null ? note : withEmptyList(note);
    if (listed === null) return ok({ text: note, added: [] });
    const lines = parseMeetingActions(note, myNames, false).lines;
    const mine = myNames[0]?.trim() ?? '';
    const news = tasks.map((t): NewAction => ({ blockId: taskBlockId(meetingId, t.text), text: t.text, owner: mine, ...(t.due ? { due: t.due } : {}) }))
        .filter((n) => !lines.some((l) => l.blockId === n.blockId || (sameTask(l.text, n.text) && l.ownerKind !== 'other')));
    if (news.length === 0) return ok({ text: note, added: [] });
    const next = applyActionChanges(listed, [], news, myNames);
    return next.ok ? ok({ text: next.value, added: news.map((n) => n.blockId) }) : err(next.error);
}

/** An information meeting that asked nothing has a summary and no list: the same note with an empty one where its list would stand. */
function withEmptyList(note: string): string | null {
    if (layoutOf(note) !== 'info') return null;
    const lines = note.split('\n');
    const fenced = fencedLines(lines);
    const at = lines.findIndex((l, i) => !fenced[i] && l.trim() === MINUTES_OPEN);
    if (at < 0) return null;
    const eol = lines[at].endsWith('\r') ? '\r' : '';
    return [...lines.slice(0, at), ...[actionsHeadingFor('info'), '', NO_ACTIONS, ''].map((l) => l + eol), ...lines.slice(at)].join('\n');
}

// ---- links ------------------------------------------------------------------------------------------------------------------------

export interface FoundLink { start: number; end: number; original: string; /** The path part, as written */ link: string }

/**
 * The text with each link that would lead to another file from its new place written with the file's full path. `null`: the links the cache
 * knows are not where they stand in this text, so the text is not the one that was read.
 */
export function relink(text: string, links: readonly FoundLink[], target: (link: string) => { from: string | null; to: string | null }): string | null {
    let out = text;
    for (const l of [...links].sort((a, b) => b.start - a.start)) {
        if (text.slice(l.start, l.end) !== l.original) return null;
        const path = l.link.split('#')[0];
        if (path === '') continue;
        const { from, to } = target(path);
        if (from === null || from === to) continue;
        const wiki = l.original.includes('[[');
        const written = wiki ? path : [encodeURI(path), path, path.replace(/ /g, '%20')].find((p) => l.original.includes(p));
        const full = wiki ? from.replace(/\.md$/i, '') : asDestination(from, l.original[l.original.indexOf('](') + 2] === '<');
        // The target, not the same words in the label before it or the title after it
        const at = written === undefined ? -1 : l.original.indexOf(written, wiki ? 0 : l.original.indexOf('](') + 2);
        if (written === undefined || at < 0) return null;
        if (wiki && !fitsWiki(full)) {
            const [, part = '', label] = /^!?\[\[[^\]|#]*(#[^\]|]*)?(?:\|([^\]]*))?\]\]$/.exec(l.original) ?? [];
            const embed = l.original.startsWith('!');
            out = `${out.slice(0, l.start)}${embed ? '!' : ''}[${label ?? (embed ? '' : path)}](${asDestination(from, false)}${encodeURI(part)})${out.slice(l.end)}`;
            continue;
        }
        out = out.slice(0, l.start) + l.original.slice(0, at) + full + l.original.slice(at + written.length) + out.slice(l.end);
    }
    return out;
}
