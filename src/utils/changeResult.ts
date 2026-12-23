/**
 * What a remade note says that it did not say before, as short lists: what is new, what goes, what changed, and which of the lines that go
 * may be the person's own. Pure, and display only: what is written is the full new text.
 *
 * Lines are compared by their words, so a line that only moved or got other marks is in no list. A line with the same words but another
 * tick, due date or owner is a change, and so is a line that comes back with most of its words. The time in the recording is not one.
 */
import type { DiffLine } from './mermaidDiff';
import { isMarkerLine } from './diffDisplay';

export interface ChangeResult {
    added: string[];
    /** Lines that go, without the ones in `yours` */
    gone: string[];
    changed: Array<{ from: string; to: string }>;
    /** Lines that go or change and were not written by the app; null: it is not known who wrote what */
    yours: string[] | null;
}

/** More changed lines than this are not paired by likeness: more is then listed, never less */
const MAX_PAIRED = 1500;
const ALIKE = 0.6;
const WORD = /[\p{L}\p{N}]+/gu;
const TASK = /^[\s>]*[-*+]\s+\[([ xX])\]\s/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;
const FENCE = /^\s{0,3}(?:`{3,}|~{3,})/;

/** A line as the person reads it: no list marks, tick box, fields, ids or link and bold marks */
export function readable(line: string): string {
    const text = line
        .replace(/^[\s>]*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/, '')
        .replace(/^\[![\w-]+\][+-]?\s*/, '')
        .replace(/\s*\[(?:due|at):: [^\]]*\]/g, '')
        .replace(/\s+\^[\w-]+\s*$/, '')
        .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\*\*|__|`|==/g, '')
        .trim();
    // A table row as its filled cells
    return text.startsWith('|') ? text.split('|').map((c) => c.trim()).filter((c) => !/^[-–—]*$/.test(c)).join(' · ') : text;
}

/** The words of a line, by which two lines are the same; '' for a line that says nothing (empty, a marker, a rule) */
export const lineWords = (line: string): string => (isMarkerLine(line) ? '' : (readable(line).toLowerCase().normalize('NFC').match(WORD) ?? []).join(' '));

interface Line { /** the line of the diff it is */ of: DiffLine; words: string; tick: string; due: string; owner: string; text: string }

/** The lines of one side of the diff that say something, without the properties */
function linesOf(diff: readonly DiffLine[], skip: 'added' | 'removed'): Array<Line & { moved: boolean }> {
    const side = diff.filter((l) => l.type !== skip);
    let from = 0;
    if (side[0]?.content.trim() === '---') { const end = side.findIndex((l, i) => i > 0 && l.content.trim() === '---'); if (end > 0) from = end + 1; }
    const out: Array<Line & { moved: boolean }> = [];
    let heading = '';
    let fenced = false;
    for (const of of side.slice(from)) {
        const { content, type } = of;
        if (FENCE.test(content)) { fenced = !fenced; continue; }
        const head = fenced ? null : HEADING.exec(content);
        if (head) heading = readable(content);
        const words = lineWords(content);
        if (words === '') continue;
        const tick = TASK.exec(content)?.[1];
        out.push({
            of, words, tick: tick === undefined ? '' : tick === ' ' ? 'open' : 'done', due: /\[due:: ([^\]]*)\]/.exec(content)?.[1].trim() ?? '',
            owner: tick === undefined ? '' : heading, text: readable(content), moved: type !== 'unchanged',
        });
    }
    return out;
}

/** The words of every line of a text, with how often each stands there */
export function countWords(text: string): Map<string, number> {
    const out = new Map<string, number>();
    for (const l of linesOf(text.split(/\r?\n/).map((content) => ({ type: 'unchanged' as const, content })), 'added')) out.set(l.words, (out.get(l.words) ?? 0) + 1);
    return out;
}

/** The line with what its words do not say, when that is what changed */
const withDetails = (l: Line, other: Line, say: { due: (d: string) => string; done: string; open: string }): string => {
    const extra = [l.due !== other.due && l.due !== '' ? say.due(l.due) : '', l.tick !== other.tick ? (l.tick === 'done' ? say.done : l.tick === 'open' ? say.open : '') : '', l.owner !== other.owner ? l.owner : ''].filter((x) => x !== '');
    return extra.length > 0 ? `${l.text} (${extra.join(', ')})` : l.text;
};

const sameDetails = (a: Line, b: Line): boolean => a.due === b.due && a.tick === b.tick && a.owner === b.owner;
/** What turns a sentence round: another number or date, or a "not" */
const weighty = (words: string): string => words.split(' ').filter((w) => /\d/.test(w) || /^(?:no|not|never|none|without|cannot|isn|don|won|t)$/.test(w)).sort().join(' ');

export function changeResult(diff: readonly DiffLine[], own: ReadonlyMap<string, number> | null, say: { due: (d: string) => string; done: string; open: string }): ChangeResult {
    const before = linesOf(diff, 'added');
    const after = linesOf(diff, 'removed');
    const were = new Map<string, number>();
    for (const l of before) were.set(l.words, (were.get(l.words) ?? 0) + 1);

    const fresh = after.filter((l) => l.moved);
    // New lines by words and details, then by words alone; each list is walked once, so many equal lines cost no more than their number
    const exact = new Map<string, number[]>();
    const byWords = new Map<string, number[]>();
    const add = (to: Map<string, number[]>, key: string, i: number): void => { const list = to.get(key); if (list) list.push(i); else to.set(key, [i]); };
    const details = (l: Line): string => [l.words, l.due, l.tick, l.owner].join('\n');
    for (let i = fresh.length - 1; i >= 0; i--) { add(exact, details(fresh[i]), i); add(byWords, fresh[i].words, i); }
    const taken = new Set<number>();
    const next = (list: number[] | undefined): number | undefined => { while (list && list.length > 0) { const i = list.pop()!; if (!taken.has(i)) return i; } return undefined; };
    const left: Line[] = [];
    const pairs: Array<{ a: Line; b: Line; first: boolean }> = [];
    // A line that stands where it stood can still have another owner, when the heading above it changed
    const stayed = new Map(after.filter((l) => !l.moved).map((l) => [l.of, l]));
    for (const a of before) { const b = stayed.get(a.of); if (b && !sameDetails(a, b)) pairs.push({ a, b, first: true }); }
    const others: Line[] = [];
    for (const a of before.filter((l) => l.moved)) { const i = next(exact.get(details(a))); if (i === undefined) others.push(a); else taken.add(i); }
    for (const a of others) {
        const i = next(byWords.get(a.words));
        if (i === undefined) { left.push(a); continue; }
        taken.add(i);
        pairs.push({ a, b: fresh[i], first: true });
    }
    // As many lines of the same words can be the person's as the app did not write; the ones that go come first
    const theirs = new Map([...were].map(([w, n]) => [w, n - (own?.get(w) ?? 0)]));
    const mayBeTheirs = [...left, ...pairs.map((p) => p.a)].filter((l) => { const n = theirs.get(l.words) ?? 0; theirs.set(l.words, n - 1); return n > 0; });

    // Lines that come back in other words: each takes the free new line that shares most of its words
    const gone: Line[] = [];
    if (left.length + fresh.length - taken.size > MAX_PAIRED) gone.push(...left);
    else {
        const byWord = new Map<string, number[]>();
        fresh.forEach((l, i) => { if (!taken.has(i)) for (const w of new Set(l.words.split(' '))) (byWord.get(w) ?? byWord.set(w, []).get(w)!).push(i); });
        const sizes = new Map([...left, ...fresh].map((l) => [l, new Set(l.words.split(' ')).size]));
        const size = (l: Line): number => sizes.get(l) ?? 0;
        for (const a of left) {
            const shared = new Map<number, number>();
            if (size(a) >= 3) for (const w of new Set(a.words.split(' '))) for (const i of byWord.get(w) ?? []) if (!taken.has(i)) shared.set(i, (shared.get(i) ?? 0) + 1);
            let best = -1;
            for (const [i, n] of shared) if (n >= 2 && n >= ALIKE * Math.min(size(a), size(fresh[i])) && (best < 0 || n > shared.get(best)! || (n === shared.get(best) && i < best))) best = i;
            if (best < 0) { gone.push(a); continue; }
            taken.add(best);
            pairs.push({ a, b: fresh[best], first: !sameDetails(a, fresh[best]) || weighty(a.words) !== weighty(fresh[best].words) });
        }
    }
    const shown = new Set(mayBeTheirs);
    return {
        added: fresh.filter((_, i) => !taken.has(i)).map((l) => l.text),
        gone: gone.filter((l) => own === null || !shown.has(l)).map((l) => l.text),
        changed: [...pairs.filter((p) => p.first), ...pairs.filter((p) => !p.first)].map(({ a, b }) => ({ from: withDetails(a, b, say), to: withDetails(b, a, say) })),
        yours: own === null ? null : mayBeTheirs.map((l) => l.text),
    };
}
