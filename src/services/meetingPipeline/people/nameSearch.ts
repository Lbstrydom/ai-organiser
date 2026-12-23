/**
 * How well a typed text finds a person, for showing names only: it never decides that two names are one person (`sameNameKey` and
 * `sameFullName` do). Pure.
 */
import { editDistance } from '../../../utils/smallHelpers';
import { nameWords, sameFullName } from './personName';

/**
 * Best first. `exact`: the whole name, also in another order or without accents. `start`: every typed word begins a word of the name
 * ("an be" is Anna Berg). `inside`: the text stands somewhere in the name. `close`: nearly, which is only a suggestion.
 */
const FITS = ['exact', 'start', 'inside', 'close'] as const;
export type NameFit = (typeof FITS)[number];
export const fitRank = (fit: NameFit): number => FITS.indexOf(fit);

const wordsOf = (name: string): string[] => nameWords(name).flatMap((w) => w.split('-')).filter((w) => w !== '');
const oneOfEach = (w: string): string => w.replace(/(.)\1+/gu, '$1');

/** One letter in a short word, two in a long one, none in a word of three letters: there only a doubled letter may differ. */
const slips = (length: number): number => (length < 4 ? 0 : length < 8 ? 1 : 2);

/** Two letters side by side changed round, and nothing else */
function changedRound(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    const at = [...a].findIndex((ch, i) => ch !== b[i]);
    return at >= 0 && a[at] === b[at + 1] && a[at + 1] === b[at] && a.slice(at + 2) === b.slice(at + 2);
}

/** The typed word is nearly how `word` begins: while it is being typed, only the beginning is there. */
function nearlyBegins(typed: string, word: string): boolean {
    if (typed.length >= 3 && oneOfEach(word).startsWith(oneOfEach(typed))) return true;
    const most = slips(typed.length);
    for (let length = typed.length - most; most > 0 && length <= typed.length + most; length++) {
        if (length > word.length) break;
        const start = word.slice(0, length);
        if (changedRound(typed, start) || editDistance(typed, start) <= most) return true;
    }
    return false;
}

/** Every typed word has a word of its own in the name. One that was given to an earlier typed word is free again when that one can do with another. */
function eachFinds(typed: readonly string[], name: readonly string[], fits: (typed: string, word: string) => boolean): boolean {
    if (typed.length > name.length) return false;
    const taken = new Map<number, string>();
    const give = (t: string, tried: Set<number>): boolean => name.some((w, i) => {
        if (tried.has(i) || !fits(t, w)) return false;
        tried.add(i);
        const other = taken.get(i);
        if (other !== undefined && !give(other, tried)) return false;
        taken.set(i, t);
        return true;
    });
    return typed.every((t) => give(t, new Set()));
}

function fitOf(typed: string, name: string): NameFit | null {
    const plain = typed.trim().toLowerCase();
    if (plain === '') return null;
    if (name.trim().toLowerCase() === plain || sameFullName(name, typed)) return 'exact';
    const t = wordsOf(typed);
    const n = wordsOf(name);
    const begins = (a: string, w: string): boolean => w.startsWith(a);
    if (t.length > 0 && eachFinds(t, n, begins)) return 'start';
    if (name.toLowerCase().includes(plain) || (t.length > 0 && n.join(' ').includes(t.join(' ')))) return 'inside';
    return t.length > 0 && eachFinds(t, n, (a, w) => begins(a, w) || nearlyBegins(a, w)) ? 'close' : null;
}

/** The best fit of the typed text with any of the names one person has. Null: it does not find them. */
export function nameFit(typed: string, names: readonly string[]): NameFit | null {
    const found = names.map((n) => fitOf(typed, n)).filter((f): f is NameFit => f !== null);
    return found.length === 0 ? null : found.reduce((a, b) => (fitRank(b) < fitRank(a) ? b : a));
}
