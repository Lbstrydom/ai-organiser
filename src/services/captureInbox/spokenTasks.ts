/**
 * Tasks said out loud, found without a model: an open checkbox in the transcript, or a sentence that STARTS with an
 * explicit cue ("task:", "to do:", "action item:", "remind me to"). Ordinary speech ("I need to...") is never turned
 * into a task; the inbox sweep reads that. The person edits the list in the review before anything is written. Pure.
 */
import { nonBodyLines } from '../../utils/markdownRegions';

const OPEN_TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+(.*)$/;
const ANY_TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[[^\]]?\]/;
const LIST_PREFIX = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]?\]\s*)?/;
const CUE = /^(?:(?:and|also|oh|so|then|okay|ok|please|can you|could you)\b,?\s+)*(?:(?:task|to[- ]?do|action item)\s*:|remind me to\b)\s*(.*)$/i;

/** Body lines only: nothing inside a code fence or frontmatter. */
function bodyLines(text: string): string[] {
    const lines = text.split(/\r?\n/);
    const hidden = nonBodyLines(lines);
    return lines.filter((_, i) => !hidden[i]);
}

/** The open task lines of a note, as written (trimmed). */
export function openTaskLines(text: string): string[] {
    return bodyLines(text).filter((l) => OPEN_TASK.test(l)).map((l) => l.trim());
}

/** Every checkbox line of a note, ticked or not (nothing inside code or frontmatter). */
export function checkboxLines(text: string): string[] {
    return bodyLines(text).filter((l) => ANY_TASK.test(l));
}

/** What makes two tasks the same one: the wording, case, spacing and a closing full stop aside. Symbols count ("C#" is not "C++"). */
export function taskKey(line: string): string {
    // The escapes `defuse` writes are not part of the wording: a typed "#support" and a written "\#support" are one task.
    return line.replace(LIST_PREFIX, '').replace(/\\(?=[#[])/g, '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/[\s.!?]+$/, '').trim();
}

/** A full stop after one of these (or after a single letter) does not end a sentence. */
const ABBREVIATION = /(?:^|[\s(.])(?:dr|mr|mrs|ms|prof|sr|jr|st|vs|etc|no|approx|e\.g|i\.e|\p{L})\.$/iu;

function sentencesOf(line: string): string[] {
    const out: string[] = [];
    for (const piece of line.replace(/([.!?])\s+/g, '$1\n').split('\n')) {
        const last = out.length - 1;
        // A cue always starts a sentence of its own, whatever came before it.
        if (last >= 0 && ABBREVIATION.test(out[last]) && !CUE.test(piece)) out[last] += ` ${piece}`;
        else out.push(piece);
    }
    return out;
}

/** A task is machine text: it must not open a comment, a tag, a link or an embed. Applying it twice changes nothing. */
function defuse(text: string): string {
    return text
        .replaceAll('<!--', '&lt;!--')
        .replaceAll('-->', '--&gt;')
        .replace(/(^|\s)#(?=[\p{L}\p{N}_])/gu, '$1\\#')
        .replace(/\\?\[\[/g, '\\[[')
        .replaceAll('![', '!\\[');
}

/** Task wordings ready to be written: one line each, no list marker, no repeats. Nothing is cut or dropped: the person sees the list. */
export function taskTexts(raw: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of raw) {
        const text = defuse(entry.replace(/\s+/g, ' ').replace(LIST_PREFIX, '').trim());
        const key = taskKey(text);
        if (key === '' || seen.has(key)) continue;
        seen.add(key);
        out.push(text);
    }
    return out;
}

/** The tasks heard in a transcript, in the order they were said. */
export function spokenTasks(transcript: string): string[] {
    const found: string[] = [];
    for (const line of bodyLines(transcript)) {
        if (ANY_TASK.test(line)) {
            // Only an open box is a task; a ticked one is done whatever it says.
            const open = OPEN_TASK.exec(line)?.[1];
            if (open !== undefined) found.push(CUE.exec(open)?.[1] || open);
            continue;
        }
        for (const sentence of sentencesOf(line)) {
            const said = CUE.exec(sentence.replace(LIST_PREFIX, ''))?.[1].replace(/[\s.!?]+$/, '');
            if (said) found.push(said.charAt(0).toUpperCase() + said.slice(1));
        }
    }
    return taskTexts(found.map((t) => t.charAt(0).toUpperCase() + t.slice(1)));
}
