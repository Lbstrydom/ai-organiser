/**
 * The "sections" summary (glance v2): from the model's reply to a stored `GlanceV2`. Pure.
 *
 * Schemas degrade, they do not hard-fail: an unknown kind, an ungrounded figure, an unsafe or empty string, or a list below its
 * minimum drops that item or section and is counted. Grounding:
 *  - every section carries a time that is within 60 s of a transcript line;
 *  - any number in model prose (subtitle, heading, text, point, option, step) must be a number the transcript contains, else that field
 *    is dropped (never just the digit: removing it could change the meaning);
 *  - a figure is grounded as a whole quantity (number plus its unit or currency) said within 60 s of the figure's time;
 * A quote is never made: without its context and the reply it got, a reader who was not there cannot use it. Notes that already store one
 * keep showing it (`isGlanceV2` and the renderer still accept the kind).
 * The code, not the model, orders the sections. Input is capped before any grounding so a long reply costs bounded work.
 */
import { tryExtractJson } from '../../utils/responseParser';
import {
    GLANCE_TAGS, SECTION_ORDER, SECTIONS_BOUNDS, isGlanceV2, isSafeText, visibleChars,
    type Figure, type GlanceOption, type GlanceSection, type GlanceStep, type GlanceTag, type GlanceV2, type SectionKind,
} from './glanceSections';
import { cleanTitle, plainLine } from './meetingNoteFormat';
import { formatClock, parseClock, type TranscriptLine } from './transcriptFile';
import { glanceText, saidInFull, type MinutesItem } from './leanMinutes';

const B = SECTIONS_BOUNDS;
const MAX_REPLY_CHARS = 60_000;
const MAX_CANDIDATE_SECTIONS = 10;
const SECTION_WINDOW_S = 60;
const FIGURE_WINDOW_S = 60;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const asList = (v: unknown, cap: number): unknown[] => (Array.isArray(v) ? v.slice(0, cap) : []);

// ---- safe text --------------------------------------------------------------------------------------------------------------

/**
 * At most `max` characters, so that a reader never takes half a sentence for a whole one: up to the last sentence that ends in the
 * second half, else the whole words that fit and an ellipsis; '' when not even one word fits.
 */
function cut(s: string, max: number): string {
    if (s.length <= max) return s;
    const sentence = /^.*[.!?](?=\s)/.exec(s.slice(0, max + 1))?.[0] ?? '';
    if (sentence.length > max / 2) return sentence;
    const head = s.slice(0, max - 1);
    const words = head.slice(0, s[max - 1] === ' ' ? head.length : Math.max(0, head.lastIndexOf(' '))).replace(/[\s.,;:!?-]+$/, '');
    return words === '' ? '' : `${words}…`;
}

/** A figure value too long to show whole, up to its first comma, semicolon or bracket; '' when that is too long as well. Never at a dash, which may be a range. */
function figureHead(s: string, max: number): string {
    const head = s.length <= max ? s : s.split(/[,;]\s|\s\(/, 1)[0].trim();
    return head.length <= max ? head : '';
}

/**
 * Model text made into one safe plain line, or '' when nothing safe is left. Removes what `isSafeText` forbids (structure, embeds, links,
 * raw HTML, bold runs) and checks the result with it, so the parser can only produce values the stored validator accepts.
 */
export function safeText(raw: unknown, max: number, heading = false): string {
    if (typeof raw !== 'string') return '';
    let s = plainLine(raw.slice(0, max * 2 + 40))
        .replace(/<!--|-->/g, '')
        .replace(/\^aio-[a-z0-9]*/gi, '')
        .replace(/!\[/g, '[')
        .replace(/\[\[|\]\]/g, '')
        .replace(/\[!/g, '[')
        .replace(/\]\(/g, '] (')
        .replace(/<(?=[A-Za-z/!])/g, '')
        .replace(/[*\\]/g, '')
        .replace(/_{2,}/g, '_')
        .replace(/%{2,}/g, '%')
        .replace(/={2,}/g, '=')
        .replace(/~{2,}/g, '~')
        .replace(/\^\[|\[\^/g, '[')
        .replace(/(^|\s)#(?=[\p{L}\p{N}_])/gu, '$1')
        .replace(/^[\s>#]+/, '')
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]?\]\s*)?/, '')
        .replace(/^\[[ xX]?\]\s*/, '');
    if (heading) s = s.replace(/\|/g, '/');
    // Two dollar signs would open inline math: spell the currency out instead.
    if ((s.match(/\$/g) ?? []).length > 1) s = s.replace(/\$\s?/g, 'USD ');
    s = cut(s.replace(/\s+/g, ' ').trim(), max);
    return isSafeText(s, heading) ? s : '';
}

// ---- numbers and quantities --------------------------------------------------------------------------------------------------

/**
 * A number as written: an optional sign, digits with `,`/`.` thousands groups and one decimal part. Spaces are never separators
 * ("2028 2029" is two). A minus counts as a sign only when it does not follow a word character, so "2028-2029" is two unsigned
 * numbers while "-5%" is negative: "5%" never grounds against "-5%", and the reverse. A minus after a number and a space is a spaced
 * range ("2028 - 2029", "30 - 40 MW"), not a sign.
 */
const NUM_SRC = String.raw`(?:(?<![\w.,])(?<!\d\s)[-−+])?\d+(?:[.,]\d{3}(?!\d))*(?:[.,]\d+)?`;
const NUM = new RegExp(NUM_SRC, 'g');
const canonNumber = (raw: string): string => {
    const sign = /^[-−]/.test(raw) ? '-' : '';
    const n = raw.replace(/^[-−+]/, '');
    // A final group of exactly three digits is a thousands group; anything else after the last separator is a decimal part.
    const m = /^(.*?)([.,])(\d+)$/.exec(n);
    if (m && m[3].length !== 3) return `${sign}${m[1].replace(/[.,]/g, '')}.${m[3]}`;
    return sign + n.replace(/[.,]/g, '');
};
/** The numbers of a text, canonical. */
export const numbersIn = (t: string): string[] => (t.match(NUM) ?? []).map(canonNumber);

const UNIT_ALIASES: Record<string, string> = {
    '€': 'eur', euro: 'eur', '$': 'usd', dollar: 'usd', '£': 'gbp', pound: 'gbp', percent: '%', 'per cent': '%',
    megawatt: 'mw', kilowatt: 'kw', gigawatt: 'gw', megawatthour: 'mwh',
};
const canonUnit = (u: string): string => {
    let x = u.toLowerCase().trim();
    if (x.length > 3 && x.endsWith('s')) x = x.slice(0, -1);
    return UNIT_ALIASES[x] ?? x;
};

const SCALES: Record<string, string> = { k: 'k', thousand: 'k', m: 'm', mn: 'm', million: 'm', bn: 'b', billion: 'b' };

/**
 * A quantity: a canonical signed number, its scale word ('' / k / m / b) and the unit or currency written next to it ('' when none).
 * The scale is part of the magnitude, never mistaken for the unit: "140 million EUR" is {140, m, eur}, not {140, million}.
 */
interface Quantity { n: string; scale: string; unit: string }
const QTY = new RegExp(String.raw`(?:(€|\$|£|EUR|USD|GBP)\s?)?(${NUM_SRC})(?:\s?(thousand|million|billion|mn|bn|k)\b)?(?:\s?(%|[€$£]|per cent\b|[A-Za-z]{1,12}\b))?`, 'gi');

/** The quantities written in a text: a prefix currency counts as the unit; a suffix word or symbol after the number (and scale) does too. */
export function quantitiesIn(t: string): Quantity[] {
    const out: Quantity[] = [];
    for (const m of t.matchAll(QTY)) {
        // After a prefix currency a bare scale suffix is a scale ("€140m" = 140 million euros); without one, "140m" stays a unit (metres).
        const suffix = m[4]?.toLowerCase();
        const suffixScale = m[1] && !m[3] && suffix !== undefined && suffix in SCALES ? SCALES[suffix] : undefined;
        const unit = m[1] ?? (suffixScale ? '' : m[4]) ?? '';
        const scale = m[3] ? SCALES[m[3].toLowerCase()] : (suffixScale ?? '');
        out.push({ n: canonNumber(m[2]), scale, unit: unit === '' ? '' : canonUnit(unit) });
    }
    return out;
}

/** Transcript indexes, built once per parse. */
interface Index { lines: readonly TranscriptLine[]; numbers: Set<string> }
/** `items`: the checked minutes write "42,000" where the talk had "forty-two thousand"; the note shows those numbers anyway. */
const buildIndex = (lines: readonly TranscriptLine[], items: readonly MinutesItem[]): Index => ({ lines, numbers: new Set([...lines, ...items].flatMap((l) => numbersIn(l.text))) });
const near = (ix: Index, at: number, window: number): TranscriptLine[] => ix.lines.filter((l) => Math.abs(l.at - at) <= window);

/** Every number in the text is one the transcript contains. */
const numbersHeard = (t: string, ix: Index): boolean => numbersIn(t).every((n) => ix.numbers.has(n));

/** Safe prose whose numbers were all said, or ''. */
const prose = (raw: unknown, max: number, ix: Index, heading = false): string => {
    const s = safeText(raw, max, heading);
    return s !== '' && numbersHeard(s, ix) ? s : '';
};

/**
 * A figure value is grounded when every quantity in it matches a quantity said within the window: the same number, and, when the value
 * names a unit or currency, the same unit or currency written next to that number. A value without a number is not a figure.
 */
export function groundValue(value: string, window: readonly TranscriptLine[]): boolean {
    const want = quantitiesIn(value);
    if (want.length === 0) return false;
    const heard = window.flatMap((l) => quantitiesIn(l.text));
    return want.every((q) => heard.some((h) => h.n === q.n && h.scale === q.scale && (q.unit === '' || h.unit === q.unit)));
}

// ---- times ------------------------------------------------------------------------------------------------------------------

/** The time of a reply's `at` in seconds, or null when it is no time. Whether anything was said there is checked once the hour is known. */
function secondsOf(raw: unknown): number | null {
    return typeof raw === 'string' ? parseClock(raw.trim().replace(/^\[|\]$/g, '')) : null;
}

/** The same minute in every later hour, for a time in the first one. `0:50:39` counts too: a model wrote that for `1:50:39`. */
function laterHours(sec: number, ix: Index): number[] {
    const out: number[] = [];
    if (sec < 3600) for (let t = sec + 3600; t <= (ix.lines[ix.lines.length - 1]?.at ?? 0) + SECTION_WINDOW_S; t += 3600) out.push(t);
    return out;
}

const longWords = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]{5,}/gu) ?? [];
/** The fields of a section that the note shows */
const SHOWN = new Set(['heading', 'text', 'points', 'options', 'name', 'pros', 'cons', 'steps', 'title', 'detail', 'figures', 'label']);
/** The text of those fields, however deep */
const textIn = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(textIn) : isObj(v) ? Object.entries(v).flatMap(([k, x]) => (SHOWN.has(k) ? textIn(x) : [])) : []);

/** Where a section was talked about: a model may write `50:39` for `1:50:39`. It moves only when at least two more of its words were said there. */
function hourOfSection(sec: number, raw: unknown, ix: Index): number {
    const later = laterHours(sec, ix);
    if (later.length === 0) return sec;
    const words = [...new Set(longWords(textIn(raw).join(' ')))];
    const said = (t: number): number => { const heard = new Set(longWords(near(ix, t, SECTION_WINDOW_S).map((l) => l.text).join(' '))); return words.filter((w) => heard.has(w)).length; };
    const here = said(sec);
    const counts = later.map((t) => ({ t, n: said(t) })).sort((a, b) => b.n - a.n);
    return counts[0].n >= here + 2 && counts[0].n > (counts[1]?.n ?? 0) ? counts[0].t : sec;
}

// ---- sections ---------------------------------------------------------------------------------------------------------------

const tagOf = (raw: unknown): GlanceTag | undefined => {
    if (typeof raw !== 'string') return undefined;
    const want = raw.trim().toLowerCase();
    return GLANCE_TAGS.find((t) => t.toLowerCase() === want);
};

interface Counter { dropped: number }
/** An id where words should be is never shown to a reader. */
const ITEM_ID = /^[A-Z]\d+$/;

function parseFigure(raw: unknown, sectionSec: number, ix: Index, c: Counter): Figure | null {
    if (!isObj(raw)) { c.dropped++; return null; }
    const label = prose(raw.label, B.figures.label, ix);
    // The section's time is inherited only when the figure gives none: a supplied time that is malformed or not near a transcript
    // line drops the figure, so its quantity is never grounded against a window the model did not point at.
    const stated = raw.at === undefined || raw.at === '' ? sectionSec : secondsOf(raw.at);
    if (stated === null) { c.dropped++; return null; }
    /** When these quantities were said: at the given time, or at the same minute of the only later hour that has them. */
    const saidAt = (...values: string[]): number | null => {
        const here = (t: number): boolean => { const window = near(ix, t, FIGURE_WINDOW_S); return values.every((x) => x !== '' && groundValue(x, window)); };
        if (here(stated)) return stated;
        const later = laterHours(stated, ix).filter(here);
        return later.length === 1 ? later[0] : null;
    };
    const v = (x: unknown): string => figureHead(safeText(x, B.text), B.figures.value);
    let fig: Figure | null = null;
    if (raw.from !== undefined || raw.to !== undefined) {
        const from = v(raw.from);
        const to = v(raw.to);
        const sec = saidAt(from, to);
        if (sec !== null) fig = { label, at: formatClock(sec), from, to };
    } else {
        const value = v(raw.value);
        const sec = saidAt(value);
        if (sec !== null) fig = { label, at: formatClock(sec), value };
    }
    if (!fig || label === '') { c.dropped++; return null; }
    return fig;
}

function parseOption(raw: unknown, ix: Index, c: Counter): GlanceOption | null {
    if (!isObj(raw)) { c.dropped++; return null; }
    const name = prose(raw.name, B.options.name, ix);
    if (name === '') { c.dropped++; return null; }
    const items = (v: unknown): string[] => asList(v, B.options.prosCons * 2)
        .map((x) => prose(x, B.options.chars, ix)).filter((x) => x !== '').slice(0, B.options.prosCons);
    return { name, pros: items(raw.pros), cons: items(raw.cons) };
}

function parseStep(raw: unknown, ix: Index, c: Counter): GlanceStep | null {
    if (!isObj(raw)) { c.dropped++; return null; }
    const title = prose(raw.title, B.steps.title, ix);
    if (title === '') { c.dropped++; return null; }
    const detail = prose(raw.detail, B.steps.detail, ix);
    return detail ? { title, detail } : { title };
}

const kept = <T>(xs: (T | null)[]): T[] => xs.filter((x): x is T => x !== null);

/** Which items a section may show instead of words of its own */
const PLACED: Partial<Record<SectionKind, readonly MinutesItem['kind'][]>> = { decision: ['decision'], risk: ['risk', 'question', 'later'], context: ['point'] };

/** The items a section names by id, as they will be shown: whole, or not at all. `used` items stand in an earlier section. */
function placedItems(raw: Record<string, unknown>, kind: SectionKind, items: readonly MinutesItem[], used: ReadonlySet<string>): Array<{ id: string; text: string; at?: string }> {
    const kinds = PLACED[kind];
    if (!kinds || items.length === 0) return [];
    const max = kind === 'decision' ? B.points.max : 2;
    const ids = asList(kind === 'decision' ? raw.points : raw.items, max * 2).filter((id) => typeof id === 'string').map((id) => id.trim());
    const wanted = [...new Set(ids)].map((id) => items.find((i) => i.id === id)).filter((i) => i !== undefined).filter((i) => kinds.includes(i.kind));
    if (wanted.length === 0) return [];
    // A few decisions stand together: one left over below would be overlooked.
    const all = items.filter((i) => i.kind === 'decision');
    const named = kind === 'decision' && all.length <= max ? [...new Set([...wanted, ...all])] : wanted;
    const limit = kind === 'decision' ? B.points.chars : B.text;
    const out: Array<{ id: string; text: string; at?: string }> = [];
    let length = 0;
    for (const i of named) {
        if (used.has(i.id) || out.length >= max) continue;
        const shown = `${i.text}${i.at ? ` (${i.at})` : ''}`;
        length = kind === 'decision' ? shown.length : length + (length > 0 ? 1 : 0) + shown.length;
        if (length > limit || safeText(shown, limit) !== shown) { if (kind !== 'decision') break; continue; }
        out.push({ id: i.id, text: shown, ...(i.at ? { at: i.at } : {}) });
    }
    return out;
}

interface Placing { items: readonly MinutesItem[]; /** the items each section shows */ of: Map<GlanceSection, string[]> }

function parseSection(raw: unknown, ix: Index, c: Counter, placing: Placing): GlanceSection | null {
    if (!isObj(raw) || typeof raw.kind !== 'string' || !SECTION_ORDER.includes(raw.kind as SectionKind)) { c.dropped++; return null; }
    const kind = raw.kind as SectionKind;
    if (kind === 'quote') { c.dropped++; return null; }
    const placed = placedItems(raw, kind, placing.items, new Set([...placing.of.values()].flat()));
    const stated = secondsOf(raw.at) ?? secondsOf(placed.find((p) => p.at)?.at);
    const sec = stated === null ? null : hourOfSection(stated, raw, ix);
    const when = sec === null || near(ix, sec, SECTION_WINDOW_S).length === 0 ? null : { at: formatClock(sec), sec };
    const heading = prose(raw.heading, B.heading, ix, true);
    if (!when || heading === '') { c.dropped++; return null; }
    const tag = tagOf(raw.tag);
    if (raw.tag !== undefined && raw.tag !== '' && !tag) c.dropped++;
    const head = { heading, ...(tag ? { tag } : {}), at: when.at };
    let section: GlanceSection | null = null;
    switch (kind) {
        case 'decision': {
            const points = placed.length > 0 ? placed.map((p) => p.text)
                : asList(raw.points, B.points.max * 2).filter((p) => placing.items.length === 0 || typeof p !== 'string' || !ITEM_ID.test(p.trim())).map((p) => prose(p, B.points.chars, ix)).filter((p) => p !== '').slice(0, B.points.max);
            if (points.length >= B.points.min) section = { kind, ...head, points };
            break;
        }
        case 'risk': case 'context': {
            const text = placed.length > 0 ? placed.map((p) => p.text).join(' ') : prose(raw.text, B.text, ix);
            if (text !== '') section = { kind, ...head, text };
            break;
        }
        case 'figures': {
            const figures = kept(asList(raw.figures, B.figures.max * 2).map((f) => parseFigure(f, when.sec, ix, c))).slice(0, B.figures.max);
            if (figures.length >= B.figures.min) section = { kind, ...head, figures };
            break;
        }
        case 'options': {
            const options = kept(asList(raw.options, B.options.max * 2).map((o) => parseOption(o, ix, c))).slice(0, B.options.max);
            if (options.length >= B.options.min) section = { kind, ...head, options };
            break;
        }
        case 'sequence': {
            const steps = kept(asList(raw.steps, B.steps.max * 2).map((s) => parseStep(s, ix, c))).slice(0, B.steps.max);
            if (steps.length >= B.steps.min) section = { kind, ...head, steps };
            break;
        }
    }
    if (!section) c.dropped++;
    else if (placed.length > 0) placing.of.set(section, placed.map((p) => p.id));
    return section;
}

/** Sections in the fixed kind order (stable within a kind), at most five, within the visible budget. */
export function arrangeSections(sections: readonly GlanceSection[], subtitleChars: number, c: Counter): GlanceSection[] {
    const rank = (s: GlanceSection): number => SECTION_ORDER.indexOf(s.kind);
    const ordered = sections.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((x) => x.s);
    const out: GlanceSection[] = [];
    for (const s of ordered) {
        if (out.length >= B.sections) { c.dropped++; continue; }
        out.push(s);
    }
    let total = subtitleChars + out.reduce((n, s) => n + visibleChars(s), 0);
    while (total > B.visibleChars && out.length > 0) { total -= visibleChars(out.pop()!); c.dropped++; }
    return out;
}

/**
 * The reply parsed into a stored v2 glance, or null when the reply is not a JSON object or nothing usable is left (no section and no
 * subtitle). `dropped` counts every removal. `said`: the `items` the summary says in full, as it claims itself and as its own words show.
 */
export function parseSections(text: string, lines: readonly TranscriptLine[], items: readonly MinutesItem[] = []): { glance: GlanceV2; dropped: number; title?: string; said: ReadonlySet<string> } | null {
    const raw = tryExtractJson(text.slice(0, MAX_REPLY_CHARS));
    if (!isObj(raw)) return null;
    const ix = buildIndex(lines, items);
    const c: Counter = { dropped: 0 };
    const subtitle = prose(raw.subtitle, B.subtitle, ix);
    const placing: Placing = { items, of: new Map() };
    const parsed = kept(asList(raw.sections, MAX_CANDIDATE_SECTIONS).map((s) => parseSection(s, ix, c, placing)));
    if (Array.isArray(raw.sections) && raw.sections.length > MAX_CANDIDATE_SECTIONS) c.dropped += raw.sections.length - MAX_CANDIDATE_SECTIONS;
    const sections = arrangeSections(parsed, subtitle.length, c);
    if (sections.length === 0 && subtitle === '') return null;
    const glance: GlanceV2 = { schemaVersion: 2, ...(subtitle ? { subtitle } : {}), sections };
    // An invariant, not a degradation: the parser only builds values the stored validator accepts. A failure here is a parser defect,
    // reported as an unusable reply (the existing generation error) rather than hidden by silently dropping sections.
    if (!isGlanceV2(glance as unknown)) return null;
    const title = cleanTitle(raw.title, B.title);
    const claimed = new Set(asList(raw.sections, MAX_CANDIDATE_SECTIONS).flatMap((s) => (isObj(s) ? asList(s.covers, items.length) : [])).filter((id) => typeof id === 'string').map((id) => id.trim()));
    const above = claimed.size > 0 ? glanceText(glance) : '';
    // Shown by a section that was kept, or told in its own words: the first is certain, the second is checked.
    const said = new Set([
        ...sections.flatMap((s) => placing.of.get(s) ?? []),
        ...items.filter((i) => i.kind !== 'action' && claimed.has(i.id) && saidInFull(i.text, above)).map((i) => i.id),
    ]);
    return { glance, dropped: c.dropped, said, ...(title ? { title } : {}) };
}
