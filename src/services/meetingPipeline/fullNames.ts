/**
 * One person, one name: a first name becomes the full name of the one person at the meeting who has it. Two full names with one first
 * name: nothing changes, since which one is meant is not known. Pure.
 */
import type { SettledMinutes } from '../minutes/minutesEvidence';

/** First names that are also ordinary words or months: never changed inside a sentence */
const WORDS = new Set(['will', 'may', 'june', 'april', 'august', 'mark', 'art', 'bill', 'march', 'summer', 'grace', 'hope', 'rose', 'frank', 'max', 'sue', 'pat', 'rich', 'chase', 'page', 'drew']);
const parts = (name: string): string[] => name.trim().split(/\s+/);

/**
 * Left as written: a quotation, a link, code, and any run of signs that holds an address, a path or a file name ("@", a slash, an
 * underscore, or a dot with letters right after it). Split with its group, so every second piece is one of these.
 */
const KEPT = /("[^"]*"|“[^”]*”|\[\[[^\]]*\]\]|\]\([^)]*\)|`[^`]*`|\S*(?:[@/\\_]|\.(?=\p{L}{2}))\S*)/u;
const SURNAME = /^\s+(?:(?:van|von|de|der|den|du|da|di|le|la|al|bin)\s+)*\p{Lu}/u;
/** A file name of several words that starts here: "Anna notes.docx" */
const FILE = /^(?:\s+[\p{L}\p{N}-]+){0,4}\.(?:docx?|pptx?|xlsx?|pdf|md|csv|txt|png|jpe?g|mp3|mp4|m4a)\b/iu;

/** First name (lower case) to the one full name; `known` are the people of the meeting and the person's own names */
export function fullNameMap(known: readonly string[]): ReadonlyMap<string, string> {
    const found = new Map<string, string | null>();
    for (const name of known) {
        const words = parts(name);
        if (words.length < 2 || /^(?:speaker|participant|guest|voice)\b/i.test(name) || /[,&@()]/.test(name)) continue;
        const first = words[0].toLowerCase();
        const was = found.get(first);
        if (was === undefined) found.set(first, words.join(' '));
        else if (was !== null && was.toLowerCase() !== words.join(' ').toLowerCase()) found.set(first, null);
    }
    return new Map([...found].flatMap(([k, v]) => (v === null ? [] : [[k, v] as const])));
}

/** A name field, which may hold several people */
export function wholeName(value: string, map: ReadonlyMap<string, string>): string {
    return value.split(/(\s*(?:,|&|\/|\band\b)\s*)/).map((p) => map.get(p.trim().toLowerCase()) ?? p).join('');
}

/** Each name once, as its full name */
export function wholeNames(names: readonly string[], map: ReadonlyMap<string, string>): string[] {
    const out: string[] = [];
    for (const n of names.map((x) => wholeName(x, map))) if (!out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n);
    return out;
}

/** A sentence: a first name standing as a name, not before a surname, not an ordinary word, not inside a quotation, a link or an address */
export function wholeInText(text: string, map: ReadonlyMap<string, string>): string {
    if (map.size === 0) return text;
    return text.split(KEPT).map((piece, i, all) => (i % 2 === 1 ? piece : piece.replace(/(?<![\p{L}\p{N}-])\p{Lu}[\p{L}\p{M}-]*(?![\p{L}\p{N}-])/gu, (word: string, at: number) => {
        const full = map.get(word.toLowerCase());
        if (!full || WORDS.has(word.toLowerCase())) return word;
        // Before a surname (with its particles), or in the name of a file: not a bare first name
        const after = piece.slice(at + word.length);
        return SURNAME.test(after) || FILE.test(after + (all[i + 1] ?? '')) ? word : full;
    }))).join('');
}

interface Named { text: string; owner?: string }

/** The reading with every name in full; quotes and evidence keep the words as they were said */
export function wholeSettled(settled: SettledMinutes, map: ReadonlyMap<string, string>): SettledMinutes {
    if (map.size === 0) return settled;
    const one = <T extends Named>(x: T): T => ({ ...x, text: wholeInText(x.text, map), ...(x.owner ? { owner: wholeName(x.owner, map) } : {}) });
    const { json, apart } = settled;
    return {
        ...settled,
        json: { ...json, actions: json.actions.map(one), decisions: json.decisions.map(one), notable_points: json.notable_points.map(one), open_questions: json.open_questions.map(one), risks: json.risks.map(one) },
        apart: { small: apart.small.map(one), proposed: apart.proposed.map(one), dropped: apart.dropped.map(one), open: apart.open.map(one), later: apart.later.map(one), ...(apart.told ? { told: apart.told.map(one) } : {}) },
    };
}

/** The participants of the minutes call, one a line, each person once and in full. `myNames` null: left as it is. */
export function inFull(raw: string, myNames: readonly string[] | null | undefined, people: readonly string[] = []): string {
    if (myNames === null) return raw;
    const names = raw.split('\n').filter((n) => n !== '');
    const here = [...names, ...(myNames ?? [])];
    // The people list only for someone of the meeting whose full name the meeting does not give
    const given = new Set(here.filter((n) => parts(n).length > 1).map((n) => parts(n)[0].toLowerCase()));
    const listed = fullNameMap(people.filter((n) => !given.has(parts(n)[0].toLowerCase())));
    const meeting = fullNameMap(here);
    return wholeNames(names, new Map([...listed, ...meeting])).join('\n');
}
