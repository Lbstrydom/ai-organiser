/**
 * How fully each part of a meeting is told, applied to the checked reading before anything is written from it. Pure.
 *
 * A part told in brief keeps its title with one or two factual sentences (one line among the points, in the order of the meeting), its
 * decisions made at the meeting (one line each, as every decision is) and the real commitments in it: an action with a named owner that
 * is neither unclear nor only listed. Everything else of that part is left out: points, risks, open questions, what was put off, small
 * follow-ups, ideas, what was dropped, work told for people who were not there, decisions only announced, actions nobody clearly took on.
 * A full part is told as always. No model hears any of this: the choice is the person's and the code applies it.
 */
import type { MinutesJSON } from '../prompts/minutesPrompts';
import type { SettledMinutes } from '../minutes/minutesEvidence';
import { isNobody } from './meetingNoteFormat';
import type { ReconciledPart } from './meetingParts';

type Parted = { part?: unknown };
const partOf = (x: unknown): string | undefined => {
    const p = (x as Parted | null)?.part;
    return typeof p === 'string' && p !== '' ? p : undefined;
};
function bare<T>(x: T): T {
    if (x === null || typeof x !== 'object' || !('part' in (x as object))) return x;
    const rest = { ...(x as T & Parted) };
    delete rest.part;
    return rest;
}

/** The reading as the note uses it, without the parts: exactly the shape the reading has when the parts were never asked. */
export function withoutParts(settled: SettledMinutes): SettledMinutes {
    const rest = { ...settled };
    delete rest.parts;
    const { json, apart } = rest;
    return {
        ...rest,
        json: {
            ...json, actions: json.actions.map(bare), decisions: json.decisions.map(bare), risks: json.risks.map(bare), notable_points: json.notable_points.map(bare),
            open_questions: json.open_questions.map(bare), deferred_items: json.deferred_items.map(bare),
        },
        apart: Object.fromEntries(Object.entries(apart).map(([k, list]) => [k, Array.isArray(list) ? list.map(bare) : list])) as SettledMinutes['apart'],
    };
}

/** The line of a part told in brief: its title as a heading, then its short version. */
export const briefLine = (p: Pick<ReconciledPart, 'title' | 'brief'>): string => `**${p.title}** — ${p.brief ?? ''}`;

/**
 * The reading with each part told as chosen. `parts`: this reading's parts with their levels (`reconcile`); null or none in brief: the
 * reading without the parts, unchanged otherwise. An item whose part this reading does not have is told in full.
 */
export function coverageView(settled: SettledMinutes, parts: readonly ReconciledPart[] | null): SettledMinutes {
    const brief = new Map((parts ?? []).filter((p) => p.level === 'brief' && p.brief !== null).map((p) => [p.readId, p]));
    if (brief.size === 0) return withoutParts(settled);
    const all = new Map((parts ?? []).map((p) => [p.readId, p]));
    const inBrief = (x: unknown): boolean => { const p = partOf(x); return p !== undefined && brief.has(p); };
    const { json, apart } = settled;
    const ownerOpen = new Set(settled.ownerOpen);
    const unstated = new Set(settled.unstated);
    const announced = new Set(settled.announced ?? []);
    // A real commitment stays wherever it was made: a named owner, clear, and stated as agreed.
    const actions = json.actions.filter((a) => !inBrief(a) || (!isNobody(a.owner) && !ownerOpen.has(a.id) && !unstated.has(a.id)));
    const decisions = json.decisions.filter((d) => !inBrief(d) || !announced.has(d.id));
    const kept = new Set([...actions.map((a) => a.id), ...decisions.map((d) => d.id)]);
    const gone = new Set([...json.actions, ...json.decisions].map((x) => x.id).filter((id) => !kept.has(id)));

    // Lists whose ids are their place in the list: what the person's notes say about one of them follows it to its new place.
    const renumber = new Map<string, string | null>();
    const keepList = <T>(list: readonly T[], letter: string): T[] => {
        const out: T[] = [];
        list.forEach((x, i) => {
            if (inBrief(x)) { renumber.set(`${letter}${i + 1}`, null); return; }
            out.push(x);
            renumber.set(`${letter}${i + 1}`, `${letter}${out.length}`);
        });
        return out;
    };
    const risks = keepList(json.risks, 'R');
    const open = keepList(apart.open, 'Q');
    const proposed = keepList(apart.proposed, 'O');
    const later = keepList(apart.later, 'P');
    const drop = <T>(list: readonly T[]): T[] => list.filter((x) => !inBrief(x));

    // The points in the order of the meeting: each by the start of its part, one without a known part right after the point before it;
    // a part told in brief stands as its own line at its start, before the points of that time.
    const startOf = (id: string | undefined): number | undefined => (id !== undefined ? all.get(id)?.spans[0]?.[0] : undefined);
    type Keyed = { point: MinutesJSON['notable_points'][number]; key: number; rank: number; order: number };
    const keyed: Keyed[] = [];
    let last = 0;
    json.notable_points.forEach((p, i) => {
        const start = startOf(partOf(p));
        last = start ?? last;
        if (!inBrief(p)) keyed.push({ point: p, key: last, rank: 1, order: i });
    });
    [...brief.values()].forEach((p, i) => keyed.push({
        point: { id: `brief-${p.readId}`, agenda_item_ref: null, text: briefLine(p), confidence: 'high', ...({ function: 'inform' } as object) } as MinutesJSON['notable_points'][number],
        key: p.spans[0]?.[0] ?? 0, rank: 0, order: i,
    }));
    keyed.sort((a, b) => a.key - b.key || a.rank - b.rank || a.order - b.order);

    const moved = (id: string): string | null | undefined => (renumber.has(id) ? renumber.get(id) : gone.has(id) ? null : undefined);
    const added = settled.added === undefined ? undefined : Object.fromEntries(Object.entries(settled.added).flatMap(([id, day]) => {
        const to = moved(id);
        return to === null ? [] : [[to ?? id, day]];
    }));
    const noted = settled.noted?.map(({ about, ...n }) => {
        if (about === undefined) return n;
        const to = moved(about);
        return to === null ? n : { ...n, about: to ?? about };
    });
    const without = (ids: readonly string[]): string[] => ids.filter((id) => !gone.has(id));
    const covered: SettledMinutes = {
        ...settled,
        json: {
            ...json, actions, decisions, risks, notable_points: keyed.map((k) => k.point),
            open_questions: drop(json.open_questions), deferred_items: drop(json.deferred_items),
        },
        evidence: Object.fromEntries(Object.entries(settled.evidence).filter(([id]) => !gone.has(id))),
        decisionTimes: Object.fromEntries(Object.entries(settled.decisionTimes).filter(([id]) => !gone.has(id))),
        apart: {
            small: drop(apart.small), proposed, dropped: drop(apart.dropped), open, later,
            ...(apart.told ? { told: drop(apart.told) } : {}),
        },
        unproven: without(settled.unproven), unstated: without(settled.unstated), ownerOpen: without(settled.ownerOpen),
        ...(settled.announced ? { announced: without(settled.announced) } : {}),
        ...(added !== undefined ? { added } : {}),
        ...(noted !== undefined ? { noted } : {}),
        counts: { ...settled.counts, main: actions.length, small: drop(apart.small).length, proposed: proposed.length, dropped: drop(apart.dropped).length },
    };
    return withoutParts(covered);
}
