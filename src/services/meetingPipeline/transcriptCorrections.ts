/**
 * Transcript corrections: the person's own list of words the transcription gets wrong, fixed before anything reads the transcript.
 *
 * One entry per line of the setting:
 *   `Orenco -> Orinko`   a correction: the left side, as a whole word or phrase and ignoring case, becomes the right side as typed.
 *   `Wärtsilä`           a spelling hint only: sent to the transcription as a term to listen for, nothing is replaced.
 * The right side of a correction is a hint too, so the transcription learns the right spelling over time.
 *
 * The rules are applied once, in one pass, longest first: a replacement is never matched again, so `A -> B` and `B -> C` do not chain.
 * Words are whole words by letters and digits in any script (`Varsilan` is not `Varsila`): an inflected form needs its own line.
 * The stored transcript file is never changed: corrections apply to the text each step reads, so editing the list and regenerating a
 * note uses the new list, and the original words are never lost. An empty list returns the very same lines.
 */

import type { TranscriptLine } from './transcriptFile';

export interface CorrectionRule {
    from: string;
    to: string;
}

export interface TranscriptCorrections {
    rules: CorrectionRule[];
    /** Spellings to send as transcription hints: every bare term and every correction's right side, de-duplicated (case ignored). */
    hints: string[];
}

/** `->`, `→` or `=>` between the two sides. */
const ARROW = /\s*(?:->|→|=>)\s*/;

/** Read the setting's lines. A line with an arrow and two non-empty sides is a rule; a line without an arrow is a hint; others are ignored. */
export function parseCorrections(lines: readonly string[]): TranscriptCorrections {
    const rules: CorrectionRule[] = [];
    const hints: string[] = [];
    const seenFrom = new Set<string>();
    const seenHint = new Set<string>();
    const hint = (term: string): void => {
        const key = term.toLocaleLowerCase();
        if (!seenHint.has(key)) { seenHint.add(key); hints.push(term); }
    };
    for (const raw of lines) {
        const line = raw.trim();
        if (line === '') continue;
        if (ARROW.test(line)) {
            const parts = line.split(ARROW);
            if (parts.length !== 2) continue;
            const from = parts[0].trim().replace(/\s+/g, ' ');
            const to = parts[1].trim().replace(/\s+/g, ' ');
            if (from === '' || to === '') continue;
            const key = from.toLocaleLowerCase();
            // The first rule for a word wins, as it reads top to bottom.
            if (seenFrom.has(key)) continue;
            seenFrom.add(key);
            if (from !== to) rules.push({ from, to });
            hint(to);
        } else {
            hint(line.replace(/\s+/g, ' '));
        }
    }
    return { rules, hints };
}

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** One regular expression for every rule, longest first, matching whole words only. Null when there is nothing to replace. */
function compile(rules: readonly CorrectionRule[]): { re: RegExp; to: Map<string, string> } | null {
    if (rules.length === 0) return null;
    const sorted = [...rules].sort((a, b) => b.from.length - a.from.length);
    const to = new Map<string, string>();
    for (const r of sorted) to.set(r.from.toLocaleLowerCase().replace(/\s+/g, ' '), r.to);
    const alternatives = sorted.map((r) => r.from.split(' ').map(escapeRegExp).join('\\s+'));
    // Not preceded or followed by a letter, mark or digit of any script, so a word inside a longer word is left alone.
    const re = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{M}\\p{N}])`, 'giu');
    return { re, to };
}

/** The text with every rule applied in one pass. */
export function correctText(text: string, rules: readonly CorrectionRule[]): string {
    const c = compile(rules);
    return c ? applyCompiled(text, c) : text;
}

function applyCompiled(text: string, c: { re: RegExp; to: Map<string, string> }): string {
    return text.replace(c.re, (m) => c.to.get(m.toLocaleLowerCase().replace(/\s+/g, ' ')) ?? m);
}

/**
 * The lines with the corrections applied to what was said. Speaker labels are left as they are (a name a Teams file gives is the
 * person's own spelling). With no rule, or nothing to change, the same array comes back, so the off path is the path it always was.
 */
export function correctLines(lines: TranscriptLine[], rules: readonly CorrectionRule[]): TranscriptLine[] {
    const c = compile(rules);
    if (!c) return lines;
    let changed = false;
    const out = lines.map((l) => {
        const text = applyCompiled(l.text, c);
        if (text === l.text) return l;
        changed = true;
        return { ...l, text };
    });
    return changed ? out : lines;
}
