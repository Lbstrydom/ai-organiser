/**
 * How two ways of writing one person's name are compared: `Surname, First` and `First Surname`, accents, case, spacing, titles and the
 * additions an invite puts around a name. Pure. This is for MATCHING only: the key a person is stored under stays `sameNameKey`.
 */
const BRACKETED = /<[^<>]*>|\([^()]*\)|\[[^[\]]*\]|\{[^{}]*\}/g;
const TITLE = /^(?:(?:dr|mr|mrs|ms|mx|prof)\.?|(?:ir|ing)\.|miss|professor|sir)$/i;
const SUFFIX = /^(?:ph\.?d\.?|m\.?sc\.?|mba|jr\.?|sr\.?|ii|iii|iv)$/i;

/** The name as it is written for a person: additions and titles gone, `Surname, First` turned round, spaces single. */
export function displayName(raw: string): string {
    // Twice: a bracket inside a bracket.
    const bare = raw.replace(BRACKETED, ' ').replace(BRACKETED, ' ').split('|')[0].replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '');
    const parts = bare.split(',').map((p) => p.trim()).filter((p, i) => p !== '' && (i === 0 || !SUFFIX.test(p)));
    // A title may stand before the surname in `Dr. Surname, First`, so it goes before the parts are turned round.
    const untitled = parts.map((part) => { const w = part.split(' '); while (w.length > 1 && TITLE.test(w[0])) w.shift(); return w.join(' '); });
    const words = (untitled.length === 2 ? `${untitled[1]} ${untitled[0]}` : untitled.join(', ')).split(' ').filter((w) => w !== '');
    while (words.length > 1 && TITLE.test(words[0])) words.shift();
    while (words.length > 2 && SUFFIX.test(words[words.length - 1])) words.pop();
    return words.join(' ');
}

/** Without case, accents, dots and apostrophes. */
const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ø/g, 'o').replace(/ł/g, 'l').replace(/đ/g, 'd').replace(/æ/g, 'ae').replace(/['’.]/g, '');

/** The words of a name as compared; a hyphenated name is one word. */
export const nameWords = (name: string): string[] => fold(displayName(name)).split(' ').filter((w) => w !== '');

/** One person's full name written two ways: the same words in the same order (a hyphen is a space), or two or more words in another order. */
export function sameFullName(a: string, b: string): boolean {
    const x = nameWords(a);
    const y = nameWords(b);
    if (x.length === 0 || y.length === 0) return false;
    if (x.join(' ').replace(/-/g, ' ') === y.join(' ').replace(/-/g, ' ')) return true;
    const parts = (w: string[]): string => w.flatMap((p) => p.split('-')).sort().join(' ');
    return x.length > 1 && y.length > 1 && parts(x) === parts(y);
}

/** One letter added, left out or changed. */
function oneLetterApart(a: string, b: string): boolean {
    if (a === b || Math.abs(a.length - b.length) > 1) return false;
    let at = 0;
    while (at < a.length && a[at] === b[at]) at++;
    const rest = (s: string, skip: number): string => s.slice(at + skip);
    if (a.length === b.length) return rest(a, 1) === rest(b, 1);
    return a.length > b.length ? rest(a, 1) === rest(b, 0) : rest(a, 0) === rest(b, 1);
}

/** Nearly the same spelling: never a match, only a reason to ask. Very short names are left alone. */
export function nearName(a: string, b: string): boolean {
    const x = nameWords(a).join(' ');
    const y = nameWords(b).join(' ');
    return x.length >= 5 && y.length >= 5 && !sameFullName(a, b) && oneLetterApart(x, y);
}
