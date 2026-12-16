/** Turns the made-up meetings into rows and talk, and counts how a comparison did against the answers written by hand. */
import type { TranscriptLine } from '../../src/services/meetingPipeline/transcriptFile';
import type { NoteAction } from '../../src/services/meetingPipeline/meetingDocs/taskCompare';
import { nameKey } from '../../src/services/meetingPipeline/meetingDocs/taskCompare';
import type { TaskRow } from '../../src/services/meetingPipeline/meetingDocs/taskList';
import type { Change, ListResult, TaskResult } from '../../src/services/meetingPipeline/meetingDocs/taskVerdict';
import { FILLER, NOISE, type MadeMeeting } from '../fixtures/taskCompare/meetings';
import { task } from './taskListRows';

const linesOf = (s: string): string[] => s.split('\n').map((l) => l.trim()).filter((l) => l !== '');
export interface Cell { name: string; who: string; due: string; state: 'o' | 'p' | 'd'; bucket: string }

/** The list as cells: what a picture is drawn from. */
export function cellsOf(m: MadeMeeting): Cell[] {
    const own = linesOf(m.tasks).map((l): Cell => { const [name, who, due, state, bucket] = l.split('|').map((x) => x.trim()); return { name, who, due, state: state as Cell['state'], bucket }; });
    const team = [...new Set(own.map((c) => c.who))];
    const noise = Array.from({ length: m.noise }, (_, i): Cell => ({
        name: `${NOISE.verbs[i % NOISE.verbs.length]} the ${NOISE.things[(i * 5 + Math.floor(i / NOISE.things.length)) % NOISE.things.length]}`, who: team[i % team.length], due: '', state: i % 5 === 4 ? 'd' : 'o', bucket: NOISE.buckets[i % NOISE.buckets.length],
    })).filter((c, i, all) => all.findIndex((x) => x.name === c.name) === i);
    // Mixed, so that the tasks spoken about do not stand together at the top.
    return [...own, ...noise].map((c, i) => ({ c, at: (i * 37) % 101 })).sort((a, b) => a.at - b.at).map((x) => x.c);
}
const STATE = { o: 'open', p: 'in-progress', d: 'done' } as const;
export const rowsOf = (m: MadeMeeting): TaskRow[] => cellsOf(m).map((c, i) => task(i + 1, c.name, { owners: c.who === '' ? [] : [c.who], ...(c.due === '' ? {} : { due: c.due }), state: STATE[c.state], bucket: c.bucket }));

export function talkOf(m: MadeMeeting): TranscriptLine[] {
    const speakers = [...new Set(linesOf(m.talk).flatMap((l) => (l.startsWith('~') ? [] : [l.slice(0, l.indexOf(':'))])))];
    const pool = FILLER[m.filler];
    const out: TranscriptLine[] = [];
    let n = 0;
    const add = (speaker: string, text: string): void => { out.push({ at: (out.at(-1)?.at ?? 0) + 4 + Math.ceil(text.length / 16), speaker, text }); };
    for (const l of linesOf(m.talk)) {
        if (!l.startsWith('~')) { add(l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()); continue; }
        for (let i = 0; i < Number(l.slice(1)); i++, n++) add(speakers[(n * 3 + i) % speakers.length], pool.length > 20 ? `${pool[(n * 7) % pool.length]} ${pool[(n * 11 + 5) % pool.length]}` : pool[(n * 7) % pool.length]);
    }
    return out;
}

export type Truth = { changes: string[]; open: string[] };
export const truthOf = (m: MadeMeeting): Map<string, Truth> => new Map(linesOf(m.truth).map((l) => {
    const cut = l.lastIndexOf(' = ');
    const parts = l.slice(cut + 3).split('+').map((x) => x.trim());
    return [nameKey(l.slice(0, cut)), { changes: parts.filter((p) => p !== 'same' && !p.startsWith('open ')), open: parts.filter((p) => p.startsWith('open ')).map((p) => p.slice(5)) }];
}));
export const actionsOf = (m: MadeMeeting): Array<{ action: NoteAction; task: string | null }> => linesOf(m.actions).map((l, i) => {
    const cut = l.lastIndexOf(' = ');
    const colon = l.indexOf(':');
    const is = l.slice(cut + 3).trim();
    return { action: { id: `A${i + 1}`, blockId: `aio-aaaaa${i + 1}`, owner: l.slice(0, colon), text: l.slice(colon + 1, cut).trim() }, task: is === '-' ? null : nameKey(is) };
});

export interface Score {
    tasks: number; shown: number; realChanges: number; mentions: number;
    right: number; wrongChange: string[]; wrongMatch: string[]; missedChange: string[]; missedMention: string[]; /** Left open in the talk, and neither asked nor stated. */ missedQuestion: string[]; questions: string[]; wrongInList: string[]; missedInList: string[]; /** Not there exactly once. */ miscounted: string[];
}
const two = (n: number): string => String(n).padStart(2, '0');
const stated = (c: Change): string => (c.kind === 'date' ? `date ${c.day?.y}-${two(c.day?.m ?? 0)}-${two(c.day?.d ?? 0)}` : c.kind === 'owner' ? `owner ${c.owner ?? ''}` : c.kind);
/** A first name alone is enough when only one person of the meeting has it. */
function equalIn(people: readonly string[]): (said: string, right: string) => boolean {
    const who = (v: string): string => { const key = nameKey(v.slice(6)); const fits = people.filter((p) => p === key || p.split(' ')[0] === key); return fits.length === 1 ? fits[0] : key; };
    return (a, b) => a === b || (a.startsWith('owner ') && b.startsWith('owner ') && who(a) === who(b));
}
const seen = (t: TaskResult): boolean => t.group === 'change' || t.group === 'question' || t.group === 'same';

export function score(m: MadeMeeting, result: ListResult): Score {
    const truth = truthOf(m);
    const equal = equalIn([...new Set([...cellsOf(m).map((c) => nameKey(c.who)), ...talkOf(m).map((l) => nameKey(l.speaker ?? ''))])].filter((p) => p !== ''));
    const s: Score = { tasks: result.tasks.length, shown: 0, realChanges: 0, mentions: truth.size, right: 0, wrongChange: [], wrongMatch: [], missedChange: [], missedMention: [], missedQuestion: [], questions: [], wrongInList: [], missedInList: [], miscounted: [] };
    const met = new Set<string>();
    for (const t of result.tasks) {
        const name = nameKey(t.row.name);
        const real = truth.get(name);
        met.add(name);
        if (seen(t)) s.shown++;
        if (seen(t) && !real) s.wrongMatch.push(t.row.name);
        for (const c of t.changes) if (real?.changes.some((r) => equal(stated(c), r))) s.right++; else s.wrongChange.push(`${t.row.name}: ${stated(c)}`);
        if (!real) continue;
        if (!seen(t)) s.missedMention.push(t.row.name);
        // A question about which task it is covers every kind.
        for (const r of real.open) if (!t.questions.some((q) => q.kind === undefined || q.kind === r.split(' ')[0])) s.missedQuestion.push(`${t.row.name}: ${r} [${t.group}]`);
        for (const r of real.changes) {
            s.realChanges++;
            if (t.changes.some((c) => equal(stated(c), r))) continue;
            if (t.questions.length > 0) s.questions.push(`${t.row.name}: ${r} (${t.questions.map((q) => `${q.kind ?? ''} ${q.reason}`).join(', ')})`); else s.missedChange.push(`${t.row.name}: ${r} [${t.group}]`);
        }
    }
    // A task that was not read from a picture is missed as well.
    for (const [name, real] of truth) if (!met.has(name)) { s.missedQuestion.push(...real.open.map((r) => `${name}: ${r} (not read)`)); s.missedMention.push(`${name} (not read)`); s.realChanges += real.changes.length; s.missedChange.push(...real.changes.map((r) => `${name}: ${r} (not read)`)); }
    // Every open task of the list is there once, also the ones nobody spoke about.
    const open = cellsOf(m).filter((c) => c.state !== 'd').map((c) => nameKey(c.name));
    for (const name of new Set([...open, ...result.tasks.map((t) => nameKey(t.row.name))])) {
        const given = result.tasks.filter((t) => nameKey(t.row.name) === name).length;
        if (given !== 1 || !open.includes(name)) s.miscounted.push(`${name} is there ${given} times`);
    }
    const should = new Map(actionsOf(m).map((a) => [a.action.id, a.task]));
    for (const id of should.keys()) {
        const given = result.actions.filter((a) => a.action.id === id).length;
        if (given !== 1) s.miscounted.push(`${id} is there ${given} times`);
    }
    for (const a of result.actions) {
        const right = should.get(a.action.id) ?? null;
        if (a.is === 'in-list' && nameKey(a.row.name) !== right) s.wrongInList.push(`${a.action.text} = ${a.row.name}`);
        if (a.is !== 'in-list' && right !== null) s.missedInList.push(`${a.action.text} (${a.is})`);
    }
    return s;
}
