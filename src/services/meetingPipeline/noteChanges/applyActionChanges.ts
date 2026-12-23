/**
 * Writing accepted action changes into a meeting note's `## Actions` section (pure). One patch per action (C5): a new due day, a tick, a
 * move to another owner heading, or the line's removal, applied in that order; what is indented under a line moves or goes with it. A
 * target must still be as it was when the cards were made; one already in its changed state counts as done, so a retry after a partial
 * save succeeds, and anything else refuses the whole edit. A line that goes takes what is indented under it, so its whole block must still
 * be exactly as the cards saw it, and nothing under it may be changed by the same batch (cancelling it too is fine). New actions carry
 * their block id from the start: absent it is inserted; present exactly as accepted (text, owner heading, due) it is done; present any other
 * way it is refused, so the person's later edits are never rewritten. Text and owner labels pass `actionText` / `ownerLabel` (C6), and ids,
 * due and at come only from trusted fields. The function is pure, so running it on the note as it is now checks the whole write set.
 */
import { inOrderOne, toOrderOne } from '../meetingNoteOrder';
import { Result, err, ok } from '../../../core/result';
import { actionsSection, blockEnd, layoutGuard, layoutOf, moveActions, parseMeetingActions, sameOwnerHeading, type ActionLine } from '../meetingActions';
import { AWAY_LINE, NO_ACTIONS, actionLine, ownerHeading, plainLine, validDue, type Layout } from '../meetingNoteFormat';
import type { End } from './readChanges';

export const NOTE_CHANGED = 'meeting-changes-note-changed';
export const CANNOT_MOVE = 'meeting-changes-cannot-move';
/** Two accepted changes cannot both happen: a line goes while something indented under it changes */
export const CHANGES_CONFLICT = 'meeting-changes-conflict';
export const ACTION_TEXT_LIMIT = 300;
export const OWNER_LIMIT = 60;

/** One action's change, normalised: `owner` is a person's name ('Unassigned' for nobody), `due` null removes the day. */
export interface Patch { blockId: string; owner?: string; due?: string | null; end?: End }
/** The line as the cards saw it */
export interface Expect { text: string; heading: string; due?: string; ticked: boolean }
export interface TargetPatch extends Patch {
    expect: Expect;
    /** For a line that goes: its whole block (the line and everything indented under it) as the cards saw it, without line ends */
    subtree?: string[];
}
export interface NewAction { blockId: string; text: string; owner: string; due?: string }

const STRUCTURE = [/[-*+]\s*\[[ xX]?\]/g, /\^aio-[a-z0-9]*/gi, /\^n-[a-z0-9]*/gi, /\[(?:due|at)::[^\]]*\]?/gi];
function safe(raw: string, max: number): string {
    let t = raw.replace(/[\r\n]+/g, ' ');
    for (const re of STRUCTURE) t = t.replace(re, ' ');
    return plainLine(t.replace(/^\s*#+/, '')).replace(/^#+\s*/, '').slice(0, max).trim();
}
/** The text of an action line: one line, no checkbox, heading, block id or inline field, at most 300 characters. */
export const actionText = (raw: string): string => safe(raw, ACTION_TEXT_LIMIT);
/** An owner heading: the same, without any `#`, at most 60 characters. */
export const ownerLabel = (raw: string): string => safe(raw.replace(/#/g, ' '), OWNER_LIMIT).replace(/\s+/g, ' ').trim();

const sameHeading = sameOwnerHeading;

/** The heading a patch files its line under, or undefined when it does not move it. */
export const headingOf = (p: Patch, myNames: readonly string[]): string | undefined => (p.owner === undefined ? undefined : ownerHeading(ownerLabel(p.owner) || 'Unassigned', myNames));

/** The line after the patch; null when it goes. */
export function patchedLine(e: Expect, p: Patch, myNames: readonly string[]): Expect | null {
    if (p.end === 'cancel') return null;
    const heading = headingOf(p, myNames) ?? e.heading;
    const due = p.due === undefined ? e.due : p.due ?? undefined;
    return { text: e.text, heading, ...(due ? { due } : {}), ticked: p.end === 'done' ? true : e.ticked };
}

const isAt = (l: ActionLine, e: Expect): boolean => l.text === e.text && sameHeading(l.heading, e.heading) && (l.due ?? '') === (e.due ?? '') && l.ticked === e.ticked;

/** The heading a new action is filed under */
export const newHeading = (n: Pick<NewAction, 'owner'>, myNames: readonly string[]): string => ownerHeading(ownerLabel(n.owner) || 'Unassigned', myNames);
/** A new action already in the note counts as written only when it is exactly as accepted: its text, owner heading and due day. */
const isAccepted = (l: ActionLine, n: NewAction, myNames: readonly string[]): boolean =>
    l.text === actionText(n.text) && sameHeading(l.heading, newHeading(n, myNames)) && (l.due ?? '') === (n.due ?? '');

/**
 * The line with its due field set to `due`, or without one. Before `[at::` or the block id, as the writer puts it. In a note in this
 * `layout`, a date taken away from an action of a working meeting is needed again.
 */
export function setDue(raw: string, due: string | null, layout: Layout = 'classic'): string {
    const cr = raw.endsWith('\r') ? '\r' : '';
    let line = (cr ? raw.slice(0, -1) : raw).replace(/\s*\[due:: [^\]]*\]/g, '');
    const day = (due === null ? undefined : validDue(due)) ?? (layout === 'levels' ? 'needed' : undefined);
    if (day) {
        const at = line.search(/\s\[at:: |\s\^aio-[a-z0-9]{6}\s*$/);
        line = at < 0 ? `${line.trimEnd()} [due:: ${day}]` : `${line.slice(0, at)} [due:: ${day}]${line.slice(at)}`;
    }
    return `${line}${cr}`;
}
const tick = (raw: string): string => raw.replace(/^(\s*[-*+]\s+)\[ \]/, '$1[x]');

const bare = (l: string): string => l.replace(/\r$/, '');

/** The block of an action (its line and what is indented under it) as written, without line ends; null when it is not there once. */
export function subtreeOf(shown: string, blockId: string, myNames: readonly string[]): string[] | null {
    const text = toOrderOne(shown, myNames);
    const section = actionsSection(text);
    const parsed = parseMeetingActions(text, myNames, false);
    const found = parsed.lines.filter((l) => l.blockId === blockId);
    if (!section || found.length !== 1) return null;
    const at = found[0].line - section.first;
    return section.lines.slice(at, blockEnd(section.lines, at)).map(bare);
}

/** The block ids of the actions inside an action's block (what is indented under it, at any depth), in note order. */
export function blockIdsUnder(shown: string, blockId: string, myNames: readonly string[]): string[] {
    // Read in order one, where an action and what is under it stand in one section: line numbers below are of that text
    const text = toOrderOne(shown, myNames);
    const parsed = parseMeetingActions(text, myNames, false);
    const block = subtreeOf(text, blockId, myNames);
    const at = parsed.lines.find((l) => l.blockId === blockId);
    if (block === null || !at) return [];
    return parsed.lines.filter((l) => l.line > at.line && l.line < at.line + block.length && l.blockId !== undefined).map((l) => l.blockId!);
}

/** The ids of what is indented under the action on `line`. */
const childrenOf = (lines: readonly ActionLine[], line: number): string[] => lines.filter((l) => l.under === line && l.blockId !== undefined).map((l) => l.blockId!);

export function applyActionChanges(text: string, patches: readonly TargetPatch[], news: readonly NewAction[], myNames: readonly string[]): Result<string> {
    let refused: Result<string> | null = null;
    const done = inOrderOne(text, myNames, (one) => { const r = changeInSection(one, patches, news, myNames); if (r.ok) return r.value; refused = r; return null; });
    return done === null ? (refused ?? err(NOTE_CHANGED)) : ok(done);
}

function changeInSection(text: string, patches: readonly TargetPatch[], news: readonly NewAction[], myNames: readonly string[]): Result<string> {
    // Action edits are written only to a note that says clearly which heading holds its actions
    const layout = layoutGuard(text);
    if (!layout.ok) return err(layout.error);
    const mine = myNames[0]?.trim() ?? '';
    const first = parseMeetingActions(text, myNames, false);
    const section0 = actionsSection(text);
    const todo: Array<{ patch: TargetPatch; line: ActionLine }> = [];
    /** The note lines each line that goes takes with it */
    const removed: Array<{ from: number; to: number }> = [];
    for (const patch of patches) {
        if (first.duplicateIds.has(patch.blockId)) return err(NOTE_CHANGED);
        const line = first.lines.find((l) => l.blockId === patch.blockId);
        const after = patchedLine(patch.expect, patch, myNames);
        if (!line) { if (patch.end === 'cancel') continue; return err(NOTE_CHANGED); }
        if (isAt(line, patch.expect)) todo.push({ patch, line });
        else if (after === null || !isAt(line, after)) return err(NOTE_CHANGED);
        if (patch.end === 'cancel' && section0) {
            // What goes must be what was seen: a child added or edited since, or a changed line of text under it, refuses the edit.
            const block = subtreeOf(text, patch.blockId, myNames);
            if (block === null || patch.subtree === undefined || block.length !== patch.subtree.length || block.some((l, i) => l !== patch.subtree![i])) return err(NOTE_CHANGED);
            removed.push({ from: line.line, to: line.line + block.length - 1 });
        }
    }
    // A change to a line that goes with another one cannot happen: refuse the batch rather than lose the change.
    const inRemoved = (l: ActionLine): boolean => removed.some((r) => l.line > r.from && l.line <= r.to);
    for (const { patch, line } of todo) if (patch.end !== 'cancel' && inRemoved(line)) return err(CHANGES_CONFLICT);
    for (const n of news) if (first.lines.some((l) => l.blockId === n.blockId && inRemoved(l))) return err(CHANGES_CONFLICT);

    // 1. due, 2. tick: the line keeps its place and the note its line count.
    const rows = text.split('\n');
    for (const { patch, line } of todo) {
        if (patch.end === 'cancel') continue;
        if (patch.due !== undefined) rows[line.line - 1] = setDue(rows[line.line - 1], patch.due, layoutOf(text));
        if (patch.end === 'done') rows[line.line - 1] = tick(rows[line.line - 1]);
    }
    let out = rows.join('\n');

    // 3. moves, with what is indented under a moved line
    const moves = new Map<string, string>();
    for (const { patch, line } of todo) {
        const to = patch.end === 'cancel' ? undefined : headingOf(patch, myNames);
        if (to === undefined || sameHeading(to, line.heading)) continue;
        moves.set(patch.blockId, to);
        for (const child of childrenOf(first.lines, line.line)) if (!moves.has(child)) moves.set(child, to);
    }
    if (moves.size > 0) {
        const moved = moveActions(out, moves, mine);
        if (moved === null) return err(CANNOT_MOVE);
        out = moved;
    }

    // New actions: put at the end of the section, then filed under their owner by the same move.
    const now = parseMeetingActions(out, myNames, false);
    const adds: NewAction[] = [];
    for (const n of news) {
        const there = now.lines.filter((l) => l.blockId === n.blockId);
        if (there.length > 1) return err(NOTE_CHANGED);
        if (there.length === 1) { if (isAccepted(there[0], n, myNames)) continue; return err(NOTE_CHANGED); }
        adds.push(n);
    }
    if (adds.length > 0) {
        const section = actionsSection(out);
        if (!section) return err(NOTE_CHANGED);
        const all = out.split('\n');
        const eol = /\r\n/.test(out) ? '\r' : '';
        const body = all.slice(section.first - 1, section.first - 1 + section.lines.length);
        // "No actions." goes, with the blank line after it.
        const kept = body.filter((l, i) => section.fenced[i] || (l.trim() !== NO_ACTIONS && !(l.trim() === '' && body[i - 1]?.trim() === NO_ACTIONS)));
        let end = kept.length;
        while (end > 0 && kept[end - 1].trim() === '') end--;
        const lines = adds.map((n) => `${actionLine({ text: actionText(n.text), owner: '', ...(n.due ? { due: n.due } : {}) }, n.blockId.replace(/^aio-/, ''), layoutOf(out))}${eol}`);
        out = [...all.slice(0, section.first - 1), ...kept.slice(0, end), ...lines, ...kept.slice(end), ...all.slice(section.first - 1 + body.length)].join('\n');
        const filed = moveActions(out, new Map(adds.map((n) => [n.blockId, newHeading(n, myNames)])), mine);
        if (filed === null) return err(CANNOT_MOVE);
        out = filed;
    }

    // 4. removal, from the bottom up, with what is indented under the line; a heading left with nothing goes too.
    const gone = todo.filter(({ patch }) => patch.end === 'cancel').map(({ patch }) => patch.blockId);
    if (gone.length > 0) {
        const section = actionsSection(out);
        const parsed = parseMeetingActions(out, myNames, false);
        if (!section) return err(NOTE_CHANGED);
        const all = out.split('\n');
        const drop = new Set<number>();
        const emptied = new Set<string>();
        for (const id of gone) {
            const line = parsed.lines.find((l) => l.blockId === id);
            if (!line) continue;
            const at = line.line - section.first;
            const end = blockEnd(section.lines, at);
            for (let k = at; k < end; k++) drop.add(section.first - 1 + k);
            emptied.add(line.heading);
        }
        // Headings whose group has nothing left once the lines go
        let heading: { at: number; name: string; has: boolean } | null = null;
        const close = (): void => {
            if (!heading || heading.has || !emptied.has(heading.name)) return;
            drop.add(heading.at);
            // With nobody left under it, the line saying its owner was away goes too
            for (let k = heading.at + 1; k < section.first - 1 + section.lines.length && !/^###\s/.test(all[k]); k++) if (all[k].trim() === AWAY_LINE) drop.add(k);
        };
        section.lines.forEach((l, i) => {
            const at = section.first - 1 + i;
            const h = section.fenced[i] ? null : /^###\s+(.*?)\s*$/.exec(l);
            if (h) { close(); heading = { at, name: h[1], has: false }; return; }
            if (heading && !drop.has(at) && l.trim() !== '' && l.trim() !== AWAY_LINE) heading.has = true;
        });
        close();
        const left = all.filter((_, i) => !drop.has(i));
        // No two blank lines where a group went
        out = left.filter((l, i) => !(l.trim() === '' && i > 0 && left[i - 1].trim() === '' && i >= section.first - 1 && i < section.first - 1 + section.lines.length - drop.size)).join('\n');
        out = withPlaceholder(out, myNames);
    }
    return ok(out);
}

/** A section left with no action and nothing else gets the writer's "No actions." back (the insert path takes it away again). */
function withPlaceholder(text: string, myNames: readonly string[]): string {
    const section = actionsSection(text);
    if (!section || parseMeetingActions(text, myNames, false).lines.length > 0 || section.lines.some((l) => l.trim() !== '')) return text;
    const eol = /\r\n/.test(text) ? '\r' : '';
    const all = text.split('\n');
    return [...all.slice(0, section.first - 1), eol, `${NO_ACTIONS}${eol}`, eol, ...all.slice(section.first - 1 + section.lines.length)].join('\n');
}
