/**
 * Writing accepted action changes into a meeting note's `## Actions` section (pure). One patch per action (C5): a new due day, a tick, a
 * move to another owner heading, or the line's removal, applied in that order; what is indented under a line moves or goes with it. A
 * target must still be as it was when the cards were made; one already in its changed state counts as done, so a retry after a partial
 * save succeeds, and anything else refuses the whole edit. New actions carry their block id from the start: absent it is inserted, present
 * with the same text it is done, present with other text it is refused. Text and owner labels pass `actionText` / `ownerLabel` (C6), and
 * ids, due and at come only from trusted fields.
 */
import { Result, err, ok } from '../../../core/result';
import { actionsSection, blockEnd, moveActions, parseMeetingActions, type ActionLine } from '../meetingActions';
import { NO_ACTIONS, actionLine, ownerHeading, plainLine, validDue } from '../meetingNoteFormat';
import type { End } from './readChanges';

export const NOTE_CHANGED = 'meeting-changes-note-changed';
export const CANNOT_MOVE = 'meeting-changes-cannot-move';
export const ACTION_TEXT_LIMIT = 300;
export const OWNER_LIMIT = 60;

/** One action's change, normalised: `owner` is a person's name ('Unassigned' for nobody), `due` null removes the day. */
export interface Patch { blockId: string; owner?: string; due?: string | null; end?: End }
/** The line as the cards saw it */
export interface Expect { text: string; heading: string; due?: string; ticked: boolean }
export interface TargetPatch extends Patch { expect: Expect }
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

const norm = (s: string): string => plainLine(s).toLowerCase().replace(/\s+/g, ' ').trim();
const sameHeading = (a: string, b: string): boolean => norm(a) === norm(b);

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

/** The line with its due field set to `due`, or without one. Before `[at::` or the block id, as the writer puts it. */
export function setDue(raw: string, due: string | null): string {
    const cr = raw.endsWith('\r') ? '\r' : '';
    let line = (cr ? raw.slice(0, -1) : raw).replace(/\s*\[due:: [^\]]*\]/g, '');
    const day = due === null ? undefined : validDue(due);
    if (day) {
        const at = line.search(/\s\[at:: |\s\^aio-[a-z0-9]{6}\s*$/);
        line = at < 0 ? `${line.trimEnd()} [due:: ${day}]` : `${line.slice(0, at)} [due:: ${day}]${line.slice(at)}`;
    }
    return `${line}${cr}`;
}
const tick = (raw: string): string => raw.replace(/^(\s*[-*+]\s+)\[ \]/, '$1[x]');

/** The ids of what is indented under the action on `line`. */
const childrenOf = (lines: readonly ActionLine[], line: number): string[] => lines.filter((l) => l.under === line && l.blockId !== undefined).map((l) => l.blockId!);

export function applyActionChanges(text: string, patches: readonly TargetPatch[], news: readonly NewAction[], myNames: readonly string[]): Result<string> {
    const mine = myNames[0]?.trim() ?? '';
    const first = parseMeetingActions(text, myNames, false);
    const todo: Array<{ patch: TargetPatch; line: ActionLine }> = [];
    for (const patch of patches) {
        if (first.duplicateIds.has(patch.blockId)) return err(NOTE_CHANGED);
        const line = first.lines.find((l) => l.blockId === patch.blockId);
        const after = patchedLine(patch.expect, patch, myNames);
        if (!line) { if (patch.end === 'cancel') continue; return err(NOTE_CHANGED); }
        if (isAt(line, patch.expect)) todo.push({ patch, line });
        else if (after === null || !isAt(line, after)) return err(NOTE_CHANGED);
    }

    // 1. due, 2. tick: the line keeps its place and the note its line count.
    const rows = text.split('\n');
    for (const { patch, line } of todo) {
        if (patch.end === 'cancel') continue;
        if (patch.due !== undefined) rows[line.line - 1] = setDue(rows[line.line - 1], patch.due);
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
        if (there.length === 1) { if (there[0].text === actionText(n.text)) continue; return err(NOTE_CHANGED); }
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
        const lines = adds.map((n) => `${actionLine({ text: actionText(n.text), owner: '', ...(n.due ? { due: n.due } : {}) }, n.blockId.replace(/^aio-/, ''))}${eol}`);
        out = [...all.slice(0, section.first - 1), ...kept.slice(0, end), ...lines, ...kept.slice(end), ...all.slice(section.first - 1 + body.length)].join('\n');
        const filed = moveActions(out, new Map(adds.map((n) => [n.blockId, ownerHeading(ownerLabel(n.owner) || 'Unassigned', myNames)])), mine);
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
            for (let k = at; k < blockEnd(section.lines, at); k++) drop.add(section.first - 1 + k);
            emptied.add(line.heading);
        }
        // Headings whose group has nothing left once the lines go
        let heading: { at: number; name: string; has: boolean } | null = null;
        const close = (): void => { if (heading && !heading.has && emptied.has(heading.name)) drop.add(heading.at); };
        section.lines.forEach((l, i) => {
            const at = section.first - 1 + i;
            const h = section.fenced[i] ? null : /^###\s+(.*?)\s*$/.exec(l);
            if (h) { close(); heading = { at, name: h[1], has: false }; return; }
            if (heading && !drop.has(at) && l.trim() !== '') heading.has = true;
        });
        close();
        const left = all.filter((_, i) => !drop.has(i));
        // No two blank lines where a group went
        out = left.filter((l, i) => !(l.trim() === '' && i > 0 && left[i - 1].trim() === '' && i >= section.first - 1 && i < section.first - 1 + section.lines.length - drop.size)).join('\n');
    }
    return ok(out);
}
