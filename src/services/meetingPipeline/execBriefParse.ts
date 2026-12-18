/**
 * The brief call, bounded both ways, and its reply made safe. Pure.
 *
 * Output: the reply has a fixed largest size ({@link REPLY_MAX_CHARS}); a model that writes less gets smaller caps ({@link fitBrief}),
 * and one that cannot write even one bullet is not asked. Input: the items first, each cut at a whole word, then the transcript as
 * windows around the items' times and the opening and closing minutes, never the whole talk. Schemas degrade: an unknown id, an unsafe
 * or ungrounded text, a figure not said where the reply says, or a list past its cap drops that entry and counts it.
 */
import { tryExtractJson } from '../../utils/responseParser';
import { joinPromptParts } from '../prompts/promptParts';
import { MEETING_BRIEF_HEAD, buildMeetingBriefPrompt, type BriefLimits } from '../prompts/meetingBriefPrompts';
import { BRIEF_BOUNDS, KIND_SECTION, shortText, type BriefBullet, type BriefInput, type BriefReply, type Row } from './execBrief';
import type { Figure, GlanceOption } from './glanceSections';
import { buildIndex, numbersIn, parseFigure, parseOption, safeText, type Counter } from './glanceSectionsParse';
import type { MinutesItem } from './leanMinutes';
import { secondsOf } from './meetingFunctions';
import { cleanTitle } from './meetingNoteFormat';
import { linesToPrompt, type TranscriptLine } from './transcriptFile';

/** Characters a token may hold at the least (languages other than English take more tokens): the output cap errs on the large side. */
export const CHARS_PER_TOKEN = 2;
const B = BRIEF_BOUNDS;
const ID_CHARS = 6;
const BULLET_CHARS = B.bulletChars + B.bulletIds * ID_CHARS;
const FIGURE_CHARS = 60 + 3 * 48 + 8;
const OPTION_CHARS = B.options.name + 2 * B.options.prosCons * B.options.chars;
const JSON_CHARS = 400;
const replyChars = (c: BriefLimits): number => B.title + c.bullets * BULLET_CHARS + c.worth * ID_CHARS + c.figures * FIGURE_CHARS + c.options * OPTION_CHARS + JSON_CHARS;

export const FULL_CAPS: Readonly<BriefLimits> = { bullets: B.bullets, worth: B.worth, figures: B.figures, options: B.options.max };
/** The largest reply the caps allow, JSON included */
export const REPLY_MAX_CHARS = replyChars(FULL_CAPS);
export const BRIEF_OUTPUT_BUDGET = Math.ceil(REPLY_MAX_CHARS / CHARS_PER_TOKEN);

/**
 * What the call may ask for with a model that writes at most `limit` tokens: everything when the whole reply fits; else the option and
 * figure caps shrink first, then Worth knowing, and the bullets never below one. Null when not even one bullet fits: then there is no call.
 */
export function fitBrief(limit: number): { maxTokens: number; caps: BriefLimits } | null {
    if (!Number.isFinite(limit) || limit >= BRIEF_OUTPUT_BUDGET) return { maxTokens: BRIEF_OUTPUT_BUDGET, caps: { ...FULL_CAPS } };
    const room = Math.floor(limit);
    const chars = room * CHARS_PER_TOKEN;
    const caps: BriefLimits = { ...FULL_CAPS };
    while (replyChars(caps) > chars) {
        if (caps.options > 0) caps.options = caps.options > B.options.min ? caps.options - 1 : 0;
        else if (caps.figures > 0) caps.figures--;
        else if (caps.worth > 0) caps.worth--;
        else if (caps.bullets > 1) caps.bullets--;
        else return null;
    }
    return { maxTokens: room, caps };
}

// ---- the input -----------------------------------------------------------------------------------------------------------------

export const ITEM_CHARS = 200;
export const MAX_ITEMS = 120;
const WINDOW_S = 60;
const ENDS_S = 5 * 60;
const LINE_CHARS = 400;

/** What the brief may cite, in the order sent: decided, open, points, then actions; actions past the cap as ids only. */
export function itemsForPrompt(rows: readonly Row[]): string[] {
    const shown = rows.filter((r) => !r.twice);
    const of = (s: string): Row[] => shown.filter((r) => KIND_SECTION[r.kind] === s);
    const listed = [...of('decided'), ...of('open'), ...of('worth')].slice(0, MAX_ITEMS);
    const actions = of('next');
    const room = Math.max(0, MAX_ITEMS - listed.length);
    return [
        ...listed.map((r) => `${r.id}: ${shortText(r.text, ITEM_CHARS)}`),
        ...actions.map((r, i) => (i < room ? `${r.id}: ${shortText(r.text, ITEM_CHARS)}` : r.id)),
    ];
}

const lineChars = (l: TranscriptLine): number => linesToPrompt([l]).length + 1;

/**
 * The transcript lines the call sees: for each item with a time, the lines within 60 s of it, in time order; then, while there is room,
 * the opening and the closing five minutes. Deterministic; a line is never cut into, only left out (a long one is shortened).
 */
export function evidenceWindows(lines: readonly TranscriptLine[], rows: readonly Row[], budgetChars: number): { lines: TranscriptLine[]; windows: number; ends: number } {
    if (budgetChars <= 0 || lines.length === 0) return { lines: [], windows: 0, ends: 0 };
    const short = lines.map((l) => (l.text.length > LINE_CHARS ? { ...l, text: `${l.text.slice(0, LINE_CHARS)}...` } : l));
    // The item times as sorted, merged windows; each line is looked up by binary search: O((L + R) log R), not L × R
    const windowsOf = mergedWindows(rows.slice(0, MAX_TIMED_ROWS).flatMap((r) => { const s = secondsOf(r.at); return s === null ? [] : [s]; }));
    const near = short.map((l, i) => ({ l, i })).filter((x) => inWindow(windowsOf, x.l.at));
    const kept = new Set<number>();
    let used = 0;
    let windows = 0;
    for (const x of near) {
        const n = lineChars(x.l);
        if (used + n > budgetChars) continue;
        kept.add(x.i); used += n; windows++;
    }
    const end = short.length > 0 ? short[short.length - 1].at : 0;
    const opening = short.map((l, i) => ({ l, i })).filter((x) => x.l.at <= ENDS_S);
    const closing = short.map((l, i) => ({ l, i })).filter((x) => x.l.at >= end - ENDS_S).reverse();
    let ends = 0;
    for (const x of [...opening, ...closing]) {
        if (kept.has(x.i)) continue;
        const n = lineChars(x.l);
        if (used + n > budgetChars) continue;
        kept.add(x.i); used += n; ends++;
    }
    return { lines: [...kept].sort((a, b) => a - b).map((i) => short[i]), windows, ends };
}

/** At most this many item times open a window */
const MAX_TIMED_ROWS = 500;

/** [from, to] windows of ±60 s around the times, sorted and merged */
function mergedWindows(times: number[]): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    for (const t of [...times].sort((a, b) => a - b)) {
        const last = out[out.length - 1];
        if (last && t - WINDOW_S <= last[1]) last[1] = Math.max(last[1], t + WINDOW_S);
        else out.push([t - WINDOW_S, t + WINDOW_S]);
    }
    return out;
}

/** Whether `at` falls in one of the sorted, disjoint windows */
function inWindow(ws: ReadonlyArray<[number, number]>, at: number): boolean {
    let lo = 0;
    let hi = ws.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (at < ws[mid][0]) hi = mid - 1;
        else if (at > ws[mid][1]) lo = mid + 1;
        else return true;
    }
    return false;
}

export type BriefRequest =
    | { call: true; prompt: string; stablePrefix: string; maxTokens: number; caps: BriefLimits; counts: { items: number; windows: number; ends: number } }
    | { call: false; reason: 'output' | 'items' };

/**
 * The one request of the brief, within `budgetChars` of input for this model and its output limit; `call: false` when it cannot be
 * made (the model writes too little, or the items alone do not fit), and the note is made without it.
 */
export function briefRequest(input: BriefInput, lines: readonly TranscriptLine[], language: string, budgetChars: number, outputLimit: number): BriefRequest {
    const fit = fitBrief(outputLimit);
    if (!fit) return { call: false, reason: 'output' };
    const items = itemsForPrompt(input.rows);
    const empty = buildMeetingBriefPrompt(language, items, '', fit.caps);
    const fixed = joinPromptParts(empty.stablePrefix, empty.prompt).length;
    const room = budgetChars - fit.maxTokens * CHARS_PER_TOKEN - fixed;
    if (room < 0) return { call: false, reason: 'items' };
    const w = evidenceWindows(lines, input.rows, room);
    const parts = buildMeetingBriefPrompt(language, items, linesToPrompt(w.lines), fit.caps);
    return { call: true, prompt: parts.prompt, stablePrefix: parts.stablePrefix ?? MEETING_BRIEF_HEAD, maxTokens: fit.maxTokens, caps: fit.caps, counts: { items: items.length, windows: w.windows, ends: w.ends } };
}

// ---- the reply ---------------------------------------------------------------------------------------------------------------

const MAX_REPLY_CHARS = 60_000;
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
/**
 * The first `cap` entries of a list the reply gave, for inspection; every entry past them, and a value that is no list, is counted as
 * dropped, so the count covers everything the reply asked for and did not get.
 */
const bounded = (v: unknown, cap: number, c: Counter): unknown[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) { c.dropped++; return []; }
    if (v.length > cap) c.dropped += v.length - Math.max(0, cap);
    return v.slice(0, Math.max(0, cap));
};

/**
 * Every number of a bullet is one its items say, or one the transcript says within 60 s of their times (the rule of the key facts).
 */
export function bulletGrounded(text: string, ids: readonly string[], byId: ReadonlyMap<string, Row>, lines: readonly TranscriptLine[]): boolean {
    const its = ids.map((id) => byId.get(id)).filter((r): r is Row => r !== undefined);
    const times = its.flatMap((r) => { const s = secondsOf(r.at); return s === null ? [] : [s]; });
    const heard = new Set([
        ...its.flatMap((r) => numbersIn(r.text)),
        ...lines.filter((l) => times.some((t) => Math.abs(l.at - t) <= WINDOW_S)).flatMap((l) => numbersIn(l.text)),
    ]);
    return numbersIn(text).every((n) => heard.has(n));
}

/** The reply, or null when it is no JSON object. `rows`: the items that were sent; nothing outside them is kept. */
export function parseBriefReply(text: string, lines: readonly TranscriptLine[], rows: readonly Row[], caps: BriefLimits = FULL_CAPS): BriefReply | null {
    const raw = tryExtractJson(text.slice(0, MAX_REPLY_CHARS));
    if (!isObj(raw)) return null;
    const c: Counter = { dropped: 0 };
    const byId = new Map(rows.filter((r) => !r.twice).map((r) => [r.id, r]));
    const home = (id: string): string | undefined => { const r = byId.get(id); return r ? KIND_SECTION[r.kind] : undefined; };

    const bullets: BriefBullet[] = [];
    for (const b of bounded(raw.bullets, caps.bullets * 4, c)) {
        const kind = isObj(b) ? b.kind : undefined;
        const said = isObj(b) ? safeText(b.text, B.bulletChars) : '';
        const ids = isObj(b) && Array.isArray(b.ids) ? [...new Set(b.ids.filter((x): x is string => typeof x === 'string').map((x) => x.trim()))] : [];
        const fits = (kind === 'upshot' && ids.every((id) => ['decided', 'open', 'worth'].includes(home(id) ?? '')))
            || (kind === 'blocking' && ids.every((id) => home(id) === 'open'));
        const ok = said !== '' && fits && ids.length >= 1 && ids.length <= B.bulletIds && !bullets.some((x) => x.kind === kind)
            && bullets.length < caps.bullets && bulletGrounded(said, ids, byId, lines);
        if (ok) bullets.push({ kind, text: said, ids });
        else c.dropped++;
    }

    const worth: string[] = [];
    for (const id of bounded(raw.worth, caps.worth * 4, c)) {
        const r = typeof id === 'string' ? byId.get(id.trim()) : undefined;
        if (r && (r.kind === 'inform-point' || r.kind === 'consult-point') && !worth.includes(r.id) && worth.length < caps.worth) worth.push(r.id);
        else c.dropped++;
    }

    const ix = buildIndex(lines, rows.map((r): MinutesItem => ({ id: r.id, kind: 'point', text: r.text })));
    const figures: Figure[] = [];
    for (const f of bounded(raw.figures, caps.figures * 2 + 2, c)) {
        // A figure says where it was said: one without a time is never grounded against a window the model did not point at.
        const fig = isObj(f) && typeof f.at === 'string' && f.at.trim() !== '' ? parseFigure(f, 0, ix, c) : (c.dropped++, null);
        if (fig && figures.length < caps.figures) figures.push(fig);
        else if (fig) c.dropped++;
    }

    let options: GlanceOption[] = [];
    for (const o of bounded(raw.options, B.options.max * 2, c)) {
        const opt = parseOption(o, ix, c);
        if (opt && options.length < caps.options) options.push(opt);
        else if (opt) c.dropped++;
    }
    if (options.length < B.options.min) { c.dropped += options.length; options = []; }

    const title = cleanTitle(raw.title, B.title);
    return { ...(title ? { title } : {}), bullets, worth, figures, options, dropped: c.dropped };
}
