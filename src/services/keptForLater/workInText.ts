/** "Work in what I kept", the text side: what is sent of the kept things, what the AI answered, and what may leave "Kept for later" because of it. */
import type { KeptEntry } from '../../utils/keptSection';
import { asEntryBody, hasPlace } from '../../utils/keptSection';
import type { SourceReference } from '../../utils/noteStructure';
import { oneLine } from '../../utils/smallHelpers';
import { isRecord } from '../../utils/typeGuards';
import { tryExtractJson } from '../../utils/responseParser';
import { truncateAtBoundary } from '../tokenLimits';

/** Why a link or a file was not read. */
export type UnreadReason = 'page' | 'file' | 'missing' | 'picture' | 'audio-key' | 'video';
export interface ReadKept {
    readonly entry: KeptEntry;
    /** What is sent of it: its words, and what stood behind its links. Empty when there is nothing to send. */
    readonly text: string;
    /** The sources in it that were read, or need no reading. */
    readonly read: readonly SourceReference[];
    /** Of a long page or film only the first part was read. */
    readonly partly?: boolean;
    readonly unread: readonly { readonly name: string; readonly reason: UnreadReason }[];
}
/** `cut`: only the first part of it was read or sent. */
export interface SentKept extends ReadKept { readonly cut: boolean }
/** Kept things that go to the AI, and those for which there is no room in one go. */
export interface Fitted { readonly sent: readonly SentKept[]; readonly tooLong: readonly ReadKept[] }

/** Whole things in their order, as many as fit. The first alone may be cut; the rest waits for the next time. */
export function fitKept(things: readonly ReadKept[], room: number): Fitted {
    const sent: SentKept[] = [];
    let left = room;
    for (const thing of things) {
        const size = thing.text.length + thingTitle(thing.entry).length + 40;
        if (size > left) {
            const text = sent.length ? '' : truncateAtBoundary(thing.text, Math.max(0, left - (size - thing.text.length)), '');
            if (text) sent.push({ ...thing, text, cut: true });
            break;
        }
        sent.push({ ...thing, cut: thing.partly === true });
        left -= size;
    }
    return { sent, tooLong: things.slice(sent.length) };
}

/** A text that was typed is kept as "Added 10:30": that says nothing in a list, so its first words do. */
const hasName = (entry: KeptEntry): boolean => entry.title !== null && (entry.link !== null || !entry.text || !/^Added \d/.test(entry.title));
/** What a kept thing is called in a window: its title, or its first words. */
export function thingTitle(entry: KeptEntry): string {
    if (hasName(entry)) return entry.title ?? '';
    const words = oneLine(entry.text.replace(/^[-*+]\s+/, ''));
    return words.length > 80 ? `${words.slice(0, 79).trimEnd()}…` : words;
}

export interface Addition {
    /** The place in the list that was sent, from 0. */
    readonly item: number;
    /** Words of the note; the text goes below their block. Null: at the end. */
    readonly after: string | null;
    readonly text: string;
    /** It says something else than the note does at that place. */
    readonly contradicts: boolean;
}

/** The additions in an answer, only for things that were sent, each with a place that is there. None is left out in silence:
 *  a thing leaves "Kept for later" because of them. Null when the answer is not in the agreed form. */
export function parseAdditions(answer: string, sent: number, note: string): Addition[] | null {
    const json = tryExtractJson(answer);
    const list = Array.isArray(json) ? json : isRecord(json) ? json.additions : null;
    if (!Array.isArray(list)) return null;
    const out: Addition[] = [];
    for (const a of list as unknown[]) {
        if (!isRecord(a) || typeof a.text !== 'string' || !a.text.trim()) continue;
        const item = Number(a.item) - 1;
        if (!Number.isInteger(item) || item < 0 || item >= sent) continue;
        const after = typeof a.after === 'string' && hasPlace(note, a.after) ? a.after.trim() : null;
        out.push({ item, after, text: asEntryBody(a.text), contradicts: a.contradicts === true });
    }
    return out;
}

/** An addition as it stands in the note. One that contradicts the note is a box that names where it comes from. */
export function additionText(a: Addition, entry: KeptEntry, says: string): string {
    if (!a.contradicts) return a.text;
    return [`> [!warning] ${says.replace('{source}', () => (hasName(entry) ? thingTitle(entry) : `\u201c${thingTitle(entry).replace(/[.,;:!?]+$/, '')}\u201d`))}`, ...a.text.split('\n').map((l) => `> ${l}`.trimEnd())].join('\n');
}

/** Whether a kept thing can leave "Kept for later" once its text is in the note: it was read and sent whole. */
export const isWhole = (thing: SentKept): boolean => !thing.cut && thing.unread.length === 0;

/** What the person decided about one thing in the review. */
export interface Answer { readonly add: boolean; /** Take it out although it was not worked in whole */ readonly takeOut: boolean; readonly question: string }

export interface Settled {
    readonly additions: readonly Addition[];
    /** The things that leave, by their exact text. */
    readonly used: readonly string[];
    readonly sources: readonly SourceReference[];
    readonly questions: readonly { readonly entry: KeptEntry; readonly question: string }[];
}

/** What is written after the review of these things, those that were sent first and in the same order. */
export function settle(sent: readonly SentKept[], additions: readonly Addition[], answers: readonly Answer[]): Settled {
    const added = sent.map((_, i) => (answers[i].add ? additions.filter((a) => a.item === i) : []));
    return {
        additions: added.flat(),
        used: sent.filter((s, i) => answers[i].takeOut || (added[i].length > 0 && isWhole(s))).map((s) => s.entry.raw),
        sources: sent.flatMap((s, i) => (added[i].length ? s.read : [])),
        questions: sent.flatMap((s, i) => (answers[i].question.trim() ? [{ entry: s.entry, question: answers[i].question.trim() }] : [])),
    };
}
