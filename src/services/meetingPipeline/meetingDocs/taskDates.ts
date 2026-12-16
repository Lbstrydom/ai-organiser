/**
 * Dates of a shared task list and dates said in a meeting (pure). Nothing is guessed: a date that can be read two ways stays unclear,
 * and a spoken day without a year counts only when it can be no other one.
 */

/** A day; without a year when the source shows none. */
export interface Day { y?: number; m: number; d: number }

const two = (n: number): string => String(n).padStart(2, '0');
export const dayText = (x: Day): string => (x.y === undefined ? `${x.d} ${MONTHS[x.m - 1]}` : `${x.y}-${two(x.m)}-${two(x.d)}`);
export const sameDay = (a: Day, b: Day): boolean => a.m === b.m && a.d === b.d && (a.y === undefined || b.y === undefined || a.y === b.y);
const exists = (y: number, m: number, d: number): boolean => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
/** 2000 is a leap year, so 29 February exists while the year is not known. */
export const validDay = (x: Day): boolean => exists(x.y ?? 2000, x.m, x.d);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const LOCALES = ['en', 'de', 'nl', 'fr', 'es', 'it', 'pt', 'sv', 'da', 'nb', 'fi', 'pl'];

/** Month names as the runtime writes them, alone and beside a day. A word that is two months is none. */
const monthOf: ReadonlyMap<string, number> = (() => {
    const out = new Map<string, number>();
    const add = (word: string, m: number): void => {
        const w = word.toLowerCase().replace(/\.$/, '');
        if (!/^\p{L}{3,}$/u.test(w)) return;
        out.set(w, out.has(w) && out.get(w) !== m ? 0 : m);
    };
    for (const locale of LOCALES) {
        for (let m = 1; m <= 12; m++) {
            const at = new Date(Date.UTC(2026, m - 1, 2));
            const options = { month: 'long', timeZone: 'UTC' } as const;
            add(new Intl.DateTimeFormat(locale, options).format(at), m);
            add(new Intl.DateTimeFormat(locale, { ...options, day: 'numeric' }).formatToParts(at).find((p) => p.type === 'month')?.value ?? '', m);
        }
    }
    MONTHS.forEach((name, i) => { add(name.slice(0, 3), i + 1); });
    add('sept', 9);
    for (const [word, m] of out) if (m === 0) out.delete(word);
    return out;
})();

// ---- dates of a list -----------------------------------------------------------------------------------------------------------

export type ListDate = { day: Day } | 'unclear';

const year = (text: string | undefined): number | undefined => (text === undefined ? undefined : text.length === 2 ? 2000 + Number(text) : Number(text));
const checked = (x: Day): ListDate => (validDay(x) ? { day: x } : 'unclear');

/** What a text can be: one day, or two numbers whose order the column has to decide. */
function readOne(raw: string): ListDate | { a: number; b: number; y?: number } {
    // Of a time behind a date only the date counts.
    const text = raw.trim().replace(/[T\s]+\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[ap]\.?m\.?|Z)?$/i, '');
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text) ?? /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(text);
    if (m) return checked({ y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) });
    // Points between the numbers: the day stands first.
    m = /^(\d{1,2})\.\s?(\d{1,2})\.?(?:\s?(\d{4}|\d{2}))?$/.exec(text);
    if (m) return checked({ ...(m[3] ? { y: year(m[3]) } : {}), m: Number(m[2]), d: Number(m[1]) });
    m = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?$/.exec(text);
    if (m) return { a: Number(m[1]), b: Number(m[2]), ...(m[3] ? { y: year(m[3]) } : {}) };
    const named = namedDays(text);
    return named.length === 1 ? checked(named[0]) : 'unclear';
}

/**
 * A whole column at once: the order of day and month is what the dates that work only one way say. When they say both, only those are
 * read. The rows' order makes no difference.
 */
export function readDates(texts: readonly string[]): { dates: ListDate[]; twoWays: boolean } {
    const read = texts.map(readOne);
    const open = read.filter((r): r is { a: number; b: number; y?: number } => r !== 'unclear' && 'a' in r);
    const day = (r: { a: number; b: number; y?: number }, first: boolean): Day => ({ ...(r.y !== undefined ? { y: r.y } : {}), d: first ? r.a : r.b, m: first ? r.b : r.a });
    const works = (r: { a: number; b: number; y?: number }, first: boolean): boolean => validDay(day(r, first));
    const dayFirst = open.some((r) => works(r, true) && !works(r, false));
    const monthFirst = open.some((r) => works(r, false) && !works(r, true));
    const dates = read.map((r): ListDate => {
        if (r === 'unclear' || 'day' in r) return r;
        if (works(r, true) !== works(r, false)) return { day: day(r, works(r, true)) };
        if (!works(r, true)) return 'unclear';
        if (r.a === r.b) return { day: day(r, true) };
        return dayFirst === monthFirst ? 'unclear' : { day: day(r, dayFirst) };
    });
    return { dates, twoWays: dayFirst && monthFirst };
}

// ---- dates in the talk ---------------------------------------------------------------------------------------------------------

const DAY = '(\\d{1,2})(?:st|nd|rd|th|\\.|º|er)?';
const BEFORE = new RegExp(`(?<![\\d.:,/])${DAY}\\s+(?:of\\s+|de\\s+|di\\s+)?(\\p{L}{3,})\\.?(?:,?\\s+(?:de\\s+)?(\\d{4})(?!\\d))?`, 'giu');
const AFTER = new RegExp(`(\\p{L}{3,})\\.?\\s+(?:the\\s+)?${DAY}(?![\\d:%]|\\s*(?:%|percent|o'clock))(?:,?\\s+(\\d{4})(?!\\d))?`, 'giu');
const ISO = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
const POINTS = /(?<![\d.])(\d{1,2})\.(\d{1,2})\.(\d{4})?(?!\d)/g;

/** The days a sentence names with their month, each once. */
export function namedDays(text: string): Day[] {
    const out: Day[] = [];
    const add = (d: string, m: number | undefined, y?: string): void => {
        if (m === undefined) return;
        const day: Day = { ...(y ? { y: Number(y) } : {}), m, d: Number(d) };
        if (!validDay(day)) return;
        const same = out.findIndex((x) => x.m === day.m && x.d === day.d && (x.y === undefined || day.y === undefined || x.y === day.y));
        if (same < 0) out.push(day);
        else if (out[same].y === undefined) out[same] = day;
    };
    for (const m of text.matchAll(BEFORE)) add(m[1], monthOf.get(m[2].toLowerCase()), m[3]);
    // "20 January 2027" is also "January 20" to the second pattern: only where the month has no day before it.
    const plain = text.replace(BEFORE, (all, _d, word: string) => (monthOf.has(word.toLowerCase()) ? ' ; ' : all));
    for (const m of plain.matchAll(AFTER)) add(m[2], monthOf.get(m[1].toLowerCase()), m[3]);
    for (const m of text.matchAll(ISO)) add(m[3], Number(m[2]), m[1]);
    for (const m of text.matchAll(POINTS)) add(m[1], Number(m[2]), m[3]);
    return out;
}

export type SpokenDate =
    | { certain: Day }
    /** `likely`: shown beside the question, never written as the answer. */
    | { question: 'past' | 'far' | 'no-meeting-day' | 'not-said'; likely?: Day };

const MONTHS_AHEAD = 6;

/** The day `said` names, as certain as the words make it. `claimed` is the model's reading: it must be in the words. */
export function resolveDate(said: string, claimed: Day | null, meetingDay: string | null): SpokenDate {
    const days = namedDays(said);
    const day = claimed ? days.find((x) => sameDay(x, claimed)) : undefined;
    if (!day || days.length !== 1) return { question: 'not-said', ...(claimed && validDay(claimed) ? { likely: claimed } : {}) };
    if (day.y !== undefined) return { certain: day };
    const at = /^(\d{4})-(\d{2})-(\d{2})$/.exec(meetingDay ?? '');
    if (!at) return { question: 'no-meeting-day', likely: day };
    if (day.m === 2 && day.d === 29) return { question: 'far', likely: day };
    const [y, m, d] = [Number(at[1]), Number(at[2]), Number(at[3])];
    const today = Date.UTC(y, m - 1, d);
    const ahead = Date.UTC(y, m - 1 + MONTHS_AHEAD, d);
    const back = Date.UTC(y, m - 1 - MONTHS_AHEAD, d);
    for (const year of [y, y + 1]) {
        const on = Date.UTC(year, day.m - 1, day.d);
        if (on >= today && on <= ahead) return { certain: { ...day, y: year } };
    }
    for (const year of [y, y - 1]) {
        const on = Date.UTC(year, day.m - 1, day.d);
        if (on < today && on >= back) return { question: 'past', likely: day };
    }
    return { question: 'far', likely: day };
}

/** `2027-01-20`, `01-20` or a day with its month in words; null for anything else. */
export function claimedDay(text: string): Day | null {
    const m = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(text.trim());
    if (m) { const day: Day = { ...(m[1] ? { y: Number(m[1]) } : {}), m: Number(m[2]), d: Number(m[3]) }; return validDay(day) ? day : null; }
    const named = namedDays(text);
    return named.length === 1 ? named[0] : null;
}
