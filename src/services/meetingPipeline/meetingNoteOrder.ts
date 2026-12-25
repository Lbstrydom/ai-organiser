/**
 * The two orders of a note in levels (pure). Order one has one `## Actions` section and Decided and Still open in the glance block.
 * Order two splits the actions by whose they are and stands them round the other parts:
 *
 *   glance (In short) · Your actions · decisions (Decided, Still open) · Needs an owner · minutes (Topics) · Other people's actions
 *
 * {@link toOrderOne} and {@link toOrderTwo} are each other's inverse, so everything that changes a note works on order one and nothing
 * else needs to know where the actions stand. Reading takes the areas where they are ({@link actionAreas}), for the real line numbers.
 */
import { ACTIONS_HEADING, MINE_HEADING, NOBODY_HEADING, OTHERS_HEADING } from './noteHeadings';
import {
    DECISIONS_CLOSE, DECISIONS_OPEN, GLANCE_CLOSE, GLANCE_OPEN, MINUTES_CLOSE, MINUTES_OPEN, NO_ACTIONS, NO_OWNER, fencedLines, isActionsGuidance, layoutEvidence, sectionEnd,
} from './meetingNoteFormat';
import { ownerKindOf } from './meetingActions';

export type AreaKind = 'all' | 'mine' | 'nobody' | 'others';
export interface Area { start: number; end: number; kind: AreaKind }

const KIND_OF: ReadonlyMap<string, AreaKind> = new Map([[MINE_HEADING, 'mine'], [NOBODY_HEADING, 'nobody'], [OTHERS_HEADING, 'others']]);
const TRANSCRIPT_LINE = /^Transcript: \[\[/;
const OWNER_LINE = /^###\s+(.*?)\s*$/;

/** The heading an action of the reader's stands under when the app has no name of theirs */
export const ownHeading = (myNames: readonly string[]): string => myNames[0]?.trim() || MINE_HEADING.slice(3);

/** The split areas of `lines`, in note order; none for a note in order one */
export function actionAreas(lines: readonly string[], fenced: readonly boolean[] = fencedLines(lines)): Area[] {
    return lines.flatMap((l, start) => {
        const kind = fenced[start] ? undefined : KIND_OF.get(l.trim());
        if (!kind) return [];
        return [{ start, end: actionsEnd(lines, fenced, start + 1), kind }];
    });
}

/** Where a stretch of actions ends: as any section does, and before the transcript link */
function actionsEnd(lines: readonly string[], fenced: readonly boolean[], from: number): number {
    const end = sectionEnd(lines, fenced, from);
    for (let i = from; i < end; i++) if (!fenced[i] && TRANSCRIPT_LINE.test(lines[i])) return i;
    return end;
}

/** A note in levels that shows no `## Actions` section is in order two, also one with nothing to show in any area */
export const isOrderTwo = (text: string): boolean => {
    // The property in the note's frontmatter, or the app's own marker: the words in its text say nothing
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
    if (!/^aio-layout:[ \t]*["']?levels\b/m.test(front) && layoutEvidence(text) !== 'levels') return false;
    return find(text.split(/\r?\n/), ACTIONS_HEADING) < 0;
};

/**
 * The first own name, which the lines in "Your actions" go without: kept in the area, unseen, so that whose they are is read from the
 * note. The setting may change later, and a line's record (and its Google task) is matched by the name it stood under.
 */
const MINE_MARK = /^<!-- aio-own-name (.+) -->$/;
/** Where it stands: a line of its own, at the margin and outside code. One like it typed under an action is the person's. */
const markAt = (body: readonly string[]): number => {
    const fenced = fencedLines(body);
    return body.findIndex((l, i) => !fenced[i] && MINE_MARK.test(l.trimEnd()));
};
export const mineName = (body: readonly string[]): string | null => MINE_MARK.exec(body[markAt(body)]?.trimEnd() ?? '')?.[1] ?? null;

const trimmed = (lines: readonly string[]): string[] => {
    let from = 0;
    let to = lines.length;
    while (from < to && lines[from].trim() === '') from++;
    while (to > from && lines[to - 1].trim() === '') to--;
    return lines.slice(from, to);
};
const find = (lines: readonly string[], marker: string): number => {
    const fenced = fencedLines(lines);
    return lines.findIndex((l, i) => !fenced[i] && l.trim() === marker);
};
/** The note's transcript link, outside code; -1: it has none */
const linkAt = (lines: readonly string[]): number => {
    const fenced = fencedLines(lines);
    return lines.findIndex((l, i) => !fenced[i] && TRANSCRIPT_LINE.test(l));
};
/** `block` and a blank line put at `at`, one blank line before it when text stands there */
function insert(lines: string[], at: number, block: readonly string[]): void {
    const gap = at > 0 && lines[at - 1].trim() !== '' && !lines[at - 1].startsWith('<!--') ? [''] : [];
    lines.splice(at, 0, ...gap, ...block, '');
}

/** The note with one `## Actions` section and the decisions in the glance block. A note already so, or one that has both, is left alone. */
export function toOrderOne(text: string, myNames: readonly string[]): string {
    if (!isOrderTwo(text)) return text;
    const eol = /\r\n/.test(text) ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    const areas = actionAreas(lines);
    // An area there twice says nothing clear: the note is left as it is, so the guard of a write sees it
    if (new Set(areas.map((a) => a.kind)).size !== areas.length) return text;
    const groups: string[] = [];
    for (const a of areas) {
        const held = lines.slice(a.start + 1, a.end);
        const stored = a.kind === 'mine' ? mineName(held) : null;
        const at = markAt(held);
        const body = trimmed(stored === null ? held : held.filter((_, i) => i !== at));
        if (body.length === 0) continue;
        // Lines under no `###` line are nobody's, unless the area itself says whose: none takes the name above it
        const implied = (a.kind === 'mine' ? stored ?? ownHeading(myNames) : null) ?? NO_OWNER;
        if (groups.length > 0) groups.push('');
        if (!OWNER_LINE.test(body[0])) groups.push(`### ${implied}`);
        groups.push(...body);
    }
    for (const a of [...areas].reverse()) lines.splice(a.start, a.end - a.start);

    // The decisions back into the glance block
    const open = find(lines, DECISIONS_OPEN);
    const close = find(lines, DECISIONS_CLOSE);
    if (open >= 0 && close > open) {
        const inner = lines.slice(open + 1, close);
        lines.splice(open, close - open + (lines[close + 1]?.trim() === '' ? 2 : 1));
        const glance = find(lines, GLANCE_CLOSE);
        lines.splice(glance >= 0 ? glance : open, 0, ...inner);
    }
    const section = [ACTIONS_HEADING, '', ...(groups.length > 0 ? groups : [NO_ACTIONS])];
    const minutes = find(lines, MINUTES_OPEN);
    if (minutes >= 0) insert(lines, minutes, section);
    else lines.push('', ...section, '');
    return lines.join(eol);
}

interface Group { heading: string | null; lines: string[] }

/** A note in order one brought to order two. A note with no `## Actions` section keeps its parts where they are, the decisions split off. */
export function toOrderTwo(text: string, myNames: readonly string[], from: string = text): string {
    const eol = /\r\n/.test(text) ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    if (actionAreas(lines).length > 0 || find(lines, DECISIONS_OPEN) >= 0) return text;

    const groups: Group[] = [{ heading: null, lines: [] }];
    const start = find(lines, ACTIONS_HEADING);
    if (start >= 0) {
        const fenced = fencedLines(lines);
        const end = actionsEnd(lines, fenced, start + 1);
        for (let i = start + 1; i < end; i++) {
            const h = fenced[i] ? null : OWNER_LINE.exec(lines[i]);
            if (h) groups.push({ heading: h[1], lines: [lines[i]] });
            else groups[groups.length - 1].lines.push(lines[i]);
        }
        lines.splice(start, end - start);
    }

    // Decided and Still open out of the glance block
    const glance = find(lines, GLANCE_CLOSE);
    const fenced = fencedLines(lines);
    // Only inside the app's own block: a heading of the person's above it is theirs
    const top = lines.findIndex((l, i) => !fenced[i] && l.startsWith(GLANCE_OPEN));
    const first = top < 0 ? -1 : lines.findIndex((l, i) => i > top && i < glance && !fenced[i] && (l.trim() === '## Decided' || l.trim() === '## Still open'));
    if (glance >= 0 && first >= 0) {
        const inner = lines.splice(first, glance - first);
        const after = find(lines, GLANCE_CLOSE) + 1;
        lines.splice(after, 0, '', DECISIONS_OPEN, ...inner, DECISIONS_CLOSE);
    }

    // The name `from`, the note before the change, kept for "Your actions": whose those lines are does not follow the setting
    const before2 = from.split(/\r?\n/);
    const area0 = actionAreas(before2).find((a) => a.kind === 'mine');
    const stored = area0 ? mineName(before2.slice(area0.start + 1, area0.end)) : null;
    const me = (stored ?? ownHeading(myNames)).toLowerCase();
    const unnamed = MINE_HEADING.slice(3).toLowerCase();
    const is = (g: Group, name: string): boolean => g.heading !== null && g.heading.trim().toLowerCase() === name;
    const nobody = (g: Group): boolean => is(g, NO_OWNER.toLowerCase()) || is(g, 'unassigned');
    // Under its own area an owner line says nothing the heading does not
    const bare = (list: Group[]): string[] => list.flatMap((g) => trimmed(g.lines.slice(1)).concat(''));
    const whole = (list: Group[]): string[] => list.flatMap((g) => trimmed(g.lines).concat(''));
    const named = groups.slice(1);
    const own = (g: Group): boolean => is(g, me) || is(g, unnamed);
    // Another of the reader's names keeps its line: only the first name, which the area implies, goes without
    const also = (g: Group): boolean => !own(g) && ownerKindOf(g.heading ?? '', myNames, false) === 'mine';
    // In the order they stand. The first name's lines go without their line only while no other line of the reader's stands above them
    const readers = named.filter((g) => own(g) || also(g));
    const other = readers.findIndex(also);
    const unlined = (g: Group, i: number): boolean => own(g) && (other < 0 || i < other);
    // Kept whenever it is known, whether or not its lines stand without their `###` line this time
    const name = readers.find((g) => is(g, me))?.heading?.trim() ?? stored;
    const kept = trimmed(readers.flatMap((g, i) => (unlined(g, i) ? bare([g]) : whole([g]))));
    const mine = !name || kept.length === 0 ? kept : [`<!-- aio-own-name ${name} -->`, ...kept];
    // A line under no name needs an owner as much as one under "No owner yet"
    const above = fencedLines(groups[0].lines);
    const loose = trimmed(groups[0].lines.filter((l, i) => above[i] || (l.trim() !== NO_ACTIONS && !isActionsGuidance(l.trim()))));
    const unowned = trimmed([...loose, '', ...bare(named.filter(nobody))]);
    const others = trimmed(whole(named.filter((g) => !own(g) && !also(g) && !nobody(g))));

    const area = (heading: string, body: string[]): string[] => [heading, '', ...body];
    // Before the first of `markers` the note has, else before its transcript line, else at its end
    const before = (...markers: string[]): number => {
        const at = markers.map((m) => find(lines, m)).find((i) => i >= 0);
        const link = linkAt(lines);
        return at ?? (link >= 0 ? link : lines.length);
    };
    if (mine.length > 0) insert(lines, before(DECISIONS_OPEN, MINUTES_OPEN), area(MINE_HEADING, mine));
    if (unowned.length > 0) insert(lines, before(MINUTES_OPEN), area(NOBODY_HEADING, unowned));
    if (others.length > 0) {
        const close = find(lines, MINUTES_CLOSE);
        const link = linkAt(lines);
        const at = close >= 0 ? close + 1 : link >= 0 ? link : lines.length;
        const block = [...area(OTHERS_HEADING, others), ''];
        const gap = at > 0 && lines[at - 1].trim() !== '' ? [''] : [];
        lines.splice(at, 0, ...gap, ...block);
        if (lines[at + gap.length + block.length]?.trim() === '') lines.splice(at + gap.length + block.length, 1);
    }
    return lines.join(eol);
}

/** `change` made to the note in order one, and the note brought back to the order it had */
export function inOrderOne(text: string, myNames: readonly string[], change: (one: string) => string | null): string | null {
    if (!isOrderTwo(text)) return change(text);
    const one = toOrderOne(text, myNames);
    const out = change(one);
    return out === null ? null : out === one ? text : toOrderTwo(out, myNames, text);
}
