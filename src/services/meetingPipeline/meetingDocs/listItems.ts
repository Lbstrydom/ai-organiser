/** The text of a document as separate lines and list items, without the marks in front (pure). */
const BULLET = /^\s*[•◦▪‣●○■□–—*·-]\s+/u;
const NUMBER = /^\s*(?:\d{1,2}|[a-z])(?:\.\d{1,2})*[.)](?:\s+|$)/iu;

/** A line of at least this part of the longest one may have been broken by the page. */
const FULL_LINE = 0.7;
/** In a document of short lines only, none of them was broken by the page. */
const PAGE_LINE = 60;

export interface ListItem { text: string; mark: 'bullet' | 'number' | null }

export const withoutMark = (line: string): string => line.replace(BULLET, '').replace(NUMBER, '');

/** Only the page of a PDF (`broken`) breaks a sentence over lines, so only there a line without a mark goes on with the list item above it. */
export function listItems(textOf: string, broken: boolean): ListItem[] {
    const items: ListItem[] = [];
    const lines = textOf.split(/\r\n?|\n/);
    const full = Math.max(PAGE_LINE, FULL_LINE * lines.reduce((n, l) => Math.max(n, l.length), 0));
    for (const [i, line] of lines.entries()) {
        const mark = BULLET.test(line) ? 'bullet' : NUMBER.test(line) ? 'number' : null;
        const text = line.replace(mark === 'bullet' ? BULLET : mark === 'number' ? NUMBER : '', '').replace(/\s+/g, ' ').trim();
        const last = items.at(-1);
        // A sentence goes on in small letters, or after a line that was about full; after a short one comes a heading or something new.
        const goesOn = last !== undefined && last.mark !== null
            && (last.text === '' || (!/[.!?]$/.test(last.text) && (/^\p{Ll}/u.test(text) || lines[i - 1].length >= full)));
        if (broken && mark === null && goesOn) last.text = `${last.text} ${text}`.trim();
        else if (text !== '' || mark !== null) items.push({ text, mark });
    }
    return items.filter((x) => x.text !== '');
}
