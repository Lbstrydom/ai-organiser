/**
 * What a remake found and the note does not have (pure): actions, with their owner, date, time and reason, and decisions. Nothing is
 * written here without the person's click; a line the person took out is not offered again.
 */
import { err, ok, type Result } from '../../core/result';
import { LEVELS_HEADING } from './execBriefShape';
import { GLANCE_CLOSE, MINUTES_OPEN, NO_ACTIONS, fencedLines } from './meetingNoteFormat';
import { actionsBounds, actionsHeadingOf, blockEnd, layoutGuard, layoutOf, moveActions, parseMeetingActions, sameOwnerHeading, unbolded } from './meetingActions';
import { inOrderOne, toOrderOne } from './meetingNoteOrder';
import { heldBy } from './priorMatters';
import { sameSaying } from './sameSaying';

export type LeftOutKind = 'action' | 'decision';
/** One line of a note, as it is compared and, when added, written: `lines` without a block id, the first one the line itself */
export interface NoteItem { kind: LeftOutKind; text: string; person: string; lines: string[]; due?: string }
export type LeftOutState = 'offered' | 'added' | 'declined';
/** `added`: the person added it once; still so while a remake is under way that may drop it */
export interface LeftOutItem extends NoteItem { id: string; state: LeftOutState; added?: true }
/** An item to show: with the line of the note that may say the same, when there is one */
export type ShownItem = LeftOutItem & { similar?: string };

/** The heading a layout lists what was decided under */
const DECISION_HEADINGS = [LEVELS_HEADING.decided, LEVELS_HEADING.changes, '### Decided', '### Decisions'];
const decisionHeading = (lines: readonly string[], layout: string): string => {
    if (layout === 'info') return LEVELS_HEADING.changes;
    const minutes = ['### Decided', '### Decisions'].find((h) => lines.some((l) => l.trim() === h));
    return minutes !== undefined && !lines.some((l) => l.trim() === LEVELS_HEADING.decided) ? minutes : LEVELS_HEADING.decided;
};
const unquoted = (line: string): string => line.replace(/^(?:>\s?)+/, '');
const BULLET = /^- (?!\[[ xX]\])(.*\S)\s*$/;
const ID = /\s+\^[\w-]+\s*$/;

/** The actions that stand on their own, and the decisions, of a note or a freshly made body */
export function itemsOf(text: string, myNames: readonly string[]): NoteItem[] {
    const one = toOrderOne(text, myNames);
    const lines = one.split(/\r?\n/);
    const out: NoteItem[] = [];
    for (const a of parseMeetingActions(one, myNames, false).lines) {
        if (a.under !== undefined) continue;
        const i = a.line - 1;
        const block = lines.slice(i, blockEnd(lines, i)).map((l) => l.replace(ID, ''));
        while (block.length > 1 && block[block.length - 1].trim() === '') block.pop();
        // A made body says no layout, so its bold is taken off here
        out.push({ kind: 'action', text: unbolded(a.text), person: a.heading, lines: block, ...(a.due ? { due: a.due } : {}) });
    }
    const fenced = fencedLines(lines);
    // Changes are where an information note lists decisions; a note with a Decided heading lists them there only
    const headings = lines.some((l) => /^#{2,3} Decided\s*$/.test(unquoted(l))) ? DECISION_HEADINGS.filter((h) => h !== LEVELS_HEADING.changes) : DECISION_HEADINGS;
    let inDecisions = false;
    lines.forEach((raw, i) => {
        if (fenced[i]) return;
        const line = unquoted(raw);
        if (/^#{2,3} /.test(line) || raw.startsWith('<!--')) { inDecisions = headings.includes(line.trim()); return; }
        if (!inDecisions) return;
        const m = BULLET.exec(line);
        if (!m) return;
        const under: string[] = [];
        for (let k = i + 1; k < lines.length && /^\s+\S/.test(unquoted(lines[k])); k++) under.push(unquoted(lines[k]));
        out.push({ kind: 'decision', text: m[1].replace(ID, ''), person: '', lines: [line.replace(ID, ''), ...under] });
    });
    return out;
}

/** One task for two people is two tasks */
const sameItem = (a: NoteItem, b: NoteItem): boolean => a.kind === b.kind && sameSaying(a.text, b.text) && sameOwner(a.person, b.person);
const sameOwner = (a: string, b: string): boolean => a === b || sameOwnerHeading(a, b);
/** The note has it: the very words, or the same saying under the same owner */
const inNote = (item: NoteItem, note: readonly NoteItem[]): boolean =>
    note.some((n) => sameItem(n, item));

/** The offered items the note still lacks, each with the line of the note that may say the same */
export function stillMissing(stored: readonly LeftOutItem[], note: string, myNames: readonly string[]): ShownItem[] {
    const has = itemsOf(note, myNames);
    const texts = [...has.map((h) => h.text), ...openLines(note, myNames)];
    return stored.filter((s) => s.state === 'offered' && !inNote(s, has)).map((s) => {
        const similar = texts.find((t) => sameSaying(t, s.text) || heldBy(s.text, [t]));
        return similar === undefined ? s : { ...s, similar };
    });
}

/** The bullets of Still open: a decision may stand there as proposed */
function openLines(note: string, myNames: readonly string[]): string[] {
    let open = false;
    return toOrderOne(note, myNames).split(/\r?\n/).flatMap((raw) => {
        const line = unquoted(raw);
        if (/^#{2,3} /.test(line) || raw.startsWith('<!--')) { open = line.trim() === LEVELS_HEADING.open; return []; }
        const m = open ? BULLET.exec(line) : null;
        return m ? [m[1]] : [];
    });
}

export interface Remade {
    /** The note as the remake found it, and the body it made */
    before: string;
    rendered: string;
    /** The lines the app wrote into the note last, when known */
    written: ReadonlyArray<{ line: string; person?: string }> | null;
    /** Start fresh: the old actions count as found too */
    fresh: boolean;
}

/**
 * The stored items after a remake that is about to write. Found: what the new body has, the old note's decisions (the body replaces that
 * section) and, on Start fresh, its actions. A line the app wrote that the note no longer had was taken out by the person. An item added
 * earlier stays added only when the person took it out again; one the remake itself would drop is offered again.
 */
export function afterRemake(stored: readonly LeftOutItem[], run: Remade, myNames: readonly string[], newId: () => string): LeftOutItem[] {
    const before = itemsOf(run.before, myNames);
    const found = [...itemsOf(run.rendered, myNames), ...before.filter((b) => b.kind === 'decision' || run.fresh)];
    // A line the app wrote: still there under its id, it is the person's wording and what was found is in the note; gone, they took it out
    const own = (run.written ?? []).flatMap((w) => {
        const m = /^- \[[ xX]\]\s*(.*?)(?:\s+\^([\w-]+))?\s*$/.exec(w.line);
        return m ? [{ text: m[1], person: w.person, stands: m[2] !== undefined && run.before.includes(`^${m[2]}`), same: before.some((x) => x.kind === 'action' && sameSaying(x.text, m[1])) }] : [];
    });
    const out: LeftOutItem[] = stored.map((s) => (s.state === 'added' && before.some((b) => sameItem(b, s)) ? { ...s, state: 'offered', added: true } : s));
    for (const item of found) {
        const wrote = item.kind === 'action' ? own.find((w) => sameSaying(w.text, item.text) && (w.person === undefined || sameOwner(w.person, item.person))) : undefined;
        if (wrote?.stands && !run.fresh) continue;
        const i = out.findIndex((s) => sameItem(s, item));
        // The newest reading's wording, date and reason stand for an item still offered
        if (i >= 0) { if (out[i].state === 'offered') out[i] = { ...item, id: out[i].id, state: 'offered', ...(out[i].added ? { added: true as const } : {}) }; continue; }
        out.push({ ...item, id: newId(), state: wrote && !wrote.same && !wrote.stands ? 'declined' : 'offered' });
    }
    return out;
}

/** After the write: what the note now has is no longer an offer, and is forgotten so that taking it out later is not undone */
export function pruned(stored: readonly LeftOutItem[], written: string, myNames: readonly string[]): LeftOutItem[] {
    const has = itemsOf(written, myNames);
    // One the person had added is remembered as added again, so taking it out later stands
    return stored.flatMap((s): LeftOutItem[] => (s.state !== 'offered' || !inNote(s, has) ? [s] : s.added ? [{ ...s, state: 'added' }] : []));
}

/** The note with the chosen items added: nothing that stands is changed. `ids`: one free block id for each action, in order. */
export function addLeftOut(note: string, items: readonly NoteItem[], ids: readonly string[], myNames: readonly string[]): Result<string> {
    const guard = layoutGuard(note);
    if (!guard.ok) return err(guard.error);
    let refused = false;
    const done = inOrderOne(note, myNames, (one) => {
        const out = withActions(withDecisions(one, items.filter((i) => i.kind === 'decision')), items.filter((i) => i.kind === 'action'), ids, myNames);
        if (out === null) refused = true;
        return out;
    });
    return done === null || refused ? err('plaud-process-note-changed') : ok(done);
}

function withDecisions(text: string, items: readonly NoteItem[]): string {
    if (items.length === 0) return text;
    const eol = /\r\n/.test(text) ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    const heading = decisionHeading(lines, layoutOf(text));
    const fenced = fencedLines(lines);
    const added = items.flatMap((i) => i.lines);
    const at = lines.findIndex((l, i) => !fenced[i] && l.trim() === heading);
    if (at >= 0) {
        let end = at + 1;
        while (end < lines.length && (fenced[end] || (!/^#{2,3} /.test(lines[end]) && !lines[end].startsWith('<!--')))) end++;
        while (end > at + 1 && lines[end - 1].trim() === '') end--;
        lines.splice(end, 0, ...(end === at + 1 ? [''] : []), ...added);
    } else {
        // No such section yet: before Still open, else at the end of the summary, else before the minutes
        const stops = [LEVELS_HEADING.open, GLANCE_CLOSE, MINUTES_OPEN];
        let next = -1;
        for (const stop of stops) { next = lines.findIndex((l, i) => !fenced[i] && l.trim().startsWith(stop)); if (next >= 0) break; }
        const block = [heading, '', ...added, ''];
        if (next >= 0) lines.splice(next, 0, ...block);
        else lines.push('', ...block);
    }
    return lines.join(eol);
}

function withActions(text: string, items: readonly NoteItem[], ids: readonly string[], myNames: readonly string[]): string | null {
    if (items.length === 0) return text;
    const eol = /\r\n/.test(text) ? '\r' : '';
    const heading = actionsHeadingOf(text);
    let rows = text.split('\n');
    const plain = (): string[] => rows.map((l) => l.replace(/\r$/, ''));
    if (!actionsBounds(plain(), heading)) {
        const minutes = plain().findIndex((l) => l.startsWith(MINUTES_OPEN));
        rows.splice(minutes >= 0 ? minutes : rows.length, 0, `${heading}${eol}`, eol);
    }
    const moves = new Map<string, string>();
    for (const [n, item] of items.entries()) {
        const bounds = actionsBounds(plain(), heading);
        if (!bounds) return null;
        for (let i = bounds.end - 1; i > bounds.start; i--) if (plain()[i].trim() === NO_ACTIONS) rows.splice(i, 1);
        const now = actionsBounds(plain(), heading)!;
        // A task with no owner stands above the first owner heading, so it is not read as that person's
        const owner = item.person === '' ? plain().findIndex((l, i) => i > now.start && i < now.end && l.startsWith('### ')) : -1;
        let end = owner >= 0 ? owner : now.end;
        while (end > now.start + 1 && plain()[end - 1].trim() === '') end--;
        const id = ids[n];
        rows.splice(end, 0, ...item.lines.map((l, i) => `${i === 0 ? `${l} ^${id}` : l}${eol}`));
        if (item.person !== '') moves.set(id, item.person);
    }
    const out = rows.join('\n');
    return moves.size === 0 ? out : moveActions(out, moves, myNames[0]?.trim() ?? '', myNames);
}
