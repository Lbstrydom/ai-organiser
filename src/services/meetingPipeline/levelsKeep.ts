/**
 * What a remake of the same talk keeps of a note in levels (pure): In short while Decided and Still open say what they said, and the
 * topics, what is new, the questions and the terms as the note shows them. A line the person changed stays changed, a topic they took out
 * stays out; only a part now told in full instead of brief, or the other way, takes the new topics, and only what the note never had is added.
 */
import { sayingKey } from './sameSaying';
import { isStoredExecBrief, type ExecBriefV1 } from './execBrief';
import { LEVELS_HEADING, type LevelsV1, type Topic } from './execBriefShape';
import { WHY_LINE } from './meetingActions';
import { MINUTES_CLOSE, MINUTES_OPEN, GLANCE_CLOSE, GLANCE_OPEN, fencedLines, sectionEnd } from './meetingNoteFormat';
import { secondsOf } from './meetingFunctions';
import { heldBy } from './priorMatters';

/** The parts whose Full / Brief choice differs from the one the note was made with */
export interface ChangedPart { title: string; spans: ReadonlyArray<readonly [number, number]> }

export interface LevelsKept { prior: ExecBriefV1; changed: readonly ChangedPart[] }

const inChanged = (title: string, at: string | undefined, changed: readonly ChangedPart[]): boolean => {
    const s = secondsOf(at);
    return changed.some((c) => c.title === title || (s !== null && c.spans.some(([from, to]) => s >= from && s <= to)));
};

const spoken = (b: ExecBriefV1): string => JSON.stringify([b.sections.decided, b.sections.open].map((ls) => ls.map((l) => l.text).sort()));
const codeLine = (l: string): boolean => /^- (?:Still needed|Next meeting):/.test(l);

/** The model bullets of In short as the note shows them; null when it has none that can be kept */
function inShortOf(note: string): ExecBriefV1['bottom'] | null {
    const lines = note.split(/\r?\n/);
    const start = lines.indexOf(LEVELS_HEADING.inShort);
    if (start < 0) return null;
    const bullets = lines.slice(start + 1, sectionEnd(lines, fencedLines(lines), start + 1))
        .filter((l) => l.startsWith('- ') && !codeLine(l)).map((l) => ({ text: l.slice(2).trim(), ids: [], by: 'model' as const }));
    return bullets.length >= 1 ? bullets : null;
}

/** The brief to store with a remade note: the new reading's decisions, open matters and actions, the note's reading layers */
function rebound(changes: NonNullable<LevelsV1['changes']>, made: ExecBriefV1): NonNullable<LevelsV1['changes']> {
    const decided = made.sections.decided;
    return changes.map((c, i) => ({ ...c, id: decided.find((l) => l.text === c.text)?.id ?? `C${i + 1}` }));
}

export function keepLevelsBrief(made: ExecBriefV1, kept: LevelsKept, note: string): ExecBriefV1 {
    const prior = kept.prior.levels;
    const now = made.levels;
    if (!prior || !now || prior.kind !== now.kind) return made;
    const topicIn = (t: Topic): boolean => inChanged(t.title, t.at ?? t.bullets[0]?.at, kept.changed);
    const levels: LevelsV1 = {
        ...now,
        topics: [...prior.topics.filter((t) => !topicIn(t)), ...now.topics.filter(topicIn)],
        ...(prior.changes ? { changes: rebound(prior.changes, made) } : {}), ...(prior.meaning ? { meaning: prior.meaning } : {}),
        ...(prior.terms ? { terms: prior.terms } : {}),
        // The ids of the old reading mean nothing in the new one
        ...(prior.questions ? { questions: prior.questions.map(({ id: _id, ...q }) => q) } : {}),
    };
    const bottom = spoken(made) === spoken(kept.prior) && made.bottom[0]?.by !== undefined ? inShortOf(note) ?? made.bottom : made.bottom;
    const out: ExecBriefV1 = { ...made, bottom, levels };
    return isStoredExecBrief(out) ? out : made;
}

// ---- the note's own sections ----------------------------------------------------------------------------------------------------

interface Section { start: number; end: number }

/** A section of an owned block, up to the next heading or the block's end; null when the note has none */
function find(lines: readonly string[], heading: string): Section | null {
    const fenced = fencedLines(lines as string[]);
    // Only in the app's own blocks: a heading of the person's own elsewhere in the note is not the section
    let owned = false;
    const start = lines.findIndex((l, i) => {
        if (fenced[i]) return false;
        const t = l.trim();
        if (t.startsWith(GLANCE_OPEN) || t.startsWith(MINUTES_OPEN)) owned = true;
        else if (t === GLANCE_CLOSE || t === MINUTES_CLOSE) owned = false;
        return owned && t === heading;
    });
    if (start < 0) return null;
    let end = sectionEnd(lines as string[], fenced, start + 1);
    const close = lines.findIndex((l, i) => i > start && i < end && !fenced[i] && (l.trim() === GLANCE_CLOSE || l.trim() === MINUTES_CLOSE));
    if (close >= 0) end = close;
    while (end > start + 1 && lines[end - 1].trim() === '') end--;
    return { start, end };
}

/** The items of a section: a line at the margin with all that stands under it; a callout is one item */
function itemsOf(body: readonly string[]): string[][] {
    const out: string[][] = [];
    let open = false;
    for (const l of body) {
        if (l.trim() === '') { open = false; continue; }
        const starts = l.startsWith('> [!') || (!l.startsWith('>') && !/^\s/.test(l)) || !open;
        if (starts) out.push([l]); else out[out.length - 1].push(l);
        open = true;
    }
    return out;
}

const calloutOf = (item: readonly string[]): { title: string; at?: string } => {
    const head = /^> \[![\w-]+\][-+]? (.*?)(?: \(((?:\d+:)?\d{1,2}:\d{2})\))?$/.exec(item[0]);
    return { title: head?.[1] ?? '', ...(head?.[2] ? { at: head[2] } : {}) };
};
const ALSO = 'Also said';
const textOf = (line: string): string => line.replace(/^>\s?/, '').replace(/^\s*- /, '').replace(/\*\*/g, '');

/** The words the old brief showed: what is not among them is new, and what is but stands no more was taken out by the person */
function hadOf(b: ExecBriefV1): string[] {
    const l = b.levels;
    return [
        ...[...b.sections.decided, ...b.sections.open, ...(l?.also ?? [])].map((x) => x.text),
        ...(l?.changes ?? []).map((c) => c.text), ...(l?.questions ?? []).map((q) => q.q),
        ...(l?.meaning ?? []).map((m) => m.text), ...(l?.terms ?? []).map((t) => t.text),
    ].filter((t) => t !== '');
}

/** The old "Also said" with the new lines under their own sub-heading, which is written only where it is missing */
function withNewLines(old: string[] | undefined, news: readonly string[], fresh: (line: string) => boolean): string[] | undefined {
    const isHead = (l: string): boolean => textOf(l).startsWith('#');
    const out = old ? [...old] : [`> [!note]- ${ALSO}`];
    let head: string | null = null;
    let added = false;
    for (const line of news) {
        if (textOf(line).trim() === '') continue;
        if (isHead(line)) { head = line; continue; }
        if (!fresh(line)) continue;
        added = true;
        // Above the first sub-heading for a line with none, else at the end of its own
        const at = head === null ? -1 : out.findIndex((l) => sayingKey(textOf(l)) === sayingKey(textOf(head!)));
        if (head !== null && at < 0) { out.push(head, line); continue; }
        let end = at + 1;
        while (end < out.length && !isHead(out[end])) end++;
        out.splice(head === null ? (out.findIndex(isHead) < 0 ? out.length : out.findIndex(isHead)) : end, 0, line);
    }
    return old || added ? out : undefined;
}

/** The rendered note's reading layers replaced by the ones the note shows, with what is new added */
/** `moved`: the reasons the new making took off action lines ({@link LevelsV1.moved}) */
export function keepLevelsSections(current: string, rendered: string, kept: LevelsKept, listKept = false, moved: readonly string[] = []): string {
    const note = current.split(/\r?\n/);
    const out = rendered.split('\n');
    const shown = note.map(textOf).filter((t) => t.trim() !== '' && !t.startsWith('#'));
    const had = hadOf(kept.prior);
    // A reason the new making moved off an action line into a topic: the kept topics must hold it too. The note's own Why lines count
    // only while their list stays. One the old topics had and the note no longer shows was taken out by the person
    const held = note.filter((l) => listKept || !WHY_LINE.test(l)).map(textOf).filter((t) => t.trim() !== '')
        .concat((kept.prior.levels?.topics ?? []).flatMap((t) => t.bullets.map((b) => b.text)));
    // The very words first: a line of two or three words is too short for the matter test, and was added again at every remake
    const there = new Set([...note.map(textOf), ...had].map(sayingKey));
    const fresh = (line: string): boolean => { const t = textOf(line); return !there.has(sayingKey(t)) && !heldBy(t, shown) && !heldBy(t, had); };

    const headings = [LEVELS_HEADING.topics, LEVELS_HEADING.changes, LEVELS_HEADING.meaning, LEVELS_HEADING.questions, LEVELS_HEADING.terms];
    for (const heading of headings) {
        const theirs = find(note, heading);
        const made = find(out, heading);
        // Taken out by the person: it stays out. Never had: the new one stands.
        if (!theirs) {
            const fresh = heading === LEVELS_HEADING.topics && kept.changed.length > 0;
            if (made && !fresh && hadSection(kept.prior, heading)) out.splice(made.start, made.end - made.start + (out[made.end]?.trim() === '' ? 1 : 0));
            continue;
        }
        if (!made) continue;
        const mine = itemsOf(note.slice(theirs.start + 1, theirs.end));
        const news = itemsOf(out.slice(made.start + 1, made.end));
        let items: string[][];
        if (heading === LEVELS_HEADING.topics) {
            const changed = (item: string[]): boolean => { const c = calloutOf(item); return c.title !== ALSO && inChanged(c.title, c.at, kept.changed); };
            const also = (list: string[][]): string[] | undefined => list.find((i) => calloutOf(i).title === ALSO);
            const [old, next] = [also(mine), also(news)];
            const merged = withNewLines(old, (next ?? []).slice(1), fresh);
            items = [...mine.filter((i) => calloutOf(i).title !== ALSO && !changed(i)), ...news.filter(changed), ...(merged ? [merged] : [])];
            // A reason moved off a line that the kept topics do not tell: under the topic whose new telling has it, else in "Also said"
            const tellsIt = (reason: string) => (item: string[]): boolean => heldBy(reason, item.slice(1).map(textOf));
            for (const reason of moved) {
                if (heldBy(reason, held) || items.some(tellsIt(reason))) continue;
                const home = news.find(tellsIt(reason));
                const at = home ? items.findIndex((i) => calloutOf(i).title === calloutOf(home).title) : -1;
                const to = at >= 0 ? at : items.findIndex((i) => calloutOf(i).title === ALSO);
                const line = `> - **Why:** ${reason}`;
                if (to >= 0) items[to] = [...items[to], line];
                else items.push([`> [!note]- ${ALSO}`, line]);
            }
        } else {
            items = [...mine, ...news.filter((i) => fresh(i[0]))];
        }
        const callouts = heading === LEVELS_HEADING.topics;
        const body = items.flatMap((i, n) => (callouts && n > 0 ? ['', ...i] : i));
        out.splice(made.start + 1, made.end - made.start - 1, '', ...body);
    }
    return out.join('\n');
}

function hadSection(prior: ExecBriefV1, heading: string): boolean {
    const l = prior.levels;
    if (!l) return false;
    if (heading === LEVELS_HEADING.topics) return l.topics.length > 0 || l.also.length > 0;
    if (heading === LEVELS_HEADING.changes) return (l.changes?.length ?? 0) > 0;
    if (heading === LEVELS_HEADING.meaning) return (l.meaning?.length ?? 0) > 0;
    if (heading === LEVELS_HEADING.questions) return (l.questions?.length ?? 0) > 0;
    return (l.terms?.length ?? 0) > 0;
}
