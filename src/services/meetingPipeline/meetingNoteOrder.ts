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
    DECISIONS_CLOSE, DECISIONS_OPEN, GLANCE_CLOSE, MINUTES_CLOSE, MINUTES_OPEN, NO_ACTIONS, NO_OWNER, fencedLines, layoutEvidence, sectionEnd,
} from './meetingNoteFormat';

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
        let end = sectionEnd(lines, fenced, start + 1);
        const link = lines.findIndex((x, i) => i > start && i < end && !fenced[i] && TRANSCRIPT_LINE.test(x));
        if (link >= 0) end = link;
        return [{ start, end, kind }];
    });
}

/** A note in levels that shows no `## Actions` section is in order two, also one with nothing to show in any area */
export const isOrderTwo = (text: string): boolean => {
    if (!/^aio-layout:[ \t]*["']?levels\b/m.test(text) && layoutEvidence(text) !== 'levels') return false;
    return find(text.split(/\r?\n/), ACTIONS_HEADING) < 0;
};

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
    const groups: string[] = [];
    for (const a of areas) {
        const body = trimmed(lines.slice(a.start + 1, a.end));
        if (body.length === 0) continue;
        const implied = a.kind === 'mine' ? ownHeading(myNames) : a.kind === 'nobody' ? NO_OWNER : null;
        if (groups.length > 0) groups.push('');
        if (implied !== null && !OWNER_LINE.test(body[0])) groups.push(`### ${implied}`);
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
export function toOrderTwo(text: string, myNames: readonly string[]): string {
    const eol = /\r\n/.test(text) ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    if (actionAreas(lines).length > 0 || find(lines, DECISIONS_OPEN) >= 0) return text;

    const groups: Group[] = [{ heading: null, lines: [] }];
    const start = find(lines, ACTIONS_HEADING);
    if (start >= 0) {
        const fenced = fencedLines(lines);
        const end = sectionEnd(lines, fenced, start + 1);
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
    const first = lines.findIndex((l, i) => i < glance && !fenced[i] && (l.trim() === '## Decided' || l.trim() === '## Still open'));
    if (glance >= 0 && first >= 0) {
        const inner = lines.splice(first, glance - first);
        const after = find(lines, GLANCE_CLOSE) + 1;
        lines.splice(after, 0, '', DECISIONS_OPEN, ...inner, DECISIONS_CLOSE);
    }

    const me = ownHeading(myNames).toLowerCase();
    const unnamed = MINE_HEADING.slice(3).toLowerCase();
    const is = (g: Group, name: string): boolean => g.heading !== null && g.heading.trim().toLowerCase() === name;
    const nobody = (g: Group): boolean => is(g, NO_OWNER.toLowerCase()) || is(g, 'unassigned');
    // Under its own area an owner line says nothing the heading does not
    const bare = (list: Group[]): string[] => trimmed(list.flatMap((g) => trimmed(g.lines.slice(1)).concat('')));
    const loose = trimmed(groups[0].lines).filter((l) => l.trim() !== NO_ACTIONS);
    const mine = bare(groups.filter((g) => is(g, me) || is(g, unnamed)));
    const unowned = bare(groups.filter(nobody));
    const others = trimmed([...loose, ...(loose.length > 0 ? [''] : []), ...groups.slice(1).filter((g) => !is(g, me) && !is(g, unnamed) && !nobody(g)).flatMap((g) => trimmed(g.lines).concat(''))]);

    const area = (heading: string, body: string[]): string[] => [heading, '', ...body];
    if (mine.length > 0) {
        const at = find(lines, DECISIONS_OPEN);
        const before = at >= 0 ? at : find(lines, MINUTES_OPEN);
        if (before >= 0) insert(lines, before, area(MINE_HEADING, mine)); else lines.push('', ...area(MINE_HEADING, mine));
    }
    if (unowned.length > 0) {
        const before = find(lines, MINUTES_OPEN);
        if (before >= 0) insert(lines, before, area(NOBODY_HEADING, unowned)); else lines.push('', ...area(NOBODY_HEADING, unowned));
    }
    if (others.length > 0) {
        const close = find(lines, MINUTES_CLOSE);
        const link = lines.findIndex((l) => TRANSCRIPT_LINE.test(l));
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
    return out === null ? null : out === one ? text : toOrderTwo(out, myNames);
}
