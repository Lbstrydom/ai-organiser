/**
 * The shared version of a meeting or voice note (pure): what "Share this meeting…" shows, line by line, and what is left of it when the
 * person has taken lines out. The window's rows, the copy for Teams and Outlook and the Word file all come from one snapshot, so what is
 * shown is what goes out. The note is never changed.
 */
import { sameOwnerHeading } from './meetingActions';
import { YOUR_MOVE_PREFIX } from './execBriefShape';
import type { Block, DocumentAction, MeetingDocument, Run, Section } from './meetingDocument';
import { NO_OWNER } from './meetingNoteFormat';
import { MINE_HEADING } from './noteHeadings';

type SectionKey = Section['id'];
/** The words the shared version adds to the note's own, used by the window, the copy and Word alike */
export interface ShareLabels {
    /** `next` and `asked`: what the actions section is called in a brief note and in one of an information meeting */
    sections: Record<SectionKey | 'next' | 'asked', string>;
    /** The heading over actions that have no person */
    nobody: string;
    /** The name over the user's own actions while the app does not know their name: "Your actions" would be the reader's */
    unnamed: string;
    /** After the name of a person who has actions and was not at the meeting */
    away: string;
    /** "due {date}" */
    due: string;
    dateNeeded: string;
    done: string;
    why: string;
    /** A `YYYY-MM-DD` as the reader should see it */
    formatDate: (iso: string, style: 'long' | 'short') => string;
}

/** `line` is what can be taken out by itself; every other row stands for the lines under it. */
export interface ShareRow { id: string; parent?: string; kind: 'section' | 'person' | 'group' | 'line'; depth: number; runs: Run[]; /** which section, for a `section` row */ section?: SectionKey }

/** One person's actions; `owner` is null for those nobody has taken */
export interface ActionGroup { owner: string | null; away: boolean; actions: DocumentAction[] }

type Piece = Block | { type: 'action'; action: DocumentAction };
interface Node { row: ShareRow; children: Node[]; make: (kept: Piece[]) => Piece[] }
interface SectionNode { row: ShareRow; id: SectionKey; details: boolean; children: Node[] }

export interface ShareSnapshot {
    /** Every row, topics and details included, in the order they go out */
    rows: ShareRow[];
    /** Is there anything beyond the first page? */
    hasDetails: boolean;
    /** The user's own actions are in it and the app does not know their name */
    unnamed: boolean;
    doc: Omit<MeetingDocument, 'sections'>;
    sections: SectionNode[];
}

/** The first page, in this order whatever the order in the note; then what goes out only when it is asked for */
const FIRST: readonly SectionKey[] = ['inShort', 'bottom', 'glance', 'summary', 'changes', 'meaning', 'decided', 'open', 'questions', 'terms', 'ideas', 'actions'];
const DETAILS: readonly SectionKey[] = ['topics', 'agenda', 'worth', 'added', 'minutes'];

export const sectionTitle = (doc: Pick<MeetingDocument, 'layout'>, id: SectionKey, names: ShareLabels['sections']): string =>
    names[id !== 'actions' ? id : doc.layout === 'brief' ? 'next' : doc.layout === 'info' ? 'asked' : 'actions'];

/** By person in the order they first appear, one group each; those nobody has taken come last. */
export function actionGroups(actions: readonly DocumentAction[]): ActionGroup[] {
    const groups: ActionGroup[] = [];
    for (const a of actions) {
        const name = a.owner.trim();
        const owner = name === '' || sameOwnerHeading(name, NO_OWNER) ? null : name;
        const found = groups.find((g) => (owner === null || g.owner === null ? g.owner === owner : sameOwnerHeading(g.owner, owner)));
        if (found) { found.actions.push(a); found.away ||= a.away === true; } else groups.push({ owner, away: a.away === true, actions: [a] });
    }
    return groups.sort((a, b) => Number(a.owner === null) - Number(b.owner === null));
}

/** The line over a person's actions, the same in the window, the copy and Word */
export const personRuns = (g: Pick<ActionGroup, 'owner' | 'away'>, labels: ShareLabels): Run[] => [{ text: `${g.owner ?? labels.nobody}${g.away && g.owner !== null ? ` (${labels.away})` : ''}` }];

/** The user's own heading without a name, as a person among the others; and what is said of a person is said of all their actions, so a line taken out never changes it. */
function withPeople(actions: readonly DocumentAction[], labels: ShareLabels): DocumentAction[] {
    const named = actions.map((a) => (sameOwnerHeading(a.owner, MINE_HEADING.slice(3)) ? { ...a, owner: labels.unnamed } : a));
    const away = new Set(actionGroups(named).filter((g) => g.away).flatMap((g) => g.actions));
    return named.map((a) => (away.has(a) ? { ...a, away: true as const } : a));
}

/** An action as it reads everywhere: its text, struck through when done, the date and "done" in brackets, and its reason on a line below. */
export function actionRuns(a: DocumentAction, labels: ShareLabels): Run[] {
    const after = [a.due ? labels.due.replace('{date}', () => labels.formatDate(a.due ?? '', 'short')) : a.dueNeeded ? labels.dateNeeded : '', a.done ? labels.done : ''].filter((x) => x !== '');
    return [
        ...(a.done ? a.runs.map((r) => ({ ...r, strike: true })) : a.runs),
        ...(after.length > 0 ? [{ text: ` (${after.join(', ')})` }] : []),
        ...(a.why ? [{ text: `${labels.why}: ${a.why}`, italic: true, newLine: true as const }] : []),
    ];
}

// ---- cleaning the text ------------------------------------------------------------------------------------------------------

const TIME_AT_END = /\s*\((?:\d+:)?\d{1,2}:\d{2}\)\s*$/;
/** "Lunch is at (12:30)": the sentence needs its time, so it is a time of day */
const NEEDS_TIME = /(?:^|\s)(?:at|by|from|to|until|till|before|after|around|about|and|since)$/i;
const textOf = (runs: readonly Run[]): string => runs.map((r) => r.text).join('');
/**
 * Without the recording time a line or a topic's title ends with, such as `(12:03)`. A time inside a sentence stays. The line is read as a
 * whole, so bold inside the time or before it changes nothing.
 */
// @duplicate-justification: target=src/services/meetingPipeline/meetingDocument.ts:withoutTime reason=that one cuts plain text while reading the note; this one keeps the formatting and a time of day
function withoutTime(runs: readonly Run[]): Run[] {
    const text = textOf(runs);
    const at = TIME_AT_END.exec(text)?.index;
    if (at === undefined || NEEDS_TIME.test(text.slice(0, at))) return [...runs];
    let left = at;
    return runs.flatMap((r) => { const kept = r.text.slice(0, left); left -= kept.length; return kept === '' ? [] : [{ ...r, text: kept }]; });
}

/** A real calendar day, written `YYYY-MM-DD` */
function isDay(s: string): boolean {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
    return d !== null && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}
type FormatDate = ShareLabels['formatDate'];
/** "Date: 2026-12-10" and a table cell that is only a day read like the other dates. */
function factRuns(runs: Run[], formatDate: FormatDate): Run[] {
    if (runs.length !== 2 || !runs[0].bold || !/:\s*$/.test(runs[0].text) || !isDay(runs[1].text.trim())) return runs;
    return [runs[0], { text: `${/\s$/.test(runs[0].text) ? '' : ' '}${formatDate(runs[1].text.trim(), 'long')}` }];
}
function cellRuns(runs: Run[], formatDate: FormatDate): Run[] {
    const text = textOf(runs).trim();
    return isDay(text) ? [{ ...runs[0], text: formatDate(text, 'short') }] : runs;
}

function clean(blocks: readonly Block[], formatDate: FormatDate): Block[] {
    return blocks.flatMap((b): Block[] => {
        switch (b.type) {
            case 'code': return [b];
            case 'table': return [{ ...b, rows: b.rows.map((r) => r.map((c) => cellRuns(withoutTime(c), formatDate))) }];
            case 'box': return [{ ...b, title: withoutTime(b.title), blocks: clean(b.blocks, formatDate) }];
            default: {
                const runs = withoutTime(b.runs);
                return textOf(runs).trim() === '' ? [] : [{ ...b, runs: b.type === 'paragraph' ? factRuns(runs, formatDate) : runs }];
            }
        }
    });
}

const HEAD_DAY = /^(\d{1,2}) (January|February|March|April|May|June|July|August|September|October|November|December) (\d{4})(?: · |$)/;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** A note in levels opens with its day and its people: the day goes when it is the one already under the title. */
function withoutHeadDay(blocks: Block[], date: string | undefined): Block[] {
    const first = blocks[0];
    if (!date || first?.type !== 'paragraph') return blocks;
    const m = HEAD_DAY.exec(first.runs[0].text);
    if (!m || `${m[3]}-${String(MONTHS.indexOf(m[2]) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}` !== date) return blocks;
    const text = first.runs[0].text.slice(m[0].length);
    const runs = [...(text === '' ? [] : [{ ...first.runs[0], text }]), ...first.runs.slice(1)];
    return runs.length === 0 ? blocks.slice(1) : [{ ...first, runs }, ...blocks.slice(1)];
}

const OWN_LINE = YOUR_MOVE_PREFIX.replace(/^- /, '');
/** What a brief note says to its reader is wrong for anybody else: "Your move", which only repeats an action, goes, and "Added by you" is "Added". */
function forOthers(blocks: readonly Block[]): Block[] {
    return blocks.flatMap((b): Block[] => {
        if (b.type !== 'item') return [b];
        if (textOf(b.runs).startsWith(OWN_LINE)) return [];
        return [{ ...b, runs: b.runs.map((r, i) => (i === 0 ? { ...r, text: r.text.replace(/^Added by you\b/, 'Added') } : r)) }];
    });
}

/** Is this one topic of a note in levels: a title with something under it? */
export const isTopic = (b: Block): b is Extract<Block, { type: 'box' }> => b.type === 'box' && b.title.length > 0;

// ---- the snapshot -----------------------------------------------------------------------------------------------------------

/** One section of each kind: a second one under the same heading is added to the first, never lost */
function merged(sections: MeetingDocument['sections']): MeetingDocument['sections'] {
    const out: MeetingDocument['sections'] = [];
    for (const s of sections) {
        const at = out.findIndex((x) => x.id === s.id);
        const first = out[at];
        if (!first) out.push(s);
        else if (first.id === 'actions') { if (s.id === 'actions') out[at] = { ...first, actions: [...first.actions, ...s.actions] }; } else if (s.id !== 'actions') out[at] = { ...first, blocks: [...first.blocks, ...s.blocks] };
    }
    return out;
}

/** The rows and what each stands for. Made once, when the window opens: every id lasts as long as the window. */
export function shareSnapshot(doc: MeetingDocument, labels: ShareLabels): ShareSnapshot {
    const rows: ShareRow[] = [];
    const add = (row: Omit<ShareRow, 'id'>): ShareRow => { const made = { id: `r${rows.length}`, ...row }; rows.push(made); return made; };

    const nodes = (blocks: readonly Block[], parent: string, depth: number): Node[] => {
        const out: Node[] = [];
        /** The end of what hangs under the block at `i` */
        const end = (i: number, under: (b: Block) => boolean): number => { let j = i + 1; while (j < blocks.length && under(blocks[j])) j++; return j; };
        const line = (runs: Run[], make: Node['make'], under: readonly Block[] = []): void => {
            const row = add({ parent, kind: 'line', depth, runs });
            out.push({ row, make, children: nodes(under, row.id, depth + 1) });
        };
        const group = (runs: Run[], under: readonly Block[], make: Node['make']): void => {
            const row = add({ parent, kind: 'group', depth, runs });
            out.push({ row, make, children: nodes(under, row.id, depth + 1) });
        };
        for (let i = 0; i < blocks.length; i++) {
            const b = blocks[i];
            switch (b.type) {
                case 'paragraph': line(b.runs, () => [b]); break;
                case 'code': line([{ text: b.lines.join('\n') }], () => [b]); break;
                case 'item': {
                    const to = end(i, (x) => x.type === 'item' && x.level > b.level);
                    line(b.runs, (kept) => [b, ...kept], blocks.slice(i + 1, to));
                    i = to - 1;
                    break;
                }
                case 'heading': {
                    const to = end(i, (x) => x.type !== 'heading' || x.level > b.level);
                    if (to === i + 1) line(b.runs, () => [b]);
                    else group(b.runs, blocks.slice(i + 1, to), (kept) => [b, ...kept]);
                    i = to - 1;
                    break;
                }
                case 'box':
                    if (b.title.length === 0) out.push(...nodes(b.blocks, parent, depth));
                    else if (b.blocks.length === 0) line(b.title, () => [b]);
                    else group(b.title, b.blocks, (kept) => [{ ...b, blocks: kept.filter((k): k is Block => k.type !== 'action') }]);
                    break;
                case 'table': {
                    const [head, ...body] = b.rows;
                    const cells = (r: readonly Run[][]): Run[] => r.flatMap((c, n) => (n === 0 ? c : [{ text: ' | ' }, ...c]));
                    if (body.length === 0) { line(cells(head), () => [b]); break; }
                    const row = add({ parent, kind: 'group', depth, runs: cells(head) });
                    out.push({
                        row,
                        make: (kept) => [{ type: 'table', rows: [head, ...kept.flatMap((k) => (k.type === 'table' ? k.rows : []))] }],
                        children: body.map((r) => ({ row: add({ parent: row.id, kind: 'line', depth: depth + 1, runs: cells(r) }), make: () => [{ type: 'table' as const, rows: [r] }], children: [] })),
                    });
                    break;
                }
            }
        }
        return out;
    };
    const actionNodes = (actions: readonly DocumentAction[], parent: string): Node[] => {
        const lines = (list: readonly DocumentAction[], under: string, depth: number): Node[] => list.map((action) => ({ row: add({ parent: under, kind: 'line', depth, runs: actionRuns(action, labels) }), make: () => [{ type: 'action' as const, action }], children: [] }));
        if (doc.kind === 'voice') return lines(actions, parent, 1);
        return actionGroups(actions).map((g) => {
            const row = add({ parent, kind: 'person', depth: 1, runs: personRuns(g, labels) });
            return { row, make: (kept) => kept, children: lines(g.actions, row.id, 2) };
        });
    };

    const sections: SectionNode[] = [];
    const found = merged(doc.sections);
    for (const id of [...FIRST, ...DETAILS]) {
        const s = found.find((x) => x.id === id);
        if (!s) continue;
        const from = rows.length;
        const row = add({ kind: 'section', depth: 0, runs: [{ text: sectionTitle(doc, id, labels.sections) }], section: id });
        let children: Node[];
        if (s.id === 'actions') children = actionNodes(withPeople(s.actions, labels).map((a) => ({ ...a, runs: withoutTime(a.runs), ...(a.why ? { why: textOf(withoutTime([{ text: a.why }])) } : {}) })), row.id);
        else {
            const cleaned = clean(s.blocks, labels.formatDate);
            const blocks = id === 'inShort' ? withoutHeadDay(cleaned, doc.date) : doc.layout === 'brief' ? forOthers(cleaned) : cleaned;
            // Word folds everything under a topic's title, so whatever is not a topic comes first: nothing is hidden under a title it does not belong to.
            // The two parts are read apart, so a heading typed among the topics takes none of them under it
            children = (id === 'topics' ? [blocks.filter((b) => !isTopic(b)), blocks.filter(isTopic)] : [blocks]).flatMap((part) => nodes(part, row.id, 1));
        }
        if (children.length === 0) rows.length = from;
        else sections.push({ row, id, details: DETAILS.includes(id), children });
    }
    const unnamed = doc.sections.some((s) => s.id === 'actions' && s.actions.some((a) => sameOwnerHeading(a.owner, MINE_HEADING.slice(3))));
    return { rows, unnamed, hasDetails: sections.some((s) => s.details), doc: { kind: doc.kind, ...(doc.layout ? { layout: doc.layout } : {}), title: doc.title, ...(doc.date ? { date: doc.date } : {}), leftOut: doc.leftOut }, sections };
}

/** Which rows are shown: all of them, or the first page alone */
export function visibleRows(snap: ShareSnapshot, details: boolean): ShareRow[] {
    if (details) return snap.rows;
    const until = snap.sections.find((s) => s.details);
    return until ? snap.rows.slice(0, snap.rows.indexOf(until.row)) : snap.rows;
}

/** The person's choice: the ids of the lines taken out. Rows that stand for others are never in it. */
export type TakenOut = ReadonlySet<string>;

/** An id is the row's place in the list, so a click on a long note never searches it. */
const placeOf = (id: string): number => Number(id.slice(1));

/** Every row under this one, itself included. Rows are listed parent first, so what hangs under a row follows it directly. */
export function rowsUnder(snap: ShareSnapshot, id: string): ShareRow[] {
    const at = placeOf(id);
    if (!snap.rows[at]) return [];
    let end = at + 1;
    while (end < snap.rows.length && snap.rows[end].depth > snap.rows[at].depth) end++;
    return snap.rows.slice(at, end);
}

/**
 * Take a row out, or put it back. Out: everything under it goes too. Back: everything under it comes back, and the lines it hangs under,
 * because a line cannot go out without the one it belongs to.
 */
export function toggle(snap: ShareSnapshot, out: TakenOut, id: string, goesOut: boolean): Set<string> {
    const next = new Set(out);
    const under = rowsUnder(snap, id).filter((r) => r.kind === 'line');
    if (!goesOut) { for (const r of under) next.add(r.id); return next; }
    for (const r of under) next.delete(r.id);
    for (const r of rowsAbove(snap, id)) next.delete(r.id);
    return next;
}

/** The rows this one hangs under, nearest first */
export function rowsAbove(snap: ShareSnapshot, id: string): ShareRow[] {
    const out: ShareRow[] = [];
    for (let up = snap.rows[placeOf(id)]?.parent; up !== undefined; up = snap.rows[placeOf(up)].parent) out.push(snap.rows[placeOf(up)]);
    return out;
}

/** Does this row go out: with all under it, in part, or not at all? */
export function rowState(snap: ShareSnapshot, out: TakenOut, id: string): 'all' | 'some' | 'none' {
    if (snap.rows[placeOf(id)]?.kind === 'line') return out.has(id) ? 'none' : 'all';
    const lines = rowsUnder(snap, id).filter((r) => r.kind === 'line');
    const kept = lines.filter((r) => !out.has(r.id)).length;
    return kept === 0 ? 'none' : kept === lines.length ? 'all' : 'some';
}

/** What goes out: the snapshot without the lines taken out, and without a topic, person, table or section that has none left. */
export function selected(snap: ShareSnapshot, choice: { details: boolean; out: TakenOut }): MeetingDocument {
    const keep = (nodes: readonly Node[]): Piece[] => nodes.flatMap((n) => {
        if (choice.out.has(n.row.id)) return [];
        const kept = keep(n.children);
        return n.row.kind !== 'line' && kept.length === 0 ? [] : n.make(kept);
    });
    const sections = snap.sections.filter((s) => choice.details || !s.details).flatMap((s): Section[] => {
        const kept = keep(s.children);
        if (kept.length === 0) return [];
        if (s.id === 'actions') return [{ id: 'actions', actions: kept.flatMap((k) => (k.type === 'action' ? [k.action] : [])) }];
        return [{ id: s.id, blocks: kept.filter((k): k is Block => k.type !== 'action') }];
    });
    return { ...snap.doc, sections };
}
