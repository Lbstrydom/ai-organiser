/**
 * The detailed minutes of a meeting that was read at once, as the note shows them. Pure.
 *
 * Every line has to earn its place: a matter has one home, so what the summary above says in full is not said again here; a field is
 * shown only when the meeting gave it (no TBC, no empty column, no date the note already carries); a heading exists only when there is
 * something under it. So the shape follows what the meeting was: a status round has no decisions, a workshop may be mostly open questions.
 *
 * Left out is only what stands above word for word: an item the summary shows, or a text that another line holds whole. Whether other words
 * say the same is not guessed ("must" and "must not" share all their longer words), so a doubt costs a repeat, never something that was found.
 */
import type { MinutesJSON } from '../prompts/minutesPrompts';
import type { SettledMinutes, SetApart } from '../minutes/minutesEvidence';
import { plainLine, validDue } from './meetingNoteFormat';

/** One thing the minutes hold, with the id the summary prompt uses for it. */
export interface MinutesItem { id: string; kind: 'action' | 'decision' | 'risk' | 'question' | 'later' | 'point'; text: string; /** when it was said */ at?: string }

/** The minutes before they are written: the summary is made in between, so nothing has to stand in both. */
export interface LeanMinutes {
    items: readonly MinutesItem[];
    /** `said`: the ids of the items the summary shows */
    render(said: ReadonlySet<string>): string;
}

const NEXT_MEETING = /next\s+meeting/i;
const given = (s: string | undefined): string => { const t = plainLine(s ?? ''); return /^(?:tbc|tbd|n\/a|none|unknown|-|–|—)?$/i.test(t) ? '' : t; };

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Whether a text names this day: as a date, or in English words ("7 January", "Jan 7th, 2027"). In doubt no: then the day is added. */
export function saysDay(text: string, day: string): boolean {
    if (text.includes(day)) return true;
    const [year, month, date] = day.split('-').map(Number);
    const name = `${MONTHS[month - 1].slice(0, 3)}(?:${MONTHS[month - 1].slice(3)})?\\.?`;
    const d = `0?${date}(?:st|nd|rd|th)?`;
    const m = new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${d}(?: of)? ${name}|${name} ${d})(?![\\p{L}\\p{N}])(?:,? (\\d{4}))?`, 'iu').exec(text);
    return m !== null && (m[1] === undefined || Number(m[1]) === year);
}

/** Whether one line holds another whole, word for word */
function holds(line: string, part: string): boolean {
    const words = (s: string): string => ` ${s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `;
    return words(part).trim() !== '' && words(line).includes(words(part));
}

/** Who was there. The note has the day and the title already, and who chaired is a guess. */
function header(json: MinutesJSON): string {
    const person = (p: MinutesJSON['participants'][number]): string => {
        const name = plainLine(p.name);
        // A platform writes "Ben (External) Berg": what the name says already is not added
        const extras = [given(p.role), given(p.organisation)].filter((x) => x !== '' && !holds(name, x));
        return extras.length > 0 ? `${name} (${extras.join(', ')})` : name;
    };
    const there = json.participants.filter((p) => p.attendance !== 'apologies').map(person);
    const away = json.participants.filter((p) => p.attendance === 'apologies').map((p) => plainLine(p.name));
    return [['Attendees', there.join(', ')], ['Apologies', away.join(', ')]].filter(([, v]) => v !== '').map(([k, v]) => `**${k}:** ${v}`).join('\n\n');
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
    const item = (kind: MinutesItem['kind']) => (x: { id: string; text: string; at?: string }): MinutesItem => ({ id: x.id, kind, text: plainLine(x.text), ...(x.at ? { at: x.at } : {}) });
    const decisions = json.decisions.map((d) => {
        const due = validDue(d.due_date);
        const text = plainLine(d.text);
        return { id: d.id, text: !due || saysDay(text, due) ? text : `${text.replace(/[.\s]+$/, '')}, by ${due}.`, at: decisionTimes[d.id] };
    });
    // The minutes may hold one matter as a risk and as a point: the line that holds the other one whole stays.
    const all = [
        ...json.actions.map(item('action')), ...decisions.map(item('decision')), ...later.map(item('later')),
        ...open.map(item('question')), ...points.map(item('point')), ...risks.map(item('risk')),
    ];
    const twice = new Set<string>();
    for (const [i, x] of all.entries()) {
        if (x.kind === 'action' || x.kind === 'decision') continue;
        if (all.some((y, j) => j !== i && y.kind !== x.kind && !twice.has(y.id) && holds(y.text, x.text))) twice.add(x.id);
    }
    return {
        items: all.filter((x) => !twice.has(x.id)),
        render(above) {
            const said = new Set([...above, ...twice]);
            /** A list under its heading; `Other …` when the summary above has some of them, so nobody takes it for all there were. */
            const section = <T extends { id: string }>(name: string, all: readonly T[], show: (x: T) => string): string => {
                const left = all.filter((x) => !said.has(x.id));
                if (left.length === 0) return '';
                return [`### ${all.some((x) => above.has(x.id)) ? `Other ${name.toLowerCase()}` : name}`, ...left.map(show)].join('\n');
            };
            const next = points.find((p) => NEXT_MEETING.test(p.text));
            const talk = discussion(points.filter((p) => p !== next && !said.has(p.id)), json.agenda);
            return [
                header(json),
                section('Decisions', decisions, (d) => timed(d.text, d.at)),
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
