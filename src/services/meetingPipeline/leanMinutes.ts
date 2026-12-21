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
import type { NotedLater, SettledMinutes, SetApart } from '../minutes/minutesEvidence';
import { ownerHeading, plainLine, validDue } from './meetingNoteFormat';
import { agendaLine, agendaOutcomes, FUNCTION_HEADING, KIND_FUNCTION, orderFunctions, secondsOf, shapeLine, type Entry, type EntryKind } from './meetingFunctions';
import { talkTimes } from './talkTimes';
import { differences, pointerIndex, type ContextDocument } from './meetingDocs/documentContext';
import { formatClock, type TranscriptLine } from './transcriptFile';

/** One thing the minutes hold, with the id the summary prompt uses for it. */
export interface MinutesItem {
    id: string; kind: 'action' | 'decision' | 'risk' | 'question' | 'later' | 'point'; text: string; /** when it was said */ at?: string;
    /** Shown behind the line wherever it stands, never given to a model: " · added 18 Dec" for words found only in the person's notes */
    mark?: string;
    /** What the person's notes added about this item, shown after it wherever it stands (" Added 18 Dec: …"), never given to a model */
    later?: string;
}

/** The minutes before they are written: the summary is made in between, so nothing has to stand in both. */
export interface LeanMinutes {
    items: readonly MinutesItem[];
    /** `said`: the ids of the items the summary shows */
    render(said: ReadonlySet<string>): string;
    /** With functions: the agenda line and how the meeting went, for the top of the note; else empty */
    outline: readonly string[];
    /** With functions: what the brief layout takes from these minutes (the checks, how the meeting went, the files named) */
    parts?: { checks: string; shape: string; documents: readonly string[] };
}

/** The minutes by what the meeting did. `agenda`: the points of the agenda file, in its order; `endSeconds`: when the talk ended. */
export interface FunctionsOptions {
    agenda: readonly string[];
    endSeconds: number;
    /** So a small follow-up of the person reads as theirs, as in the lists it replaces */
    myNames?: readonly string[];
    /** The agenda file, named in the note's own Documents line */
    agendaPath?: string;
    /** Documents read with the meeting as context: lines point to their slides, and figures that differ are listed to check */
    documents?: { docs: readonly ContextDocument[]; lines: readonly TranscriptLine[] };
    /** The talk, so an item with no time of its own (a point, a risk) is placed by its words when they are found plainly in one place; only for the line on how the meeting went */
    lines?: readonly TranscriptLine[];
}

const CHECK_HEADING = '### Check these';
const DIFFERS = 'These figures differ from the documents:';
/** The group put at the end of "Check these", before any heading that follows it; the section is made when there is none. */
export function underChecks(rest: string, group: string): string {
    const at = rest.indexOf(CHECK_HEADING);
    if (at < 0) return [rest, `${CHECK_HEADING}\n${group}`].filter((x) => x !== '').join('\n\n');
    const next = rest.indexOf('\n\n### ', at + CHECK_HEADING.length);
    return next < 0 ? `${rest}\n\n${group}` : `${rest.slice(0, next)}\n\n${group}${rest.slice(next)}`;
}
const linkTo = (path: string): string => `[[${path}|${path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')}]]`;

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

/** "18 Dec" for 2026-12-18; '' for anything else */
export const dayName = (day: string): string => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
    return m && month ? `${Number(m[3])} ${month[0].toUpperCase()}${month.slice(1, 3)}` : '';
};
/** Behind an item whose words were found only in the person's notes: " · added 18 Dec", or " · added by you" for a note without a day */
export const addedMark = (day: string): string => (dayName(day) === '' ? ' · added by you' : ` · added ${dayName(day)}`);
/** A line the notes added after the meeting: under its decision (indented), or on its own */
export const notedLine = (n: NotedLater, under: boolean): string =>
    `${under ? '  ' : ''}- ${dayName(n.day) === '' ? 'Added by you' : `Added ${dayName(n.day)}`}: ${plainLine(n.text)}`;
const ADDED_HEADING = '### Added after the meeting';

/** The person's later lines, by the id of the item they are about: built once per rendering, each line appended in place */
export function notedAbout(settled: SettledMinutes): Map<string, NotedLater[]> {
    const out = new Map<string, NotedLater[]>();
    for (const n of Array.isArray(settled.noted) ? settled.noted : []) {
        if (n.about === undefined || plainLine(n.text) === '') continue;
        const its = out.get(n.about);
        if (its) its.push(n); else out.set(n.about, [n]);
    }
    return out;
}
/** The later lines about an item, in one run after its own words: " Added 18 Dec: …" */
export const laterRun = (lines: readonly NotedLater[]): string => lines.map((n) => ` ${notedLine(n, false).slice(2)}`).join('');

/**
 * What the person's notes added, around the items shown (decisions, open questions, risks, ideas): `item` is the item's own line with its
 * mark and the lines about it under it; `alone` is the section of those about no item shown. With no notes both leave everything as it was.
 */
export function notesAdded(settled: SettledMinutes): { item: (id: string, line: string) => string; alone: (shown: ReadonlySet<string>) => string } {
    const added = settled.added ?? {};
    const noted = Array.isArray(settled.noted) ? settled.noted.filter((n) => plainLine(n.text) !== '') : [];
    const about = notedAbout(settled);
    return {
        item: (id, line) => {
            const mark = Object.prototype.hasOwnProperty.call(added, id) ? addedMark(added[id]) : '';
            return [`${line}${mark}`, ...(about.get(id) ?? []).map((n) => notedLine(n, true))].join('\n');
        },
        alone: (shown) => {
            const left = noted.filter((n) => n.about === undefined || !shown.has(n.about));
            return left.length === 0 ? '' : [ADDED_HEADING, ...left.map((n) => notedLine(n, false))].join('\n');
        },
    };
}

/** The words of a line, to see whether one line holds another whole */
export const wordsOf = (s: string): string => ` ${s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `;
export const holds = (line: string, part: string): boolean => part.trim() !== '' && line.includes(part);

/** Who was there and who sent apologies, each as the header shows them. */
export function whoWasThere(json: MinutesJSON): { attendees: string[]; apologies: string[] } {
    const person = (p: MinutesJSON['participants'][number]): string => {
        const name = plainLine(p.name);
        // A platform writes "Ben (External) Berg": what the name says already is not added
        const extras = [given(p.role), given(p.organisation)].filter((x) => x !== '' && !holds(wordsOf(name), wordsOf(x)));
        return extras.length > 0 ? `${name} (${extras.join(', ')})` : name;
    };
    return {
        attendees: json.participants.filter((p) => p.attendance !== 'apologies').map(person),
        apologies: json.participants.filter((p) => p.attendance === 'apologies').map((p) => plainLine(p.name)),
    };
}

/** The header lines: who was there. The note has the day and the title already, and who chaired is a guess. */
export function headerLines(json: MinutesJSON): string[] {
    const { attendees, apologies } = whoWasThere(json);
    return [['Attendees', attendees.join(', ')], ['Apologies', apologies.join(', ')]].filter(([, v]) => v !== '').map(([k, v]) => `**${k}:** ${v}`);
}
const header = (json: MinutesJSON): string => headerLines(json).join('\n\n');
/** The Documents line of the minutes, or '' without files. */
export const documentsLine = (files: readonly string[]): string => (files.length > 0 ? `**Documents:** ${[...new Set(files)].map(linkTo).join(' · ')}` : '');

/** The points of the talk, under the subjects of the agenda when there are at least two. */
function discussion(points: readonly MinutesJSON['notable_points'][number][], agenda: readonly string[]): string[] {
    const bullet = (p: { text: string }): string => `- ${plainLine(p.text)}`;
    const subjects = agenda.map((title, i) => ({ title: plainLine(title), its: points.filter((p) => p.agenda_item_ref === i + 1) })).filter((s) => s.its.length > 0);
    if (subjects.length < 2) return points.map(bullet);
    const placed = new Set(subjects.flatMap((s) => s.its));
    const rest = points.filter((p) => !placed.has(p)).map(bullet);
    const parts = subjects.map((s) => [`**${s.title}**`, '', ...s.its.map(bullet)].join('\n'));
    return [[...(rest.length > 0 ? [rest.join('\n')] : []), ...parts].join('\n\n')];
}

type Point = MinutesJSON['notable_points'][number] & { id: string };
type RiskItem = { id: string; text: string; agenda?: unknown; at?: string };
/** The items of a reading, numbered as every prompt numbers them, and those another line tells whole. */
interface ReadItems {
    all: MinutesItem[]; twice: Set<string>; points: Point[]; risks: RiskItem[];
    decisions: Array<{ id: string; text: string; at?: string }>; open: Array<SetApart & { id: string }>; later: Array<SetApart & { id: string }>;
}
function readItems(settled: SettledMinutes): ReadItems {
    const { json, apart, decisionTimes } = settled;
    const points = json.notable_points.map((p, i) => ({ ...p, id: `N${i + 1}` })).filter((p) => plainLine(p.text) !== '');
    const risks = json.risks.map((r, i) => ({ id: `R${i + 1}`, text: r.text, agenda: (r as unknown as { agenda_item_ref?: unknown }).agenda_item_ref, ...(settled.riskTimes?.[r.id] ? { at: settled.riskTimes[r.id] } : {}) })).filter((r) => plainLine(r.text) !== '');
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
    const about = notedAbout(settled);
    const all = [
        ...json.actions.map(item('action')), ...decisions.map(item('decision')).map((x) => (settled.added && Object.prototype.hasOwnProperty.call(settled.added, x.id) ? { ...x, mark: addedMark(settled.added[x.id]) } : x)), ...later.map(item('later')),
        ...open.map(item('question')), ...points.map(item('point')), ...risks.map(item('risk')),
    ].map((x) => (about.has(x.id) ? { ...x, later: laterRun(about.get(x.id)!) } : x));
    const twice = new Set<string>();
    const words = all.map((x) => wordsOf(x.text));
    for (const [i, x] of all.entries()) {
        if (x.kind === 'action' || x.kind === 'decision') continue;
        if (all.some((y, j) => j !== i && y.kind !== x.kind && !twice.has(y.id) && holds(words[j], words[i]))) twice.add(x.id);
    }
    return { all, twice, points, risks, decisions, open, later };
}

/** `rest`: the lists below these (small follow-ups, ideas, what to check), or ''. */
export function leanMinutes(settled: SettledMinutes, rest: string, functions?: FunctionsOptions): LeanMinutes {
    const { json, apart } = settled;
    const timed = (text: string, at?: string): string => `- ${plainLine(text)}${at ? ` (${at})` : ''}`;
    const { all, twice, points, risks, decisions, open, later } = readItems(settled);
    if (functions) return byFunction(settled, all.filter((x) => !twice.has(x.id)), twice, points, risks, rest, functions);
    return {
        items: all.filter((x) => !twice.has(x.id)),
        outline: [],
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
            const notes = notesAdded(settled);
            return [
                header(json),
                section('Decisions', decisions, (d) => notes.item(d.id, timed(d.text, d.at))),
                section('Open questions', open, (q) => notes.item(q.id, timed(q.text, q.at))),
                section('Put off to later', later, (d) => timed(d.text, d.at)),
                section('Risks', risks, (r) => notes.item(r.id, timed(r.text))),
                talk.length > 0 ? ['### Discussion', ...talk].join('\n') : '',
                next && !said.has(next.id) ? `### Next meeting\n${plainLine(next.text)}` : '',
                // Shown with their item: in the body, in the summary above (which shows them after it), or among the ideas listed below
                notes.alone(new Set([
                    ...[...decisions, ...open, ...risks].filter((x) => !said.has(x.id)).map((x) => x.id), ...above,
                    ...apart.proposed.flatMap((x, i) => (plainLine(x.text) !== '' ? [`O${i + 1}`] : [])),
                ])),
                rest,
            ].filter((s) => s !== '').join('\n\n');
        },
    };
}

const LABEL: Partial<Record<EntryKind, string>> = { announced: 'Already decided', later: 'Put off', dropped: 'Dropped', proposed: 'Proposed, not agreed', next: 'Next meeting', risk: 'Risk' };
const refOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);

/** One item of the minutes by what the meeting did. `twice`: told whole by another line, so left out of the body; it still counts for the agenda and the shape of the meeting. */
export type FunctionRow = Entry & { id?: string; owner?: string; twice?: true };

/** The rows by what the meeting did, every kind in one list (main actions first, with their ids). Shared by both layouts of these minutes. */
function rowsOf(
    settled: SettledMinutes, items: readonly MinutesItem[], twice: ReadonlySet<string>,
    points: readonly Point[], risks: readonly RiskItem[],
): FunctionRow[] {
    const { json, apart, decisionTimes } = settled;
    const announced = new Set(settled.announced ?? []);
    const textOf = new Map(items.map((i) => [i.id, i.text]));
    type Row = FunctionRow;
    const rows: Row[] = [];
    const add = (r: Row): void => { if (plainLine(r.text) !== '') rows.push(r.id !== undefined && twice.has(r.id) ? { ...r, twice: true } : r); };
    for (const a of json.actions) add({ kind: 'action', ...(typeof a.id === 'string' && a.id !== '' ? { id: a.id } : {}), text: a.text, ...(a.source_timecodes?.[0] ? { at: a.source_timecodes[0] } : {}), ...(refOf(a.agenda_item_ref) ? { agenda: refOf(a.agenda_item_ref) } : {}) });
    for (const d of json.decisions) add({ kind: announced.has(d.id) ? 'announced' : 'decision', id: d.id, text: textOf.get(d.id) ?? d.text, ...(decisionTimes[d.id] ? { at: decisionTimes[d.id] } : {}), ...(refOf(d.agenda_item_ref) ? { agenda: refOf(d.agenda_item_ref) } : {}) });
    const listed = (kind: EntryKind, letter: string, list: readonly SetApart[]): void => list.forEach((x, i) => add({ kind, id: `${letter}${i + 1}`, text: x.text, ...(x.at ? { at: x.at } : {}), ...(x.agenda ? { agenda: x.agenda } : {}), ...(x.owner ? { owner: x.owner } : {}) }));
    // Numbered before empty ones are skipped (add skips them), as the summary numbers them.
    listed('question', 'Q', apart.open);
    listed('later', 'P', apart.later);
    for (const p of points) {
        const fn = (p as unknown as { function?: unknown }).function;
        add({ kind: NEXT_MEETING.test(p.text) ? 'next' : fn === 'consult' ? 'consult-point' : 'inform-point', id: p.id, text: p.text, ...(refOf(p.agenda_item_ref) ? { agenda: refOf(p.agenda_item_ref) } : {}) });
    }
    for (const r of risks) { const ref = refOf(r.agenda); add({ kind: 'risk', id: r.id, text: r.text, ...(r.at ? { at: r.at } : {}), ...(ref ? { agenda: ref } : {}) }); }
    // Not in the summary's items, so never taken by a card: they are always here.
    listed('small', 'S', apart.small);
    listed('proposed', 'O', apart.proposed);
    listed('dropped', 'W', apart.dropped);
    listed('told', 'T', apart.told ?? []);
    return rows;
}

/**
 * Every item of a reading as one row, in the order of the minutes by function: actions, decisions, open questions, what was put off,
 * points, risks, small follow-ups, proposals, what was dropped, what was told for others. Text is one plain line, never empty; `mark`:
 * " · added 18 Dec" for words found only in the person's notes.
 */
export function minutesRows(settled: SettledMinutes): Array<FunctionRow & { id: string; mark?: string }> {
    const { all, twice, points, risks } = readItems(settled);
    const added = settled.added ?? {};
    return rowsOf(settled, all.filter((x) => !twice.has(x.id)), twice, points, risks)
        .filter((r): r is FunctionRow & { id: string } => r.id !== undefined)
        .map((r) => ({ ...r, text: plainLine(r.text), ...(Object.prototype.hasOwnProperty.call(added, r.id) ? { mark: addedMark(added[r.id]) } : {}) }));
}

/** The body when it follows what the meeting did: one heading per function the meeting used, the largest first. */
function byFunction(
    settled: SettledMinutes, items: readonly MinutesItem[], twice: ReadonlySet<string>,
    points: readonly Point[], risks: readonly RiskItem[],
    rest: string, o: FunctionsOptions,
): LeanMinutes {
    const { json } = settled;
    type Row = FunctionRow;
    const rows = rowsOf(settled, items, twice, points, risks);
    const files = [...(o.agendaPath ? [o.agendaPath] : []), ...(o.documents?.docs.map((d) => d.path) ?? [])];
    const clock = o.lines && o.lines.length > 0 ? talkTimes(o.lines) : null;
    const timed = clock ? rows.map((r) => { const s = secondsOf(r.at) === null ? clock.at(plainLine(r.text)) : null; return s === null ? r : { ...r, at: formatClock(s) }; }) : rows;
    const shape = shapeLine(timed, o.endSeconds);
    const outline = [agendaLine(agendaOutcomes(o.agenda, rows)), shape, documentsLine(files)].filter((l) => l !== '');
    // Where each line's talk was about a slide, and the figures that differ from it: worked out once, from the documents and the talk only.
    const index = o.documents && o.documents.docs.length > 0 ? pointerIndex(o.documents.docs, o.documents.lines) : null;
    const pointers = new Map(rows.map((r) => [r, index?.pointer(r.text, secondsOf(r.at)) ?? null]));
    const checks = [...new Set(rows.flatMap((r) => { const p = pointers.get(r); return p ? differences(r.text, p).map((d) => `- ${d}${r.at ? ` (${r.at})` : ''}`) : []; }))];
    const withChecks = checks.length === 0 ? rest : underChecks(rest, `${DIFFERS}\n\n${checks.join('\n')}`);
    return {
        items,
        outline,
        parts: { checks: withChecks, shape, documents: [...new Set(files)] },
        render(above) {
            const said = new Set([...above, ...twice]);
            const body = rows.filter((r) => r.kind !== 'action' && !r.twice && !(r.id !== undefined && ['decision', 'announced', 'question', 'later', 'consult-point', 'inform-point', 'next', 'risk'].includes(r.kind) && said.has(r.id)));
            const line = (r: Row): string => {
                const who = r.owner && (r.kind === 'small' || r.kind === 'told') ? `${ownerHeading(r.owner, o.myNames ?? [])}: ` : '';
                const label = LABEL[r.kind];
                const where = [r.at, pointers.get(r)?.label].filter((x): x is string => !!x).join(', ');
                return `- ${label ? `${label}: ` : ''}${who}${plainLine(r.text)}${where ? ` (${where})` : ''}`;
            };
            const notes = notesAdded(settled);
            const shown = new Set(body.flatMap((r) => (r.id !== undefined ? [r.id] : [])));
            const sections = orderFunctions(rows.filter((r) => !r.twice)).map((f) => {
                const its = body.filter((r) => KIND_FUNCTION[r.kind] === f);
                return its.length === 0 ? '' : [`### ${FUNCTION_HEADING[f]}`, ...its.map((r) => (r.id !== undefined ? notes.item(r.id, line(r)) : line(r)))].join('\n');
            });
            return [header(json), ...sections, notes.alone(new Set([...shown, ...above])), withChecks].filter((x) => x !== '').join('\n\n');
        },
    };
}
