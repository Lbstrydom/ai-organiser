/** Which lines a search of the settings shows. Pure; what can be found is gathered in `settingsFinder.ts`. */

/** How many lines a search shows before "Show all". */
export const FIRST_LINES = 10;

export interface SearchEntry {
    readonly name: string;
    /** Set when the line is one row of a page, not the page or a feature. */
    readonly row?: string;
    /** Where it stands, shown under the name. */
    readonly where: string;
    /** What else can be searched for it. */
    readonly texts: readonly string[];
    /** Texts that count one by one, because words scattered over them mean nothing. */
    readonly loose?: readonly string[];
}

const words = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/** How near the name is to what was typed: the same, its start, a whole word of it, or none of these. */
function closeness(name: string, query: string): number {
    const typed = words(query).join(' ');
    const said = words(name).join(' ');
    if (said === typed) return 0;
    if (said.startsWith(typed)) return 1;
    return ` ${said.replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${typed} `) ? 2 : 3;
}

/** Every word of the query, or another word for it, appears somewhere in the texts. */
export function matchesQuery(texts: readonly string[], query: string, synonyms: Readonly<Record<string, readonly string[]>> = {}): boolean {
    const hay = texts.join(' \n ').toLowerCase();
    return words(query).every((word) => hay.includes(word) || (Object.hasOwn(synonyms, word) && synonyms[word].some((other) => hay.includes(other))));
}

/** Names with every word first, then names with another word for it, then what only describes it. `named`: something is called what the person typed. */
export function findLines<E extends SearchEntry>(entries: readonly E[], query: string, synonyms: Readonly<Record<string, readonly string[]>> = {}): { lines: E[]; named: boolean } {
    const rank = (entry: E): number => {
        if (matchesQuery([entry.name], query)) return 0;
        if (matchesQuery([entry.name], query, synonyms)) return 1;
        if (matchesQuery([entry.name, entry.where, ...entry.texts], query, synonyms)) return 2;
        // One or two letters are in nearly every text: that is not a search yet.
        return query.trim().length > 2 && entry.loose?.some((text) => matchesQuery([entry.name, text], query)) ? 3 : 4;
    };
    const found = entries.map((entry) => ({ entry, rank: rank(entry) })).filter((x) => x.rank < 4)
        .map((x) => ({ ...x, near: closeness(x.entry.name, query), isRow: x.entry.row ? 1 : 0 }))
        .sort((a, b) => a.rank - b.rank || a.near - b.near || a.isRow - b.isRow);
    return { lines: found.map((x) => x.entry), named: found[0]?.rank === 0 };
}

/** The names that a row, or a text that starts with the name of a row, had before. */
export function namesBefore(renamed: readonly { now: string; was: string }[], text: string): string {
    return renamed.filter(({ now }) => text === now || text.startsWith(`${now} `)).map(({ was }) => was).join(', ');
}

/** Settings that the app decides now, by their old names; not beside a setting that has this name today. */
export function goneLines<G extends { was: string }>(gone: readonly G[], query: string, named: boolean): G[] {
    return named || query.trim().length < 3 ? [] : gone.filter((line) => matchesQuery([line.was], query));
}
