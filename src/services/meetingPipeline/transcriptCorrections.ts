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
        const key = term.toLowerCase();
        if (!seenHint.has(key)) { seenHint.add(key); hints.push(term); }
    };
    for (const raw of lines) {
        // Composed letters throughout: a name pasted from a file name can carry `a` plus a combining mark, which would never match.
        const line = raw.normalize('NFC').trim();
        if (line === '') continue;
        if (ARROW.test(line)) {
            const parts = line.split(ARROW);
            if (parts.length !== 2) continue;
            const from = parts[0].trim().replace(/\s+/g, ' ');
            // The right side is written as typed; only the left side's spacing is flexible.
            const to = parts[1].trim();
            if (from === '' || to === '') continue;
            const key = from.toLowerCase();
            // The first rule for a word wins, as it reads top to bottom.
            if (seenFrom.has(key)) continue;
            seenFrom.add(key);
            if (from !== to) rules.push({ from, to });
            hint(to.replace(/\s+/g, ' '));
        } else {
            hint(line.replace(/\s+/g, ' '));
        }
    }
    return { rules, hints };
}

const keyOf = (s: string): string => s.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
const nameWords = (s: string): string[] => keyOf(s).split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w !== '');

/**
 * A spelling that can be remembered. `free`: it may always be corrected. `name`: the wrong one is part of somebody's name, so only the
 * right one is kept. `there`: the list has it. `other`: the list corrects it to something else (`also`), which stays.
 */
export interface RememberRow { from: string; to: string; state: 'free' | 'name' | 'there' | 'other'; also?: string }

/**
 * What the spellings of one meeting add to the list for the next ones: the right spelling as a hint, and a correction only for those in
 * `always` (by the wrong spelling, any case). `people`: who is kept or was there. A spelling for one place says nothing about other
 * meetings. Pure.
 */
export function rememberedLines(fixes: readonly (CorrectionRule & { in?: unknown })[], always: ReadonlySet<string>, people: readonly string[], existing: readonly string[]): { rows: RememberRow[]; lines: string[] } {
    const now = parseCorrections(existing);
    const rules = new Map<string, string>();
    for (const raw of existing) { const p = raw.normalize('NFC').trim().split(ARROW); if (p.length === 2 && p[0] !== '' && p[1] !== '' && !rules.has(keyOf(p[0]))) rules.set(keyOf(p[0]), p[1]); }
    const names = new Set(people.flatMap(nameWords));
    const wanted = new Set([...always].map(keyOf));
    const rows: RememberRow[] = [];
    const taken = new Set<string>();
    const corrected: string[] = [];
    const kept: string[] = [];
    for (const { from, to, in: place } of fixes) {
        if (place !== undefined || keyOf(from) === '' || keyOf(to) === '' || ARROW.test(from) || ARROW.test(to) || taken.has(keyOf(from))) continue;
        taken.add(keyOf(from));
        const also = rules.get(keyOf(from));
        const state = also !== undefined ? (also === to.normalize('NFC') ? 'there' : 'other') : nameWords(from).some((w) => names.has(w)) ? 'name' : 'free';
        rows.push({ from, to, state, ...(state === 'other' ? { also } : {}) });
        if (state === 'free' && wanted.has(keyOf(from))) corrected.push(`${from} -> ${to}`); else if (state !== 'there') kept.push(to);
    }
    const said = new Set([...now.hints, ...parseCorrections(corrected).hints].map(keyOf));
    const hints = kept.filter((to) => { const k = keyOf(to); if (said.has(k)) return false; said.add(k); return true; });
    return { rows, lines: [...corrected, ...hints] };
}

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface Compiled {
    re: RegExp;
    /** The replacement of each capture group, in order: the rule that matched is known by its group, never looked up by its text. */
    to: string[];
}

/** One regular expression for every rule, longest first, matching whole words only. Null when there is nothing to replace. */
function compile(rules: readonly CorrectionRule[]): Compiled | null {
    if (rules.length === 0) return null;
    const sorted = [...rules].sort((a, b) => b.from.length - a.from.length);
    const groups = sorted.map((r) => `(${r.from.split(' ').map(escapeRegExp).join('\\s+')})`);
    // Not preceded or followed by a letter, mark or digit of any script, so a word inside a longer word is left alone.
    const re = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${groups.join('|')})(?![\\p{L}\\p{M}\\p{N}])`, 'giu');
    return { re, to: sorted.map((r) => r.to) };
}

/** The text with every rule applied in one pass. */
export function correctText(text: string, rules: readonly CorrectionRule[]): string {
    const c = compile(rules);
    return c ? applyCompiled(text, c) : text;
}

/** One text after the other with every rule, and how many words were changed. */
export type Corrector = (text: string) => { text: string; count: number };
export function corrector(rules: readonly CorrectionRule[]): Corrector | null {
    const c = compile(rules);
    return c && ((text) => {
        const at = places(text);
        const nfc = text.normalize('NFC');
        let out = '';
        let done = 0;
        let count = 0;
        for (const m of nfc.matchAll(c.re)) {
            const to = c.to[m.slice(1).findIndex((g) => g !== undefined)];
            const end = m.index + m[0].length;
            // "30" in "10:30" or "2026-11-30" is not the number that was meant.
            if (to === undefined || to === m[0] || (/^\d/.test(m[0]) && /\d[:.,/-]$/.test(nfc.slice(0, m.index))) || (/\d$/.test(m[0]) && /^[:.,/-]\d/.test(nfc.slice(end, end + 2)))) continue;
            out += text.slice(done, at(m.index)) + to;
            done = at(end);
            count++;
        }
        return { text: out + text.slice(done), count };
    });
}
/** From a place in the composed text to the same place in the text as it is, so that nothing but the words is rewritten. */
function places(text: string): (i: number) => number {
    const nfc = text.normalize('NFC');
    if (nfc === text) return (i) => i;
    const map: number[] = [];
    let from = 0;
    for (const m of text.matchAll(/(?:[\u1100-\u115F]|[\uAC00-\uD7A3])[\u1160-\u11FF]+\p{M}*|[^\p{M}]\p{M}*|\p{M}+/gu)) { for (let k = m[0].normalize('NFC').length; k > 0; k--) map.push(m.index); from = m.index + m[0].length; }
    map.push(from);
    return (i) => map[Math.min(i, map.length - 1)];
}

function applyCompiled(text: string, c: Compiled): string {
    const composed = text.normalize('NFC');
    const out = composed.replace(c.re, (match: string, ...args: unknown[]) => {
        const group = args.slice(0, c.to.length).findIndex((g) => g !== undefined);
        return group >= 0 ? c.to[group] : match;
    });
    // Nothing replaced: the text goes back exactly as it came, decomposed letters included.
    return out === composed ? text : out;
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
