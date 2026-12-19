/**
 * Reading a meeting or voice note's `## Actions` section (pure). The note's bytes are the truth: the person may tick, edit, move or
 * delete lines, so this parses what is there and never trusts what the pipeline once wrote.
 */
import * as yaml from 'js-yaml';
import { sha256Hex } from '../attachmentDuplicateService';
import { err, ok, type Result } from '../../core/result';
import { ACTIONS_HEADING, LAYOUT_KEY, NEXT_STEPS_HEADING, fencedLines, layoutEvidence, plainLine, sectionEnd, withLayoutKey, type Layout } from './meetingNoteFormat';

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
}

export interface ParsedActions {
    lines: ActionLine[];
    /** Block ids that appear on more than one line: those rows are never guessed */
    duplicateIds: Set<string>;
}

const LINE = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
const ID = /\s\^(aio-[a-z0-9]{6})\s*$/;
const FIELD = /\s*\[(due|at):: ([^\]]*)\]/g;
const UNASSIGNED_HEADING = /^(?:unassigned|tbc|tbd|none|n\/a|unknown|)$/i;

export const lineKey = (meetingId: string, blockId: string): string => `${meetingId}#${blockId}`;

/** Mine / other / unassigned from the heading and the person's names (never hashed: renaming a name must not change a fingerprint). */
export function ownerKindOf(heading: string, myNames: readonly string[], voice: boolean): OwnerKind {
    if (voice) return 'mine';
    const h = plainLine(heading).trim();
    if (UNASSIGNED_HEADING.test(h)) return 'unassigned';
    const lower = h.toLowerCase();
    for (const name of myNames) {
        const n = name.trim().toLowerCase();
        // Exact, or a single-word heading that is the first word of the person's full name ("Louis" for "Louis Strydom"); never the reverse.
        if (n !== '' && (lower === n || (!/\s/.test(lower) && lower === n.split(/\s+/)[0]))) return 'mine';
    }
    return 'other';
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
    return p.kind === 'value' && p.value === 'brief' ? 'brief' : 'classic';
}

/** The actions heading of a layout. */
export const actionsHeadingFor = (layout: Layout): string => (layout === 'brief' ? NEXT_STEPS_HEADING : ACTIONS_HEADING);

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
 * which heading holds its actions: a glance marker of the brief layout without `aio-layout: brief` (the property was deleted, or the
 * frontmatter cannot be read), frontmatter that names `aio-layout` but cannot be read or names it twice, or an `aio-layout` value this
 * version does not know. So is a brief note with two `## Next steps` headings: only the first would be read. Reading never refuses; writing
 * and sending do.
 */
export function layoutGuard(text: string): Result<Layout> {
    const p = layoutProperty(text);
    if (p.kind === 'unreadable') return err('meeting-note-layout-unclear');
    if (p.kind === 'value') return p.value === 'brief' ? (headingLines(text, actionsHeadingFor('brief')) > 1 ? err('meeting-note-layout-unclear') : ok('brief')) : p.value === 'classic' && layoutEvidence(text) !== 'brief' ? ok('classic') : err('meeting-note-layout-unclear');
    return layoutEvidence(text) === 'brief' ? err('meeting-note-layout-unclear') : ok('classic');
}

/**
 * The note with `aio-layout: brief` put back (the Repair button), or null when the note does not say plainly that it is a brief note:
 * only for a note whose property is absent, whose glance marker is the brief one, and which has exactly one actions heading outside
 * fenced code, the brief one, under which the actions read with no block id twice. Anything else is the person's to sort out by hand.
 */
export function repairLayout(text: string): string | null {
    if (layoutProperty(text).kind !== 'absent' || layoutEvidence(text) !== 'brief') return null;
    if (headingLines(text, actionsHeadingFor('brief')) !== 1 || headingLines(text, actionsHeadingFor('classic')) !== 0) return null;
    const out = withLayoutKey(text, 'brief');
    // The actions under Next steps must read, with no block id given twice (plan D6b)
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

export function parseMeetingActions(text: string, myNames: readonly string[], voice: boolean): ParsedActions {
    const section = actionsSection(text);
    const out: ActionLine[] = [];
    if (!section) return { lines: out, duplicateIds: new Set() };
    let heading = '';
    let top: { line: number; until: number } | null = null;
    section.lines.forEach((raw, i) => {
        if (section.fenced[i]) return;
        const h = /^###\s+(.*?)\s*$/.exec(raw);
        if (h) { heading = h[1]; return; }
        const m = LINE.exec(raw);
        if (!m) return;
        if (top === null || i >= top.until) top = { line: section.first + i, until: blockEnd(section.lines, i) };
        const under = top.line === section.first + i ? undefined : top.line;
        let body = m[2];
        const id = ID.exec(body)?.[1];
        if (id) body = body.replace(ID, '');
        let due: string | undefined;
        let at: string | undefined;
        body = body.replace(FIELD, (_all, key: string, value: string) => {
            if (key === 'due' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) due = value.trim();
            if (key === 'at' && /^(?:\d+:)?\d{1,2}:\d{2}$/.test(value.trim())) at = value.trim();
            return '';
        });
        const clean = plainLine(body);
        if (clean === '') return;
        out.push({ ...(id ? { blockId: id } : {}), text: clean, ...(due ? { due } : {}), ...(at ? { at } : {}), ticked: m[1] !== ' ', heading, ownerKind: ownerKindOf(heading, myNames, voice), line: section.first + i, ...(under === undefined ? {} : { under }) });
    });
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const l of out) if (l.blockId) { if (seen.has(l.blockId)) dup.add(l.blockId); seen.add(l.blockId); }
    return { lines: out, duplicateIds: dup };
}

/**
 * Put actions under other owner headings: the lines move as they are, with what is indented under them, and a heading left with nothing
 * goes. An action written under another one stays with it, so the pair moves only when both go to the same place. Null when a line cannot
 * be found or cannot move that way. `mine`: the person's own heading, which comes first when it has to be made.
 */
export function moveActions(text: string, moves: ReadonlyMap<string, string>, mine = ''): string | null {
    if (moves.size === 0) return text;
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
    const same = (a: string, b: string): boolean => normaliseText(plainLine(a)) === normaliseText(plainLine(b));
    for (const [to, lines] of taken) {
        let group = groups.find((g) => g.heading !== null && same(g.heading, to));
        if (!group) {
            group = { heading: to, lines: [`### ${to}${eol}`, eol] };
            const unassigned = groups.findIndex((g) => g.heading !== null && UNASSIGNED_HEADING.test(plainLine(g.heading).trim()));
            const at = mine !== '' && same(to, mine) ? 1 : unassigned > 0 && !UNASSIGNED_HEADING.test(to) ? unassigned : groups.length;
            const above = groups[at - 1].lines;
            if (above.length > 0 && above[above.length - 1].trim() !== '') above.push(eol);
            groups.splice(at, 0, group);
        }
        let end = group.lines.length;
        while (end > 1 && group.lines[end - 1].trim() === '') end--;
        group.lines.splice(end, 0, ...lines.map((l) => (eol !== '' && !l.endsWith('\r') ? `${l}\r` : l)));
    }
    const kept = groups.filter((g) => g.heading === null || !left.has(`#${g.heading}`) || g.lines.slice(1).some((l) => l.trim() !== ''));
    const out = [...all.slice(0, section.first - 1), ...kept.flatMap((g) => g.lines), ...all.slice(section.first - 1 + body.length)];
    return out.join('\n');
}

/** 1-based line of the Actions heading, or null when the note has no such section or nothing in it to decide on. */
export function actionsHeadingLine(text: string): number | null {
    return parseMeetingActions(text, [], false).lines.length > 0 ? (actionsSection(text)?.first ?? 0) - 1 : null;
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
