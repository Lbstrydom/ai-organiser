/**
 * New names for the speakers of a finished note, without reading the meeting again (pure). The summary names people only by the names its
 * speakers had when it was made ("Speaker 2", or a name given then), so a note whose only change is the speakers' names is the same note
 * with those names put right: each old name becomes the new one, as a whole word, in the plugin's own blocks (the glance and the minutes)
 * and in the brief it was written with. The actions are left to the move that already exists for them. No model call.
 */
import { DECISIONS_CLOSE, DECISIONS_OPEN, GLANCE_CLOSE, GLANCE_OPEN, MINUTES_CLOSE, MINUTES_OPEN, VOICE_CLOSE, VOICE_OPEN } from '../meetingNoteFormat';
import { secondsOf } from '../meetingFunctions';
import { blockSpan } from '../meetingNoteWriter';
import { isStoredExecBrief } from '../execBrief';
import type { ExecBriefV1 } from '../execBriefShape';
import { isGenericSpeaker } from '../speakerLabels';
import type { FiledNames } from './relabelActions';
import type { CorrectionRule } from '../transcriptCorrections';
import { escapeRegExp } from '../../../utils/smallHelpers';

export interface Rename { from: string; to: string }

/** The names a speaker label had when the note was written: the newest it was filed under, else the label itself (a speaker left unnamed) */
export function writtenNames(labels: readonly { label: string }[], filed: FiledNames): Array<{ label: string; name: string }> {
    return labels.map(({ label }) => {
        const names = isGenericSpeaker(label) ? filed.find((f) => f.label === label)?.names ?? [] : [];
        return { label, name: names.length > 0 ? names[names.length - 1] : label };
    });
}

/** First names that are also words a summary uses (months, days, verbs, nouns): such a first name alone is never changed */
const WORD_TOO = /^(?:january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|will|mark|bill|grace|rose|hope|faith|joy|sky|art|max|sue|pat|frank|chase|dawn|eve|faye|gene|guy|harmony|ivy|jack|jay|jean|jewel|lily|miles|penny|pearl|ray|rich|robin|sandy|summer|autumn|amber|august|clay|crystal|destiny|dean|drew|earl|ella|ford|glen|hunter|iris|ken|lane|lee|neil|norm|page|reed|rocky|rusty|scott|skip|sterling|taylor|tucker|victor|wade|wolf|young|don|ben|carol|holly|olive|ruby|sage|star|storm|violet|win|bud|cliff|dale|dell|gay|gale|ned|lance|nick|bob|matt)$/i;

const firstWord = (name: string): string => name.trim().split(/\s+/)[0] ?? '';

export const wordIn = (word: string, name: string): boolean => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(word)}(?![\\p{L}\\p{M}\\p{N}])`, 'u').test(name);

/**
 * What changes, from the names the note was written with to the names now, by speaker label. A full name that changes its first word changes
 * that first word alone too ("Anna" for "Anna Berg"), when no other person of the meeting (a speaker before or now, or one present: `present`)
 * has that word in their name. Null when it cannot be said which new name an old one is: two speakers had one name, or an old name is part of
 * another person's name ("Kim" and "Kim Ash"), so a line about the other one would change too.
 */
export function renamesOf(before: readonly { label: string; name: string }[], after: readonly { label: string; name: string }[], present: readonly string[] = []): Rename[] | null {
    const out: Array<Rename & { labels: string[] }> = [];
    for (const { label, name } of after) {
        const from = (before.find((b) => b.label === label)?.name ?? label).trim();
        const to = name.trim();
        if (from === '' || to === '' || from === to) continue;
        const same = out.find((r) => r.from === from);
        if (same && same.to !== to) return null;
        // One old name for two speakers, of whom only one is renamed: which of them a line is about cannot be told
        if (before.filter((b) => b.name.trim() === from).length > 1) return null;
        if (same) same.labels.push(label); else out.push({ from, to, labels: [label] });
    }
    // Every other person of the meeting: the speakers of other labels, before and now, and whoever is present but not the new name itself
    // (one present under the old name is somebody else, who keeps it)
    const others = (r: Rename & { labels: string[] }): string[] => [
        ...before.filter((b) => !r.labels.includes(b.label)).map((b) => b.name), ...after.filter((a) => !r.labels.includes(a.label)).map((a) => a.name), ...present,
    ].map((n) => n.trim()).filter((n) => n !== r.to && n !== '');
    if (out.some((r) => others(r).some((n) => wordIn(r.from, n)))) return null;
    const firsts: Rename[] = [];
    for (const r of out) {
        const [f, t] = [firstWord(r.from), firstWord(r.to)];
        if (isGenericSpeaker(r.from) || f === r.from || f === t || f.length < 2 || out.some((o) => o.from === f)) continue;
        // The first name alone is changed only when no other person of the meeting has that word in their name, and it is no word of its
        // own ("May", "Will", "Mark"): the minutes may say "due in May" or open a question with "Will"
        if (WORD_TOO.test(f)) continue;
        if (others(r).some((n) => wordIn(f, n))) continue;
        firsts.push({ from: f, to: t });
    }
    return [...out.map(({ from, to }) => ({ from, to })), ...firsts];
}


/** Every old name as a whole word replaced by its new one, all at once (two speakers who swap names swap) */
export function renameText(text: string, renames: readonly Rename[]): string {
    if (renames.length === 0) return text;
    const byFrom = new Map(renames.map((r) => [r.from, r.to]));
    const pattern = [...byFrom.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
    return text.replace(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${pattern})(?![\\p{L}\\p{M}\\p{N}])`, 'gu'), (m, offset: number) => {
        const to = byFrom.get(m) ?? m;
        return standsInFull(text, offset, m, to) ? m : to;
    });
}

const wordGoesOn = /^[\p{L}\p{M}\p{N}]/u;
const wordBefore = /[\p{L}\p{M}\p{N}]$/u;

/** Whether the old name found at `at` is already part of the new one there ("Anna" inside "Anna Berg"), so it is not doubled */
export function standsInFull(text: string, at: number, from: string, to: string): boolean {
    for (let i = to.indexOf(from); i >= 0 && to !== from; i = to.indexOf(from, i + 1)) if (at >= i && text.startsWith(to, at - i) && !wordBefore.test(text.slice(0, at - i)) && !wordGoesOn.test(text.slice(at - i + to.length))) return true;
    return false;
}

/** A first name, or a whole earlier one, that is also a word of its own ("May", "Will"): in running words it is never changed */
export const isWordToo = (name: string): boolean => WORD_TOO.test(name);

const OWNED: ReadonlyArray<readonly [string, string]> = [[GLANCE_OPEN, GLANCE_CLOSE], [VOICE_OPEN, VOICE_CLOSE], [MINUTES_OPEN, MINUTES_CLOSE], [DECISIONS_OPEN, DECISIONS_CLOSE]];

/**
 * The note with the names put right in its owned blocks only, and the glance block marked with `writeId`, the write that changes it. The
 * marker lines keep their words; the person's own text and the actions, outside the blocks, are not touched. Null: the note has no glance block.
 */
export function renamedNote(note: string, renames: readonly Rename[], writeId: string): string | null {
    if (blockSpan(note, GLANCE_OPEN, GLANCE_CLOSE) === null) return null;
    let out = note;
    for (const [open, close] of OWNED) {
        const span = blockSpan(out, open, close);
        if (!span) continue;
        const block = out.slice(span.start, span.end).split('\n').map((line) => {
            if (line.startsWith(GLANCE_OPEN)) return line.replace(/ write=[\w-]+/, ` write=${writeId}`);
            return line.startsWith('<!--') ? line : renameText(line, renames);
        }).join('\n');
        out = out.slice(0, span.start) + block + out.slice(span.end);
    }
    return out;
}

/** A name without what only its writing differs in: accents, capitals, spaces and punctuation */
const bare = (name: string): string => name.normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

/**
 * Whether `old` is surely the same person's name as `now`: written otherwise, or the person's own recorded correction ("John -> Jon") makes
 * it so. Another name is no proof of anything: a label may have stood for somebody else when the meeting was named before.
 */
export function sameSpelt(old: string, now: string, rules: readonly CorrectionRule[]): boolean {
    const corrected = rules.reduce((t, r) => t.replace(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(r.from)}(?![\\p{L}\\p{M}\\p{N}])`, 'giu'), () => r.to), old.normalize('NFC'));
    return bare(old) === bare(now) || bare(corrected) === bare(now);
}

/** Who else was at the meeting, without a shorter writing of a speaker's own present name */
export const othersThere = (there: readonly string[], speakers: readonly { name: string }[]): string[] =>
    there.filter((n) => n.trim() !== '' && !isGenericSpeaker(n) && !speakers.some((s) => wordIn(n.trim(), s.name)));

/**
 * The names speakers of this meeting had before, each with the name its speaker has now. One that could be somebody else's is left out,
 * and one that is part of the present name ("Anna" of "Anna Berg"), so that putting names in can be done again and changes nothing.
 */
export function earlierNames(after: readonly { label: string; name: string }[], filed: FiledNames, present: readonly string[], rules: readonly CorrectionRule[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const { label, name } of after) {
        for (const old of filed.find((f) => f.label === label)?.names ?? []) {
            if (isGenericSpeaker(old) || old === name || isGenericSpeaker(name) || !sameSpelt(old, name, rules)) continue;
            const before = after.map((a) => (a.label === label ? { label, name: old } : a));
            // A name the present one only makes longer is not wrong: it stays as written, and nothing is offered for it
            for (const r of renamesOf(before, after, present) ?? []) if (!wordIn(r.from, r.to)) out.set(r.from, r.to);
        }
    }
    return out;
}

/** The labels of speakers who have a name now, put right in the plugin's own blocks */
export function namedBlocks(note: string, named: ReadonlyMap<string, string>): string {
    const renames = [...named].map(([from, to]) => ({ from, to }));
    let out = note;
    for (const [open, close] of OWNED) {
        const span = blockSpan(out, open, close);
        if (!span) continue;
        const block = out.slice(span.start, span.end).split('\n').map((line) => (line.startsWith('<!--') ? line : renameText(line, renames))).join('\n');
        out = out.slice(0, span.start) + block + out.slice(span.end);
    }
    return out;
}

/**
 * Whether every one of `names` stands in the note's owned blocks, as a whole word. A person named now whom the summary does not mention at
 * all (someone who was there and never named, or named for the first time) cannot be put in by a change of names: only a new reading can.
 */
export function namesShown(note: string, names: readonly string[]): boolean {
    const blocks = OWNED.map(([open, close]) => { const span = blockSpan(note, open, close); return span ? note.slice(span.start, span.end) : ''; }).join('\n');
    return names.every((n) => {
        const name = n.trim();
        return name === '' || new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{M}\\p{N}])`, 'u').test(blocks);
    });
}

/** The fields of a line of a brief where the model may have written "a speaker" for somebody who had no name */
const SAYS_WHO = ['lead', 'text', 'q', 'what'] as const;
const A_SPEAKER = /(?<![\p{L}\p{N}])[Aa] speaker(?![\p{L}\p{N}])/gu;
/** Only a line that opens by telling what its speaker said is named. Anywhere else "a speaker" may be somebody else, or a thing. */
const TELLS = /^A speaker (?:said|says|asked|asks|noted|added|explained|reported|suggested|proposed|argued|mentioned|stated|raised|wondered|warned|thought|wanted|offered|confirmed|agreed)(?![\p{L}\p{N}])/u;

/** A line that said "a speaker", as it was and with the name put there */
export type Naming = ReadonlyArray<readonly [string, string]>;

/**
 * A line written while a speaker had no name says "a speaker". The name goes there when the transcript line it rests on (`at`) is that
 * speaker's and the line says it once: with two, which is which cannot be told, and the words stay as they are.
 */
export function speakersNamed(brief: ExecBriefV1, lines: ReadonlyArray<{ at: number; speaker?: string }>, renames: readonly Rename[]): Naming[] {
    const newName = new Map(renames.filter((r) => isGenericSpeaker(r.from)).map((r) => [r.from, r.to]));
    const speakersAt = new Map<number, Set<string>>();
    for (const l of lines) speakersAt.set(l.at, (speakersAt.get(l.at) ?? new Set()).add(l.speaker ?? ''));
    const out: Naming[] = [];
    // Words that some line keeps: the names are put in by text, so the same words must not be renamed anywhere
    const kept = new Set<string>();
    const put = new Map<string, string>();
    const unclear = new Set<string>();
    const walk = (v: unknown): void => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (typeof v !== 'object' || v === null) return;
        const line = v as Record<string, unknown>;
        const at = typeof line.at === 'string' ? secondsOf(line.at) : null;
        const there = at === null ? [] : [...speakersAt.get(at) ?? []];
        const name = there.length === 1 ? newName.get(there[0]) : undefined;
        const fields = SAYS_WHO.flatMap((k) => (typeof line[k] === 'string' && line[k] !== '' ? [line[k]] : []));
        if (name !== undefined && fields.reduce((n, f) => n + (f.match(A_SPEAKER)?.length ?? 0), 0) === 1 && fields.some((f) => TELLS.test(f))) {
            const naming = fields.map((f) => [f, f.replace(A_SPEAKER, () => name)] as const);
            for (const [from, to] of naming) { if ((put.get(from) ?? to) !== to) unclear.add(from); put.set(from, to); }
            out.push(naming);
        } else {
            fields.filter((f) => f.match(A_SPEAKER)).forEach((f) => kept.add(f));
        }
        Object.values(line).forEach(walk);
    };
    walk(brief);
    // The note is changed by the words of a line, so words that also stand inside a longer line are left
    const all: string[] = [];
    const gather = (v: unknown): void => { if (typeof v === 'string') all.push(v); else if (typeof v === 'object' && v !== null) Object.values(v).forEach(gather); };
    gather(brief);
    const inside = (from: string): boolean => all.some((s) => s !== from && s.includes(from));
    return out.filter((n) => n.every(([from, to]) => from === to || (!kept.has(from) && !unclear.has(from) && !inside(from))));
}

const swapped = (text: string, pairs: Naming): string => pairs.reduce((t, [from, to]) => t.split(from).join(to), text);

/** The namings in the plugin's own blocks: in each line that holds all of one line's words */
export function noteWithSpeakers(note: string, namings: readonly Naming[]): string {
    let out = note;
    for (const [open, close] of OWNED) {
        const span = blockSpan(out, open, close);
        if (!span) continue;
        const block = out.slice(span.start, span.end).split('\n').map((line) => namings.reduce((l, n) => (n.every(([from]) => l.includes(from)) ? swapped(l, n) : l), line)).join('\n');
        out = out.slice(0, span.start) + block + out.slice(span.end);
    }
    return out;
}

/** The namings in the brief itself, so that a later rewrite from it keeps them */
export function briefWithSpeakers(brief: ExecBriefV1, namings: readonly Naming[]): ExecBriefV1 | null {
    const byText = new Map(namings.flat().filter(([from, to]) => from !== to));
    const walk = (v: unknown): unknown => {
        if (typeof v === 'string') return byText.get(v) ?? v;
        if (Array.isArray(v)) return v.map(walk);
        if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
        return v;
    };
    const out = walk(brief);
    return isStoredExecBrief(out) ? out : null;
}

/** Keys of a brief whose values are no words of the meeting */
const NOT_WORDS: ReadonlySet<string> = new Set(['id', 'ids', 'by', 'heard', 'v', 'emphasis', 'at', 'kind']);

/** The brief a note was written with, with the names put right in every line of it; null when the result is no valid brief */
export function renamedBrief(brief: ExecBriefV1, renames: readonly Rename[]): ExecBriefV1 | null {
    const walk = (v: unknown, key = ''): unknown => {
        if (NOT_WORDS.has(key)) return v;
        if (typeof v === 'string') return renameText(v, renames);
        if (Array.isArray(v)) return v.map((x) => walk(x));
        if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
        return v;
    };
    const out = walk(brief);
    return isStoredExecBrief(out) ? out : null;
}
