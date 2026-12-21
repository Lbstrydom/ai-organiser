/**
 * What the "Agenda check" section of a meeting note says (pure): the agenda points the meeting did not cover or did not settle, and
 * one link line per document. Everything else a document holds is in the document's own file, never in the note.
 */
import type { AgendaPoint, AgendaState } from './agenda';
import type { DocumentKind } from './documentTypes';
import { clausePoint } from '../meetingFunctions';
import { checksum, harmless } from './ownedBlock';
import { countOf } from '../../../utils/smallHelpers';

export const ALL_COVERED = 'All agenda points were covered.';

/** What a point that was not covered or settled is called. A point that was settled or taken on has no word: it has no line. */
const NOT_SAID: Readonly<Partial<Record<AgendaState, string>>> = { 'not-discussed': 'not discussed', open: 'not agreed', unsure: 'not clear' };

const PAGES: Record<DocumentKind, [string, string]> = {
    pptx: ['slide', 'slides'], docx: ['section', 'sections'], pdf: ['page', 'pages'], image: ['picture', 'pictures'], xlsx: ['sheet', 'sheets'],
};

/** Words that never make a line "the same" as another. */
const STOP_WORDS: ReadonlySet<string> = new Set(['the', 'and', 'for', 'with', 'a', 'an', 'of', 'to', 'in', 'on', 'by', 'be', 'is', 'are', 'will', 'this', 'that']);

/** The words of a line that say something: three letters or more, and no stop word. */
function wordsOf(text: string): string[] {
    return (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOP_WORDS.has(w));
}

/**
 * Whether one line of `lines` already says the point: the line holds at least two of the point's content words and two thirds of them.
 * A point of one content word is never taken as said, and neither is one that differs in a word ("Reject" for "Approve"). Decided and
 * Still open already say it, so the check does not say it a second time.
 */
export function reflected(point: string, lines: readonly string[]): boolean {
    const own = [...new Set(wordsOf(point))];
    if (own.length === 0) return false;
    const need = Math.max(2, Math.ceil((own.length * 2) / 3));
    return lines.some((line) => {
        const there = new Set(wordsOf(line));
        return own.filter((w) => there.has(w)).length >= need;
    });
}

/** The lines of the note that Decided and Still open hold (the brief layout), or the decision and risk callouts of a classic glance. */
export function reflectedLines(note: string): string[] {
    const out: string[] = [];
    let inside = false;
    let callout = false;
    for (const raw of note.split(/\r?\n/)) {
        const l = raw.trim();
        callout = l.startsWith('>') && (callout || /^>\s*\[!aio-(?:decision|risk)\]/.test(l));
        if (/^##\s/.test(l)) inside = l === '## Decided' || l === '## Still open';
        else if (l.startsWith('<!--')) inside = false;
        else if ((inside && l !== '') || callout) out.push(l);
    }
    return out;
}

/** The lines the check writes for one agenda: the points not covered (not already in `said`), or the one line when every point was covered. */
export function agendaCheckLines(points: readonly AgendaPoint[], said: readonly string[]): string[] {
    const missing = points.flatMap((p) => {
        const word = NOT_SAID[p.state];
        if (word === undefined) return [];
        const point = clausePoint(p.words);
        // A point that Decided or Still open already say is told there.
        return reflected(point, said) ? [] : [`- ${harmless(point)}: ${word}`];
    });
    if (missing.length > 0) return missing;
    return points.length > 0 && points.every((p) => NOT_SAID[p.state] === undefined) ? [ALL_COVERED] : [];
}

/** The file's name without its extension and without a trailing " (1)" or " - Copy" style suffix a download or a copy adds. */
export function cleanTitle(fileName: string): string {
    const bare = fileName.replace(/^.*[\\/]/, '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
    const title = bare.replace(/(?:\s*\(\d{1,3}\)|\s*[-–]\s*copy(?:\s*\(\d{1,3}\))?|\s+copy(?:\s*\(\d{1,3}\))?)+\s*$/i, '').replace(/\s+/g, ' ').trim();
    return title === '' ? bare.trim() : title;
}

/** "App team meeting agenda (2 pages)", or the title alone when the number of places is not known. */
export function documentLabel(fileName: string, kind: DocumentKind | undefined, places: number | undefined): string {
    const title = cleanTitle(fileName);
    if (kind === undefined || places === undefined || places < 1) return title;
    const [one, many] = PAGES[kind];
    return `${title} (${countOf(places, one, many)})`;
}

/** The link line, or the label alone when the file could not be written. Nothing in a label can break out of the link. */
export function linkLine(label: string, path?: string): string {
    const clean = label.replace(/[[\]|#^\r\n<>%]/g, ' ').replace(/\s+/g, ' ').trim();
    return path !== undefined && !/[[\]|#^\r\n<>]/.test(path) ? `[[${path}|${clean}]]` : harmless(clean);
}

/** The vault file name of a document's own file: its title and the first characters of its id, so two files of one title do not meet. */
export function documentFileName(fileName: string, id: string): string {
    const title = cleanTitle(fileName).replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim() || 'Document';
    return `${title} (${id.slice(0, 6)}).md`;
}

/** The text of a document's file: where it belongs, the file it was read from when that is in the vault, then everything the note used to carry. */
export function documentFileText(meetingId: string, id: string, title: string, body: readonly string[], source?: string): string {
    const from = source !== undefined && !/[[\]|#^\r\n<>]/.test(source) ? `Source: [[${source}]]\n\n` : '';
    const rest = `\n# ${title.replace(/[\r\n]+/g, ' ')}\n\n${from}${body.join('\n').replace(/^\n+|\n+$/g, '')}\n`;
    return `---\naio-document-of: ${meetingId}\naio-document-id: ${id}\naio-document-sum: ${checksum(rest)}\n---\n${rest}`;
}

/** The properties of a document file read as frontmatter (the first block only), and whether its text still is what the app wrote. */
export function readDocumentFile(text: string): { id: string; of: string; whole: boolean } | null {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    if (!m) return null;
    const prop = (k: string): string | undefined => new RegExp(`^${k}:[ \\t]*(\\S+)[ \\t]*$`, 'm').exec(m[1])?.[1];
    const id = prop('aio-document-id');
    const of = prop('aio-document-of');
    const sum = prop('aio-document-sum');
    if (id === undefined || of === undefined || sum === undefined) return null;
    return { id, of, whole: checksum(`\n${text.slice(m[0].length)}`) === sum };
}

// ---- an earlier note's part -------------------------------------------------------------------------------------------------------

const STATE_OF: Readonly<Record<string, AgendaState>> = {
    Settled: 'settled', 'Someone will do it': 'taken-on', 'Still open': 'open', 'Not discussed': 'not-discussed', 'Not clear': 'unsure',
};
const unescape = (s: string): string => s.replace(/\\(.)/g, '$1').replace(/\u200b/g, '');

/**
 * The points an earlier note's agenda part holds, when every line of it is a state, one of its points or the "Not read" line. Anything
 * else (extracts of a slide deck, the callouts of the first version) is no agenda part: null.
 */
export function oldAgendaPoints(body: readonly string[]): AgendaPoint[] | null {
    const points: AgendaPoint[] = [];
    let state: AgendaState | null = null;
    for (const raw of body) {
        const l = raw.trim();
        if (l === '' || /^Not read: /.test(l)) continue;
        const head = /^\*\*(.+)\*\*$/.exec(l);
        if (head && STATE_OF[head[1]] !== undefined) { state = STATE_OF[head[1]]; continue; }
        const item = /^- (.+?)(?: \((?:\d+:)?\d{1,2}:\d{2}\))?$/.exec(l);
        if (!item || state === null) return null;
        points.push({ words: unescape(item[1]), state });
    }
    return points.length > 0 ? points : null;
}

/** How many places an earlier part says it looked at ("Only the 2 of 5 pages closest to the talk were compared."), if it says. */
export function oldPlaceCount(body: readonly string[]): { n: number; kind: DocumentKind } | undefined {
    const m = /\bof (\d+) (pages|slides|sections|sheets|pictures)\b/.exec(body.join('\n'));
    if (!m) return undefined;
    const kind = (Object.keys(PAGES) as DocumentKind[]).find((k) => PAGES[k][1] === m[2]);
    return kind ? { n: Number(m[1]), kind } : undefined;
}
