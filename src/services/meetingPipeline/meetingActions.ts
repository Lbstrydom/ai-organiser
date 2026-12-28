/**
 * Reading a meeting or voice note's `## Actions` section (pure). The note's bytes are the truth: the person may tick, edit, move or
 * delete lines, so this parses what is there and never trusts what the pipeline once wrote.
 */
import * as yaml from 'js-yaml';
import { isMeetingNote } from './meetingClaim';
import { sha256Hex } from '../attachmentDuplicateService';
import { err, ok, type Result } from '../../core/result';
import { MINE_HEADING, NOBODY_HEADING, OTHERS_HEADING } from './noteHeadings';
import { actionAreas, inOrderOne, mineName, ownHeading } from './meetingNoteOrder';
import { ACTIONS_HEADING, ASKED_HEADING, AWAY_LINE, LAYOUT_KEY, NEXT_STEPS_HEADING, NO_OWNER, fencedLines, hasStoredBrief, isLevels, isStoredLayout, layoutEvidence, plainLine, sectionEnd, withLayoutKey, type Layout } from './meetingNoteFormat';

export type OwnerKind = 'mine' | 'other' | 'unassigned';

export interface ActionLine {
    /** The `^aio-xxxxxx` id; absent when the person's line has none */
    blockId?: string;
    /** The text with inline fields and the block id removed */
    text: string;
    due?: string;
    at?: string;
    ticked: boolean;
    /** The raw `###` heading the line is under ('' for a voice note or a line above any heading) */
    heading: string;
    ownerKind: OwnerKind;
    /** 1-based line number in the note, for "Give it an id" */
    line: number;
    /** The line of the action this one is indented under */
    under?: number;
    /** The layouts in levels: the Why line under this action */
    why?: string;
    /** The layouts in levels: the line says a date is still needed */
    dueNeeded?: true;
    /** The layouts in levels: the owner heading says they were not at the meeting */
    away?: true;
}

export interface ParsedActions {
    lines: ActionLine[];
    /** Block ids that appear on more than one line: those rows are never guessed */
    duplicateIds: Set<string>;
}

const LINE = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
const ID = /\s\^(aio-[a-z0-9]{6})\s*$/;
const FIELD = /\s*\[(due|at):: ([^\]]*)\]/g;
const UNASSIGNED_HEADING = /^(?:unassigned|no owner yet|tbc|tbd|none|n\/a|unknown|)$/i;
/** A Why line the app writes under an action of a note in levels */
export const WHY_LINE = /^(\s+[-*+]\s+Why:\s+)(.*?)(\r?)$/;

const isNobodyHeading = (h: string): boolean => UNASSIGNED_HEADING.test(plainLine(h).trim());
/** Two owner headings name the same group: equal, or both nobody's (each layout has its own word for that) */
export const sameOwnerHeading = (a: string, b: string): boolean => normaliseText(plainLine(a)) === normaliseText(plainLine(b)) || (isNobodyHeading(a) && isNobodyHeading(b) && a !== '' && b !== '');

/** An action's words without the bold the layouts in levels put round the whole of it; bold inside them stays */
export function unbolded(text: string): string {
    const inner = /^\*\*(.+)\*\*$/.exec(text)?.[1];
    // "**a** and **b**" opens and closes with bold of its own: there the first mark inside closes one
    return inner === undefined || /^(?:(?!\*\*).)*\S\*\*(?=\s|$)/.test(inner) ? text : inner;
}

export const lineKey = (meetingId: string, blockId: string): string => `${meetingId}#${blockId}`;

/** Mine / other / unassigned from the heading and the person's names (never hashed: renaming a name must not change a fingerprint). */
export function ownerKindOf(heading: string, myNames: readonly string[], voice: boolean): OwnerKind {
    if (voice) return 'mine';
    const h = plainLine(heading).trim();
    if (UNASSIGNED_HEADING.test(h)) return 'unassigned';
    const mine = myNames.map((name) => name.trim().toLowerCase()).filter((n) => n !== '');
    // Exact, or a single-word heading that is the first word of the person's full name ("Nora" for "Nora Ekdal"); never the reverse.
    const isMine = (name: string): boolean => mine.some((n) => name === n || (!/\s/.test(name) && name === n.split(/\s+/)[0]));
    return [h, ...sharedOwners(h)].some((name) => isMine(name.toLowerCase())) ? 'mine' : 'other';
}

/**
 * The people of a heading that names several ("Nina and Ben", "Nina, Ben"), or none when it reads as anything else. A heading
 * "Berg, Nina" can also be one name, surname first. For a reader called Nina it is then taken as hers: a row shown to one person too many
 * is seen and unticked, a missed one is not seen at all.
 */
function sharedOwners(heading: string): string[] {
    const parts = heading.split(/\s*[,;&/+]\s*|\s+and\s+/i).filter((p) => p !== '');
    return parts.length > 1 && parts.every((p) => p.split(/\s+/).length <= 4) ? parts : [];
}

// ---- the layout and its actions heading: the one place that decides which heading is the actions section ------------------------
//
// Every reader of the actions section asks here, so a brief note's `## Next steps` is read as its actions, and only in a note whose
// opening frontmatter says `aio-layout: brief`. A note without that property (every note written before the brief layout) reads
// exactly as before: a person's own `## Next steps` in it stays plain text.

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** What the opening frontmatter says about the layout: nothing, a value, or something that cannot be read as one value. */
type LayoutProperty = { kind: 'absent' } | { kind: 'value'; value: string } | { kind: 'unreadable' };

/**
 * The `aio-layout` property of the opening frontmatter, read as YAML (a comment or quotes around the value are ordinary YAML). Only
 * frontmatter that mentions the key is parsed at all, so a note without it (every note before the brief layout) is read exactly as
 * before, however its frontmatter is written. Frontmatter that mentions the key but does not parse, or gives it twice, is unreadable.
 */
function layoutProperty(text: string): LayoutProperty {
    const fm = FRONTMATTER.exec(text)?.[1];
    if (fm === undefined || !fm.includes(LAYOUT_KEY)) return { kind: 'absent' };
    let parsed: unknown;
    try {
        // js-yaml refuses a key given twice in one mapping
        parsed = yaml.load(fm);
    } catch {
        return { kind: 'unreadable' };
    }
    if (parsed === null || parsed === undefined) return { kind: 'absent' };
    if (typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'unreadable' };
    if (!Object.prototype.hasOwnProperty.call(parsed, LAYOUT_KEY)) return { kind: 'absent' };
    const v = (parsed as Record<string, unknown>)[LAYOUT_KEY];
    return typeof v === 'string' ? { kind: 'value', value: v.trim() } : { kind: 'unreadable' };
}

/** The layout the note's own property names: brief only for `aio-layout: brief`. Read-only; never refuses. */
export function layoutOf(text: string): Layout {
    const p = layoutProperty(text);
    return p.kind === 'value' && isStoredLayout(p.value) ? p.value : 'classic';
}

/** The actions heading of a layout. */
const HEADING_OF: Readonly<Record<Layout, string>> = { classic: ACTIONS_HEADING, brief: NEXT_STEPS_HEADING, levels: ACTIONS_HEADING, info: ASKED_HEADING };
export const actionsHeadingFor = (layout: Layout): string => HEADING_OF[layout];

/** The heading of this note's actions section, from its layout property. Read-only; never refuses. */
export const actionsHeadingOf = (text: string): string => actionsHeadingFor(layoutOf(text));

/** How many lines outside fenced code read as this heading */
function headingLines(text: string, heading: string): number {
    const lines = text.split(/\r?\n/);
    const fenced = fencedLines(lines);
    return lines.filter((l, i) => !fenced[i] && l.trim() === heading).length;
}

/**
 * The layout of a note that is about to be changed, or whose actions are about to be sent. Refused when the note does not say clearly
 * which heading holds its actions: a glance marker of a stored-brief layout without its `aio-layout` (the property was deleted, or the
 * frontmatter cannot be read), frontmatter that names `aio-layout` but cannot be read or names it twice, or an `aio-layout` value this
 * version does not know. So is a note of such a layout with two of its actions headings: only the first would be read. Reading never refuses; writing
 * and sending do.
 */
export function layoutGuard(text: string): Result<Layout> {
    const p = layoutProperty(text);
    if (p.kind === 'unreadable') return err('meeting-note-layout-unclear');
    if (p.kind === 'value' && isStoredLayout(p.value)) {
        const own = headingLines(text, actionsHeadingFor(p.value));
        const areas = p.value === 'levels' ? [MINE_HEADING, NOBODY_HEADING, OTHERS_HEADING].map((h) => headingLines(text, h)) : [];
        // One place or the areas, each once: with both, a write would reach only one of them
        const unclear = own > 1 || areas.some((n) => n > 1) || (own > 0 && areas.some((n) => n > 0));
        return unclear ? err('meeting-note-layout-unclear') : ok(p.value);
    }
    if (p.kind === 'value' && p.value !== 'classic') return err('meeting-note-layout-unclear');
    return hasStoredBrief(layoutEvidence(text)) ? err('meeting-note-layout-unclear') : ok('classic');
}

/**
 * The note with its `aio-layout` put back (the Repair button), or null when the note does not say plainly which layout it has: only for
 * a note whose property is absent, whose glance marker names a stored-brief layout, and which has exactly one actions heading outside
 * fenced code, that layout's (an information meeting may have none), under which the actions read with no block id twice. Anything else
 * is the person's to sort out by hand.
 */
export function repairLayout(text: string): string | null {
    const layout = layoutEvidence(text);
    if (layoutProperty(text).kind !== 'absent' || !hasStoredBrief(layout)) return null;
    const own = headingLines(text, actionsHeadingFor(layout));
    // The heading of another layout beside it would leave two places the actions could be
    const other = headingLines(text, layout === 'levels' ? NEXT_STEPS_HEADING : ACTIONS_HEADING);
    // A levels note in order two has its areas in place of the one heading
    const split = layout === 'levels' && own === 0 && [MINE_HEADING, NOBODY_HEADING, OTHERS_HEADING].some((h) => headingLines(text, h) > 0);
    if ((layout === 'info' ? own > 1 : own !== 1 && !split) || other !== 0) return null;
    const out = withLayoutKey(text, layout);
    // The actions under that heading must read, with no block id given twice (plan D6b)
    return out !== null && layoutGuard(out).ok && parseMeetingActions(out, [], false).duplicateIds.size === 0 ? out : null;
}

/** The note's actions for a write or a send: {@link layoutGuard} first, then {@link parseMeetingActions}. */
export function actionsForWrite(text: string, myNames: readonly string[], voice: boolean): Result<ParsedActions> {
    const layout = layoutGuard(text);
    return layout.ok ? ok(parseMeetingActions(text, myNames, voice)) : err(layout.error);
}

/**
 * Where the actions section stands in `lines` (the note split at line ends): the heading line (its text trimmed, outside fenced code)
 * and the first line after the section (the next level-1 or level-2 heading or owned marker outside fenced code, or the end). The one
 * definition every consumer of the section uses: parsing, the remake's span, the record of the lines as written and block placement.
 * `heading`: the note's own actions heading, from its layout.
 */
export function actionsBounds(lines: readonly string[], heading: string): { start: number; end: number; fenced: boolean[] } | null {
    const fenced = fencedLines(lines);
    const start = lines.findIndex((l, i) => !fenced[i] && l.trim() === heading);
    if (start < 0) return null;
    return { start, end: sectionEnd(lines, fenced, start + 1), fenced };
}

/** The section's text: from the actions heading to the next level-2 heading or owned marker. Empty when the note has none. */
export function actionsSection(text: string): { lines: string[]; first: number; fenced: boolean[] } | null {
    const all = text.split(/\r?\n/);
    const b = actionsBounds(all, actionsHeadingOf(text));
    if (!b) return null;
    return { lines: all.slice(b.start + 1, b.end), first: b.start + 2, fenced: b.fenced.slice(b.start + 1, b.end) };
}

const indentOf = (l: string): number => /^\s*/.exec(l)![0].replace(/\t/g, '    ').length;
/** The end of a line and what is indented under it, also after a blank line. */
export function blockEnd(lines: readonly string[], at: number): number {
    let end = at + 1;
    for (let i = at + 1; i < lines.length; i++) {
        if (lines[i].trim() === '') continue;
        if (indentOf(lines[i]) <= indentOf(lines[at])) break;
        end = i + 1;
    }
    return end;
}

/** The index of the Why line under the action on line `i`, before anything else with a checkbox; -1: it has none */
export function whyLineOf(lines: readonly string[], fenced: readonly boolean[], i: number): number {
    const end = blockEnd(lines, i);
    for (let k = i + 1; k < end; k++) {
        if (LINE.test(lines[k])) return -1;
        if (!fenced[k] && WHY_LINE.test(lines[k])) return k;
    }
    return -1;
}

/** A stretch of the note that holds actions, and the owner its lines have before any `###` line: the areas of order two carry it */
interface Held { lines: string[]; first: number; fenced: boolean[]; owner: string; mine: boolean }

/** Every place actions stand, in note order: the `## Actions` section, and the areas of a note in order two. Reading takes them all. */
function actionPlaces(text: string, myNames: readonly string[]): Held[] {
    const all = text.split(/\r?\n/);
    const one = actionsSection(text);
    const places: Held[] = one ? [{ ...one, owner: '', mine: false }] : [];
    if (layoutOf(text) !== 'levels' && layoutEvidence(text) !== 'levels') return places;
    const fenced = fencedLines(all);
    for (const a of actionAreas(all, fenced)) {
        const body = all.slice(a.start + 1, a.end);
        places.push({ lines: body, first: a.start + 2, fenced: fenced.slice(a.start + 1, a.end), owner: a.kind === 'mine' ? mineName(body) ?? ownHeading(myNames) : a.kind === 'nobody' ? NO_OWNER : '', mine: a.kind === 'mine' });
    }
    return places.sort((a, b) => a.first - b.first);
}

export function parseMeetingActions(text: string, myNames: readonly string[], voice: boolean): ParsedActions {
    const levels = isLevels(layoutOf(text));
    // A voice note says so itself, and every reading of it must agree: whose a line is, is part of the print its decision is kept under
    const own = voice || isMeetingNote(text)?.kind === 'voice';
    const out: ActionLine[] = [];
    for (const place of actionPlaces(text, myNames)) linesOf(place, levels, myNames, own, out);
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const l of out) if (l.blockId) { if (seen.has(l.blockId)) dup.add(l.blockId); seen.add(l.blockId); }
    return { lines: out, duplicateIds: dup };
}

function linesOf(section: Held, levels: boolean, myNames: readonly string[], voice: boolean, out: ActionLine[]): void {
    let heading = section.owner;
    let away = false;
    let top: { line: number; until: number } | null = null;
    section.lines.forEach((raw, i) => {
        if (section.fenced[i]) return;
        const h = /^###\s+(.*?)\s*$/.exec(raw);
        if (h) { heading = h[1]; away = false; return; }
        if (levels && raw.trim() === AWAY_LINE) { away = true; return; }
        const m = LINE.exec(raw);
        if (!m) return;
        if (top === null || i >= top.until) top = { line: section.first + i, until: blockEnd(section.lines, i) };
        const under = top.line === section.first + i ? undefined : top.line;
        let body = m[2];
        const id = ID.exec(body)?.[1];
        if (id) body = body.replace(ID, '');
        let due: string | undefined;
        let at: string | undefined;
        let dueNeeded = false;
        body = body.replace(FIELD, (_all, key: string, value: string) => {
            if (levels && key === 'due' && value.trim() === 'needed') dueNeeded = true;
            if (key === 'due' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) due = value.trim();
            if (key === 'at' && /^(?:\d+:)?\d{1,2}:\d{2}$/.test(value.trim())) at = value.trim();
            return '';
        });
        const clean = levels ? unbolded(plainLine(body)) : plainLine(body);
        if (clean === '') return;
        const k = levels ? whyLineOf(section.lines, section.fenced, i) : -1;
        const why = k < 0 ? undefined : WHY_LINE.exec(section.lines[k])![2].trim();
        out.push({ ...(why ? { why } : {}), ...(dueNeeded ? { dueNeeded: true as const } : {}), ...(away ? { away: true as const } : {}), ...(id ? { blockId: id } : {}), text: clean, ...(due ? { due } : {}), ...(at ? { at } : {}), ticked: m[1] !== ' ', heading, ownerKind: section.mine && heading === section.owner ? 'mine' : ownerKindOf(heading, myNames, voice), line: section.first + i, ...(under === undefined ? {} : { under }) });
    });
}

/**
 * Put actions under other owner headings: the lines move as they are, with what is indented under them, and a heading left with nothing
 * goes. An action written under another one stays with it, so the pair moves only when both go to the same place. Null when a line cannot
 * be found or cannot move that way. `mine`: the person's own heading, which comes first when it has to be made. In a `levels` note nobody's
 * group is {@link NO_OWNER} and comes before it.
 */
export function moveActions(text: string, moves: ReadonlyMap<string, string>, mine = '', myNames: readonly string[] = [mine]): string | null {
    return moves.size === 0 ? text : inOrderOne(text, myNames, (one) => moveInSection(one, moves, mine));
}

function moveInSection(text: string, moves: ReadonlyMap<string, string>, mine: string): string | null {
    const section = actionsSection(text);
    if (!section) return null;
    const all = text.split('\n');
    const eol = /\r\n/.test(text) ? '\r' : '';
    const body = all.slice(section.first - 1, section.first - 1 + section.lines.length);
    const fenced = section.fenced;
    const idAt = (i: number): string | undefined => { const m = fenced[i] ? null : LINE.exec(section.lines[i]); return m ? ID.exec(m[2])?.[1] : undefined; };
    // An action and those written under it go to one place, or none of them moves
    const parsed = parseMeetingActions(text, [], false);
    if (parsed.lines.some((l) => l.blockId !== undefined && moves.has(l.blockId) && parsed.duplicateIds.has(l.blockId))) return null;
    const goes = (l: ActionLine): string | undefined => (l.blockId === undefined ? undefined : moves.get(l.blockId));
    const tops = new Map(parsed.lines.filter((l) => l.under === undefined).map((l) => [l.line, l]));
    if (parsed.lines.some((l) => l.under !== undefined && goes(l) !== (tops.has(l.under) ? goes(tops.get(l.under)!) : undefined))) return null;
    const inside = new Map<number, string[]>();
    for (const l of parsed.lines) if (l.under !== undefined && l.blockId !== undefined) inside.set(l.under, [...(inside.get(l.under) ?? []), l.blockId]);
    // Each action with its indented lines
    const taken = new Map<string, string[]>();
    const gone = new Set<number>();
    const left = new Set<string>();
    let heading = '';
    for (let i = 0; i < body.length; i++) {
        if (fenced[i]) continue;
        const h = /^###\s+(.*?)\s*$/.exec(section.lines[i]);
        if (h) { heading = h[1]; continue; }
        if (!LINE.test(section.lines[i])) continue;
        const end = blockEnd(section.lines, i);
        const to = moves.get(idAt(i) ?? '');
        if (to !== undefined) {
            for (const id of [idAt(i)!, ...(inside.get(section.first + i) ?? [])]) left.add(id);
            const lines = taken.get(to) ?? [];
            taken.set(to, lines);
            for (const l of body.slice(i, end)) lines.push(l);
            for (let k = i; k < end; k++) gone.add(k);
            left.add(`#${heading}`);
        }
        i = end - 1;
    }
    for (const id of moves.keys()) if (!left.has(id)) return null;

    // The section in groups: what stands above the first heading, then one per heading
    interface Group { heading: string | null; lines: string[] }
    const groups: Group[] = [{ heading: null, lines: [] }];
    body.forEach((raw, i) => {
        const h = fenced[i] ? null : /^###\s+(.*?)\s*$/.exec(section.lines[i]);
        if (h) groups.push({ heading: h[1], lines: [raw] });
        else if (!gone.has(i)) groups[groups.length - 1].lines.push(raw);
    });
    const nobodyFirst = layoutOf(text) === 'levels';
    for (const [to, lines] of taken) {
        let group = groups.find((g) => g.heading !== null && sameOwnerHeading(g.heading, to));
        if (!group) {
            const name = nobodyFirst && isNobodyHeading(to) ? NO_OWNER : to;
            group = { heading: name, lines: [`### ${name}${eol}`, eol] };
            const unassigned = groups.findIndex((g) => g.heading !== null && isNobodyHeading(g.heading));
            const own = mine !== '' && sameOwnerHeading(to, mine);
            const ownAt = groups.findIndex((g) => g.heading !== null && mine !== '' && sameOwnerHeading(g.heading, mine));
            const at = nobodyFirst ? (own ? 1 : isNobodyHeading(to) ? Math.max(1, ownAt + 1) : groups.length)
                : own ? 1 : unassigned > 0 && !isNobodyHeading(to) ? unassigned : groups.length;
            const above = groups[at - 1].lines;
            if (above.length > 0 && above[above.length - 1].trim() !== '') above.push(eol);
            groups.splice(at, 0, group);
        }
        let end = group.lines.length;
        while (end > 1 && group.lines[end - 1].trim() === '') end--;
        group.lines.splice(end, 0, ...lines.map((l) => (eol !== '' && !l.endsWith('\r') ? `${l}\r` : l)));
    }
    const kept = groups.filter((g) => g.heading === null || !left.has(`#${g.heading}`) || g.lines.slice(1).some((l) => l.trim() !== '' && l.trim() !== AWAY_LINE));
    const out = [...all.slice(0, section.first - 1), ...kept.flatMap((g) => g.lines), ...all.slice(section.first - 1 + body.length)];
    return out.join('\n');
}

/** The note without what only the layouts in levels read on an action line: the bold round the whole of it, and "date needed". */
export function withoutLevelsMarks(text: string): string {
    const all = text.split('\n');
    for (const section of actionPlaces(text, [])) section.lines.forEach((l, i) => {
        const m = section.fenced[i] ? null : LINE.exec(l);
        if (!m) return;
        const body = m[2].replace(/\s*\[due:: needed\]/g, '');
        const tail = /(?:\s*\[(?:due|at):: [^\]]*\])*(?:\s\^aio-[a-z0-9]{6})?\s*$/.exec(body)![0];
        const words = body.slice(0, body.length - tail.length);
        const at = section.first - 1 + i;
        all[at] = `${l.slice(0, l.length - m[2].length)}${unbolded(words)}${tail}${all[at].endsWith('\r') ? '\r' : ''}`;
    });
    return all.join('\n');
}

/** 1-based line of the Actions heading, or null when the note has no such section or nothing in it to decide on. */
export function actionsHeadingLine(text: string): number | null {
    return parseMeetingActions(text, [], false).lines.length > 0 ? (actionPlaces(text, [])[0]?.first ?? 0) - 1 : null;
}

const normaliseText = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * What the line asks for, from note content only: normalised text, due date, the raw heading (or `unassigned`, or `claimed` when it is
 * under Unassigned and its current revision records a claim) and the kind. Mine/other and the transcript time are NOT hashed.
 */
export async function actionFingerprint(line: Pick<ActionLine, 'text' | 'due' | 'heading' | 'ownerKind'>, kind: 'next_action' | 'waiting_for', claimed: boolean): Promise<string> {
    const source = line.ownerKind === 'unassigned' ? (claimed ? 'claimed' : 'unassigned') : normaliseText(line.heading);
    const body = JSON.stringify([normaliseText(line.text), line.due ?? '', source, kind]);
    return sha256Hex(new TextEncoder().encode(body).buffer);
}
