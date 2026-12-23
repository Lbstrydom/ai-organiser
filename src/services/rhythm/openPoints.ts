/**
 * What is still open from the last meeting of a series (pure, no model call): the open points and the actions not done, as the notes say them.
 * The note is the source. Silence never closes anything: what an earlier note left open stays until it is done, or the person takes it off this
 * list. A newer meeting that decided or did the matter is shown beside the row and changes nothing by itself.
 */
import { sha256Hex } from '../attachmentDuplicateService';
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { repeatsLine, tellsMatter } from '../meetingPipeline/execBrief';
import { BRIEF_HEADING, LEVELS_HEADING } from '../meetingPipeline/execBriefShape';
import { MOMENT } from '../meetingPipeline/execBriefRender';
import { parseMeetingActions, sameOwnerHeading, type ActionLine } from '../meetingPipeline/meetingActions';
import { plainLine } from '../meetingPipeline/meetingNoteFormat';
import { sectionBullets } from '../meetingPipeline/priorMatters';
import { yieldToUi } from '../../utils/textChunker';

export const TAKEN_OFF_KEY = 'aio-taken-off';
/** The most newer lines shown under one row */
const TOLD = 2;

export interface NoteRef { path: string; title: string; day: string }

interface Row {
    kind: 'point' | 'action';
    key: string;
    text: string;
    under: string[];
    /** Where in the note it stands: a heading, or the action's block */
    anchor: string;
    /** Actions only: the owner's heading ('' when nobody has it) and the date */
    owner?: string;
    due?: string;
}
/** A note as it was read. `actions` are not judged yet: whether one is done is also a matter of the record and the report. */
export interface ReadNote {
    ref: NoteRef; meetingId: string;
    points: Row[];
    /** Points the person ticked in the note: closed by hand */
    closed: Row[];
    decided: string[];
    actions: Array<Row & { line: ActionLine }>;
    takenOff: ReadonlySet<string>;
}

/** What is known of an action besides its tick. */
export type Standing = 'done' | 'dismissed' | 'sent';

export interface OpenRow extends Omit<Row, 'kind'> {
    kind: 'point' | 'action';
    from: NoteRef;
    /** A task in Google Tasks that is not done there */
    sent: boolean;
    /** The same matter in earlier notes, newest first */
    older: Array<{ from: NoteRef; key: string; text: string }>;
    /** What a newer meeting said of it */
    told: Array<{ kind: 'decided' | 'done'; text: string; from: NoteRef }>;
}
export interface OpenList {
    last: NoteRef;
    /** Still open in the last note */
    rows: OpenRow[];
    /** Still open in the notes before it, up to three months back */
    earlier: OpenRow[];
    /** Still open, and not raised in the three months before the last meeting */
    old: OpenRow[];
    takenOff: OpenRow[];
    /** Notes that could not be read, by title */
    unread: string[];
    /** The record of decisions or the sweep report could not be read: a dismissed or finished action may be on the list */
    decisionsUnknown: boolean;
}

/** The one number shown everywhere: what is open in the last note and the three months before it, without what was taken off. */
export const openCount = (l: OpenList): number => l.rows.length + l.earlier.length;

/** Two words the notes used for one thing over time; which of them a line has says nothing about its matter */
const PROPOSED = /^(?:not agreed|proposed):\s+/i;
const normal = (s: string): string => plainLine(s).normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
const rowKey = async (letter: 'p' | 'a', parts: readonly string[]): Promise<string> => `${letter}-${(await sha256Hex(new TextEncoder().encode(parts.map(normal).join('\n')).buffer)).slice(0, 12)}`;

const UNANSWERED = /^not answered\.?$/i;
/** What a section holds, and its heading as the note spells it (a note can have two of one kind) */
type Section = `${'decided' | 'open' | 'asked'}|${string}`;

/** The section a heading opens; a deeper heading stays in the section it is under. */
function sectionReader(): (heading: string, current: Section | null) => Section | null {
    let level = 0;
    return (heading, current) => {
        const own = /^#+/.exec(heading)![0].length;
        const spelled = heading.slice(own).trim();
        const name = spelled.toLowerCase();
        const is = (h: string): boolean => name === h.replace(/^#+\s*/, '').toLowerCase();
        const opens = is(BRIEF_HEADING.open) || is('Open questions') ? 'open'
            : is(BRIEF_HEADING.decided) || is('Decisions') ? 'decided' : is(LEVELS_HEADING.questions) ? 'asked' : null;
        if (opens !== null) { level = own; return `${opens}|${spelled}`; }
        return current !== null && own > level ? current : null;
    };
}

/** Read a meeting note's text. The time a line shows behind it is no part of what it says. */
export async function readMeetingNote(ref: NoteRef, meetingId: string, text: string): Promise<ReadNote> {
    const untimed = (t: string): string => plainLine(t.replace(MOMENT, ''));
    const points: Row[] = [];
    const closed: Row[] = [];
    const decided: string[] = [];
    const keys = new Set<string>();
    const add = async (said: string, under: string[], anchor: string, into = points): Promise<void> => {
        if (said === '') return;
        // A label with nothing behind it ("Options weighed:") is told apart by the lines under it
        const key = await rowKey('p', [meetingId, said.replace(PROPOSED, ''), ...(said.endsWith(':') ? under : [])]);
        if (into.some((r) => r.key === key)) return;
        into.push({ kind: 'point', key, text: said, under, anchor });
    };
    for (const b of sectionBullets<Section>(text, sectionReader())) {
        const ticked = /^\[[xX]\]\s/.test(b.text);
        const said = untimed(b.text.replace(/^\[[ xX]\]\s+/, ''));
        const under = b.under.map(untimed).filter((u) => u !== '');
        const [kind, anchor] = [b.section.slice(0, b.section.indexOf('|')), b.section.slice(b.section.indexOf('|') + 1)];
        if (ticked) { if (kind !== 'decided') await add(said, under, anchor, closed); }
        else if (kind === 'decided') { if (said !== '') decided.push(said); }
        else if (kind === 'open') await add(said, under, anchor);
        else if (under.some((u) => UNANSWERED.test(u))) await add(said, under.filter((u) => !UNANSWERED.test(u)), anchor);
    }
    const actions: ReadNote['actions'] = [];
    for (const line of parseMeetingActions(text, [], false).lines) {
        const nobody = line.ownerKind === 'unassigned';
        const key = await rowKey('a', [meetingId, line.blockId ?? '', line.text, nobody ? '' : line.heading, line.due ?? '']);
        if (keys.has(key)) continue;
        keys.add(key);
        actions.push({ kind: 'action', key, text: line.text, under: [], anchor: line.blockId ? `^${line.blockId}` : '', owner: nobody ? '' : plainLine(line.heading), ...(line.due ? { due: line.due } : {}), line });
    }
    const held = readFrontmatterRecord(text)?.[TAKEN_OFF_KEY];
    const takenOff = new Set((Array.isArray(held) ? held : [held]).filter((k): k is string => typeof k === 'string'));
    // The same line both ticked and not: it is still open
    return { ref, meetingId, points, closed: closed.filter((c) => !points.some((r) => r.key === c.key)), decided, actions, takenOff };
}

// ---- the same matter -------------------------------------------------------------------------------------------------------------------

/** Words in nearly every line, and words of one or two letters: lines that share only these are no candidates (`tellsMatter` leaves them out as well) */
const EVERYWHERE = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'will', 'would', 'should', 'are', 'was', 'has', 'have']);
/** The starts of a line's words, without a label before it ("Risk:"), as the comparison leaves it out too */
const startsOf = (text: string): Set<string> => new Set((normal(text).replace(/^[\p{L}][\p{L} ]{0,30}:\s+/u, '').match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2 && !EVERYWHERE.has(w)).map((w) => w.slice(0, 3)));
/**
 * Lines by the starts of their words, so that a long series compares only lines that could be one matter: the comparison needs three words in
 * common and half of a line's words of substance, or a short line that stands whole in the other. A third of all its words is asked here; a
 * line with many small words can be missed by that, and then the matter stands twice, which closes nothing.
 */
class Lines<T> {
    private readonly items: Array<{ text: string; item: T; starts: number }> = [];
    private readonly byStart = new Map<string, number[]>();
    private readonly byText = new Map<string, number[]>();
    private static put(map: Map<string, number[]>, key: string, at: number): void { const l = map.get(key); if (l) l.push(at); else map.set(key, [at]); }
    add(text: string, item: T): void {
        const starts = startsOf(text);
        const at = this.items.push({ text, item, starts: starts.size }) - 1;
        Lines.put(this.byText, normal(text), at);
        for (const s of starts) Lines.put(this.byStart, s, at);
    }
    /** The lines that could tell the same matter, in the order they were added */
    near(text: string): Array<{ text: string; item: T }> {
        const starts = startsOf(text);
        const shared = new Map<number, number>();
        for (const s of starts) for (const at of this.byStart.get(s) ?? []) shared.set(at, (shared.get(at) ?? 0) + 1);
        const hits = new Set(this.byText.get(normal(text)) ?? []);
        for (const [at, n] of shared) {
            const least = Math.min(starts.size, this.items[at].starts);
            if (n >= Math.min(3, least) && n * 3 >= least) hits.add(at);
        }
        return [...hits].sort((a, b) => a - b).map((at) => this.items[at]);
    }
}
const same = (a: string, b: string): boolean => repeatsLine(a, b) || repeatsLine(b, a) || (tellsMatter(a, b) && tellsMatter(b, a));
const tells = (a: string, b: string): boolean => repeatsLine(a, b) || repeatsLine(b, a) || tellsMatter(a, b) || tellsMatter(b, a);
/** The newer line says all that the older one says, in its words: only then does what closed the newer one close the older one too */
const covers = (newer: string, older: string): boolean => normal(newer) === normal(older) || repeatsLine(older, newer);
const sameOwner = (a: Row, b: Row): boolean => (a.owner ?? '') === (b.owner ?? '') || sameOwnerHeading(a.owner ?? '', b.owner ?? '');
const TURN_MS = 25;
/** What a row says with the lines under it: a bare label says nothing by itself */
const words = (r: Row): string => (r.text.endsWith(':') ? [r.text, ...r.under].join(' ') : r.text).replace(PROPOSED, '');
const alike = (a: Row, b: Row): boolean => a.kind === b.kind && (a.kind === 'point' || sameOwner(a, b));

/** The day three months before: the last day of a shorter month when there is no such day */
export function threeMonthsBefore(day: string): string {
    const [y, m, d] = day.split('-').map(Number);
    const last = new Date(Date.UTC(y, m - 3, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 4, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * The list, from the notes read (the last meeting first, then the ones before it, newest first).
 * An earlier row stands under a newer open one that tells the same matter. When the newer one is done, ticked or taken off, an earlier row that
 * says no more than it did is closed with it; one that says something else stands again, with what was done shown beside it.
 */
type BuildArgs = [notes: readonly ReadNote[], standing: (note: ReadNote, line: ActionLine) => Standing | null, extra: Pick<OpenList, 'unread' | 'decisionsUnknown'>];
export function buildOpenList(...args: BuildArgs): OpenList | null {
    const steps = openListSteps(...args);
    for (;;) { const s = steps.next(); if (s.done) return s.value; }
}

/** The same list, giving the app a turn whenever it worked for `TURN_MS`: a series of years is thousands of lines */
export async function buildOpenListInTurns(...args: BuildArgs): Promise<OpenList | null> {
    const steps = openListSteps(...args);
    for (let since = performance.now(); ;) {
        const s = steps.next();
        if (s.done) return s.value;
        if (performance.now() - since < TURN_MS) continue;
        await yieldToUi();
        since = performance.now();
    }
}

function* openListSteps(...[notes, standing, extra]: BuildArgs): Generator<undefined, OpenList | null> {
    if (notes.length === 0) return null;
    const off = new Set(notes.flatMap((n) => [...n.takenOff]));
    const list: OpenList = { last: notes[0].ref, rows: [], earlier: [], old: [], takenOff: [], ...extra };
    const oldBefore = threeMonthsBefore(notes[0].ref.day);
    const shown = new Lines<OpenRow>();
    const closed = new Lines<Row>();
    const gone = new Lines<OpenRow>();
    const said = new Lines<OpenRow['told'][number]>();
    for (const [at, note] of notes.entries()) {
        const done: Array<Row & { line: ActionLine }> = [];
        const open: Array<{ row: Row; sent: boolean }> = note.points.map((row) => ({ row, sent: false }));
        for (const a of note.actions) {
            const s = a.line.ticked ? 'done' : standing(note, a.line);
            if (s === 'done') done.push(a);
            else if (s !== 'dismissed') open.push({ row: a, sent: s === 'sent' });
        }
        const found: OpenRow[] = [];
        const off_: OpenRow[] = [];
        for (const { row: { kind, key, text, under, anchor, owner, due }, sent } of open) {
            yield;
            const row: OpenRow = { kind, key, text, under, anchor, ...(owner === undefined ? {} : { owner }), ...(due === undefined ? {} : { due }), from: note.ref, sent, older: [], told: [] };
            const mine = words(row);
            if (off.has(key)) {
                // One matter taken off is one row, and Put back brings all of it back
                const newer = gone.near(mine).find((g) => alike(g.item, row) && same(g.text, mine));
                if (newer) newer.item.older.push({ from: note.ref, key, text }); else off_.push(row);
                continue;
            }
            if (closed.near(mine).some((c) => alike(c.item, row) && covers(c.text, mine))) continue;
            const was = gone.near(mine).find((g) => alike(g.item, row) && covers(g.text, mine));
            if (was) { was.item.older.push({ from: note.ref, key, text }); continue; }
            const newer = shown.near(mine).find((s) => alike(s.item, row) && same(s.text, mine));
            if (newer) { newer.item.older.push({ from: note.ref, key, text }); continue; }
            row.told = said.near(mine).filter((x) => tells(x.text, mine)).slice(0, TOLD).map((x) => x.item);
            found.push(row);
        }
        (at === 0 ? list.rows : note.ref.day < oldBefore ? list.old : list.earlier).push(...found);
        list.takenOff.push(...off_);
        for (const r of found) shown.add(words(r), r);
        for (const r of off_) gone.add(words(r), r);
        for (const r of [...done, ...note.closed]) closed.add(words(r), r);
        for (const text of note.decided) said.add(text, { kind: 'decided', text, from: note.ref });
        for (const d of done) said.add(d.text, { kind: 'done', text: d.text, from: note.ref });
    }
    return list;
}
