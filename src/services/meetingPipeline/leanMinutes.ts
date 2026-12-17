/**
 * The detailed minutes of a meeting that was read at once, as the note shows them. Pure.
 *
 * Every line has to earn its place: a matter has one home, so what the summary above says in full is not said again here; a field is
 * shown only when the meeting gave it (no TBC, no empty column, no date the note already carries); a heading exists only when there is
 * something under it. So the shape follows what the meeting was: a status round has no decisions, a workshop may be mostly open questions.
 *
 * What is left out is checked by `saidInFull`, not believed: a wrong claim costs a repeat, never something that was found. Actions are
 * never left out.
 */
import type { MinutesJSON } from '../prompts/minutesPrompts';
import type { SettledMinutes, SetApart } from '../minutes/minutesEvidence';
import type { GlanceV2 } from './glanceSections';
import { plainLine, validDue } from './meetingNoteFormat';

/** One thing the minutes hold, with the id the summary prompt uses for it. */
export interface MinutesItem { id: string; kind: 'action' | 'decision' | 'risk' | 'question' | 'later' | 'point'; text: string }

/** The minutes before they are written: the summary is made in between, so nothing has to stand in both. */
export interface LeanMinutes {
    items: readonly MinutesItem[];
    /** `said`: the ids of the items the summary says in full */
    render(said: ReadonlySet<string>): string;
}

const NEXT_MEETING = /next\s+meeting/i;
const given = (s: string | undefined): string => { const t = plainLine(s ?? ''); return /^(?:tbc|tbd|n\/a|none|unknown|-|–|—)?$/i.test(t) ? '' : t; };

/** Who was there, and what else of the header the meeting itself gave. The note has the day and the title already. */
function header(json: MinutesJSON): string {
    const person = (p: MinutesJSON['participants'][number]): string => {
        const extras = [given(p.role), given(p.organisation)].filter((x) => x !== '');
        return extras.length > 0 ? `${plainLine(p.name)} (${extras.join(', ')})` : plainLine(p.name);
    };
    const there = json.participants.filter((p) => p.attendance !== 'apologies').map(person);
    const away = json.participants.filter((p) => p.attendance === 'apologies').map((p) => plainLine(p.name));
    const m = json.metadata;
    return [
        ['Attendees', there.join(', ')], ['Apologies', away.join(', ')], ['Chair', given(m.chair)], ['Location', given(m.location)],
    ].filter(([, v]) => v !== '').map(([k, v]) => `**${k}:** ${v}`).join('\n\n');
}

/** The points of the talk, under the subjects of the agenda when there are at least two. */
function discussion(points: readonly MinutesJSON['notable_points'][number][], agenda: readonly string[]): string[] {
    const bullet = (p: { text: string }): string => `- ${plainLine(p.text)}`;
    const of = (i: number): string[] => points.filter((p) => p.agenda_item_ref === i + 1).map(bullet);
    const subjects = agenda.map((title, i) => ({ title: plainLine(title), lines: of(i) })).filter((s) => s.lines.length > 0);
    if (subjects.length < 2) return points.map(bullet);
    const rest = points.filter((p) => typeof p.agenda_item_ref !== 'number' || p.agenda_item_ref < 1 || p.agenda_item_ref > agenda.length).map(bullet);
    const parts = subjects.map((s) => [`**${s.title}**`, '', ...s.lines].join('\n'));
    return [[...(rest.length > 0 ? [rest.join('\n')] : []), ...parts].join('\n\n')];
}

/** `rest`: the lists below these (small follow-ups, ideas, what to check), or ''. */
export function leanMinutes(settled: SettledMinutes, rest: string): LeanMinutes {
    const { json, apart, decisionTimes } = settled;
    const timed = (text: string, at?: string): string => `- ${plainLine(text)}${at ? ` (${at})` : ''}`;
    const points = json.notable_points.map((p, i) => ({ ...p, id: `N${i + 1}` })).filter((p) => plainLine(p.text) !== '');
    const risks = json.risks.map((r, i) => ({ id: `R${i + 1}`, text: r.text })).filter((r) => plainLine(r.text) !== '');
    const list = (from: readonly SetApart[], letter: string): Array<SetApart & { id: string }> => from.map((x, i) => ({ ...x, id: `${letter}${i + 1}` })).filter((x) => plainLine(x.text) !== '');
    const open = list(apart.open, 'Q');
    const later = list(apart.later, 'P');
    const item = (kind: MinutesItem['kind']) => (x: { id: string; text: string }): MinutesItem => ({ id: x.id, kind, text: plainLine(x.text) });
    return {
        items: [
            ...json.actions.map(item('action')), ...json.decisions.map(item('decision')), ...risks.map(item('risk')),
            ...open.map(item('question')), ...later.map(item('later')), ...points.map(item('point')),
        ],
        render(said) {
            /** A list under its heading; `Other …` when the summary above has some of them, so nobody takes it for all there were. */
            const section = <T extends { id: string }>(name: string, all: readonly T[], show: (x: T) => string): string => {
                const left = all.filter((x) => !said.has(x.id));
                if (left.length === 0) return '';
                return [`### ${left.length < all.length ? `Other ${name.toLowerCase()}` : name}`, ...left.map(show)].join('\n');
            };
            const next = points.find((p) => NEXT_MEETING.test(p.text));
            const talk = discussion(points.filter((p) => p !== next && !said.has(p.id)), json.agenda);
            return [
                header(json),
                section('Decisions', json.decisions, (d) => {
                    const due = validDue(d.due_date);
                    return timed(due && !d.text.includes(due) ? `${plainLine(d.text).replace(/[.\s]+$/, '')}, by ${due}.` : d.text, decisionTimes[d.id]);
                }),
                section('Open questions', open, (q) => timed(q.text, q.at)),
                section('Put off to later', later, (d) => timed(d.text, d.at)),
                section('Risks', risks, (r) => timed(r.text)),
                talk.length > 0 ? ['### Discussion', ...talk].join('\n') : '',
                next && !said.has(next.id) ? `### Next meeting\n${plainLine(next.text)}` : '',
                rest,
            ].filter((s) => s !== '').join('\n\n');
        },
    };
}

// ---- is it really said above? -----------------------------------------------------------------------------------------------------

/** Everything the reader sees in the summary, as one text. */
export function glanceText(g: GlanceV2): string {
    const words = (v: unknown, k = ''): string[] => {
        if (typeof v === 'string') return ['at', 'kind', 'tag'].includes(k) ? [] : [v];
        if (Array.isArray(v)) return v.flatMap((x) => words(x));
        return typeof v === 'object' && v !== null ? Object.entries(v).flatMap(([key, x]) => words(x, key)) : [];
    };
    return [g.subtitle ?? '', ...words(g.sections)].join(' \n ');
}

/** Long enough to mean something; the first letters, so "migrate" and "migration" are one word. */
const STEM = 5;
const stems = (s: string): string[] => [...new Set((s.toLowerCase().match(/[\p{L}\p{M}]{4,}/gu) ?? []).map((w) => w.slice(0, STEM)))];
const numbers = (s: string): string[] => s.match(/\d+(?:[.,:]\d+)*/g) ?? [];
/** A word with a capital inside a sentence: a person, a product, a place */
const namesIn = (s: string): string[] => [...s.matchAll(/(?<=[\p{L}\p{N},;:)] )\p{Lu}[\p{L}\p{M}\p{N}-]+/gu)].map((m) => m[0].toLowerCase());
const ENOUGH = 0.6;

/**
 * Whether `above` tells what `item` says: every number and every name in it, and most of its longer words. A summary in other words may
 * fail this; the item is then told twice, which costs a line. Text without words to compare (a script without spaces) never passes.
 */
export function saidInFull(item: string, above: string): boolean {
    const words = stems(item);
    if (words.length < 2) return false;
    const there = new Set(stems(above));
    const low = above.toLowerCase();
    const figures = new Set(numbers(above));
    return numbers(item).every((n) => figures.has(n)) && namesIn(item).every((n) => low.includes(n))
        && words.filter((w) => there.has(w)).length >= words.length * ENOUGH;
}
