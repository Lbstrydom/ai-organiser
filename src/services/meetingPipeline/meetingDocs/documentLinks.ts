/**
 * Which passage of the talk goes with which part of a document (pure). All requests are planned before the person is asked, so
 * the number shown is the number sent. The model answers only with numbers; anything else it says is not read, and the words
 * in the note are copied from the transcript and the document by code.
 */
import { err, ok, type Result } from '../../../core/result';
import { buildLinkPrompt } from '../../prompts/meetingDocumentPrompts';
import type { TranscriptLine } from '../transcriptFile';
import { answerJson, CUT_MARK, MAX_PICTURE_CHARS, MAX_SCREENSHOT_CHARS, type PictureText } from './documentPictures';
import type { Part, Place, ReadDocument } from './documentTypes';

export const MAX_REQUEST_CHARS = 60_000;
export const MIN_REQUEST_CHARS = 12_000;
export const MAX_LINK_REQUESTS_PER_FILE = 16;
export const MAX_REQUESTS_PER_RUN = 24;
export const LINK_ANSWER_TOKENS = 2_000;
export const MAX_LINKS_PER_REQUEST = 4;
export const MAX_LINKS_PER_FILE = 8;
export const MAX_PASSAGE_CHARS = 300;
/** A spreadsheet's rows are each their own thing: all that were spoken about are offered. */
export const MAX_ROW_LINKS_PER_REQUEST = 150;
/** Room for an answer that names every row of a request. */
export const ROW_LINK_ANSWER_TOKENS = 5_000;
const MAX_PARTS_PER_LINK = 3;
const MAX_LINKS_PER_PLACE = 2;
const MIN_PASSAGE_WORDS = 4;

export interface Passage {
    /** `T12` */
    id: string;
    /** seconds from the start */
    at: number;
    text: string;
}

/** One passage per line of the transcript, long lines cut at sentence ends. Speaker names are not part of a passage. */
export function passagesOf(lines: readonly TranscriptLine[]): Passage[] {
    const out: Passage[] = [];
    for (const line of lines) {
        let rest = line.text.trim();
        while (rest !== '') {
            let cut = rest.length;
            if (rest.length > MAX_PASSAGE_CHARS) {
                const head = rest.slice(0, MAX_PASSAGE_CHARS + 1);
                const sentence = /^[\s\S]*[.!?。！？](?=\s)/.exec(head)?.[0].length ?? 0;
                const space = head.lastIndexOf(' ');
                cut = sentence > MAX_PASSAGE_CHARS / 3 ? sentence : space > MAX_PASSAGE_CHARS / 3 ? space : MAX_PASSAGE_CHARS;
            }
            out.push({ id: `T${out.length + 1}`, at: line.at, text: rest.slice(0, cut).trim() });
            rest = rest.slice(cut).trim();
        }
    }
    return out;
}

/** Text as it stands in the request: one line, and unable to close a tag. */
export const escapeData = (s: string): string => s.replace(/\n+/g, ' / ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const partId = (place: Place, ix: number): string => `D${place.n}.${ix + 1}`;

export type Pictures = ReadonlyMap<string, PictureText> | 'reserve';

/** The text of a part in a request: '' when it has none. A picture's place is reserved before it is read. */
function partText(part: Part, pictures: Pictures, max: number): string {
    if (part.picture === undefined) return escapeData(part.text);
    if (pictures === 'reserve') return 'x'.repeat(max);
    return fitted(pictures.get(part.picture)?.text ?? '', max);
}

/** The text as data within `max` characters; what does not fit goes as whole lines, and says so. */
function fitted(text: string, max: number): string {
    const whole = escapeData(text);
    if (whole.length <= max) return whole;
    if (max <= MAX_PICTURE_CHARS) return whole.slice(0, max);
    const lines = text.split('\n');
    while (lines.length > 1 && escapeData(lines.join('\n') + CUT_MARK).length > max) lines.pop();
    return escapeData(lines.join('\n') + CUT_MARK).slice(0, max);
}

/** Room for a whole screenshot as it stands in a request, where a line break takes three characters. */
const SCREENSHOT_PROMPT_CHARS = Math.round(MAX_SCREENSHOT_CHARS * 1.2);
const pictureChars = (document: ReadDocument): number => (document.kind === 'image' ? SCREENSHOT_PROMPT_CHARS : MAX_PICTURE_CHARS);

export function renderPlace(place: Place, pictures: Pictures, max = MAX_PICTURE_CHARS, only?: readonly number[]): string {
    const asked = only ? new Set(only) : null;
    return place.parts.flatMap((_, i) => { const line = asked && !asked.has(i) ? '' : renderPart(place, i, pictures, max); return line === '' ? [] : [line]; }).join('\n');
}

function renderPart(place: Place, ix: number, pictures: Pictures, max: number): string {
    const text = partText(place.parts[ix], pictures, max);
    return text === '' ? '' : `${partId(place, ix)} ${text}`;
}

const renderPassage = (p: Passage): string => `${p.id} ${escapeData(p.text)}`;

export interface LinkRequest {
    file: number;
    passages: Passage[];
    /** Indices into the file's places, in order. */
    places: number[];
    /** A spreadsheet: the rows of its one place that are in this request. */
    parts?: number[];
}

export interface LinkPlan {
    requests: LinkRequest[];
    /** Per file, the places that are in at least one request. */
    compared: number[];
    pictureRequests: number;
    /** All requests of the run. */
    total: number;
}

export type PlanOutcome = { ok: true; value: LinkPlan } | { ok: false; error: string; file: number };

export interface PlanInput {
    passages: readonly Passage[];
    files: readonly ReadDocument[];
    /** What the provider takes per request. */
    providerChars: number;
    picturesPerRequest: number;
}

export function planRequests(input: PlanInput): PlanOutcome {
    const limit = Math.min(MAX_REQUEST_CHARS, input.providerChars);
    if (limit < MIN_REQUEST_CHARS || input.passages.length === 0) return { ok: false, error: 'meeting-docs-too-much', file: 0 };
    const body = limit - buildLinkPrompt('', '').length;
    const talkRoom = Math.floor(body / 2);
    const docRoom = body - talkRoom;

    const chunks: Passage[][] = [];
    let used = 0;
    for (const p of input.passages) {
        const size = renderPassage(p).length + 1;
        if (chunks.length === 0 || used + size > talkRoom) { chunks.push([]); used = 0; }
        chunks[chunks.length - 1].push(p);
        used += size;
    }

    const pictureCount = input.files.reduce((n, f) => n + f.pictures.length, 0);
    const pictureRequests = Math.ceil(pictureCount / Math.max(1, input.picturesPerRequest));
    const requests: LinkRequest[] = [];
    const compared: number[] = [];
    for (const [file, document] of input.files.entries()) {
        if (chunks.length > MAX_LINK_REQUESTS_PER_FILE || pictureRequests + requests.length + chunks.length > MAX_REQUESTS_PER_RUN) {
            return { ok: false, error: 'meeting-docs-too-much', file };
        }
        const seen = new Set<number>();
        // A spreadsheet is compared whole: its rows go in as many pieces as they need, each with every part of the talk.
        if (document.kind === 'xlsx') {
            const pieces = rowPieces(document, docRoom);
            const count = pieces.length * chunks.length;
            if (count === 0 || count > MAX_LINK_REQUESTS_PER_FILE || pictureRequests + requests.length + count > MAX_REQUESTS_PER_RUN) {
                return { ok: false, error: 'meeting-docs-too-much', file };
            }
            for (const piece of pieces) {
                seen.add(piece.place);
                for (const passages of chunks) requests.push({ file, passages, places: [piece.place], parts: piece.parts });
            }
            compared.push(seen.size);
            continue;
        }
        for (const passages of chunks) {
            const places = choosePlaces(document, passages, docRoom);
            if (places.length === 0) return { ok: false, error: 'meeting-docs-too-much', file };
            places.forEach((i) => seen.add(i));
            requests.push({ file, passages, places });
        }
        compared.push(seen.size);
    }
    return { ok: true, value: { requests, compared, pictureRequests, total: pictureRequests + requests.length } };
}

/** The rows of every sheet, cut where a request is full; empty when one row does not fit. */
function rowPieces(document: ReadDocument, room: number): Array<{ place: number; parts: number[] }> {
    const out: Array<{ place: number; parts: number[] }> = [];
    for (const [place, sheet] of document.places.entries()) {
        let used = room;
        for (const ix of sheet.parts.keys()) {
            const size = renderPart(sheet, ix, 'reserve', MAX_PICTURE_CHARS).length + 1;
            if (size > room) return [];
            // No more rows than the answer can name.
            if (used + size > room || out[out.length - 1]?.parts.length === MAX_ROW_LINKS_PER_REQUEST) { out.push({ place, parts: [] }); used = 0; }
            out[out.length - 1].parts.push(ix);
            used += size;
        }
    }
    return out;
}

const wordsOf = (s: string): Set<string> => new Set(s.toLowerCase().match(/\p{N}+(?:[.,]\p{N}+)*|\p{L}{3,}/gu) ?? []);

/** The whole file when it fits; else the places closest to this part of the talk by the words and numbers they share. */
function choosePlaces(document: ReadDocument, passages: readonly Passage[], room: number): number[] {
    const sizes = document.places.map((p) => renderPlace(p, 'reserve', pictureChars(document)).length);
    const all = sizes.flatMap((size, i) => (size > 0 ? [i] : []));
    if (all.reduce((n, i) => n + sizes[i] + 1, 0) <= room) return all;

    const chosen = new Set<number>();
    let left = room;
    const take = (i: number, budget: { left: number }): void => {
        if (!chosen.has(i) && sizes[i] + 1 <= budget.left) { chosen.add(i); budget.left -= sizes[i] + 1; }
    };
    const evenly = (from: readonly number[], budget: { left: number }): void => {
        if (from.length === 0) return;
        const average = from.reduce((n, i) => n + sizes[i] + 1, 0) / from.length;
        const count = Math.min(from.length, Math.max(1, Math.floor(budget.left / average)));
        for (let k = 0; k < count; k++) take(from[Math.floor((k * from.length) / count)], budget);
    };

    const textless = all.filter((i) => document.places[i].parts.every((p) => p.picture !== undefined));
    const forPictures = { left: textless.length === all.length ? left : Math.floor(left / 4) };
    const before = forPictures.left;
    evenly(textless, forPictures);
    left -= before - forPictures.left;

    const talk = wordsOf(passages.map((p) => p.text).join(' '));
    const scored = all.filter((i) => !textless.includes(i)).map((i) => {
        let score = 0;
        for (const w of wordsOf(document.places[i].parts.map((p) => p.text).join(' '))) if (talk.has(w)) score++;
        return { i, score };
    });
    const budget = { left };
    if (scored.every((s) => s.score === 0)) evenly(scored.map((s) => s.i), budget);
    else for (const s of [...scored].sort((a, b) => b.score - a.score || a.i - b.i)) take(s.i, budget);
    return [...chosen].sort((a, b) => a - b);
}

export function linkPrompt(request: LinkRequest, document: ReadDocument, pictures: Pictures): string {
    return buildLinkPrompt(
        request.passages.map(renderPassage).join('\n'),
        request.places.map((i) => renderPlace(document.places[i], pictures, pictureChars(document), request.parts)).filter((t) => t !== '').join('\n'),
        request.parts ? MAX_ROW_LINKS_PER_REQUEST : undefined,
    );
}

export interface Link {
    file: number;
    passage: Passage;
    /** Index into the file's places. */
    place: number;
    /** Indices into the place's parts. */
    parts: number[];
}

const enoughWords = (text: string): boolean => text.split(/\s+/).length >= MIN_PASSAGE_WORDS || /[\u3040-\u9fff]{6,}/.test(text);

/** The links of one answer that hold. An answer without a `links` list is a failed request. */
export function parseLinkAnswer(content: string, request: LinkRequest, document: ReadDocument, pictures: ReadonlyMap<string, PictureText>): Result<Link[]> {
    const json = answerJson(content) as { links?: unknown } | null;
    if (!json || !Array.isArray(json.links)) return err('meeting-docs-find-failed');
    const passages = new Map(request.passages.map((p) => [p.id, p]));
    const parts = new Map<string, { place: number; part: number }>();
    for (const i of request.places) {
        const asked = request.parts ? new Set(request.parts) : null;
        document.places[i].parts.forEach((p, ix) => { if ((!asked || asked.has(ix)) && partText(p, pictures, pictureChars(document)) !== '') parts.set(partId(document.places[i], ix), { place: i, part: ix }); });
    }
    const out: Link[] = [];
    for (const entry of json.links) {
        if (out.length >= (request.parts ? MAX_ROW_LINKS_PER_REQUEST : MAX_LINKS_PER_REQUEST)) break;
        const { t, d } = (entry ?? {}) as { t?: unknown; d?: unknown };
        const passage = typeof t === 'string' ? passages.get(t) : undefined;
        if (!passage || !enoughWords(passage.text) || !Array.isArray(d)) continue;
        const ids = [...new Set(d)];
        if (ids.length < 1 || ids.length > MAX_PARTS_PER_LINK) continue;
        const found = ids.map((id) => (typeof id === 'string' ? parts.get(id) : undefined));
        if (found.some((f) => f === undefined)) continue;
        const places = new Set(found.map((f) => f?.place));
        if (places.size !== 1) continue;
        const place = found[0]!.place;
        const chosen = found.map((f) => f!.part).sort((a, b) => a - b);
        const all = document.places[place].parts;
        if (chosen.every((i) => all[i].isTitle) && all.some((p) => !p.isTitle && partText(p, pictures, pictureChars(document)) !== '')) continue;
        out.push({ file: request.file, passage, place, parts: chosen });
    }
    return ok(out);
}

/** At most {@link MAX_LINKS_PER_FILE} of one file, taken in turn from the parts of the talk, shown by time. */
export function combineLinks(perRequest: readonly (readonly Link[])[], rows = false): Link[] {
    // A spreadsheet: one link per row, however often it was named, in the sheet's order.
    if (rows) {
        const byRow = new Map<string, Link>();
        for (const link of perRequest.flat()) {
            for (const part of link.parts) {
                const key = `${link.place} ${part}`;
                const first = byRow.get(key);
                if (!first || link.passage.at < first.passage.at) byRow.set(key, { ...link, parts: [part] });
            }
        }
        return [...byRow.values()].sort((a, b) => a.place - b.place || a.parts[0] - b.parts[0]);
    }
    const out: Link[] = [];
    const places = new Map<number, number>();
    const seen = new Set<string>();
    const longest = Math.max(0, ...perRequest.map((l) => l.length));
    for (let turn = 0; turn < longest; turn++) {
        for (const links of perRequest) {
            const link = links[turn];
            if (!link || out.length >= MAX_LINKS_PER_FILE) continue;
            const key = `${link.passage.id} ${link.place}`;
            if (seen.has(key) || (places.get(link.place) ?? 0) >= MAX_LINKS_PER_PLACE) continue;
            seen.add(key);
            places.set(link.place, (places.get(link.place) ?? 0) + 1);
            out.push(link);
        }
    }
    return out.sort((a, b) => a.passage.at - b.passage.at || a.place - b.place);
}
