/**
 * What the "Agenda check" section of a meeting note says (pure): the agenda points the meeting did not cover or did not settle, and
 * one link line per document. Everything else a document holds is in the document's own file, never in the note.
 */
import type { AgendaPoint, AgendaState } from './agenda';
import type { DocumentKind } from './documentTypes';
import { MOMENT } from '../execBriefRender';
import { isLevels, layoutEvidence } from '../meetingNoteFormat';
import { clausePoint, MAX_AGENDA_POINTS, secondsOf, type EntryKind } from '../meetingFunctions';
import type { AgendaSaid } from '../../minutes/minutesEvidence';
import { formatClock } from '../transcriptFile';
import { checksum, harmless } from './ownedBlock';
import { countOf } from '../../../utils/smallHelpers';

export const ALL_COVERED = 'All agenda points were covered.';

/** What a point that was not covered or settled is called. A point that was settled or taken on has no word: it has no line. */
const NOT_SAID: Readonly<Partial<Record<AgendaState, string>>> = { discussed: 'discussed, nothing recorded', 'not-discussed': 'not discussed', open: 'not agreed', unsure: 'not clear' };
/** How long a point's label may be in the check: a label from the agenda's own words, ending at a word (`clausePoint`); the file has it whole */
const CHECK_POINT_CHARS = 80;

const PAGES: Record<DocumentKind, [string, string]> = {
    pptx: ['slide', 'slides'], docx: ['section', 'sections'], pdf: ['page', 'pages'], image: ['picture', 'pictures'], xlsx: ['sheet', 'sheets'], text: ['part', 'parts'],
};

/** A line without its case, punctuation, spacing and leading bullet: two lines that read the same are the same text. */
const plain = (text: string): string => text.replace(/^(?:\s*>)+/, '').replace(/^\s*(?:[-*]|\+(?=\s)|\d+[.)])\s+/, '').toLowerCase()
    .replace(/[^\p{L}\p{N}+%-]+/gu, ' ').replace(/(^|\s)-(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();

/** Whether a line of `lines` says the point in the same words (after `plain`). No word heuristic: a point is left out only when it reads the same. */
export function reflected(point: string, lines: readonly string[]): boolean {
    const own = plain(point);
    return own !== '' && lines.some((line) => plain(line) === own);
}

/** The sections whose lines say a point is settled or open: what the Agenda check leaves out */
const SAID_SECTIONS: readonly string[] = ['## Decided', '## Still open'];

/**
 * The lines of the note that Decided and Still open hold (the brief layout), or the decision and risk callouts of a classic glance.
 * `sections`: other `##` headings to read instead of those two. `callouts: false`: the lines under those headings only.
 */
export function reflectedLines(note: string, sections: readonly string[] = SAID_SECTIONS, callouts = true): string[] {
    const out: string[] = [];
    let inside = false;
    let callout = false;
    // A note in levels shows the time behind a line; it is no part of what the line says
    const timed = isLevels(layoutEvidence(note));
    for (const raw of note.split(/\r?\n/)) {
        const l = raw.trim();
        callout = l.startsWith('>') && (callout || /^>\s*\[!aio-(?:decision|risk)\]/.test(l));
        if (/^##\s/.test(l)) inside = sections.includes(l);
        else if (l.startsWith('<!--')) inside = false;
        else if ((inside && l !== '') || (callouts && callout)) out.push(timed ? l.replace(MOMENT, '') : l);
    }
    return out;
}

/**
 * The lines the check writes for one agenda: first how many of its points were settled (`settledCount`), then the points not covered or
 * not settled (not already in `said`); or the one line when every point was covered. A point talked about with nothing recorded gives the
 * time it was taken up, so the person can find it. Only points with words of their own count.
 */
export function agendaCheckLines(all: readonly AgendaPoint[], said: readonly string[]): string[] {
    const points = all.filter((p) => clausePoint(p.words, CHECK_POINT_CHARS) !== '');
    const settled = points.filter((p) => NOT_SAID[p.state] === undefined).length;
    if (points.length > 0 && settled === points.length) return [ALL_COVERED];
    const missing = points.flatMap((p) => {
        const word = NOT_SAID[p.state];
        if (word === undefined) return [];
        const point = clausePoint(p.words, CHECK_POINT_CHARS);
        const at = p.state === 'discussed' && p.said ? ` (${formatClock(p.said.at)})` : '';
        // A point not covered is left out only when Decided or Still open say it in the same words (every state alike).
        return reflected(point, said) || reflected(p.words, said) ? [] : [`- ${harmless(point)}: ${word}${at}`];
    });
    return points.length === 0 ? [] : [settledCount(settled, points.length), ...missing];
}

/** What a point's line in the check says after its label (`NOT_SAID`), with the time a point talked about carries */
const LISTED_WORDS = Object.values(NOT_SAID).filter((w): w is string => w !== undefined).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const LISTED_LINE = new RegExp(String.raw`^- (.+): (?:${LISTED_WORDS})(?: \((?:\d+:)?\d{1,2}:\d{2}\))?$`);

/** The points an earlier check of the same agenda listed as not covered or not settled, as `plain` reads them, from the lines of its part */
export function listedBefore(part: readonly string[]): string[] {
    return part.flatMap((raw) => {
        const m = LISTED_LINE.exec(raw.trim());
        return m ? [plain(m[1].replace(/\\(.)/g, '$1').replace(/\u200b/g, ''))] : [];
    });
}

/**
 * A remake's points, with every point the earlier check of the same agenda counted as settled kept so, when the new reading only says it
 * was talked about and ties nothing to it ("discussed"): a reading of the same meeting that passes over what settled a point is no news,
 * and the remade note keeps every line that settled it. `listed`: the points that check listed (`listedBefore`); null, no earlier check of
 * this agenda: the points as they are. A point the note's Still open says (`stillOpen`) was never settled, and is not made so.
 */
export function keepSettledBefore(points: readonly AgendaPoint[], listed: readonly string[] | null, stillOpen: readonly string[]): AgendaPoint[] {
    if (listed === null) return [...points];
    return points.map((p) => {
        if (p.state !== 'discussed') return p;
        const label = clausePoint(p.words, CHECK_POINT_CHARS);
        const before = listed.includes(plain(label)) || listed.includes(plain(p.words)) || reflected(label, stillOpen) || reflected(p.words, stillOpen);
        return before ? p : { ...p, state: 'settled' };
    });
}

/** "9 of 14 agenda points settled": settled is decided, told, dropped or taken on by someone */
export const settledCount = (settled: number, total: number): string => `${settled} of ${total} agenda ${total === 1 ? 'point' : 'points'} settled`;

/** The agenda file named with the meeting, as one read found it: the points were made from these very bytes. */
export interface AgendaSource { path: string; sha256: string; name: string; pages: number; /** A picture's own file: the part of the note it is */ partId?: string }
/** What a reading made of an agenda named with the meeting, for its part of the Agenda check; kept with the content it was made with. */
export interface AgendaForCheck { source: AgendaSource; points: AgendaPoint[] }
/** The points of an agenda named with the meeting, and the read they came from. */
export interface AgendaRead { points: string[]; source: AgendaSource }

const STATES: readonly AgendaState[] = ['settled', 'taken-on', 'discussed', 'open', 'not-discussed', 'unsure'];
/** A stored `AgendaForCheck` (content read back from its file): anything else is not one. */
export function isAgendaForCheck(v: unknown): v is AgendaForCheck {
    if (typeof v !== 'object' || v === null) return false;
    const { source: s, points } = v as { source?: Record<string, unknown>; points?: unknown };
    return typeof s === 'object' && s !== null && typeof s.path === 'string' && typeof s.sha256 === 'string' && typeof s.name === 'string' && typeof s.pages === 'number'
        && Array.isArray(points) && points.every((p: unknown) => typeof p === 'object' && p !== null && typeof (p as AgendaPoint).words === 'string' && STATES.includes((p as AgendaPoint).state));
}

/** What an item the reading tied to a point says about that point; the strongest wins (`STRENGTH`). */
const ITEM_STATE: Readonly<Record<EntryKind, AgendaState>> = {
    decision: 'settled', announced: 'settled', dropped: 'settled', action: 'taken-on', small: 'taken-on',
    later: 'open', question: 'open', proposed: 'open', 'consult-point': 'open', risk: 'open',
    'inform-point': 'settled', told: 'settled', next: 'settled',
};
/**
 * A decision outweighs a promise, a promise an open question, and an open question a point that was only told: the meeting informed it.
 * A risk tied to a point is open too: the point was discussed and the risk is not resolved.
 */
const STRENGTH: ReadonlyArray<(kind: EntryKind) => boolean> = [
    (k) => k === 'decision' || k === 'announced' || k === 'dropped', (k) => ITEM_STATE[k] === 'taken-on', (k) => ITEM_STATE[k] === 'open', () => true,
];

/**
 * The points of an agenda read with the meeting (`aio-agenda`), each with what became of it, from the meeting's own reading (no model call
 * of its own: the same reading that wrote Decided and Still open decides it). First the items the reading tied to the point (`agenda`, 1 is
 * the first), the strongest of them. A point no item names takes what the reading said of the point itself (`said`, its `agenda_points`):
 * talked about, with the time it was taken up, is "discussed"; not talked about is "not discussed". Only a point the reading said
 * nothing usable of is "not clear".
 *
 * An agenda often has headings ("Ordering") with the points under them ("Switch the ordering screen off in the live shop"), and
 * the reading ties an item to the most specific one. So a point no item names whose words all stand, as whole words, in another point that
 * was settled is settled too: the point under it covers it. Only a settled point covers another, only a longer one, and never a point the
 * reading said was not talked about.
 */
export function meetingAgendaPoints(points: readonly string[], items: readonly { kind: EntryKind; agenda?: number; at?: string }[], said: readonly AgendaSaid[] = []): AgendaPoint[] {
    const kept = points.slice(0, MAX_AGENDA_POINTS);
    const own = kept.map((words, i): AgendaPoint & { tied: boolean } => {
        const tied = items.filter((x) => x.agenda === i + 1);
        const its = tied.map((x) => x.kind);
        const strongest = STRENGTH.map((test) => its.find(test)).find((k) => k !== undefined);
        const of = said.find((x) => x.point === i + 1);
        const at = of?.discussed ? secondsOf(of.at) : null;
        // The point's own time, checked against the transcript, when none of its items has one: the file says where it was taken up
        const timed = at !== null && !tied.some((x) => secondsOf(x.at) !== null) ? { said: { at, text: '' } } : {};
        if (strongest !== undefined) return { words, state: ITEM_STATE[strongest], ...timed, tied: true };
        if (at !== null) return { words, state: 'discussed', said: { at, text: '' }, tied: false };
        return { words, state: of?.discussed === false ? 'not-discussed' : 'unsure', tied: false };
    });
    const wordsOf = kept.map(pointWords);
    return own.map(({ tied, ...p }, i): AgendaPoint => {
        const mine = wordsOf[i];
        // A point the reading said was not talked about stays so: the heading rule never overrides what the reading said
        const covered = !tied && p.state !== 'not-discussed' && mine.length > 0 && own.some((o, j) => j !== i && o.tied && o.state === 'settled'
            && wordsOf[j].length > mine.length && mine.every((w) => wordsOf[j].includes(w)));
        return covered ? { words: p.words, state: 'settled', ...(p.said ? { said: p.said } : {}) } : p;
    });
}

/** Words that name nothing of a point */
const POINT_FILLER: ReadonlySet<string> = new Set(['and', 'the', 'for', 'with', 'from', 'into', 'its', 'our', 'any', 'all', 'per', 'via']);
/** The words a point names: lower case, letters and digits, three letters or more */
export const pointWords = (text: string): string[] => [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 3 && !POINT_FILLER.has(w)))];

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
    const head = `---\naio-document-of: ${meetingId}\naio-document-id: ${id}\n`;
    return `${head}aio-document-sum: ${checksum(`${head}---\n${rest}`)}\n---\n${rest}`;
}

/** The file of the vault it says it was read from (see `documentFileText`) */
export const documentSourceOf = (text: string): string | null => /^Source: \[\[([^\]\n]+)\]\]\r?$/m.exec(text)?.[1] ?? null;

/** The properties of a document file read as frontmatter (the first block only), and whether its text still is what the app wrote. */
export function readDocumentFile(text: string): { id: string; of: string; whole: boolean } | null {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    if (!m) return null;
    const prop = (k: string): string | undefined => new RegExp(`^${k}:[ \\t]*(\\S+)[ \\t]*$`, 'm').exec(m[1])?.[1];
    const id = prop('aio-document-id');
    const of = prop('aio-document-of');
    const sum = prop('aio-document-sum');
    if (id === undefined || of === undefined || sum === undefined) return null;
    // The sum covers the whole file but its own line: a tag or a property added to the frontmatter counts as an edit.
    const without = text.replace(/\r\n/g, '\n').replace(/^aio-document-sum:[ \t]*\S+[ \t]*\n/m, '');
    return { id, of, whole: checksum(without) === sum };
}

// ---- an earlier note's part -------------------------------------------------------------------------------------------------------

const STATE_OF: Readonly<Record<string, AgendaState>> = {
    Settled: 'settled', 'Someone will do it': 'taken-on', 'Discussed, nothing recorded': 'discussed', 'Still open': 'open', 'Not discussed': 'not-discussed', 'Not clear': 'unsure',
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
