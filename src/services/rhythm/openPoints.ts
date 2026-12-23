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

export const TAKEN_OFF_KEY = 'aio-taken-off';
/** Rows of one note that are compared with newer ones; the rows after them stand on their own */
const COMPARED = 60;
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
    /** Still open in the notes before it */
    earlier: OpenRow[];
    takenOff: OpenRow[];
    /** Notes that could not be read, by title */
    unread: string[];
    /** The day of the oldest note read, when there are older ones that were not */
    since?: string;
    /** The record of decisions could not be read: a dismissed or finished action may be on the list */
    decisionsUnknown: boolean;
}

/** The one number shown everywhere: what is open in the last note and before it, without what was taken off. */
export const openCount = (l: OpenList): number => l.rows.length + l.earlier.length;

const normal = (s: string): string => plainLine(s).normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
const rowKey = async (letter: 'p' | 'a', parts: readonly string[]): Promise<string> => `${letter}-${(await sha256Hex(new TextEncoder().encode(parts.map(normal).join('\n')).buffer)).slice(0, 12)}`;

const UNANSWERED = /^not answered\.?$/i;
type Section = 'decided' | 'open' | 'asked';

/** The section a heading opens; a deeper heading stays in the section it is under. */
function sectionReader(): (heading: string, current: Section | null) => Section | null {
    let level = 0;
    return (heading, current) => {
        const own = /^#+/.exec(heading)![0].length;
        const name = heading.slice(own).trim().toLowerCase();
        const is = (h: string): boolean => name === h.replace(/^#+\s*/, '').toLowerCase();
        const opens: Section | null = is(BRIEF_HEADING.open) || is('Open questions') ? 'open'
            : is(BRIEF_HEADING.decided) || is('Decisions') ? 'decided' : is(LEVELS_HEADING.questions) ? 'asked' : null;
        if (opens !== null) { level = own; return opens; }
        return current !== null && own > level ? current : null;
    };
}

/** Read a meeting note's text. The time a line shows behind it is no part of what it says. */
export async function readMeetingNote(ref: NoteRef, meetingId: string, text: string): Promise<ReadNote> {
    const untimed = (t: string): string => plainLine(t.replace(MOMENT, ''));
    const points: Row[] = [];
    const decided: string[] = [];
    const add = async (said: string, under: string[], anchor: string): Promise<void> => {
        if (said === '') return;
        // A label with nothing behind it ("Options weighed:") is told apart by the lines under it
        const key = await rowKey('p', [meetingId, said, ...(said.endsWith(':') ? under : [])]);
        if (!points.some((p) => p.key === key)) points.push({ kind: 'point', key, text: said, under, anchor });
    };
    for (const b of sectionBullets<Section>(text, sectionReader())) {
        // Ticked by the person: closed by hand
        if (/^\[[xX]\]\s/.test(b.text)) continue;
        const said = untimed(b.text.replace(/^\[ \]\s+/, ''));
        const under = b.under.map(untimed).filter((u) => u !== '');
        if (b.section === 'decided') { if (said !== '') decided.push(said); }
        else if (b.section === 'open') await add(said, under, headingOf(text, 'open'));
        else if (under.some((u) => UNANSWERED.test(u))) await add(said, under.filter((u) => !UNANSWERED.test(u)), headingOf(text, 'asked'));
    }
    const actions: ReadNote['actions'] = [];
    for (const line of parseMeetingActions(text, [], false).lines) {
        const nobody = line.ownerKind === 'unassigned';
        const key = await rowKey('a', [meetingId, line.blockId ?? '', line.text, nobody ? '' : line.heading, line.due ?? '']);
        if (actions.some((a) => a.key === key)) continue;
        actions.push({ kind: 'action', key, text: line.text, under: [], anchor: line.blockId ? `^${line.blockId}` : '', owner: nobody ? '' : plainLine(line.heading), ...(line.due ? { due: line.due } : {}), line });
    }
    const held = readFrontmatterRecord(text)?.[TAKEN_OFF_KEY];
    const takenOff = new Set((Array.isArray(held) ? held : [held]).filter((k): k is string => typeof k === 'string'));
    return { ref, meetingId, points, decided, actions, takenOff };
}

/** The note's own heading of a section, as it is spelled there */
function headingOf(text: string, wanted: Section): string {
    const read = sectionReader();
    for (const l of text.split(/\r?\n/)) if (/^#{1,6}\s/.test(l) && read(l.trim(), null) === wanted) return l.replace(/^#+\s*/, '').trim();
    return '';
}

// ---- the same matter -------------------------------------------------------------------------------------------------------------------

/** The starts of a line's words: two lines that share fewer than two are never one matter, and need no closer look */
const starts = (text: string): Set<string> => new Set((normal(text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).map((w) => w.slice(0, 3)));
class Lines {
    private readonly seen = new Map<string, Set<string>>();
    private of(t: string): Set<string> { let s = this.seen.get(t); if (!s) { s = starts(t); this.seen.set(t, s); } return s; }
    near(a: string, b: string): boolean {
        if (normal(a) === normal(b)) return true;
        const [x, y] = [this.of(a), this.of(b)];
        let n = 0;
        for (const w of x) if (y.has(w) && ++n === 2) return true;
        return false;
    }
}
const same = (lines: Lines, a: string, b: string): boolean => lines.near(a, b) && (repeatsLine(a, b) || repeatsLine(b, a) || (tellsMatter(a, b) && tellsMatter(b, a)));
const tells = (lines: Lines, a: string, b: string): boolean => lines.near(a, b) && (repeatsLine(a, b) || repeatsLine(b, a) || tellsMatter(a, b) || tellsMatter(b, a));
const sameOwner = (a: Row, b: Row): boolean => (a.owner ?? '') === (b.owner ?? '') || sameOwnerHeading(a.owner ?? '', b.owner ?? '');
/** What a row says with the lines under it: a bare label says nothing by itself */
const words = (r: Row): string => (r.text.endsWith(':') ? [r.text, ...r.under].join(' ') : r.text);
const identical = (a: Row, b: Row): boolean => a.kind === b.kind && normal(words(a)) === normal(words(b)) && (a.kind === 'point' || (sameOwner(a, b) && a.due === b.due));

/**
 * The list, from the notes read (the last meeting first, then the ones before it, newest first).
 * An earlier row stands under a newer one that tells the same matter only while the newer one is open and shown. When that one is done or taken
 * off, the earlier row stands by itself again, unless it is the very same line (words, owner and date).
 */
export function buildOpenList(notes: readonly ReadNote[], standing: (note: ReadNote, line: ActionLine) => Standing | null, extra: Pick<OpenList, 'unread' | 'since' | 'decisionsUnknown'>): OpenList | null {
    if (notes.length === 0) return null;
    const off = new Set(notes.flatMap((n) => [...n.takenOff]));
    const list: OpenList = { last: notes[0].ref, rows: [], earlier: [], takenOff: [], ...extra };
    const lines = new Lines();
    const shown: OpenRow[] = [];
    const closed: Row[] = [];
    const said: OpenRow['told'] = [];
    notes.forEach((note, at) => {
        const done: Array<Row & { line: ActionLine }> = [];
        const open: Array<{ row: Row; sent: boolean }> = note.points.map((row) => ({ row, sent: false }));
        for (const a of note.actions) {
            const s = a.line.ticked ? 'done' : standing(note, a.line);
            if (s === 'done') done.push(a);
            else if (s !== 'dismissed') open.push({ row: a, sent: s === 'sent' });
        }
        const found: OpenRow[] = [];
        open.forEach(({ row: { kind, key, text, under, anchor, owner, due }, sent }, i) => {
            const row: OpenRow = { kind, key, text, under, anchor, ...(owner === undefined ? {} : { owner }), ...(due === undefined ? {} : { due }), from: note.ref, sent, older: [], told: [] };
            if (off.has(key)) { list.takenOff.push(row); return; }
            if (closed.some((c) => identical(c, row))) return;
            const gone = list.takenOff.find((t) => t.from !== note.ref && identical(t, row));
            if (gone) { gone.older.push({ from: note.ref, key, text }); return; }
            if (i < COMPARED) {
                const newer = shown.find((s) => s.kind === kind && (kind === 'point' || sameOwner(s, row)) && same(lines, words(s), words(row)));
                if (newer) { newer.older.push({ from: note.ref, key, text }); return; }
                row.told = said.filter((x) => tells(lines, x.text, words(row))).slice(0, TOLD);
            }
            found.push(row);
        });
        (at === 0 ? list.rows : list.earlier).push(...found);
        shown.push(...found);
        closed.push(...done);
        said.push(...note.decided.map((text) => ({ kind: 'decided' as const, text, from: note.ref })), ...done.map((d) => ({ kind: 'done' as const, text: d.text, from: note.ref })));
    });
    return list;
}
