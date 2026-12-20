/**
 * "Is this name me?", the one answer for every reader that must leave the person out of a list of people. A name matches when it is one of the
 * person's own names. A one-word own name ("Alex") also covers a full name that starts with that word ("Alex Example"), unless two different people
 * in `crowd` (those present, those kept) share that first name: then neither can be told from the person and each is kept. (Action ownership
 * reads the other direction, a short heading for a full own name, in `ownerKindOf`; the two rules do not overlap.)
 */
/** Lower case, words kept apart (the people index drops the spaces, which would make a first word impossible to find). */
const normaliseName = (s: string): string => s.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');

const firstWord = (key: string): string => key.split(/\s+/)[0] ?? '';

export function ownNameMatcher(myNames: readonly string[], crowd: readonly string[]): (name: string) => boolean {
    const mine = new Set(myNames.map(normaliseName).filter((k) => k !== ''));
    const oneWord = new Set([...mine].filter((k) => !/\s/.test(k)));
    const sharing = new Map<string, Set<string>>();
    for (const n of crowd) {
        const key = normaliseName(n);
        const first = firstWord(key);
        if (key === '' || !oneWord.has(first)) continue;
        const set = sharing.get(first) ?? new Set<string>();
        set.add(key);
        sharing.set(first, set);
    }
    return (name) => {
        const key = normaliseName(name);
        if (key === '') return false;
        if (mine.has(key)) return true;
        const first = firstWord(key);
        return key !== first && oneWord.has(first) && (sharing.get(first)?.size ?? 0) <= 1;
    };
}
