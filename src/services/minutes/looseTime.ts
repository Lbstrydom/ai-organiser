/**
 * A time that names no one day ("in January", "next week") must not become a day nobody said. Pure; English only, so talk in another
 * language is left to the reading's own rule.
 */
const MONTH = '(?:january|february|april|june|july|august|september|october|november|december)';
/** "march" and "may" are ordinary words: a month only after a word that puts a time */
const BEFORE = '(?:in|by|early|late|mid|during|before|after|until|next)';
const LOOSE = new RegExp(`\\b(?:(?:${BEFORE}[\\s-]+(?:the\\s+)?)+(?:${MONTH}|march|may)|(?:early|late|mid)[\\s-]+(?:next\\s+)?(?:week|month|year)|next\\s+(?:week|month|quarter|year)|${MONTH}|(?:in|over|during)\\s+(?:the\\s+)?(?:spring|summer|autumn|winter)|(?:(?:in|on|by|during|before|after|until)\\s+(?:the\\s+)?)?q[1-4]|(?:this|next)\\s+quarter)\\b`, 'i');
const DAY_NAME = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
/** A day said in words: "the fifth of January", "January twelfth" */
const ORDINAL = '(?:(?:twenty|thirty)[\\s-](?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth)';
/** Words that do fix a day, or the end of a period, which stands for its last day */
const FIXED = new RegExp(`\\b(?:today|tonight|tomorrow|${DAY_NAME}|end\\s+of|\\d{1,2}(?:st|nd|rd|th)|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[./]\\d{1,2}|\\d{1,2}\\s+(?:of\\s+)?(?:${MONTH}|march|may)|(?:${MONTH}|march|may)\\s+\\d{1,2}|in\\s+(?:a|one|two|three|four|five|six|\\d+)\\s+(?:days?|weeks?)|${ORDINAL}\\s+(?:of\\s+)?(?:${MONTH}|march|may)|(?:${MONTH}|march|may)\\s+(?:the\\s+)?${ORDINAL}(?!\\s+(?:week|half)))\\b`, 'i');

/** "At the end of the day" is a turn of speech, and sets no day */
const fixes = (quote: string): boolean => FIXED.test(quote.replace(/\bat the end of (?:today|the day)\b/gi, ''));

/** The first or last day of a month, with words that name no day at all: the model turned a period, or nothing, into a day */
export function unsaidEdgeDay(day: string, quote: string, meeting?: string): boolean {
    // Years ahead is no period of this meeting's talk written as a day: it stays as given
    if (meeting && Date.parse(day) - Date.parse(meeting) > 366 * 86_400_000) return false;
    const [y, m, d] = day.split('-').map(Number);
    const edge = d === 1 || d === new Date(Date.UTC(y, m, 0)).getUTCDate();
    return edge && !fixes(quote) && !/\b(?:(?:on|by|from) the (?:first|last)|1st)\b/i.test(quote);
}

/** The loose words for the time in `quote`; '' when it names a day, the end of a period, or no time this knows */
export function looseTimeOf(quote: string): string {
    if (fixes(quote)) return '';
    return LOOSE.exec(quote)?.[0] ?? '';
}
