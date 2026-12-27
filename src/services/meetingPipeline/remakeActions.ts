/**
 * The Actions section on a remake of a meeting note (pure). A remake keeps the person's actions. While nobody has touched them (nothing
 * ticked, edited, added, sent or held), they are still only the old reading's list, and a remade note takes the new reading's list
 * instead: actions and minutes then come from one reading, so the minutes repeat none of them. Anything else keeps the section as it is.
 */
import { readFrontmatterRecord } from '../../utils/frontmatterKeys';
import { err, ok, type Result } from '../../core/result';
import { finalizeBrief } from './execBriefFinish';
import { AWAY_LINE, GLANCE_CLOSE, GLANCE_OPEN, MINUTES_OPEN, NO_ACTIONS, fencedLines, hasStoredBrief, isActionsGuidance, isLevels, renderNoteBody, withLayoutKey, type Layout, type NoteContent, type RenderOptions } from './meetingNoteFormat';
import { replaceOwnedBlocks } from './meetingNoteWriter';
import type { ExecBriefV1 } from './execBrief';
import { keepLevelsSections, type LevelsKept } from './levelsKeep';
import { isOrderTwo, toOrderOne, toOrderTwo } from './meetingNoteOrder';
import { actionsBounds, actionsHeadingFor, actionsHeadingOf, layoutGuard, layoutOf, parseMeetingActions, unbolded, withoutLevelsMarks } from './meetingActions';
import { entryOf, partsOf, withParts, type StoredPart } from './meetingParts';

interface Span { start: number; end: number }

/** From the actions heading (the note's own, by default) to the next level-2 heading or owned marker, outside fenced code; null when the note has none. */
function actionsSpan(text: string, heading: string = actionsHeadingOf(text)): Span | null {
    // Split at \n so each line keeps its \r: the offsets are the note's own.
    const lines = text.split('\n');
    const b = actionsBounds(lines.map((l) => l.replace(/\r$/, '')), heading);
    if (!b) return null;
    const offset = (i: number): number => lines.slice(0, i).reduce((n, l) => n + l.length + 1, 0);
    return { start: offset(b.start), end: b.end === lines.length ? text.length : offset(b.end) };
}

const sectionOf = (text: string, heading?: string): string | null => { const s = actionsSpan(text, heading); return s ? text.slice(s.start, s.end) : null; };

/**
 * The note's Actions section when it is still exactly the list the app last wrote and nobody acted on: the note says `aio-actions:
 * pending`, the review has no decision, and every action line stands, word for word and under the same heading, as `written` records it,
 * with nothing added. `decided` or `written` null: that cannot be told here, so nothing counts as untouched.
 */
export function untouchedActions(note: string, myNames: readonly string[], decided: ReadonlySet<string> | null, written: ReadonlyArray<{ person: string; line: string; under?: string[]; away?: true }> | null): string | null {
    if (decided === null || decided.size > 0) return null;
    note = toOrderOne(note, myNames);
    // An information note with no section has no list to keep, whether or not an empty one was ever recorded
    const bare = layoutOf(note) === 'info' && sectionOf(note) === null && parseMeetingActions(note, myNames, false).lines.length === 0;
    if (written === null && !bare) return null;
    // A note that never had an action is marked `reviewed` with nothing for anyone to have decided: it is as untouched as a pending one
    const none = (written?.length ?? 0) === 0 && parseMeetingActions(note, myNames, false).lines.length === 0;
    const mark = readFrontmatterRecord(note)?.['aio-actions'];
    if (mark !== 'pending' && !(none && mark === 'reviewed')) return null;
    const section = sectionOf(note);
    if (section === null || written === null) return bare && (written?.length ?? 0) === 0 ? '' : null;
    const parsed = parseMeetingActions(note, myNames, false);
    if (parsed.duplicateIds.size > 0 || parsed.lines.some((l) => l.ticked || l.blockId === undefined || l.under !== undefined)) return null;
    // The whole section, in order: each heading the record's lines stand under, then those lines. Blank lines, the old guidance line
    // and "No actions." are the only other text an untouched section has; a reordered line, an extra heading or any other text is the person's.
    const expected: string[] = [];
    written.forEach((w, i) => {
        if (w.person !== '' && (i === 0 || written[i - 1].person !== w.person)) {
            expected.push(`H ${w.person}`);
            if (written.some((x) => x.person === w.person && x.away)) expected.push(`A ${w.person}\u0000${AWAY_LINE}`);
        }
        for (const line of [w.line, ...(w.under ?? [])]) expected.push(`A ${w.person}\u0000${line}`);
    });
    const found: string[] = [];
    let person = '';
    for (const raw of section.split(/\r?\n/).slice(1)) {
        const l = raw.replace(/\r$/, '');
        if (l.startsWith('### ')) { person = l.slice(4).trim(); found.push(`H ${person}`); continue; }
        if (l.trim() === '' || isActionsGuidance(l) || l === NO_ACTIONS) continue;
        found.push(`A ${person}\u0000${l}`);
    }
    return found.length === expected.length && found.every((x, i) => x === expected[i]) && parsed.lines.length === written.length ? section : null;
}

/**
 * `current` with its Actions section, still `expected`, replaced by the one in `rendered`; null when either is missing or it changed.
 * Both are found under `current`'s own actions heading: the rendered body has no frontmatter to say it. A note with no section yet
 * takes the new one under `fresher`, the heading of the layout it is becoming.
 */
export function swapActions(current: string, expected: string, rendered: string, heading: string = actionsHeadingOf(current), fresher: string = heading): string | null {
    const old = actionsSpan(current, heading);
    const fresh = sectionOf(rendered, heading);
    // An information meeting that asked nothing has no section: it reads as an empty list
    const info = layoutOf(current) === 'info' || layoutOf(rendered) === 'info';
    if (!old) return expected === '' && info ? withSection(current, sectionOf(rendered, fresher)) : null;
    if (current.slice(old.start, old.end) !== expected) return null;
    if (fresh === null) return layoutOf(rendered) === 'info' ? current.slice(0, old.start) + current.slice(old.end) : null;
    // The fresh section ends where the rendered body's next block starts; the note's own spacing before its next block stays.
    const tail = /\n*$/.exec(current.slice(old.start, old.end))?.[0] ?? '';
    return current.slice(0, old.start) + fresh.replace(/\n*$/, '') + tail + current.slice(old.end);
}

/** {@link swapActions} for a remake: a note with no section yet takes the new list under the heading of the layout it is becoming. */
export const swapForRemake = (blocks: string, expected: string, rendered: string, layout: RemakeLayout | undefined): string | null =>
    swapActions(blocks, expected, rendered, actionsHeadingOf(blocks), layout ? actionsHeadingFor(layout.plan.target) : undefined);

/** The note with a new section before its minutes block; unchanged when there is none to put in; null without the block */
function withSection(current: string, section: string | null): string | null {
    if (section === null) return current;
    const at = current.indexOf(`\n${MINUTES_OPEN}`);
    return at < 0 ? null : `${current.slice(0, at + 1)}${section.replace(/\n*$/, '')}\n\n${current.slice(at + 1)}`;
}

/** The Actions section without the guidance line older notes carry, only where the app put it: the first text under the heading. */
export function withoutGuidance(current: string): string {
    const s = actionsSpan(current);
    if (!s) return current;
    const lines = current.slice(s.start, s.end).split('\n');
    let i = 1;
    while (i < lines.length && lines[i].replace(/\r$/, '').trim() === '') i++;
    if (i >= lines.length || !isActionsGuidance(lines[i].replace(/\r$/, ''))) return current;
    lines.splice(i, i + 1 < lines.length && lines[i + 1].replace(/\r$/, '').trim() === '' ? 2 : 1);
    return current.slice(0, s.start) + lines.join('\n') + current.slice(s.end);
}

// ---- the layout of a remake (plan D6) ------------------------------------------------------------------------------------------

/** Why a remake keeps the note's layout although another one is wanted. */
export type LayoutRefusal = 'heading-edited' | 'heading-twice' | 'layout-unknown';
/**
 * What a remake does with the note's layout, decided from the note as read before any model call: stay, or convert by renaming one
 * heading line, found by its exact text and the block id of the first action under it (the anchor).
 */
export type LayoutPlan =
    | { current: Layout; target: Layout; edit: null; refused?: undefined }
    | { current: Layout; target: Layout; edit: { from: string; to: string; firstId: string | null }; refused?: undefined }
    | { current: Layout; target: Layout; edit: null; refused: LayoutRefusal };

/** The lines outside fenced code that read as the heading `text`, matched as {@link actionsBounds} does: spaces around it do not count */
function headingLines(lines: readonly string[], text: string): number[] {
    const fenced = fencedLines(lines);
    return lines.flatMap((l, i) => (!fenced[i] && l.trim() === text ? [i] : []));
}

/**
 * The plan of a remake. `wanted`: the layout the settings want for this note ({@link wantedLayout}); an information meeting stays one
 * when levels are wanted. The wanted layout is the target only when the conversion can be done safely: exactly one heading line of the
 * note's own layout outside fenced code, and no line of the other one. Otherwise the note keeps its layout, and the plan says why. Two
 * layouts with one heading need no rename. A note whose layout is unclear is refused outright.
 */
export function planLayout(shown: string, wanted: Layout, switching = false): LayoutPlan {
    const note = toOrderOne(shown, []);
    const current = layoutOf(note);
    if (!layoutGuard(note).ok) return { current, target: current, edit: null, refused: 'layout-unknown' };
    if (current === 'info' && wanted === 'levels' && !switching) return { current, target: current, edit: null };
    if (wanted === current) return { current, target: current, edit: null };
    const from = actionsHeadingFor(current);
    const to = actionsHeadingFor(wanted);
    const lines = note.split(/\r?\n/);
    const own = headingLines(lines, from);
    // An information note that asked nothing has no heading to rename: the new section is put in by the swap
    if (own.length === 0 && current === 'info' && parseMeetingActions(note, [], false).lines.length === 0) return { current, target: wanted, edit: null };
    if (own.length === 0) return { current, target: current, edit: null, refused: 'heading-edited' };
    if (own.length > 1 || (from !== to && headingLines(lines, to).length > 0)) return { current, target: current, edit: null, refused: 'heading-twice' };
    if (from === to) return { current, target: wanted, edit: null };
    const first = parseMeetingActions(note, [], false).lines[0];
    return { current, target: wanted, edit: { from, to, firstId: first?.blockId ?? null } };
}

/** The plan of the person's switch of an information note back to a working meeting */
export const planSwitch = (note: string, wanted: Layout): LayoutPlan => planLayout(note, wanted, true);

/** The same plan: the content was made for it, so a note that now plans otherwise is written by a new making, never by this one. */
export const samePlan = (a: LayoutPlan, b: LayoutPlan): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A plan that changes nothing about the layout: today's remake, unchanged. */
export const plainClassic = (p: LayoutPlan): boolean => p.current === 'classic' && p.target === 'classic' && p.edit === null;

/** What decides an action set: each line's id, words (a whole line's bold aside), fields, tick, owner heading and whether it stands under another. */
const actionSet = (note: string, myNames: readonly string[]): string =>
    JSON.stringify(parseMeetingActions(note, myNames, false).lines.map((l) => [l.blockId ?? null, unbolded(l.text), l.due ?? null, l.at ?? null, l.ticked, l.heading, l.under !== undefined]));

/**
 * The last steps of a remake, inside its one edit, after the owned blocks were replaced and the actions swapped or kept (`transformed`,
 * from `current`), in the fixed order of plan D6:
 *  - the plan made from `current` must still be `plan`, and the conversion's anchor must still stand in `current`;
 *  - the heading line is renamed by the section's identity: the one line between the glance block and the minutes block that reads
 *    `edit.from` (the swapped section keeps the line it replaced);
 *  - the layout property is set or removed;
 *  - a brief note's Bottom line is rendered again from `brief`, the brief being written, with "Your move" from the action lines as written
 *    (no brief, or an invalid one: `plaud-process-render-invalid`);
 *  - the action set read under the new heading must equal the one decided under the old.
 * Any failure writes nothing (`plaud-process-note-changed`), and the existing retry makes the note anew.
 */
export function finishLayout(current: string, transformed: string, plan: LayoutPlan, wanted: Layout, myNames: readonly string[], brief?: unknown): Result<string> {
    const changed: Result<string> = err('plaud-process-note-changed');
    // A plan that leaves information for levels was the person's switch
    if (!layoutGuard(current).ok || !samePlan(planLayout(current, wanted, plan.current === 'info' && plan.target === 'levels'), plan)) return changed;
    let out = transformed;
    if (plan.edit) {
        const edit = plan.edit;
        // The anchor, before anything was replaced: the one heading, and the first action under it
        if (headingLines(current.split(/\r?\n/), edit.from).length !== 1) return changed;
        if (edit.firstId !== null && parseMeetingActions(current, myNames, false).lines[0]?.blockId !== edit.firstId) return changed;
        // Split at \n so each line keeps its \r: only the one line changes
        const raw = out.split('\n');
        const lines = raw.map((l) => l.replace(/\r$/, ''));
        const fenced = fencedLines(lines);
        const close = lines.findIndex((l, i) => !fenced[i] && l.trim() === GLANCE_CLOSE);
        const open = lines.findIndex((l, i) => i > close && !fenced[i] && l.startsWith(MINUTES_OPEN));
        if (close < 0 || open < 0) return changed;
        const at = lines.flatMap((l, i) => (i > close && i < open && !fenced[i] && l.trim() === edit.from ? [i] : []));
        // The swap took the section out: an information meeting that asked nothing
        const emptied = at.length === 0 && plan.target === 'info' && parseMeetingActions(out, myNames, false).lines.length === 0;
        if (at.length !== 1 && !emptied) return changed;
        // An information meeting with nothing under the heading has no section, not an empty one
        const nothing = plan.target === 'info' && at.length === 1 && lines.slice(at[0] + 1, open).every((l) => ['', NO_ACTIONS].includes(l.trim()) || isActionsGuidance(l.trim()));
        if (nothing) raw.splice(at[0], open - at[0]);
        else if (!emptied) raw[at[0]] = `${edit.to}${raw[at[0]].endsWith('\r') ? '\r' : ''}`;
        out = raw.join('\n');
    }
    if (plan.target !== plan.current) {
        const keyed = withLayoutKey(out, plan.target);
        if (keyed === null) return changed;
        out = keyed;
    }
    // A list kept from a note in levels loses the marks only that layout reads, so its words stay what they were
    if (isLevels(plan.current) && !isLevels(plan.target)) out = withoutLevelsMarks(out);
    const now = layoutGuard(out);
    // A list put into a note that had none stands under the new layout's heading, so it is read as that layout on both sides
    const added = plan.current === 'info' && plan.target !== 'info' && !plan.edit ? withLayoutKey(transformed, plan.target) : transformed;
    if (!now.ok || now.value !== plan.target || added === null || actionSet(out, myNames) !== actionSet(added, myNames)) return changed;
    // Last, and only inside the glance block: the Bottom line, which holds no action line
    return hasStoredBrief(plan.target) ? finalizeBrief(out, brief, myNames) : ok(out);
}

/** The layout a remake was made for, the layout wanted (to plan again at the write), and the brief made, for a note drawn from one. */
export interface RemakeLayout {
    plan: LayoutPlan; wanted: Layout; brief?: ExecBriefV1;
    /** For a note in levels of the same talk: what the note shows and keeps (`levelsKeep.ts`) */
    keep?: LevelsKept;
    /** The note's kept parts (`from`, as the remake read them) and the same parts against the new reading (`to`), written back last */
    parts?: { from: readonly StoredPart[]; to: readonly StoredPart[] };
}

/**
 * The last steps of every remake's edit: the plan must still hold for the note as it is now (today's path for a note that stays classic),
 * then the conversion, the property, "Your move" and the check of the action set ({@link finishLayout}).
 */
export function finishRemake(current: string, next: string, layout: RemakeLayout, myNames: readonly string[]): Result<string> {
    const done: Result<string> = layout.plan.current === 'classic' && layout.plan.target === 'classic'
        ? (samePlan(planLayout(current, layout.wanted), layout.plan) ? ok(next) : err<string>('plaud-process-note-changed'))
        : finishLayout(current, next, layout.plan, layout.wanted, myNames, layout.brief);
    return done.ok && layout.parts ? withKeptParts(current, done.value, layout.parts) : done;
}

/**
 * The parts written back with the new reading's ids and spans. The body was made for the choices the remake read: when the note keeps
 * other choices now (changed meanwhile, or made unreadable), nothing is written and the person remakes again.
 */
function withKeptParts(current: string, next: string, parts: NonNullable<RemakeLayout['parts']>): Result<string> {
    // Compared as the note writes them: the same parts, whatever order their fields were made in
    const same = (a: readonly StoredPart[], b: readonly StoredPart[]): boolean => a.map(entryOf).join('\n') === b.map(entryOf).join('\n');
    const now = partsOf(current);
    if (now.kind !== 'valid' || !same(now.parts, parts.from)) return err('plaud-process-note-changed');
    return ok(same(parts.to, parts.from) ? next : withParts(next, parts.to));
}

/** The body a remake renders. A conversion renders the actions under the heading the note has now: the swap finds and keeps that line, then it is renamed. */
export const renderRemake = (content: NoteContent, plan: LayoutPlan, opts: RenderOptions): string =>
    renderNoteBody(content, plan.edit ? { ...opts, actionsHeading: actionsHeadingFor(plan.current) } : opts);

/**
 * A remade note, inside its one edit and in its fixed order: the owned blocks replaced by `rendered`, the action list swapped for the new
 * one when nobody touched it (`untouched`: the old section; null keeps the person's list, without the old guidance line in a lean note),
 * then {@link finishRemake}. `plaud-process-note-changed`: the note no longer is what the remake was made for.
 */
export function remadeNote(current: string, rendered: string, how: { layout: RemakeLayout; lean: boolean; untouched: string | null }, myNames: readonly string[]): Result<string> {
    const one = toOrderOne(current, myNames);
    const done = remadeInOrderOne(one, rendered, how, myNames);
    // A remake in levels is in order two, also a list someone acted on: its lines move as they are, with their ticks and ids
    if (!done.ok || how.layout.plan.target !== 'levels') return done;
    return ok(done.value === one && isOrderTwo(current) ? current : toOrderTwo(done.value, myNames, current));
}

function remadeInOrderOne(current: string, rendered: string, how: { layout: RemakeLayout; lean: boolean; untouched: string | null }, myNames: readonly string[]): Result<string> {
    const blocks = replaceOwnedBlocks(current, how.layout.keep ? keepLevelsSections(current, rendered, how.layout.keep, how.untouched === null, how.layout.brief?.levels?.moved) : rendered);
    const next = blocks === null ? null : how.untouched !== null ? swapForRemake(blocks, how.untouched, rendered, how.layout) : how.lean ? withoutGuidance(blocks) : blocks;
    return next === null ? err('plaud-process-note-changed') : finishRemake(current, next, how.layout, myNames);
}

/** Two notes the same to the eye: the glance write id and the invisible block ids (a renewed list gets new ones) are ignored. */
export const sameBodyAndIds = (a: string, b: string): boolean => {
    const plain = (t: string): string => withoutGlanceWriteId(t).replace(/ \^aio-\w+/g, '');
    return plain(a) === plain(b);
};

/** The note as the person sees it: only the write id of the glance block's marker is ignored, so two writes of the same text are equal. */
export const withoutGlanceWriteId = (note: string): string => note.split('\n').map((l) => (l.startsWith(GLANCE_OPEN) ? l.replace(/ write=[\w-]+/, ' write=') : l)).join('\n');
