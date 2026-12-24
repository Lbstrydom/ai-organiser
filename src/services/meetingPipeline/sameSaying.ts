/**
 * Whether two lines of a meeting note say one thing (pure). Strict on purpose: a line taken for another one is not shown or not listed,
 * so only the same words count, or a line of four or more words of substance that the other holds entirely, with its figures, its names
 * and its negation. One differing word, such as approved against rejected, makes two lines.
 */
/** Words that change nothing when left out. Words of direction and place are not among them: on is not off, to is not from. */
const COMMON = new Set(['the', 'a', 'an', 'and', 'that', 'this', 'is', 'are', 'was', 'were', 'be', 'will', 'has', 'have', 'its', 'their', 'them', 'they']);
/** Kept and compared, but too small to count towards the four words two lines must share */
const SMALL = new Set(['of', 'to', 'in', 'on', 'at', 'by', 'or', 'as', 'it', 'we', 'up', 'for', 'with', 'from', 'into', 'than', 'then', 'all', 'who', 'what', 'how', 'off', 'out']);
const NEGATION = new Set(['not', 'no', 'never', 'without', 'none', 'nor', 'cannot', 'neither']);
/** What a line carries besides what it says: its time, its fields, its block id, its bold */
const bare = (text: string): string => text.replace(/\s*\[(?:due|at):: [^\]]*\]/g, '').replace(/\s*\^[\w-]+\s*$/, '').replace(/\s*\((?:\d+:)?\d{1,2}:\d{2}\)\s*$/, '').replace(/\*\*/g, '').trim();
// "Don't" says "not"
const tokens = (text: string): string[] => bare(text).replace(/n['’]t\b/gi, ' not').match(/[\p{L}\p{N}]+/gu) ?? [];

/** The words as written, for an exact match */
export const sayingKey = (text: string): string => tokens(text).map((w) => w.toLowerCase()).join(' ');

/** "scored", "scoring" and "scores" are one word; anything more is another */
const stem = (w: string): string => (w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, '') : w);

export function sameSaying(a: string, b: string): boolean {
    if (sayingKey(a) === sayingKey(b)) return sayingKey(a) !== '';
    const read = (text: string): { order: string[]; substance: Set<string>; marked: Set<string>; negated: boolean; all: Set<string> } => {
        const words = tokens(text);
        const lower = words.map((w) => w.toLowerCase());
        return {
            order: lower.filter((w) => w.length >= 2 && !COMMON.has(w) && !NEGATION.has(w)).map(stem),
            substance: new Set(lower.filter((w) => w.length >= 2 && !COMMON.has(w) && !SMALL.has(w) && !NEGATION.has(w)).map(stem)),
            // Figures, and names: a capital anywhere but on the first word
            marked: new Set(words.filter((w, i) => /\p{N}/u.test(w) || (i > 0 && /^\p{Lu}/u.test(w))).map((w) => stem(w.toLowerCase()))),
            negated: lower.some((w) => NEGATION.has(w)),
            all: new Set(lower.map(stem)),
        };
    };
    const x = read(a);
    const y = read(b);
    const [few, many] = x.substance.size <= y.substance.size ? [x, y] : [y, x];
    // In the same order too: "from Anna to Ben" is not "from Ben to Anna"
    let at = 0;
    const inOrder = few.order.every((w) => { at = many.order.indexOf(w, at) + 1; return at > 0; });
    return few.substance.size >= 4 && few.negated === many.negated && inOrder && [...few.marked].every((w) => many.all.has(w));
}

/** The rows with later tellings of an earlier one left out; the fuller of two is the one kept, in the first one's place */
export function onceEach<T>(rows: readonly T[], textOf: (row: T) => string): T[] {
    const out: T[] = [];
    for (const row of rows) {
        const i = out.findIndex((o) => sameSaying(textOf(o), textOf(row)));
        if (i < 0) out.push(row);
        else if (textOf(row).length > textOf(out[i]).length) out[i] = row;
    }
    return out;
}
