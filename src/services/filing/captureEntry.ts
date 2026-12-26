/** What an inbox note becomes in another note: a short text is kept there as it is, anything longer stays its own note and is linked. Pure. */
import { FIXED } from '../../core/fixedValues';
import { entriesOf, type KeptEntry } from '../../utils/keptSection';
import { formatPendingContent, getTodayDate, sourceKey, sourceOfTyped, type PendingSource } from '../../utils/noteStructure';
import { userText } from '../captureInbox/textFirst';
import { CAPTURE_BLOCK_START } from '../captureInbox/captureTypes';

export interface EntryPlan { kind: 'text' | 'link'; source: PendingSource }

const NEW_PARAGRAPH = /\n[ \t]*\r?\n/;
/** A line that is more than running text: heading, list, task, quote, table, code, rule. A task stays where the sweep and the person look for it. */
const SHAPED = /^(?: {0,3}(?:#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|>|\||`{3}|~{3}|=+\s*$|[-*_](?:[ \t]*[-*_]){2,}\s*$)| {4}|\t)/m;
/** What would not come along, or would mean something else in another note: an embed, a file, a hidden text, a link into or relative to this note. */
const CARRIES = /!\[|<!--|%%|\[\^|\[\[(?:#|\.{1,2}\/)|\[\[[^\]\n]+\.(?!md\b)[a-z0-9]{2,5}(?:[|#][^\]\n]*)?\]\]|\]\((?!<?https?:)/i;

/** Null: there is nothing in the note. `linkText` is how the other note links to this one; `sameThere` whether a link in the text leads to the same note from there. */
export function planEntry(text: string, basename: string, linkText: string, sameThere: (link: string) => boolean): EntryPlan | null {
    const own = userText(text, `${basename}.md`).trim();
    const plain = !text.includes(CAPTURE_BLOCK_START);
    if (own === '' && plain) return null;
    const short = plain && text.length <= FIXED.sweepHoldChars && own.length <= FIXED.shortCaptureChars && !NEW_PARAGRAPH.test(own) && !SHAPED.test(own) && !CARRIES.test(own)
        && [...own.matchAll(/\[\[([^\]|#\n]+)/g)].every((m) => sameThere(m[1].trim()));
    if (short) return { kind: 'text', source: sourceOfTyped(own, basename) };
    return { kind: 'link', source: { type: 'note', title: basename, date: getTodayDate(), content: '', link: linkText } };
}

const plainEnds = (s: string): string => s.replace(/\r\n/g, '\n').trim();

/** The entry of this thing in a note, whatever its date and whatever was typed below it since. `sameNote` tells whether a link leads to the captured note. */
export function findEntry(text: string, source: PendingSource, sameNote: (link: string) => boolean): KeptEntry | null {
    const want = entriesOf(`## Kept for later\n\n${formatPendingContent(source)}`)[0];
    if (!want) return null;
    const isNote = source.type === 'note';
    return entriesOf(text).find((e) => {
        if (want.link !== null) return e.link !== null && (sourceKey(e.link) === sourceKey(want.link) || (isNote && sameNote(e.link)));
        const has = plainEnds(e.text), words = plainEnds(want.text);
        return e.link === null && e.title === want.title && (has === words || has.startsWith(`${words}\n`));
    }) ?? null;
}

/** Whether the entry is still as it was put there: nothing was typed into it. A link may have been rewritten by a move of the note. */
export function isAsAdded(entry: KeptEntry, source: PendingSource): boolean {
    const want = entriesOf(`## Kept for later\n\n${formatPendingContent(source)}`)[0];
    const bare = (e: KeptEntry): string => plainEnds(e.link === null ? e.raw : e.raw.replace(`[[${e.link}]]`, () => ''));
    return want !== undefined && bare(entry) === bare(want);
}

/** The heading its entry has, as Obsidian lists it. */
export const headingOf = (source: PendingSource): string => formatPendingContent(source).split('\n')[0].replace(/^#+\s*/, '').trim();
