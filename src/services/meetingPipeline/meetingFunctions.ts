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

/** Only with the whole reading: without it there are no item kinds to order. */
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
/** How far one long first word of an agenda point may run past the limit before it is cut */
const FIRST_WORD_OVER = 20;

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
function shortPoint(point: string): string {
    const t = pointWords(point);
    return t.length > POINT_CHARS ? `${t.slice(0, POINT_CHARS - 1).trimEnd()}…` : t;
}

/**
 * An agenda point as the brief names it: whole when it fits; else up to its first clause break ("; ", ": ", ". " or " - ") when that
 * leaves words within the limit; else at the last whole word within it. When the first word alone is longer than the limit, that word is
 * kept whole while it is at most 20 characters over, else it is cut at the limit. "…" only when something was left out.
 */
export function clausePoint(point: string, max = POINT_CHARS): string {
    const t = pointWords(point);
    if (t.length <= max) return t;
    const brk = /[;:.](?=\s)|\s[-–—]\s/.exec(t);
    const clause = brk ? t.slice(0, brk.index).replace(/[\s,;:.!?-]+$/, '') : '';
    // One character is kept for the "…"
    const room = max - 1;
    if (clause !== '' && clause.length <= room) return `${clause}…`;
    const head = t.slice(0, room);
    const cut = /\s/.test(t[room]) ? head.length : head.lastIndexOf(' ');
    if (cut > 0) return `${head.slice(0, cut).replace(/[\s,;:.!?-]+$/, '')}…`;
    // No whole word fits: the first word whole, up to 20 characters over the limit; past that, cut at the limit
    const first = /^\S+/.exec(t)?.[0] ?? t;
    if (first.length > max + FIRST_WORD_OVER) return `${t.slice(0, room)}…`;
    return first.length === t.length ? t : `${first.replace(/[,;:.!?-]+$/, '')}…`;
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

/**
 * How the meeting went, from the times of its items: the meeting is cut into equal parts, each part is named by the function that holds
 * most of its items, and neighbours with the same name are joined. '' when the meeting is short, has few timed items, or any part is not
 * clearly one thing: then the line would be a guess.
 */
export function shapeLine(entries: readonly Entry[], endSeconds: number): string {
    const timed = entries.map((e) => ({ f: KIND_FUNCTION[e.kind], s: secondsOf(e.at) })).filter((x): x is { f: MeetingFunction; s: number } => x.s !== null && x.s <= endSeconds);
    if (endSeconds < MIN_SHAPE_SECONDS || timed.length < MIN_TIMED) return '';
    const parts = Math.min(5, Math.max(2, Math.round(endSeconds / (15 * 60))));
    const size = endSeconds / parts;
    const named: Array<{ f: MeetingFunction; from: number; to: number }> = [];
    for (let i = 0; i < parts; i++) {
        const from = i * size;
        const to = i === parts - 1 ? endSeconds + 1 : (i + 1) * size;
        const its = timed.filter((x) => x.s >= from && x.s < to);
        if (its.length === 0) return '';
        const top = FUNCTION_ORDER.map((f) => ({ f, n: its.filter((x) => x.f === f).length })).sort((a, b) => b.n - a.n)[0];
        if (top.n * 2 <= its.length) return '';
        const last = named[named.length - 1];
        if (last && last.f === top.f) last.to = Math.min(to, endSeconds);
        else named.push({ f: top.f, from, to: Math.min(to, endSeconds) });
    }
    if (named.length < 2) return '';
    const minute = (s: number): number => Math.round(s / 60);
    return `**How it went:** ${named.map((n) => `${SHAPE_WORD[n.f]} ${minute(n.from)}–${minute(n.to)} min`).join(' · ')}`;
}
