/**
 * The brief layout of a meeting note: what it holds and where each item has its home. Pure; no Obsidian import.
 *
 * The model fills sections and never names them. Every heading comes from {@link BRIEF_HEADING}, and every item gets its home from one
 * exhaustive table, {@link KIND_SECTION}, so a new kind does not compile until it is placed. The one call of the brief returns ids and
 * short bullets only ({@link BriefReply}); code checks every bullet and places every item. Without a reply (the call failed, or did not
 * fit) the same code makes the brief from the items alone, so a note is always written.
 *
 * Each matter is shown once: every row has exactly one home, and {@link buildBrief} refuses a placement that loses or repeats one.
 */
import { err, ok, type Result } from '../../core/result';
import type { NotedLater, SettledMinutes } from '../minutes/minutesEvidence';
import type { Figure, GlanceOption } from './glanceSections';
import { isSafeText } from './glanceSections';
import { dayName, documentsLine, minutesRows, whoWasThere, type FunctionRow } from './leanMinutes';
import { agendaOutcomes, clausePoint, secondsOf, type AgendaStatus, type EntryKind } from './meetingFunctions';
import { ownerHeading, plainLine } from './meetingNoteFormat';
import {
    amountCountOf, clauseAt, holdsInOrder, isHedge, labelDirection, lineWordsOf, joinDirection, quantitiesOf, readValue, sameWord, subjectCovered, subjectWordsOf,
} from './execBriefFigure';
import { matterWordsOf, numbersWithUnits, unitsAgree } from './heldTalk';
import { BRIEF_HEADING, DEFAULT_EMPHASIS, LEVELS_BOUNDS, OPTIONS_LABEL, WORTH_KNOWING_MAX, YOUR_MOVE_PREFIX, topIds, type BriefEmphasis, type ExecBriefV1, type Line, type SectionId } from './execBriefShape';
import { isRecord } from '../../utils/typeGuards';

export { BRIEF_HEADING, DEFAULT_EMPHASIS, WORTH_KNOWING_MAX, topIds, type BriefEmphasis, type ExecBriefV1, type Line, type SectionId };

// ---- the vocabulary ------------------------------------------------------------------------------------------------------------


/**
 * The home of every kind of item. `worth`: Worth knowing while there is room (a capped section), else the detail's "Also discussed".
 * `detail`: the detailed minutes, under the kind's own subheading.
 */
export const KIND_SECTION: Readonly<Record<EntryKind, SectionId>> = {
    decision: 'decided', announced: 'decided',
    question: 'open', risk: 'open', proposed: 'open', later: 'open',
    action: 'next',
    next: 'worth', told: 'worth', 'inform-point': 'worth', 'consult-point': 'worth',
    small: 'detail', dropped: 'detail',
};


/** The bounds of the reply and of the stored brief; the parser and the stored validator enforce them again. */
export const BRIEF_BOUNDS = {
    title: 80, bullets: 2, bulletChars: 160, bulletIds: 4, worth: WORTH_KNOWING_MAX, figures: 4,
    options: { min: 2, max: 3, name: 60, prosCons: 3, chars: 120 },
    /** The words of an action named in "Added …, on "…"" */
    actionRef: 60,
    /** Characters of one line the brief stores; an item's own text is never cut */
    line: 4000,
} as const;

/**
 * The label of an item in its section: the type that tags and callout colours carried before. A decision the meeting was told about
 * has none: it stands in Decided after those made here, and a label would only say how the reading sorted it.
 */
export const ITEM_LABEL: Partial<Record<EntryKind, string>> = { risk: 'Risk', proposed: 'Not agreed', later: 'Put off', next: 'Next meeting' };

/** The outcome of an agenda point as Detailed minutes write it. "No record" and "not covered" are never written. */
const STATUS_WORD: Readonly<Record<AgendaStatus, string>> = { decided: 'decided', action: 'action', later: 'put off', open: 'open', discussed: 'discussed', none: 'not reached' };
/** Only a decision or an action covers an agenda point: what was put off is still to cover. */
const COVERS: ReadonlySet<AgendaStatus> = new Set(['decided', 'action']);

// ---- the contract --------------------------------------------------------------------------------------------------------------

/** One checked item. Ids are unique per reading (A1…, D1…, Q1…, P1…, N1…, R1…, S1…, O1…, W1…, T1…); text is one plain line, never empty. */
export interface Row {
    id: string; kind: EntryKind; text: string;
    at?: string; agenda?: number; owner?: string;
    /** Told whole by another row: rendered nowhere, counted for the agenda only */
    twice?: true;
    /** " · added 18 Dec" (words found only in the person's notes), shown behind the line wherever it stands */
    mark?: string;
    /** What was put off: why, when the reading gave a reason. The text then ends ": <reason>", shown as " (<reason>)" */
    reason?: string;
}
/** A later note of the person: `about` is any row id, actions included */
export type Later = NotedLater;

/** What the brief is made from: the checked reading, never the transcript. */
export interface BriefInput {
    /** Every row, actions included */
    rows: readonly Row[];
    /** The person's later notes, unfiltered */
    later: readonly Later[];
    /** The agenda points read for this meeting ([] = none) */
    agenda: readonly string[];
    header: { attendees: string[]; apologies: string[]; documents: string[] };
    /** The "Check these" markdown the minutes already make, or '' */
    checks: string;
    /** How the meeting went (the classic minutes' line), or ''; never shown in a brief, whose stored `detail.shape` is always '' */
    shape: string;
    /** The reader's names */
    reader: readonly string[];
    /** What the talk was (`ExecBriefV1.heard`), kept with the brief */
    heard?: string;
}

export interface BriefBullet { kind: 'upshot' | 'blocking'; text: string; ids: string[] }
/** The provider's reply after the parser: only ids that exist in the rows; everything else dropped and counted. */
export interface BriefReply {
    title?: string;
    bullets: BriefBullet[];
    worth: string[];
    figures: Figure[];
    options: GlanceOption[];
    dropped: number;
}



// ---- the input ---------------------------------------------------------------------------------------------------------------

/** The brief's input from a checked reading and the parts its minutes made (`checks`, `shape`, `documents`). */
export function briefInputOf(settled: SettledMinutes, parts: { checks: string; shape: string; documents: readonly string[] }, agenda: readonly string[], reader: readonly string[]): BriefInput {
    // What was put off, with its reason: the deferred item whose words and reason the row reads as ("X: reason", as the reading set it
    // apart), never the one at the same place. A row that is no deferred item of this reading (one a remake carried) has its own words.
    const deferred = (settled.json.deferred_items ?? []).flatMap((d) => (typeof d.reason === 'string' && d.reason.trim() !== ''
        ? [{ row: plainLine(`${String(d.text ?? '').replace(/[.\s]+$/, '')}: ${d.reason}`), reason: plainLine(d.reason) }] : []));
    const reasonOf = (r: { id: string; kind: EntryKind; text: string }): string => {
        if (r.kind !== 'later') return '';
        const row = plainLine(r.text);
        return deferred.find((d) => d.row === row)?.reason ?? '';
    };
    const rows: Row[] = minutesRows(settled).map((r: FunctionRow & { id: string; mark?: string }) => ({
        ...(reasonOf(r) !== '' ? { reason: reasonOf(r) } : {}),
        id: r.id, kind: r.kind, text: r.text,
        ...(r.at ? { at: r.at } : {}), ...(r.agenda !== undefined ? { agenda: r.agenda } : {}), ...(r.owner ? { owner: r.owner } : {}),
        ...(r.twice ? { twice: true as const } : {}), ...(r.mark ? { mark: r.mark } : {}),
    }));
    const who = whoWasThere(settled.json);
    return {
        rows, later: Array.isArray(settled.noted) ? [...settled.noted] : [], agenda: [...agenda],
        header: { attendees: who.attendees, apologies: who.apologies, documents: [...parts.documents] },
        checks: parts.checks, shape: parts.shape, reader: [...reader],
    };
}

// ---- the decisions -------------------------------------------------------------------------------------------------------------

const labelOf = (r: Row, reader: readonly string[]): string | undefined => {
    if (r.kind === 'told') return r.owner ? `For ${ownerHeading(r.owner, reader)}` : undefined;
    if (r.kind === 'small') { const who = r.owner ? ownerHeading(r.owner, reader) : 'Unassigned'; return who === 'Unassigned' ? undefined : who; }
    return ITEM_LABEL[r.kind];
};

/** The text without an owned-block marker, taken out until none is left (taking one out can join another) */
const withoutMarkers = (text: string): string => {
    let t = text;
    for (let before = ''; before !== t;) { before = t; t = t.replace(/<!--|-->/g, ''); }
    return t;
};

/**
 * Words as the stored brief keeps them, under the rules its validator checks (`plain`): one trimmed line with no owned-block marker and
 * no block id, at most `BRIEF_BOUNDS.line` characters. Markers are taken out until none is left (taking one out can join another), and
 * a block id loses its caret, so the words still read.
 */
export function storable(text: string): string {
    let t = plainLine(text);
    for (let before = ''; before !== t;) { before = t; t = withoutMarkers(t).replace(/\^aio-/g, 'aio-'); }
    t = t.replace(/\s+/g, ' ').trim();
    return t.length <= BRIEF_BOUNDS.line ? t : shortText(t, BRIEF_BOUNDS.line);
}

/** "X: reason" as "X (reason)": the reason behind a colon reads as a second label */
const withReason = (r: Row): string => {
    const reason = r.reason === undefined ? '' : plainLine(r.reason);
    const text = plainLine(r.text);
    if (reason === '' || !text.endsWith(`: ${reason}`)) return r.text;
    const said = reason.replace(/[.\s]+$/, '');
    return said === '' ? r.text : `${text.slice(0, -(reason.length + 2))} (${said})`;
};

/** `at` only when it reads as a time: a model may write "around noon", and one such value would make the whole brief unusable */
const lineOf = (r: Row, reader: readonly string[]): Line => {
    const label = labelOf(r, reader);
    const kept = label === undefined ? '' : storable(label);
    return { id: r.id, ...(kept !== '' ? { label: kept } : {}), text: storable(`${withReason(r)}${r.mark ?? ''}`), ...(r.at && secondsOf(r.at) !== null ? { at: r.at } : {}) };
};

// ---- each matter once ----------------------------------------------------------------------------------------------------------

/** Words as compared: lower case, letters and digits only, a leading label ("Risk:", "Put off:") left out */
const wordsOf = (text: string, keepLabel = false): string[] =>
    (keepLabel ? plainLine(text).toLowerCase() : plainLine(text).toLowerCase().replace(/^\s*[\p{L}][\p{L} ]{0,30}:\s+/u, '')).split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');
const lineWords = (l: Line): string[] => wordsOf(l.text);

/** Words that say nothing of a matter: left out when a later note is matched to the item it answers */
const COMMON = new Set(('the and for with that this from will would should could which what when where who whom whose how why are was were has have had '
    + 'not but our your their its into onto about than then them they there here been being only also just more most some any all can may might '
    + 'must shall does did done get got need needs still yet very much many each other such per via').split(' '));
const matterWords = (text: string, keepLabel = false): Set<string> => new Set(wordsOf(text, keepLabel).filter((w) => w.length >= 3 && !COMMON.has(w)).map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)));

/** Words that turn a statement round: a bullet with another set of them says something else, whatever words it shares */
const NEGATION: ReadonlySet<string> = new Set(['not', 'no', 'never', 'without', 'none', 'nor', 'cannot', 'nothing', 'nobody', 'neither']);
/** Words in order as compared, "n't" read as "not" */
const sequenceOf = (text: string): string[] => wordsOf(text.replace(/n['’]t\b/gi, ' not'));
const negationOf = (words: readonly string[]): string => words.filter((w) => NEGATION.has(w)).sort().join(' ');

/**
 * A bullet that says what a shown line says: the same words in the same order (case, punctuation and a leading label such as "Risk:"
 * aside), or the bullet held whole and in order by the line, two words at least (a bullet that adds to the line says more, and stays); and in either case the same negation words. Words in
 * another order ("the seller pays the buyer") or a "not" the other has not, and it is a bullet of its own. A word with "un-" is another
 * word, so it never matches the word without it.
 */
export function repeatsLine(bullet: string, line: string): boolean {
    const a = sequenceOf(bullet);
    const b = sequenceOf(line);
    if (a.length === 0 || b.length === 0 || negationOf(a) !== negationOf(b)) return false;
    if (a.length > b.length) return false;
    if (a.length === b.length) return a.join(' ') === b.join(' ');
    return a.length >= 2 && ` ${b.join(' ')} `.includes(` ${a.join(' ')} `);
}

/**
 * Whether a bullet tells the matter of a row: it and the row share at least half of the bullet's words of substance (three at least, hedges,
 * numbers and negations left out), every number of the bullet is in the row, and a negation near the shared words is the same on both
 * sides. A negation far from the shared words (a reason the row gives) does not count. When unsure it says no, and the row stays.
 */
export function tellsMatter(bullet: string, row: string): boolean {
    const b = sequenceOf(bullet);
    const r = sequenceOf(row);
    const num = (w: string): boolean => /\p{N}/u.test(w);
    const rowWords = new Set(r);
    if (!b.filter(num).every((w) => rowWords.has(w))) return false;
    const substance = (w: string): boolean => w.length >= 3 && !num(w) && !COMMON.has(w) && !isHedge(w) && !NEGATION.has(w);
    const own = [...new Set(b.filter(substance))];
    const shared = own.filter((w) => r.some((x) => substance(x) && sameWord(w, x)));
    if (own.length < 3 || shared.length < 3 || shared.length * 2 < own.length) return false;
    const near = (seq: readonly string[]): string => seq.flatMap((w, i) => (NEGATION.has(w) && seq.slice(Math.max(0, i - 3), i + 4).some((x) => shared.some((s) => sameWord(s, x))) ? [w] : [])).sort().join(' ');
    return near(b) === near(r);
}

/** Hedges a figure's value may carry that the line it repeats need not: "about 3%" is said by "3%" */
const HEDGE = /^(?:about|around|roughly|approximately|approx\.?|nearly|almost|some|over|under|c\.|~)\s+/i;
/** A value as compared when it cannot be read as an amount: lower case, one space, without a leading hedge; '' when nothing is left */
const bareValue = (value: string): string => plainLine(value).toLowerCase().replace(/\s+/g, ' ').trim().replace(HEDGE, '');
/** A line as searched for a value: lower case, no bold, one space, a space at each end */
const searched = (t: string): string => ` ${plainLine(t).toLowerCase().replace(/\*\*/g, '').replace(/\s+/g, ' ')} `;
/** Where the line holds the value as whole words and whole numbers (18 is not in 180 or 18.5, 3% is not in 0.3%), from `after`; -1 when it does not */
const valueAt = (line: string, value: string, after = 0): number => {
    const esc = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(?<!\\p{N}[.,])${esc}(?![\\p{L}\\p{N}])(?![.,]\\p{N})`, 'gu');
    for (let m = re.exec(searched(line)); m !== null; m = re.exec(searched(line))) {
        if (m.index >= after) return m.index;
        re.lastIndex = m.index + 1;
    }
    return -1;
};
/** Whether the line holds every value as whole words, a change's two values in the order it reads (from, then to) */
const holdsValues = (line: string, values: readonly string[]): boolean => {
    let at = 0;
    for (const v of values) { const i = valueAt(line, v, at); if (i < 0) return false; at = i + 1; }
    return true;
};

/**
 * A line that says the figure in other words: every number of its value, as the line says it ("two" is 2, "twenty-one" is 21, "10-15" is
 * 10 and 15, "1.5" is one number), each with the same unit where both name one (a percentage is never a plain number), and two thirds of
 * its subject in the same line. Only for a value of one number or more and no direction: "10 people, maybe 15 max" is said by "stay at
 * 10-15 people", "2 requests per second" by "two 401 requests per second"; "15% more" is left to the amounts. A value of two numbers or
 * more (a range) is said by a line that holds all of them and half of its subject.
 */
function numbersSaid(f: FigureSaid, line: string): boolean {
    const subject = subjectWordsOf(f.label);
    const own = f.values.flatMap(numbersWithUnits);
    if (own.length === 0 || subject.length === 0 || f.values.some((v) => labelDirection(v) !== '' || /→/.test(v))) return false;
    const there = numbersWithUnits(line);
    if (!own.every((o) => there.some((t) => t.n === o.n && unitsAgree(o.unit, t.unit)))) return false;
    // A range ("60 or 70%") is rare enough that a line holding both its ends needs only half of the subject ("call the plumber once the pond nears 60-70 cm")
    const words = lineWordsOf(line);
    return own.length >= 2 ? subject.filter((w) => words.some((x) => sameWord(w, x))).length * 2 >= subject.length : subjectCovered(subject, words);
}

/** A figure as it is compared: its label and its values (the value, or both ends of a change) */
export interface FigureSaid { label: string; values: readonly string[] }

/** A figure's values as amounts, with the direction its label and value carry; null when any of it cannot be read with certainty (then the words are compared) */
function amountsOf(f: FigureSaid): { keys: string[]; dir: ReturnType<typeof labelDirection> } | null {
    const read = f.values.map(readValue);
    if (read.some((r) => r === null)) return null;
    const keys = read.map((r) => r!.key);
    // A change reads from → to: its two ends carry the direction. One value carries its own and its label's.
    const dir = read.length === 1 ? joinDirection(labelDirection(f.label), read[0]!.dir) : '';
    return dir === 'both' ? null : { keys, dir };
}

/**
 * Whether a figure is already said: by one shown line that holds its value and, in the same line, its subject; or by a figure kept before
 * it with the same value and the same subject.
 *
 * A value is compared as an amount (number, scale, unit and currency), whatever its words: "EUR 200 million", "€200m" and "some 200 million
 * euro roughly" are one; hedges are left out on both sides. The direction must be the same: "15% more" is said by "15% higher" and never
 * by "15% lower" or by "15%", and a change from 3 to 5 is not said by one from 5 to 3. A value it cannot read with certainty is compared by
 * its words, as before.
 *
 * The subject is what the label is about, without hedges, directions, qualifiers ("expected", "newest") and what follows a comparison's
 * "versus". The line must hold two thirds of its words (one of one, two of two, two of three): a missing word like "expected" does not keep
 * a repeat, while "Net revenue" is not said by "Gross revenue" and "Revenue increase" is not said by "Cost increase". It errs towards
 * keeping: the same value about another subject, and a repeat it cannot be sure of, stay shown.
 */
export function figureSaid(f: FigureSaid, lines: readonly string[], kept: readonly FigureSaid[] = []): boolean {
    const subject = subjectWordsOf(f.label);
    const mine = amountsOf(f);
    if (mine !== null) {
        if (subject.length === 0) return false;
        // Where the line holds the value: with one amount in the line its subject may stand anywhere in it; with several, the subject
        // must stand in the clause of the amount, or the amount may belong to another subject
        const says = (line: string): boolean => {
            const found = quantitiesOf(line);
            const at = mine.keys.length === 1
                ? found.filter((q) => q.key === mine.keys[0] && q.dir === mine.dir).map((q) => q.at)
                : [holdsInOrder(line, mine.keys)].filter((x) => x >= 0);
            if (at.length === 0) return false;
            return amountCountOf(line) === mine.keys.length ? subjectCovered(subject, lineWordsOf(line)) : at.some((x) => subjectCovered(subject, lineWordsOf(clauseAt(line, x))));
        };
        if (lines.some(says)) return true;
        return kept.some((k) => {
            const theirs = amountsOf(k);
            const other = subjectWordsOf(k.label);
            return theirs !== null && theirs.dir === mine.dir && theirs.keys.join('\n') === mine.keys.join('\n')
                && subjectCovered(subject, other) && subjectCovered(other, subject);
        });
    }
    // Not an amount it can read: the old comparison by words, every word of the subject in one line
    const values = f.values.map(bareValue);
    const words = new Set([...matterWords(f.label)].filter((w) => !/\p{N}/u.test(w)));
    if (values.some((v) => v === '') || words.size === 0) return false;
    const covers = (ws: ReadonlySet<string>): boolean => [...words].every((w) => ws.has(w));
    if (lines.some((l) => holdsValues(l, values) && covers(matterWords(l, true)))) return true;
    if (lines.some((l) => numbersSaid(f, l))) return true;
    return kept.some((k) => {
        const theirs = new Set([...matterWords(k.label)].filter((w) => !/\p{N}/u.test(w)));
        return k.values.map(bareValue).join('\n') === values.join('\n') && covers(theirs) && theirs.size === words.size;
    });
}

/**
 * The one shown open question or risk a later note linked to nothing plainly answers: it shares at least two words of substance with
 * it, half or more of the item's, and more than with any other. Two equally good, or none good enough: no guess, it stays on its own.
 */
export function settledItem(note: string, items: readonly Line[]): Line | undefined {
    const said = matterWords(note);
    const scored = items.map((l) => {
        const its = matterWords(l.text);
        const shared = [...its].filter((w) => said.has(w)).length;
        return { l, shared, ok: shared >= 2 && shared * 2 >= its.size };
    }).filter((x) => x.ok).sort((a, b) => b.shared - a.shared);
    if (scored.length === 0 || (scored.length > 1 && scored[1].shared === scored[0].shared)) return undefined;
    return scored[0].l;
}

/** The agenda outcomes as the brief names the points: shortened at a clause break or a whole word, never inside one */
export const briefAgendaOutcomes = (agenda: readonly string[], rows: readonly Row[]): ReturnType<typeof agendaOutcomes> =>
    agendaOutcomes(agenda, rows, (p) => clausePoint(p));

/** "Added 18 Dec", or "Added by you" for a note without a day */
export const addedLabel = (day: string): string => (dayName(day) === '' ? 'Added by you' : `Added ${dayName(day)}`);

/** At most `max` characters at a whole word, with "…" when cut */
export function shortText(text: string, max: number): string {
    const t = plainLine(text);
    if (t.length <= max) return t;
    const head = t.slice(0, max - 1);
    const cut = head.lastIndexOf(' ');
    return `${(cut > 0 ? head.slice(0, cut) : head).replace(/[\s.,;:!?-]+$/, '')}…`;
}

/** The counts line of the Bottom line: "3 decided · 2 still open", or "Nothing decided or left open" */
export function codeBottomLine(decided: number, open: number): string {
    if (decided === 0 && open === 0) return 'Nothing decided or left open';
    return [decided > 0 ? `${decided} decided` : '', open > 0 ? `${open} still open` : ''].filter((x) => x !== '').join(' · ');
}

/**
 * Whether a model bullet may stand: its ids all land in a section the note shows at the top (an upshot in Decided, Still open or Worth
 * knowing; a blocking bullet in Still open only). Action ids never: the person may have changed the action since.
 */
export function bulletPlaced(b: BriefBullet, shown: { decided: ReadonlySet<string>; open: ReadonlySet<string>; worth: ReadonlySet<string> }): boolean {
    if (b.ids.length === 0) return false;
    return b.kind === 'blocking' ? b.ids.every((id) => shown.open.has(id)) : b.ids.every((id) => shown.decided.has(id) || shown.open.has(id) || shown.worth.has(id));
}

/**
 * Whether every id of a model bullet is a place it may rest on: a line shown at the top, or one line of Also discussed that the bullet
 * tells (`tellsMatter`), which is where a Worth knowing row goes when a bullet tells it. A bullet on an item that stands only in Also
 * discussed and is not told by it is refused, as before.
 */
export function bulletRests(b: { text: string; ids: readonly string[] }, brief: { sections: { decided: readonly Line[]; open: readonly Line[]; worth: readonly Line[] }; detail: { alsoDiscussed: readonly Line[] } }): boolean {
    const top = topIds(brief.sections);
    const away = b.ids.filter((id) => !top.has(id));
    if (away.length === 0) return true;
    const line = away.length === 1 ? brief.detail.alsoDiscussed.find((l) => l.id === away[0]) : undefined;
    return line !== undefined && tellsMatter(b.text, line.text);
}

/**
 * The brief from the rows and the reply (`null`: no reply, the production fallback). `err('brief-coverage')` when a row would be lost or
 * shown twice, `err('brief-invalid')` when the result is not a brief the stored validator takes: the caller then makes the brief
 * without a reply. A string of the reply that cannot be used costs its own element only, counted in `dropped`.
 *
 * An item whose words are nothing once made storable (an agenda point or a row that is only owned-block markers) has nothing to show:
 * it is left out and counted in `dropped`, and the rest of the brief is built. The Bottom line never depends on one: without a model
 * bullet it is the code's counts line.
 */
export function buildBrief(input: BriefInput, reply: BriefReply | null): Result<{ brief: ExecBriefV1; dropped: number }> {
    const reader = input.reader;
    // Rows with no words to show are left out (actions stay: they are written as action lines, not from here)
    const said = (r: Row): boolean => r.kind === 'action' || storable(r.text) !== '';
    const rows = input.rows.filter((r) => !r.twice && said(r));
    let emptied = input.rows.filter((r) => !r.twice && !said(r)).length;
    const home = (s: SectionId): Row[] => rows.filter((r) => KIND_SECTION[r.kind] === s);
    // Decisions made here first, then those the meeting was told about, each in the reading's order
    const decided = [...home('decided').filter((r) => r.kind !== 'announced'), ...home('decided').filter((r) => r.kind === 'announced')].map((r) => lineOf(r, reader));
    const open = home('open').map((r) => lineOf(r, reader));
    let unusable = 0;
    const usable = (x: unknown): boolean => { const good = plain(x, BRIEF_BOUNDS.line); if (!good) unusable++; return good; };
    // An option a line of Decided or Still open already names is that line again, under another heading: each matter once
    const named = [...decided, ...open].map((l) => matterWordsOf(l.text));
    const namedBy = (name: string): boolean => { const own = matterWordsOf(name); return own.length >= 2 && named.some((ws) => own.every((w) => ws.some((x) => sameWord(x, w)))); };
    const offered = (reply?.options ?? []).filter((o) => usable(o.name));
    const options = offered.filter((o) => !namedBy(o.name)).map((o) => ({ name: o.name, pros: o.pros.filter(usable), cons: o.cons.filter(usable) }));
    if (options.length < BRIEF_BOUNDS.options.min) unusable += options.length;
    else {
        open.push({
            label: OPTIONS_LABEL, text: '',
            under: options.map((o) => ({ label: o.name, text: [...o.pros.map((p) => `Pro: ${p}`), ...o.cons.map((c) => `Con: ${c}`)].join('; ') })),
        });
    }

    // Worth knowing: one overflow policy for every kind it may hold. The next meeting (one), then what was said for others in time order,
    // then the points the model picked in its order; the rest go to Also discussed in the same order, then the points nobody picked.
    const worthRows = home('worth');
    const nexts = worthRows.filter((r) => r.kind === 'next');
    const told = worthRows.filter((r) => r.kind === 'told').map((r, i) => ({ r, i, s: secondsOf(r.at) }))
        .sort((a, b) => (a.s ?? Infinity) - (b.s ?? Infinity) || a.i - b.i).map((x) => x.r);
    const points = worthRows.filter((r) => r.kind === 'inform-point' || r.kind === 'consult-point');
    const pickedIds = [...new Set(reply?.worth ?? [])].filter((id) => points.some((p) => p.id === id));
    const picked = pickedIds.map((id) => points.find((p) => p.id === id)!);
    // A point that tells the matter of a Still open line, or whose matter the line tells, in other words, does not stand in Worth knowing as
    // well: it goes to Also discussed (the same comparison that decides whether a bullet tells a row), and the place it frees goes to the
    // next row ranked.
    const openTexts = open.map((o) => o.text).filter((t) => t !== '');
    const repeatsOpen = (r: { kind: string; text: string }): boolean => (r.kind === 'inform-point' || r.kind === 'consult-point') && openTexts.some((t) => tellsMatter(r.text, t) || tellsMatter(t, r.text));
    const ranked = [...nexts.slice(0, 1), ...told, ...picked];
    const priority = ranked.filter((r) => !repeatsOpen(r));
    const max = WORTH_KNOWING_MAX;
    const shownWorth = priority.slice(0, max);
    const overflow = [...ranked.filter((r) => repeatsOpen(r)), ...priority.slice(max), ...nexts.slice(1), ...points.filter((p) => !pickedIds.includes(p.id))];
    let worth = shownWorth.map((r) => lineOf(r, reader));
    const alsoDiscussed = overflow.map((r) => lineOf(r, reader));
    const dropped = home('detail').filter((r) => r.kind === 'dropped').map((r) => lineOf(r, reader));
    const small = home('detail').filter((r) => r.kind === 'small').map((r) => lineOf(r, reader));

    // Each row in exactly one home: no row lost, none twice.
    const placedLines = [...decided, ...open, ...worth, ...alsoDiscussed, ...dropped, ...small];
    const placed = new Map<string, Line>();
    for (const l of placedLines) {
        if (l.id === undefined) continue;
        if (placed.has(l.id)) return err('brief-coverage');
        placed.set(l.id, l);
    }
    const actions = new Map(rows.filter((r) => r.kind === 'action').map((r) => [r.id, r]));
    if (rows.some((r) => r.kind !== 'action' && !placed.has(r.id))) return err('brief-coverage');

    // Later notes: under the item they are about, wherever it stands; about an action, named in Added since the meeting; else alone there.
    const added: Line[] = [];
    const answerable = new Set(rows.filter((r) => r.kind === 'question' || r.kind === 'risk').map((r) => r.id));
    const aboutActions: ExecBriefV1['aboutActions'] = [];
    for (const n of input.later) {
        const said = storable(n.text);
        if (said === '') continue;
        const line: Line = { label: addedLabel(n.day), text: said };
        const item = n.about === undefined ? undefined : placed.get(n.about);
        const action = n.about === undefined ? undefined : actions.get(n.about);
        // Linked to nothing: under the open question or risk it plainly answers, if there is exactly one. One that names an item this
        // brief does not hold is about something else, so nothing is guessed for it.
        const answered = n.about !== undefined || n.aboutUnknown ? undefined : settledItem(said, open.filter((l) => l.id !== undefined && answerable.has(l.id)));
        if (item) (item.under ??= []).push(line);
        else if (answered) (answered.under ??= []).push(line);
        else if (action && shortText(storable(action.text), BRIEF_BOUNDS.actionRef) !== '') aboutActions.push({ action: shortText(storable(action.text), BRIEF_BOUNDS.actionRef), later: line });
        else added.push(line);
    }

    // The agenda: one line on top, each point's outcome in the detail. Twice-told rows count here too.
    const allOutcomes = briefAgendaOutcomes(input.agenda, input.rows);
    const outcomes = allOutcomes.filter((o) => storable(o.point) !== '');
    emptied += allOutcomes.length - outcomes.length;
    const agenda = outcomes.length === 0 ? undefined : {
        covered: outcomes.filter((o) => COVERS.has(o.status)).length, total: outcomes.length,
        none: outcomes.filter((o) => !COVERS.has(o.status)).map((o) => storable(o.point)),
    };
    const byPoint: Line[] = outcomes.map((o) => ({ label: storable(o.point), text: STATUS_WORD[o.status], ...(o.at ? { at: o.at } : {}) }));

    // The Bottom line: the model's bullets that land in a shown section; without one, the code's counts.
    const ids = (ls: readonly Line[]): Set<string> => topIds({ decided: ls, open: [], worth: [] });
    const shown = { decided: ids(decided), open: ids(open), worth: ids(worth) };
    let droppedBullets = 0;
    const bullets: ExecBriefV1['bottom'] = [];
    // A bullet that repeats a line shown below it says nothing new: each matter once
    const topLines = [...decided, ...open, ...worth].flatMap((l) => [l, ...(l.under ?? [])]).filter((l) => lineWords(l).length > 0);
    for (const b of reply?.bullets ?? []) {
        if (!text(b.text, BRIEF_BOUNDS.bulletChars)) { unusable++; continue; }
        // "Your move" is the app's own line, made from the actions: a bullet that opens as it does would pass for it
        if (`- ${b.text}`.startsWith(YOUR_MOVE_PREFIX) || bullets.length >= BRIEF_BOUNDS.bullets || bullets.some((x) => x.text === b.text) || !bulletPlaced(b, shown)
            || topLines.some((l) => repeatsLine(b.text, l.text))) { droppedBullets++; continue; }
        bullets.push({ text: b.text, ids: [...b.ids], by: 'model' });
    }
    const openCount = open.filter((l) => l.id !== undefined).length;
    const bottom = bullets.length > 0 ? bullets : [{ text: codeBottomLine(decided.length, openCount), ids: [], by: 'code' as const }];

    // A kept bullet that rests on exactly one Worth knowing row and tells its matter: that row stands in Also discussed (its extra detail is
    // kept) and the top says the matter once. The freed place goes to the next row ranked for Worth knowing. Decided and Still open never move.
    const moved = new Set<string>();
    for (const b of bullets) {
        if (b.by !== 'model') continue;
        const onWorth = b.ids.filter((id) => shown.worth.has(id));
        const line = onWorth.length === 1 ? worth.find((l) => l.id === onWorth[0]) : undefined;
        if (line?.id !== undefined && tellsMatter(b.text, line.text)) moved.add(line.id);
    }
    // A row moves only if every bullet resting on it tells it (the stored validator checks each), and no bullet may rest on two moved rows:
    // of two such rows the first stays moved and the other stays at the top. Each row is judged alone.
    for (const id of [...moved]) {
        const line = worth.find((l) => l.id === id);
        if (line === undefined || bullets.some((b) => b.by === 'model' && b.ids.includes(id) && !tellsMatter(b.text, line.text))) moved.delete(id);
    }
    for (const b of bullets) {
        const mine = b.ids.filter((id) => moved.has(id));
        for (const id of mine.slice(1)) moved.delete(id);
    }
    if (moved.size > 0) {
        const away = worth.filter((l) => l.id !== undefined && moved.has(l.id));
        const promoted = alsoDiscussed.splice(0, Math.min(away.length, priority.slice(max).length));
        worth = [...worth.filter((l) => !away.includes(l)), ...promoted];
        alsoDiscussed.unshift(...away);
    }

    // The figures: inside Worth knowing's five, after its items, the rest in Also discussed; one a shown line already says with its
    // subject, or another figure already gives, is left out.
    const saidLines = [
        ...bottom.map((b) => b.text), ...[...decided, ...open, ...worth, ...added].flatMap((l) => [l.text, ...(l.under ?? []).map((u) => u.text)]),
        ...aboutActions.map((a) => a.later.text),
    ];
    const figures: Line[] = [];
    const keptFigures: FigureSaid[] = [];
    // Every figure is also compared with the rows standing in Also discussed, those a bullet moved there included: a figure one of them
    // says already would show the same fact twice, in Worth knowing and below it.
    const room = Math.max(0, max - worth.length);
    const detailLines = alsoDiscussed.flatMap((l) => [l.text, ...(l.under ?? []).map((u) => u.text)]);
    for (const f of reply?.figures ?? []) {
        if (![f.label, ...(f.value !== undefined ? [f.value] : [f.from, f.to])].every((x) => plain(x, BRIEF_BOUNDS.line))) { unusable++; continue; }
        if (figures.length >= BRIEF_BOUNDS.figures) { droppedBullets++; continue; }
        const said: FigureSaid = { label: f.label, values: f.value !== undefined ? [f.value] : [f.from, f.to] };
        if (figureSaid(said, saidLines, keptFigures) || figureSaid(said, detailLines)) { droppedBullets++; continue; }
        keptFigures.push(said);
        figures.push({ label: f.label, text: f.value !== undefined ? f.value : `${f.from} → ${f.to}` });
    }
    worth.push(...figures.slice(0, room));
    alsoDiscussed.push(...figures.slice(room));

    const header = [
        input.header.attendees.length > 0 ? `**Attendees:** ${input.header.attendees.join(', ')}` : '',
        input.header.apologies.length > 0 ? `**Apologies:** ${input.header.apologies.join(', ')}` : '',
        documentsLine(input.header.documents),
    ].filter((l) => l !== '').map((l) => withoutMarkers(l.replace(/[\r\n]+/g, ' ')));
    const brief: ExecBriefV1 = {
        v: 1, bottom, sections: { decided, open, worth, added }, aboutActions,
        ...(agenda ? { agenda } : {}),
        detail: { header, byPoint, alsoDiscussed, dropped, small, checks: withoutMarkers(input.checks), shape: '' },
        emphasis: 'default',
        ...(input.heard !== undefined ? { heard: input.heard } : {}),
    };
    // The builder never makes what the stored validator would refuse on reuse
    if (!isExecBrief(brief)) return err('brief-invalid');
    return ok({ brief, dropped: droppedBullets + emptied + unusable });
}

/** The brief without a reply; never fails (the coverage of a brief without picks holds by construction, items with no words are left out, and the result is checked anyway). */
export function codeOnlyBrief(input: BriefInput): Result<ExecBriefV1> {
    const made = buildBrief(input, null);
    return made.ok ? ok(made.value.brief) : err(made.error);
}

// ---- the stored validator ------------------------------------------------------------------------------------------------------

/** Model words: one safe plain line (they could open structure otherwise) */
const text = (x: unknown, max: number): boolean => typeof x === 'string' && x.length <= max && isSafeText(x);
/** The reading's own words, made one plain line by plainLine: no line break, no owned-block marker, no block id */
const plain = (x: unknown, max: number, empty = false): boolean => typeof x === 'string' && x.length <= max && (empty || x.trim() !== '') && x === x.trim() && !/[\r\n]|<!--|-->|\^aio-/.test(x);
const CLOCK = /^(?:\d+:)?\d{1,2}:\d{2}$/;
const ID = /^[A-Z]\d+$/;

function isLine(x: unknown, depth = 0): x is Line {
    if (!isRecord(x)) return false;
    if (Object.keys(x).some((k) => !['id', 'label', 'text', 'at', 'under'].includes(k))) return false;
    if (x.id !== undefined && !(typeof x.id === 'string' && ID.test(x.id))) return false;
    if (x.label !== undefined && !plain(x.label, BRIEF_BOUNDS.line)) return false;
    if (!plain(x.text, BRIEF_BOUNDS.line, x.label !== undefined)) return false;
    if (x.at !== undefined && !(typeof x.at === 'string' && CLOCK.test(x.at))) return false;
    if (x.under !== undefined && !(depth === 0 && Array.isArray(x.under) && x.under.every((u) => isLine(u, 1)))) return false;
    return true;
}
const lines = (x: unknown): x is Line[] => Array.isArray(x) && x.every((l) => isLine(l));

/** The part of a brief in levels, checked against every bound: one safe line per text, times, no change id twice */
function isLevelsPart(x: unknown): x is NonNullable<ExecBriefV1['levels']> {
    if (!isRecord(x) || (x.kind !== 'levels' && x.kind !== 'info') || !lines(x.also)) return false;
    const b = LEVELS_BOUNDS;
    const at = (v: unknown): boolean => v === undefined || (typeof v === 'string' && CLOCK.test(v));
    const opt = (v: unknown, max: number): boolean => v === undefined || plain(v, max);
    const end = (v: unknown): boolean => v === undefined || (isRecord(v) && /^(?:decided|open|info|none)$/.test(String(v.state)) && opt(v.text, b.text));
    if (x.day !== undefined && !(typeof x.day === 'string' && /^(?:\d{4}-\d{2}-\d{2})?$/.test(x.day))) return false;
    const list = (v: unknown, max: number, each: (r: Record<string, unknown>) => boolean): boolean => Array.isArray(v) && v.length <= max && v.every((r) => isRecord(r) && each(r));
    if (x.next !== undefined && !(typeof x.next === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.next))) return false;
    if (!list(x.topics, b.topics, (t) => plain(t.title, b.title) && at(t.at) && end(t.end) && list(t.bullets, b.bullets, (p) => opt(p.lead, b.lead) && plain(p.text, b.text) && at(p.at)))) return false;
    if (x.changes !== undefined && !(list(x.changes, b.changes, (c) => typeof c.id === 'string' && ID.test(c.id) && plain(c.text, b.text) && opt(c.from, b.text) && opt(c.who, b.text) && at(c.at))
        && new Set((x.changes as Array<{ id: string }>).map((c) => c.id)).size === (x.changes as unknown[]).length)) return false;
    if (x.meaning !== undefined && !list(x.meaning, b.meaning, (m) => plain(m.text, b.text) && at(m.at))) return false;
    if (x.terms !== undefined && !list(x.terms, b.terms, (t) => plain(t.term, b.lead) && plain(t.text, b.text) && at(t.at))) return false;
    return x.questions === undefined || list(x.questions, b.questions, (q) => (q.id === undefined || (typeof q.id === 'string' && ID.test(q.id))) && plain(q.q, b.text) && opt(q.a, b.text) && at(q.at));
}

/** What a brief made now must be: {@link isStoredExecBrief}, and at most {@link WORTH_KNOWING_MAX} lines in Worth knowing, figures included. */
export const isExecBrief = (v: unknown): v is ExecBriefV1 => isStoredExecBrief(v) && v.sections.worth.length <= WORTH_KNOWING_MAX;

/**
 * A brief on file, checked against every bound: version 1 only; at most two model bullets, or the code line alone; at most five lines of
 * Worth knowing besides the figures; no row id placed twice. Anything else is regenerated, never rendered. The figures counted apart
 * once, so a note may have been written from a brief with more lines than {@link isExecBrief} allows: it is read as it is, not cut,
 * because its note is compared with it and its content was paid for.
 */
export function isStoredExecBrief(v: unknown): v is ExecBriefV1 {
    if (!isRecord(v) || v.v !== 1 || v.emphasis !== 'default') return false;
    if (!Array.isArray(v.bottom) || v.bottom.length === 0 || v.bottom.length > (v.levels === undefined ? BRIEF_BOUNDS.bullets : LEVELS_BOUNDS.short)) return false;
    // A short page's bullet carries its reason, so it may run as long as a topic's line
    const chars = v.levels === undefined ? BRIEF_BOUNDS.bulletChars : LEVELS_BOUNDS.text;
    for (const b of v.bottom) {
        if (!isRecord(b) || (b.by !== 'model' && b.by !== 'code') || !Array.isArray(b.ids) || !b.ids.every((id) => typeof id === 'string' && ID.test(id))) return false;
        if (b.by === 'model' ? !text(b.text, chars) || (b.ids.length === 0 && v.levels === undefined) || b.ids.length > (v.levels === undefined ? BRIEF_BOUNDS.bulletIds : LEVELS_BOUNDS.ids) : !plain(b.text, chars) || b.ids.length > 0) return false;
    }
    if (v.bottom.some((b) => (b as { by: string }).by === 'code') && v.bottom.length !== 1) return false;
    const s = v.sections;
    if (!isRecord(s) || !lines(s.decided) || !lines(s.open) || !lines(s.worth) || !lines(s.added)) return false;
    if (s.worth.filter((l) => l.id !== undefined).length > BRIEF_BOUNDS.worth) return false;
    if (s.worth.filter((l) => l.id === undefined).length > BRIEF_BOUNDS.figures) return false;
    if (!Array.isArray(v.aboutActions) || !v.aboutActions.every((a) => isRecord(a) && plain(a.action, BRIEF_BOUNDS.actionRef) && isLine(a.later, 1))) return false;
    if (v.agenda !== undefined) {
        const a = v.agenda;
        if (!isRecord(a) || !Number.isInteger(a.covered) || !Number.isInteger(a.total) || (a.covered as number) < 0 || (a.total as number) < 1 || (a.covered as number) > (a.total as number)) return false;
        if (!Array.isArray(a.none) || a.none.length !== (a.total as number) - (a.covered as number) || !a.none.every((p) => plain(p, BRIEF_BOUNDS.line))) return false;
    }
    if (v.heard !== undefined && !(typeof v.heard === 'string' && /^[0-9a-f]{16,128}$/.test(v.heard))) return false;
    const d = v.detail;
    if (!isRecord(d) || !Array.isArray(d.header) || !d.header.every((h) => typeof h === 'string' && !/[\r\n]/.test(h)) || !lines(d.byPoint) || !lines(d.alsoDiscussed) || !lines(d.dropped) || !lines(d.small) || typeof d.checks !== 'string' || typeof d.shape !== 'string' || /[\r\n]/.test(d.shape)) return false;
    // Owned-block markers in the free text would end a block early
    if (/<!--|-->/.test(d.checks) || /<!--|-->/.test(d.shape) || d.header.some((h) => /<!--|-->/.test(h as string))) return false;
    const levels = v.levels;
    if (levels !== undefined && !(isLevelsPart(levels) && [s.worth, d.alsoDiscussed, d.dropped, d.small].every((l) => l.length === 0))) return false;
    const placed = [s.decided, s.open, s.worth, d.alsoDiscussed, d.dropped, d.small, levels?.also ?? [], levels?.questions ?? []].flat().flatMap((l) => (l.id === undefined ? [] : [l.id]));
    if (new Set(placed).size !== placed.length) return false;
    // In levels a model bullet may rest on any row the note shows, a change of an information meeting included
    if (levels !== undefined) {
        const shown = new Set([...placed, ...(levels.changes ?? []).map((c) => c.id)]);
        return (v.bottom as Array<{ ids: string[] }>).every((b) => b.ids.every((id) => shown.has(id)));
    }
    // A model bullet rests only on items shown at the top, as the builder requires (bulletPlaced)
    // (or on one row of Also discussed: a bullet that tells a Worth knowing row moves that row there)
    return (v.bottom as Array<{ text: string; ids: string[] }>).every((b) => bulletRests(b, { sections: { decided: s.decided as Line[], open: s.open as Line[], worth: s.worth as Line[] }, detail: { alsoDiscussed: d.alsoDiscussed as Line[] } }));
}
