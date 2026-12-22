/**
 * What a meeting does with each matter: it informs, consults, decides and agrees on follow-up. The detailed minutes follow that, in the
 * order of what this meeting did most, and an agenda line says what became of each point. Pure.
 *
 * Every item kind has one function (an exhaustive table, so a new kind does not compile until it is placed). The order is counted from the
 * items, never asked of a model, so it can be checked by hand. A point counts as covered only through an item the note shows.
 */
import { plainLine } from './meetingNoteFormat';

export type MeetingFunction = 'decide' | 'consult' | 'inform' | 'follow';

/** The order when the counts are equal, and the order of the headings in a meeting that did each as much. */
export const FUNCTION_ORDER: readonly MeetingFunction[] = ['decide', 'consult', 'inform', 'follow'];
export const FUNCTION_HEADING: Readonly<Record<MeetingFunction, string>> = { decide: 'Decided', consult: 'Consulted', inform: 'Informed', follow: 'Follow-up' };

/** Every kind of thing the minutes hold. `action` is a main action: its home is the Actions list, never the body. */
export type EntryKind = 'action' | 'small' | 'next' | 'decision' | 'announced' | 'later' | 'dropped' | 'proposed' | 'question' | 'consult-point' | 'inform-point' | 'risk' | 'told';

export const KIND_FUNCTION: Readonly<Record<EntryKind, MeetingFunction>> = {
    action: 'follow', small: 'follow', next: 'follow',
    decision: 'decide', later: 'decide', dropped: 'decide',
    proposed: 'consult', question: 'consult', 'consult-point': 'consult',
    announced: 'inform', 'inform-point': 'inform', risk: 'inform', told: 'inform',
};

/** One thing the minutes hold. `agenda`: its agenda point, 1 is the first. `at`: when it was said, as the note writes times. */
export interface Entry { kind: EntryKind; text: string; at?: string; agenda?: number }

/** On with the whole reading and the standard minutes style (guided is read as standard): only those minutes are laid out by this code. */
export const meetingFunctionsOn = (s: { meetingReadWhole?: boolean; meetingNoteFunctions?: boolean; minutesStyle?: string }): boolean =>
    execLayoutNeeds(s).length === 0;

/** What the brief layout still needs before it does anything, besides its own setting. Empty: nothing. */
export type ExecLayoutNeed = 'read-whole' | 'functions' | 'standard-style';
export function execLayoutNeeds(s: { meetingReadWhole?: boolean; meetingNoteFunctions?: boolean; minutesStyle?: string }): ExecLayoutNeed[] {
    const standard = s.minutesStyle === undefined || s.minutesStyle === 'standard' || s.minutesStyle === 'guided';
    return [...(s.meetingReadWhole === true ? [] : ['read-whole' as const]), ...(s.meetingNoteFunctions === true ? [] : ['functions' as const]), ...(standard ? [] : ['standard-style' as const])];
}

/**
 * The brief layout is wanted for new notes: it needs the whole reading and the functions, and adds nothing to how the meeting is read.
 * Only the preference: a note already written keeps the layout its own `aio-layout` property names.
 */
export const execLayoutOn = (s: { meetingReadWhole?: boolean; meetingNoteFunctions?: boolean; minutesStyle?: string; meetingExecLayout?: boolean }): boolean =>
    meetingFunctionsOn(s) && s.meetingExecLayout === true;

/** The same for the layout in levels, which needs what the brief layout needs */
export const levelsLayoutOn = (s: { meetingReadWhole?: boolean; meetingNoteFunctions?: boolean; minutesStyle?: string; meetingLevelsLayout?: boolean }): boolean =>
    meetingFunctionsOn(s) && s.meetingLevelsLayout === true;

/** The layout wanted for a meeting note; with both settings on, the one in levels */
export const wantedLayout = (s: Parameters<typeof execLayoutOn>[0] & Parameters<typeof levelsLayoutOn>[0]): 'classic' | 'brief' | 'levels' =>
    (levelsLayoutOn(s) ? 'levels' : execLayoutOn(s) ? 'brief' : 'classic');

/**
 * The functions by how much the meeting did of each, largest first, ties in {@link FUNCTION_ORDER}. Main actions are not counted: the
 * Actions list is their home, and a meeting with many actions would otherwise always open its minutes with follow-up.
 */
export function orderFunctions(entries: readonly Entry[]): MeetingFunction[] {
    const count = (f: MeetingFunction): number => entries.filter((e) => e.kind !== 'action' && KIND_FUNCTION[e.kind] === f).length;
    return [...FUNCTION_ORDER].sort((a, b) => count(b) - count(a) || FUNCTION_ORDER.indexOf(a) - FUNCTION_ORDER.indexOf(b));
}

// ---- the agenda line -----------------------------------------------------------------------------------------------------------

export type AgendaStatus = 'decided' | 'action' | 'later' | 'open' | 'discussed' | 'none';
const STATUS_WORD: Readonly<Record<AgendaStatus, string>> = { decided: 'decided', action: 'action', later: 'put off', open: 'open', discussed: 'discussed', none: 'no record' };
/** Strongest first: a point with a decision and an open question was decided. */
const PRECEDENCE: readonly AgendaStatus[] = ['decided', 'action', 'later', 'open', 'discussed'];
const KIND_STATUS: Readonly<Record<EntryKind, AgendaStatus>> = {
    decision: 'decided', action: 'action', small: 'action', next: 'discussed', later: 'later', dropped: 'discussed',
    proposed: 'open', question: 'open', 'consult-point': 'discussed', 'inform-point': 'discussed', announced: 'discussed', risk: 'discussed', told: 'discussed',
};
export const MAX_AGENDA_POINTS = 40;
const POINT_CHARS = 60;

/** The seconds of a time the note writes ("12:40", "1:02:03"); null when it is not one. */
export function secondsOf(at: string | undefined): number | null {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(at ?? '');
    return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

export interface AgendaOutcome { point: string; status: AgendaStatus; at?: string }

/** What became of each agenda point, from the items that name it. A reference outside the agenda names nothing. */
export function agendaOutcomes(agenda: readonly string[], entries: readonly Entry[], shorten: (point: string) => string = shortPoint): AgendaOutcome[] {
    return agenda.slice(0, MAX_AGENDA_POINTS).map((point, i) => {
        const its = entries.filter((e) => e.agenda === i + 1);
        const status = PRECEDENCE.find((s) => its.some((e) => KIND_STATUS[e.kind] === s)) ?? 'none';
        const times = its.filter((e) => KIND_STATUS[e.kind] === status).map((e) => e.at).filter((t): t is string => secondsOf(t) !== null);
        const at = times.sort((a, b) => (secondsOf(a) ?? 0) - (secondsOf(b) ?? 0))[0];
        return { point: shorten(point), status, ...(at ? { at } : {}) };
    }).filter((o) => o.point !== '');
}

const pointWords = (point: string): string => plainLine(point).replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '');
const shortPoint = (point: string): string => clausePoint(point);

/** Words a label never ends on: it would read as cut off */
/**
 * Function words a label must not end on. Only true function words: a word that can carry the matter is never dropped ("Budget for May",
 * "Last will", "Hand over", "What we like"), so no verb, modal or particle stands here.
 */
const DANGLING: ReadonlySet<string> = new Set(('a an the and or but nor of to in on at by for with from into onto as than that which who whose '
    + 'its their our your his her after before until while including such via per between during within without').split(' '));
/** The text without the words it would dangle on at its end ("Items to agree on" is "Items to agree"); the rest as it was */
const withoutDangling = (t: string): string => {
    const words = t.split(/\s+/);
    while (words.length > 1 && DANGLING.has(words[words.length - 1].toLowerCase().replace(/[^\p{L}]/gu, ''))) words.pop();
    return words.join(' ');
};
/** The words up to the end, without a word it would dangle on and without trailing punctuation */
const endAtWord = (t: string): string => {
    const words = t.replace(/[\s,;:.!?-]+$/, '').split(/\s+/);
    while (words.length > 1 && DANGLING.has(words[words.length - 1].toLowerCase().replace(/[^\p{L}]/gu, ''))) words.pop();
    return words.join(' ').replace(/[\s,;:.!?-]+$/, '');
};

/**
 * An agenda point as a short label from its own words, never cut inside a word and never marked with "…" (the agenda's own file has the
 * whole point): whole when it fits, without a full stop or a hanging word at its end; else up to its first clause break ("; ", ": ", ". ", ", " or
 * " - ") when that leaves a word within the limit; else up to the last whole word within it. It never ends on a word that
 * would leave it hanging ("and", "of the", "are"). One first word longer than the limit is kept whole.
 */
export function clausePoint(point: string, max = POINT_CHARS): string {
    const t = pointWords(point).trim();
    if (t.length <= max) return withoutDangling(t).replace(/(?<![.\d])[.;:,]+$/, '');
    const brk = /[;:.,](?=\s)|\s[-–—]\s/.exec(t);
    const clause = brk ? endAtWord(t.slice(0, brk.index)) : '';
    if (/\p{L}/u.test(clause) && clause.length <= max) return clause;
    const head = t.slice(0, max + 1);
    const cut = head.lastIndexOf(' ');
    if (cut > 0) return endAtWord(head.slice(0, /\s/.test(t[max] ?? ' ') ? max : cut));
    // No whole word fits: the first word, whole
    return /^\S+/.exec(t)?.[0] ?? t;
}

/** One line; '' without an agenda. */
export function agendaLine(outcomes: readonly AgendaOutcome[]): string {
    if (outcomes.length === 0) return '';
    return `**Agenda:** ${outcomes.map((o) => `${o.point}: ${STATUS_WORD[o.status]}${o.at ? ` (${o.at})` : ''}`).join(' · ')}`;
}

// ---- the shape of the meeting --------------------------------------------------------------------------------------------------

const SHAPE_WORD: Readonly<Record<MeetingFunction, string>> = { decide: 'decisions', consult: 'discussion', inform: 'updates', follow: 'next steps' };
const MIN_SHAPE_SECONDS = 15 * 60;
const MIN_TIMED = 6;
/** Fewer items than this do not name a stretch, and fewer than two do not even make it mixed */
const MIN_PART_ITEMS = 4;
const MIN_MIXED_ITEMS = 2;
/** The minutes are written to the nearest five: the line says how the time went, not to the minute */
const ROUND_SECONDS = 5 * 60;

type Timed = { f: MeetingFunction; s: number };
/** The function that holds at least two thirds of these items, or null. */
function mostOf(its: readonly Timed[]): MeetingFunction | null {
    const top = FUNCTION_ORDER.map((f) => ({ f, n: its.filter((x) => x.f === f).length })).sort((a, b) => b.n - a.n)[0];
    return top.n * 3 >= its.length * 2 ? top.f : null;
}

/**
 * How the meeting was spent, from the times of its items (main actions do not count: they are always timed, and a time says where one was
 * promised, not what the talk was). The meeting is cut into equal parts; a part with at least four items is named by the function that holds
 * at least two thirds of them, and neighbours with the same name are joined. A part that is not clearly one thing is joined to the part before it,
 * else the one after it, only when it mostly holds the same function and the joined stretch is clearly that one thing; else it is called mixed
 * (with two items or more; with fewer it is left out). '' when the meeting is short, has few timed items, fewer than half of its items are
 * placed, less than half of it is clear, or one thing fills it all (the line would be a guess or tell nothing). Minutes are rounded to five.
 */
export function shapeLine(entries: readonly Entry[], endSeconds: number): string {
    const counted = entries.filter((e) => e.kind !== 'action');
    const timed = counted.map((e) => ({ f: KIND_FUNCTION[e.kind], s: secondsOf(e.at) })).filter((x): x is Timed => x.s !== null && x.s <= endSeconds);
    if (endSeconds < MIN_SHAPE_SECONDS || timed.length < MIN_TIMED || timed.length * 2 < counted.length) return '';
    const parts = Math.min(5, Math.max(2, Math.round(endSeconds / (15 * 60))));
    const size = endSeconds / parts;
    const within = (from: number, to: number): Timed[] => timed.filter((x) => x.s >= from && x.s < (to >= endSeconds ? endSeconds + 1 : to));
    // null: not clearly one thing
    type Stretch = { f: MeetingFunction | null; from: number; to: number };
    let stretches: Stretch[] = Array.from({ length: parts }, (_, i) => {
        const from = i * size;
        const to = Math.min((i + 1) * size, endSeconds);
        const its = within(from, to);
        return { f: its.length >= MIN_PART_ITEMS ? mostOf(its) : null, from, to };
    });
    const join = (): void => {
        const out: Stretch[] = [];
        for (const s of stretches) {
            const last = out[out.length - 1];
            if (last && last.f === s.f) last.to = s.to; else out.push({ ...s });
        }
        stretches = out;
    };
    join();
    // An unclear stretch with items goes to the one before it, else the one after it, when the item it holds most of is the neighbour's
    // name and the two together are clearly that one thing. A stretch with no item is claimed by no one, except between two of one name.
    for (let i = 0; i < stretches.length; i++) {
        const u = stretches[i];
        if (u.f !== null) continue;
        const own = within(u.from, u.to);
        if (own.length === 0) {
            const [before, after] = [stretches[i - 1], stretches[i + 1]];
            if (before && after && before.f !== null && before.f === after.f) u.f = before.f;
            continue;
        }
        const count = (f: MeetingFunction): number => own.filter((x) => x.f === f).length;
        for (const j of [i - 1, i + 1]) {
            const n = stretches[j];
            if (!n || n.f === null || count(n.f) < Math.max(...FUNCTION_ORDER.map(count))) continue;
            if (mostOf(within(Math.min(n.from, u.from), Math.max(n.to, u.to))) !== n.f) continue;
            n.from = Math.min(n.from, u.from);
            n.to = Math.max(n.to, u.to);
            u.f = n.f;
            break;
        }
    }
    join();
    const clear = stretches.filter((s) => s.f !== null).reduce((n, s) => n + (s.to - s.from), 0);
    if (stretches.length < 2 || clear * 2 < endSeconds) return '';
    const minute = (s: number): number => Math.round(s / ROUND_SECONDS) * 5;
    // A stretch with too little in it is left out of the line, not called anything
    const said = stretches.filter((s) => s.f !== null || within(s.from, s.to).length >= MIN_MIXED_ITEMS)
        .map((s) => ({ word: s.f === null ? 'mixed' : SHAPE_WORD[s.f], from: minute(s.from), to: minute(s.to) })).filter((s) => s.to > s.from);
    return said.length < 2 ? '' : `**How it went:** ${said.map((s) => `${s.word} ${s.from}–${s.to} min`).join(' · ')}`;
}
