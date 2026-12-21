/**
 * The spellings a person corrected by hand in a meeting note, found in code when the note is filed: no model is asked and nothing
 * leaves the computer. Offered to be remembered, never remembered on their own.
 *
 * A correction is a pair of names or terms (capitalised inside a sentence) that are close in spelling:
 * - the old word is one the app wrote (it is in the content the note was first written from) and the note no longer has it;
 * - the new word is in the note, and neither the transcript nor the app's own text has it, so the person typed it.
 * Remakes rewrite sentences, so a rule built on the words around a swap finds edits nobody made; this one does not care where the words
 * are. Several wrong spellings of one word are each their own pair ("Kelvaro" and "Kelvero", both to "Kalvero"). Another form of the same
 * word ("Decision" and "Decide") is not a spelling. Pure.
 */
import type { CorrectionRule } from './transcriptCorrections';
import { likeness } from './transcriptDiff';
import { stringLeaves } from '../../utils/smallHelpers';

export interface EditedSpelling extends CorrectionRule {
    /** How many times the note has the new word */
    count: number;
}

const WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)?/gu;
const MIN_LETTERS = 3;
/** More pairs than this and the note was rewritten, not corrected: nothing is offered */
const MAX_PAIRS = 12;
/** A name or term is short: a longer run of letters is not compared */
const MAX_LETTERS = 40;
/** More comparisons than this and the note is not one to learn from: nothing is offered, so the window never waits on it */
const MAX_COMPARISONS = 40_000;
/** Endings that make another form of the same word */
const FORMS = new Set(['', 's', 'es', 'e', 'ed', 'd', 'ing', 'ion', 'ions', 'sion', 'sions', 'tion', 'tions', 'de', 'des', 'ded', 'ding', 'er', 'ers', 'ly', 'al', 'ment', 'ments']);

const tokens = (text: string): string[] => text.normalize('NFC').match(WORD) ?? [];
const low = (w: string): string => w.toLowerCase();
const isTerm = (w: string): boolean => /^\p{Lu}[\p{L}\p{M}]+$/u.test(w) && w.length >= MIN_LETTERS && w.length <= MAX_LETTERS;

/** Close in spelling; a length too far apart cannot be, so it is not compared */
const close = (a: string, b: string): boolean => Math.min(a.length, b.length) * 2 >= Math.max(a.length, b.length) && likeness(a, b) >= 0.5;
/** "Decision" and "Decided": one stem, two endings */
function sameWord(a: string, b: string): boolean {
    const x = low(a), y = low(b);
    let p = 0;
    while (p < x.length && p < y.length && x[p] === y[p]) p++;
    return p >= MIN_LETTERS && FORMS.has(x.slice(p)) && FORMS.has(y.slice(p));
}

/** The words capitalised inside a sentence (not at its start, a list mark or a heading): names and terms */
function midSentenceTerms(text: string): Set<string> {
    const out = new Set<string>();
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/^\s*(?:[-*+>#]+|\d+[.)])\s*(?:\[[ xX]\]\s*)?/, '');
        let before = '';
        for (const m of line.matchAll(/([^\p{L}\p{M}\p{N}]*)([\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)?)/gu)) {
            const start = before === '' || /[.!?:;|]\s*$/.test(m[1]);
            if (!start && isTerm(m[2])) out.add(m[2].normalize('NFC'));
            before += m[0];
        }
    }
    return out;
}

/** Every string in the content the note was written from */
export const writtenTexts = (content: unknown): string[] => stringLeaves(content);

/**
 * The note as the person reads it: no properties, comments, code, embeds or addresses. A link counts by what it shows: `[[Kelvaro]]`
 * shows Kelvaro, `[[Kelvaro|the partner]]` shows the partner, `[label](https://…)` shows label.
 */
export function visibleText(note: string): string {
    return note
        .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
        .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
        .replace(/^([ \t>]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t>]*\2[`~]*[ \t]*$|(?![\s\S]))/gm, ' ')
        // A code span opens and closes with the same run of backticks, whatever shorter runs it holds
        .replace(/(`+)[^`\n](?:[^\n]*?[^`\n])??\1(?!`)/g, ' ')
        .replace(/!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\([^)\n]*\)/g, ' ')
        .replace(/\[\[([^\]|\n#^]*)(?:[#^][^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g, (_m, target: string, alias?: string) => ` ${alias ?? target} `)
        .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, ' $1 ')
        .replace(/<[^>\n]+>/g, ' ')
        .replace(/\b(?:https?:\/\/|www\.)\S+/g, ' ');
}

/**
 * The spellings corrected in the note, most frequent first. `written`: the texts of the content the note was written from.
 * `transcript`: what was heard. Empty when none was corrected, or when the note was rewritten rather than corrected.
 */
export function editedSpellings(written: readonly string[], transcript: string, note: string): EditedSpelling[] {
    const body = visibleText(note);
    const noteWords = tokens(body);
    const inNote = new Set(noteWords.map(low));
    const counts = new Map<string, number>();
    for (const w of noteWords) { const k = w.normalize('NFC'); counts.set(k, (counts.get(k) ?? 0) + 1); }
    const heard = new Set(tokens(transcript).map(low));
    const wrote = new Set(written.flatMap(tokens).map(low));
    const oldTerms = [...new Set(written.flatMap((w) => [...midSentenceTerms(w)]))].filter((w) => !inNote.has(low(w)));
    const newTerms = [...midSentenceTerms(body)].filter((w) => !heard.has(low(w)) && !wrote.has(low(w)));
    if (oldTerms.length * newTerms.length > MAX_COMPARISONS) return [];
    const pairs: EditedSpelling[] = [];
    for (const to of newTerms) {
        for (const from of oldTerms) {
            if (!close(from, to) || sameWord(from, to)) continue;
            pairs.push({ from, to, count: counts.get(to) ?? 0 });
            if (pairs.length > MAX_PAIRS * 4) return [];
        }
    }
    // An old word that would go to two new ones is not settled by this note
    const targets = new Map<string, number>();
    for (const p of pairs) targets.set(low(p.from), (targets.get(low(p.from)) ?? 0) + 1);
    const settled = pairs.filter((p) => targets.get(low(p.from)) === 1);
    if (settled.length > MAX_PAIRS) return [];
    return settled.sort((a, b) => b.count - a.count || a.to.localeCompare(b.to) || a.from.localeCompare(b.from));
}
