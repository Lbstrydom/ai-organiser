/**
 * A meeting's agenda compared with the talk (pure): for each point, whether it was settled, left open or not discussed. The model
 * answers with words of the agenda and a passage number; code finds them inside one line or list item of the agenda, shows the agenda's
 * own text, and quotes the talk itself. An item of a list that the answer passed over is shown as not clear, never left out silently.
 */
import { err, ok, type Result } from '../../../core/result';
import { answerJson } from './documentPictures';
import { escapeData, type Passage } from './documentLinks';
import type { ReadDocument } from './documentTypes';
import { listItems, withoutMark, type ListItem } from './listItems';
import { pictureAgenda } from './pictureAgenda';

/**
 * `taken-on`: agreed that someone does it after the meeting. Apart from `settled`, because a point is not finished by promising it.
 * `discussed`: the meeting talked about it, and nothing was decided, taken on or left open about it (only from the meeting's own reading).
 */
export type AgendaState = 'settled' | 'taken-on' | 'discussed' | 'open' | 'not-discussed' | 'unsure';
export interface AgendaPoint {
    /** Copied from the agenda */
    words: string;
    state: AgendaState;
    /** Where in the talk, for a point that was talked about */
    said?: { at: number; text: string };
}
export interface AgendaResult { points: AgendaPoint[]; leftOut: number }

export const MAX_AGENDA_REQUEST_CHARS = 200_000;
/** Also what bounds the number of points: a longer answer is cut off, and that is a failure the person sees. */
export const AGENDA_ANSWER_TOKENS = 8_000;
/** A single word counts only as a whole line ("Budget"); inside a longer line it says too little to be that point. */
const MIN_WORDS = 2;
const MAX_WORDS_CHARS = 300;

export const agendaText = (document: ReadDocument): string =>
    document.places.flatMap((p) => [p.title, ...p.parts.filter((x) => !x.isTitle && x.kind !== 'notes').map((x) => x.text)]).filter((t) => t.trim() !== '').join('\n');

/** The most points an agenda read with the meeting may have; a longer file is not an agenda of one meeting. */
export const MAX_MEETING_AGENDA_POINTS = 40;

/**
 * The points of an agenda, in its order, for the meeting's own reading. An agenda with lists: its list items, without its title, its
 * notes, a table of decisions to record, or the items under a point (`detailOf`). An agenda without lists: one point per line.
 * Too many or too long: an error, never cut.
 */
export function agendaPointsOf(document: ReadDocument): Result<string[]> {
    const text = agendaText(document);
    if (text.length > MAX_AGENDA_REQUEST_CHARS) return err('meeting-docs-too-much');
    // A picture's text is rows of a table as often as a list: its topics are found by their numbers and times.
    if (document.kind === 'image') {
        const topics = pictureAgenda(text).topics.map((t) => t.topic);
        return topics.length > MAX_MEETING_AGENDA_POINTS ? err('meeting-docs-too-much') : ok(topics);
    }
    const items = listItems(text, document.kind === 'pdf').filter((i) => i.text.trim() !== '');
    const detail = detailOf(items);
    const listed = items.some((x) => x.mark !== null);
    const points = (listed ? items.filter((x, i) => x.mark !== null && !detail?.has(i)) : items).map((i) => i.text.trim());
    return points.length > MAX_MEETING_AGENDA_POINTS ? err('meeting-docs-too-much') : ok(points);
}

/**
 * Which items are the details of a point: null when the agenda has no list inside a list. The text keeps no indentation, so a run of
 * the other kind of mark counts as details only where the text shows it: right under an item of the outer kind (the kind that starts
 * first), and ending at the next one, or after that pattern was already seen. Anything else may be a point of its own and is kept.
 */
function detailOf(items: readonly ListItem[]): Set<number> | null {
    const outer = items.find((x) => x.mark !== null)?.mark;
    if (outer === undefined || !items.some((x) => x.mark !== null && x.mark !== outer)) return null;
    const detail = new Set<number>();
    let seen = false;
    for (let i = 0; i < items.length; i++) {
        if (items[i].mark !== outer || items[i + 1]?.mark == null || items[i + 1].mark === outer) continue;
        let end = i + 1;
        while (items[end]?.mark != null && items[end].mark !== outer) end++;
        if (items[end]?.mark === outer || seen) {
            for (let k = i + 1; k < end; k++) detail.add(k);
            seen = true;
        }
        i = end - 1;
    }
    return detail;
}

export const talkData = (passages: readonly Passage[]): string => passages.map((p) => `${p.id} ${escapeData(p.text)}`).join('\n');
/** As `escapeData`, but the agenda keeps its lines: a point is a line. */
export const agendaData = (text: string): string => text.split('\n').map(escapeData).join('\n');

interface Words { words: string[]; from: number[]; to: number[] }
function wordsOf(text: string): Words {
    const found = [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
    return { words: found.map((m) => m[0].toLowerCase()), from: found.map((m) => m.index), to: found.map((m) => m.index + m[0].length) };
}

/** Where `part` stands in `whole`, word for word; -1: nowhere. */
function placeOf(whole: readonly string[], part: readonly string[]): number {
    for (let i = 0; i + part.length <= whole.length; i++) if (part.every((w, k) => whole[i + k] === w)) return i;
    return -1;
}

/** A Map: a word like "constructor" must not find anything. */
const STATES: ReadonlyMap<string, AgendaState> = new Map([['settled', 'settled'], ['taken on', 'taken-on'], ['open', 'open'], ['not discussed', 'not-discussed']]);

export function parseAgendaAnswer(content: string, passages: readonly Passage[], document: ReadDocument): Result<AgendaResult> {
    const json = answerJson(content) as { points?: unknown } | null;
    if (!json || !Array.isArray(json.points)) return err('meeting-docs-find-failed');
    const items = listItems(agendaText(document), document.kind === 'pdf').map((item) => ({ ...item, ...wordsOf(item.text) }));
    const byId = new Map(passages.map((p) => [p.id, p]));
    const found: Array<{ item: number; at: number; end: number; point: AgendaPoint }> = [];
    const taken = new Map<number, Array<{ at: number; end: number }>>();
    let leftOut = 0;
    for (const entry of json.points) {
        const { words, state, t } = (entry ?? {}) as { words?: unknown; state?: unknown; t?: unknown };
        const asked = typeof words === 'string' ? wordsOf(withoutMark(words)).words : [];
        const places = asked.length === 0 ? [] : items.flatMap((x, i) => { const p = placeOf(x.words, asked); return p < 0 || (asked.length < MIN_WORDS && x.words.length > asked.length) ? [] : [{ item: i, at: p, end: p + asked.length }]; });
        // Words the agenda does not have would put a point into the note that nobody wrote.
        if (places.length === 0) { leftOut++; continue; }
        // The same words twice in the agenda are two points: the answer goes in the agenda's order, so the next one belongs to the next place.
        const free = places.find((p) => !(taken.get(p.item) ?? []).some((f) => p.at < f.end && f.at < p.end));
        if (!free) continue;
        const { item, at, end } = free;
        taken.set(item, [...(taken.get(item) ?? []), free]);
        let is = typeof state === 'string' ? STATES.get(state.toLowerCase().trim()) ?? 'unsure' : 'unsure';
        const passage = typeof t === 'string' ? byId.get(t) : undefined;
        // A state that says it was talked about cannot be checked without its place in the talk, so it is not stated.
        const talked = is === 'settled' || is === 'taken-on' || is === 'open';
        if (talked && !passage) is = 'unsure';
        found.push({ item, at, end, point: { words: short(ownText(items[item], at, end)), state: is, ...(talked && passage ? { said: { at: passage.at, text: passage.text } } : {}) } });
    }
    // The list that starts first is the outer one: a line of it right above an item of the other kind is a heading ("1. Budget" above bullets).
    const outer = items.find((x) => x.mark !== null)?.mark;
    items.forEach((item, i) => {
        const next = items[i + 1]?.mark ?? null;
        const heading = item.mark === outer && next !== null && next !== outer;
        if (item.mark === null || heading || taken.has(i) || item.words.length === 0) return;
        found.push({ item: i, at: 0, end: item.words.length, point: { words: short(item.text), state: 'unsure' } });
    });
    return ok({ points: found.sort((a, b) => a.item - b.item || a.at - b.at).map((f) => f.point), leftOut });
}

/** The agenda's own text for these words, with its signs; to the end of the item when the words go that far. */
function ownText(item: ListItem & Words, at: number, end: number): string {
    return item.text.slice(at === 0 ? 0 : item.from[at], end === item.words.length ? item.text.length : item.to[end - 1]).trim();
}
const short = (s: string): string => (s.length <= MAX_WORDS_CHARS ? s : `${s.slice(0, MAX_WORDS_CHARS).replace(/\s+\S*$/, '')}…`);
