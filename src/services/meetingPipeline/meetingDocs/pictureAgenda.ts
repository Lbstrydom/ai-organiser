/**
 * The text read from a picture, looked at as an agenda (pure, no model): its topics with the points under each, its title, and whether it
 * is an agenda at all. An agenda on a screenshot is a table (`4 | Budget update | Kim | 10:20 – 10:45`) or numbered or timed lines, with a
 * title, greetings, dates and places around them that are no topics.
 */
import { cleanTitle } from './agendaCheck';

export interface PictureTopic { topic: string; subs: string[] }
export interface PictureAgenda {
    /** The first line that reads like a title; '' when there is none */
    title: string;
    topics: PictureTopic[];
    /** Several numbered or timed topic lines, and no table of figures: taken for an agenda without the person saying so */
    looks: boolean;
}

const MIN_TOPIC_LINES = 3;
/** A table in which this share of the rows carries a percentage or a sum of money is a table of figures, not an agenda. */
const FIGURE_SHARE = 0.25;
const MAX_TITLE_CHARS = 60;

const CLOCK = String.raw`(?:[01]?\d|2[0-3])[:h][0-5]\d`;
const DOTTED = String.raw`(?:[01]?\d|2[0-3])\.[0-5]\d`;
const DASH = String.raw`\s*(?:-|–|—|to)\s*`;
/** A time or a range of times; a dotted one counts only in a range, since `4.20` alone is a figure. */
const TIME = new RegExp(String.raw`\b(?:${CLOCK}(?:${DASH}${CLOCK})?|${DOTTED}${DASH}${DOTTED})\b(?:\s*[ap]\.?m\.?)?`, 'i');
const ALL_TIMES = new RegExp(TIME.source, 'gi');
const NUMBER_CELL = /^\d{1,2}(?:\.\d{1,2})?[.)]?$/;
const NUMBERED = /^(\d{1,2}(?:\.\d{1,2})?)(?:[.)]\s*|\s+(?=\p{L}))(.*)$/u;
const LIST_MARK = /^\s*[•◦▪‣●○■□*·–—-]\s+/u;
const FIGURE = /%|[€$£]\s?\d|\b\d[\d,.]*\s?(?:[km]?eur|usd|gbp)\b|\bmeur\b/i;
const FILLER_WORDS = /\b(?:hrs?|hours?|EE?S?T|CES?T|UTC|GMT|mins?|minutes)\b/gi;
const NOT_A_TOPIC = /^(?:lunch|break|coffee|tea|closing|close of|end of|adjourn|wrap[- ]?up)\b/i;
const SIGN_OFF = /^(?:(?:kind|best|warm)\s+regards|regards|br|many thanks|thanks|thank you|cheers|best|sincerely)\s*[,!.]?$/i;
const GREETING = /^(?:dear|hi|hello|good (?:morning|afternoon))\b.{0,40}$/i;
const LABEL = /^(?:participants?|attendees|invitees|apologies|present|location|venue|place|room|date|time|where|when|dial[- ]?in|join)\s*(?::|$)/i;
const MONTH = 'january|february|march|april|may|june|july|august|september|october|november|december';
const DATE = new RegExp(String.raw`\b(?:(?:${MONTH})\s+\d{1,2}|\d{1,2}(?:st|nd|rd|th)?\s+(?:${MONTH}))\b|\b\d{1,4}[./-]\d{1,2}[./-]\d{2,4}\b`, 'i');
const HEADER_WORDS: ReadonlySet<string> = new Set(['#', 'no', 'no.', 'nr', 'topic', 'topics', 'subject', 'item', 'agenda item', 'agenda', 'resp', 'resp.',
    'responsible', 'owner', 'presenter', 'lead', 'who', 'type', 'time', 'timing', 'duration', 'start', 'end', 'min', 'mins', 'what']);

const hasWords = (text: string): boolean => /\p{L}{3,}/u.test(text.replace(ALL_TIMES, ' ').replace(FILLER_WORDS, ' '));

/** A topic's own words: without its times, its number and the marks left around them. */
function topicWords(text: string): string {
    return text.replace(ALL_TIMES, ' ').replace(/\(\s*(?:\d+\s*(?:mins?|minutes|h|hrs?)?)?\s*\)/gi, ' ').replace(FILLER_WORDS, ' ')
        .replace(/\s+/g, ' ').replace(/^[\s:;,|–—-]+|[\s:;,|–—-]+$/g, '').trim();
}

const noTopic = (words: string): boolean => !hasWords(words) || NOT_A_TOPIC.test(words) || LABEL.test(words) || SIGN_OFF.test(words);

interface Found { topic: string; subs: string[]; numbered: boolean; timed: boolean; figure: boolean; no: number; subNo: number }

export function pictureAgenda(text: string): PictureAgenda {
    const lines = text.split(/\r\n?|\n/).map((l) => l.replace(LIST_MARK, '').trim()).filter((l) => l !== '');
    const tableRows = lines.filter((l) => l.includes('|'));
    const isRow = (line: string): boolean => line.includes('|');
    // With a table of topics, numbered lines outside it are the points under the topic above them.
    const table = tableRows.some((l) => { const c = cellsOf(l); return c.length > 1 && (NUMBER_CELL.test(c[0]) || c.some((x) => TIME.test(x))); });
    const found: Found[] = [];
    let under: Found | undefined;
    for (const line of lines) {
        if (isRow(line)) {
            const cells = cellsOf(line);
            if (cells.length === 0 || cells.every((c) => HEADER_WORDS.has(c.toLowerCase()))) continue;
            const numbered = NUMBER_CELL.test(cells[0]);
            const timed = cells.some((c) => TIME.test(c));
            if (!numbered && !timed) continue;
            const words = (numbered ? cells.slice(1) : cells).map(topicWords).find(hasWords) ?? '';
            // A row that is no topic (lunch, closing) takes no points under it either
            if (noTopic(words)) { under = undefined; continue; }
            if (numbered && /\d\.\d/.test(cells[0]) && under) { under.subs.push(words); continue; }
            under = { topic: words, subs: [], numbered, timed, figure: cells.some((c) => FIGURE.test(c)), no: numbered ? Number.parseInt(cells[0], 10) : 0, subNo: 0 };
            found.push(under);
            continue;
        }
        // A line that starts with a time (`09.30 - 10.00 Budget`) is timed, not numbered.
        const number = TIME.exec(line)?.index === 0 ? null : NUMBERED.exec(line);
        const rest = number ? number[2] : line;
        const timed = TIME.test(rest);
        if (!number && !timed) continue;
        const words = topicWords(rest);
        if (noTopic(words) || DATE.test(words)) continue;
        const no = number ? Number.parseInt(number[1], 10) : 0;
        // Below a table, a numbered line is a point under the row above, unless it carries on the table's own numbering.
        const carriesOn = under !== undefined && no === under.no + 1 && no !== under.subNo + 1;
        if (number && under && (number[1].includes('.') || (table && !carriesOn))) { under.subs.push(words); under.subNo = no; continue; }
        under = { topic: words, subs: [], numbered: number !== null, timed, figure: FIGURE.test(line), no, subNo: 0 };
        found.push(under);
    }
    const figures = found.filter((f) => f.figure).length;
    const looks = found.length >= MIN_TOPIC_LINES && figures < FIGURE_SHARE * found.length
        && (found.filter((f) => f.timed).length >= MIN_TOPIC_LINES || (found.filter((f) => f.numbered).length >= MIN_TOPIC_LINES && /\b(?:agenda|topics?)\b/i.test(text)));
    const topics = found.length > 0 ? found.map(({ topic, subs }) => ({ topic, subs })) : plainTopics(lines).map((topic) => ({ topic, subs: [] }));
    return { title: titleOf(lines), topics, looks };
}

const cellsOf = (line: string): string[] => line.split('|').map((c) => c.trim()).filter((c) => c !== '');

/** The lines around the topics that are never one: greetings, a sign-off and the name under it, labels and dates. */
function textLines(lines: readonly string[]): string[] {
    return lines.filter((l, i) => !l.includes('|') && hasWords(l) && !SIGN_OFF.test(l) && !GREETING.test(l) && !LABEL.test(l) && !DATE.test(l) && !SIGN_OFF.test(lines[i - 1] ?? ''));
}

/** A line that says what the whole page is, so it is no topic of it. */
const HEADING = /\b(?:agenda|meeting|workshop|offsite|programme|program)\b/i;

/** An agenda without numbers or times, which the person says is one: its lines. A first line that may be a topic is kept. */
function plainTopics(lines: readonly string[]): string[] {
    const first = titleOf(lines);
    const title = HEADING.test(first) ? first : '';
    return textLines(lines).map(topicWords).filter((w) => !noTopic(w) && w !== title && !/^agenda$/i.test(w));
}

function titleOf(lines: readonly string[]): string {
    const first = textLines(lines).find((l) => {
        const words = l.split(/\s+/).length;
        return words >= 2 && words <= 12 && !NUMBERED.test(l) && !TIME.test(l) && !/[.!?;,]$/.test(l);
    });
    if (first === undefined) return '';
    const title = first.replace(/[\s:–—-]+$/, '');
    return title.length <= MAX_TITLE_CHARS ? title : title.slice(0, MAX_TITLE_CHARS).replace(/\s+\S*$/, '');
}

/** A name that a paste or a screen capture gave: it says nothing about what is in the picture. */
export const isRawPictureName = (name: string): boolean => /^(?:screenshot|screen shot|pasted)\b/i.test(cleanTitle(name));

/**
 * What a picture is called in the note: its own name, unless that is only when it was captured; then the title read from it (with
 * "agenda" for an agenda), else "Agenda" or "Picture n".
 */
export function pictureName(name: string, text: string, agenda: boolean, n: number): string {
    if (!isRawPictureName(name)) return name;
    // Full stops would read as a file extension when the name is cleaned for its link.
    const title = pictureAgenda(text).title.replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
    if (title === '' || /^agenda$/i.test(title)) return agenda ? 'Agenda' : `Picture ${n}`;
    return agenda && !/\bagenda\b/i.test(title) ? `${title} agenda` : title;
}
