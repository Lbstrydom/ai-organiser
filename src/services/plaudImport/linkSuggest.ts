/**
 * Suggests which inbox note a recording belongs to, by date and by title. Pure. This only ORDERS candidates: it never links anything,
 * and the person always confirms.
 */
import { fileTitle } from './plaudParse';
import { DAY_MS, type PlaudRecording } from './plaudTypes';

export interface LinkCandidate {
    path: string;
    /** File name without the extension */
    name: string;
    /** The note's own date property (`date`, `created` or `recorded`), YYYY-MM-DD, when it has one */
    propertyDate: string | null;
    ctime: number;
    mtime: number;
}

export type SuggestionReason = 'same-day' | 'next-day' | 'similar-title';

export interface LinkSuggestion {
    path: string;
    score: number;
    reasons: SuggestionReason[];
}

const MIN_SCORE = 0.3;
const MAX_SUGGESTIONS = 2;
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'about', 'meeting', 'call', 'notes', 'note']);

const dayNumber = (isoDate: string): number | null => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
    return m ? Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS) : null;
};

const localDay = (ms: number): number => {
    const d = new Date(ms);
    return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
};

/** The note's day: its date property, else a date in its name, else the day it was created (or last changed). */
export function noteDay(c: LinkCandidate): number {
    const fromProperty = c.propertyDate ? dayNumber(c.propertyDate) : null;
    if (fromProperty !== null) return fromProperty;
    const inName = /\d{4}-\d{2}-\d{2}/.exec(c.name);
    const fromName = inName ? dayNumber(inName[0]) : null;
    if (fromName !== null) return fromName;
    return localDay(c.ctime > 0 ? c.ctime : c.mtime);
}

const words = (text: string): Set<string> =>
    new Set(
        text
            .toLowerCase()
            .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
            .split(/[^\p{L}\p{N}]+/u)
            .filter((w) => w.length >= 3 && !STOP.has(w)),
    );

/** Share of words in common (Jaccard), 0 to 1. */
export function titleScore(a: string, b: string): number {
    const x = words(a);
    const y = words(b);
    if (x.size === 0 || y.size === 0) return 0;
    let both = 0;
    for (const w of x) if (y.has(w)) both++;
    return both / (x.size + y.size - both);
}

/** The best one or two notes, best first; ties go to the more recently changed note. Fewer than two (or none) when the rest score too low. */
export function suggestNotes(rec: PlaudRecording, candidates: readonly LinkCandidate[]): LinkSuggestion[] {
    const recDay = dayNumber(rec.recorded);
    const title = fileTitle(rec.title);
    const scored = candidates.map((c) => {
        const gap = recDay === null ? Infinity : Math.abs(noteDay(c) - recDay);
        const dateScore = gap === 0 ? 1 : gap === 1 ? 0.5 : 0;
        const similarity = titleScore(title, c.name);
        const reasons: SuggestionReason[] = [];
        if (gap === 0) reasons.push('same-day');
        else if (gap === 1) reasons.push('next-day');
        if (similarity >= 0.2) reasons.push('similar-title');
        return { c, score: 0.6 * dateScore + 0.4 * similarity, reasons };
    });
    return scored
        .filter((s) => s.score >= MIN_SCORE)
        .sort((a, b) => b.score - a.score || b.c.mtime - a.c.mtime || a.c.path.localeCompare(b.c.path))
        .slice(0, MAX_SUGGESTIONS)
        .map((s) => ({ path: s.c.path, score: s.score, reasons: s.reasons }));
}
