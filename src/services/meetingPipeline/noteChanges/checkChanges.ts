/**
 * Checking what the model read from the person's words (pure). Every change names an action of this note by its block id, or it is
 * dropped and counted once; every name is placed on one known person by the same rule the minutes use (`resolveName`), or the card waits
 * for the person to choose; every day is a real day. Changes to one action become one card (C5): the last owner and the last day count,
 * and two different ends (done, cancel, not mine) are a choice on the card. Nothing here writes anything.
 */
import type { ActionLine } from '../meetingActions';
import { dueFor, isMyName, isNobody, ownerHeading } from '../meetingNoteFormat';
import { resolveName } from '../../minutes/presentOwners';
import { actionText, ownerLabel, type Expect, type Patch } from './applyActionChanges';
import type { DecodedChanges, End } from './readChanges';

export interface NameChoice {
    /** As the person said it, made safe for a heading */
    typed: string;
    /** The person it is; null until one is chosen */
    chosen: string | null;
    /** Who it may be, closest first */
    options: string[];
}

export interface ActionCard {
    kind: 'action';
    blockId: string;
    expect: Expect;
    owner?: NameChoice;
    /** null: the due day goes */
    due?: string | null;
    /** The ends said for this action, each once, in the order said. More than one: the person chooses */
    ends: End[];
    /** The chosen end, when there were several */
    end?: End;
    /** Already sent to Google Tasks (or on its way): the task there stays as it is */
    sent: boolean;
    /** A field was said twice with different values: the last one is kept */
    twice: boolean;
}
export interface NewCard { kind: 'new'; text: string; owner?: NameChoice; due?: string }
export type ChangeCard = ActionCard | NewCard;

export interface CheckContext {
    lines: readonly ActionLine[];
    myNames: readonly string[];
    attendees: readonly string[];
    known: readonly string[];
    /** YYYY-MM-DD */
    meetingDay: string;
    /** The line's Google task exists or is on its way */
    sent(blockId: string): boolean;
}

export interface Checked {
    cards: ChangeCard[];
    notes: string[];
    /** Changes that named no action of this note */
    unknown: number;
    /** Rows the model wrote that could not be used, and days that are no day */
    dropped: number;
    /** More was said than this reading holds: read again for the rest */
    more?: boolean;
}

const ME = /^(?:me|i|myself|mine|my own|me myself)$/i;
const NOBODY = /^(?:nobody|no one|noone|unassigned|tbc|tbd|none)$/i;
const OPTIONS_MAX = 5;

const key = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** Edit distance, for "who may it be" when a name fits nobody */
function distance(a: string, b: string): number {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let prev = row[0];
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const keep = row[j];
            row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
            prev = keep;
        }
    }
    return row[b.length];
}

function closest(name: string, people: readonly string[]): string[] {
    const n = key(name);
    const first = n.split(' ')[0];
    const scored = people.map((p) => {
        const k = key(p);
        return { p, d: Math.min(distance(n, k), distance(first, k.split(' ')[0])) };
    }).filter(({ d }) => d <= Math.max(2, Math.floor(first.length / 3)));
    scored.sort((a, b) => a.d - b.d);
    return scored.slice(0, OPTIONS_MAX).map(({ p }) => p);
}

/** Everyone a change may name, each once: who was there first, then the person, the owners in the note, and the rest. */
export function peopleOf(ctx: Pick<CheckContext, 'lines' | 'myNames' | 'attendees' | 'known'>): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of [...ctx.attendees, ...ctx.myNames, ...ctx.lines.map((l) => l.heading), ...ctx.known]) {
        const p = ownerLabel(raw);
        if (p === '' || isNobody(p) || seen.has(key(p))) continue;
        seen.add(key(p));
        out.push(p);
    }
    return out;
}

/** One name placed on one person, or the people it may be. */
export function placeName(said: string, myNames: readonly string[], people: readonly string[]): NameChoice {
    const typed = ownerLabel(said);
    const mine = myNames.find((n) => n.trim() !== '')?.trim();
    if (ME.test(typed) || (mine !== undefined && isMyName(typed, myNames))) return mine ? { typed, chosen: mine, options: [] } : { typed, chosen: null, options: [] };
    if (typed === '' || NOBODY.test(typed) || isNobody(typed)) return { typed: 'Unassigned', chosen: 'Unassigned', options: [] };
    const r = resolveName(typed, people);
    if (r.state === 'present') return { typed, chosen: r.who[0], options: [] };
    const options = r.state === 'unclear' ? r.who.slice(0, OPTIONS_MAX) : closest(typed, people);
    return { typed, chosen: null, options };
}

/** The end an action card makes: the one said, or the one chosen when several were said (undefined until then). */
export const effectiveEnd = (c: ActionCard): End | undefined => (c.ends.length > 1 ? c.end : c.ends[0]);

/**
 * A card can be accepted: what its patch applies is settled. Several ends wait for a choice; a card that removes its line applies no owner
 * or day, so an unplaced name does not hold it up; any other card waits for its name.
 */
export function cardReady(c: ChangeCard): boolean {
    if (c.kind === 'action') {
        if (c.ends.length > 1 && c.end === undefined) return false;
        if (effectiveEnd(c) === 'cancel') return true;
    }
    return !(c.owner && c.owner.chosen === null);
}

/**
 * The one patch an accepted card makes (C5). Cancel takes the line away and excludes owner and day; done goes with both; not mine with a
 * name is that owner plus the decision, and without one moves the person's own line to Unassigned.
 */
export function patchOf(c: ActionCard, myNames: readonly string[]): Patch {
    const end = effectiveEnd(c);
    if (end === 'cancel') return { blockId: c.blockId, end };
    const owner = c.owner?.chosen ?? undefined;
    const p: Patch = { blockId: c.blockId, ...(c.due !== undefined ? { due: c.due } : {}), ...(end ? { end } : {}) };
    if (owner !== undefined) p.owner = owner;
    else if (end === 'not-mine' && isMyName(c.expect.heading, myNames)) p.owner = 'Unassigned';
    return p;
}

const sameOwner = (owner: string, heading: string, myNames: readonly string[]): boolean => key(ownerHeading(owner, myNames)) === key(heading);

export function checkChanges(raw: DecodedChanges, ctx: CheckContext): Checked {
    const people = peopleOf(ctx);
    const ids = new Map<string, ActionLine>();
    const twice = new Set<string>();
    for (const l of ctx.lines) if (l.blockId) { if (ids.has(l.blockId)) twice.add(l.blockId); ids.set(l.blockId, l); }
    const byId = new Map<string, ActionCard>();
    const news: NewCard[] = [];
    let unknown = 0;
    let dropped = raw.dropped;
    const day = (said: string): string | null | undefined => {
        if (/^(?:none|no date|remove)$/i.test(said.trim())) return null;
        return dueFor(said.trim(), ctx.meetingDay);
    };

    for (const c of raw.changes) {
        if (c.kind === 'new') {
            const text = actionText(c.text);
            if (text === '') { dropped++; continue; }
            const due = c.due === undefined ? undefined : day(c.due);
            if (c.due !== undefined && due === undefined) dropped++;
            news.push({ kind: 'new', text, owner: placeName(c.owner ?? '', ctx.myNames, people), ...(due ? { due } : {}) });
            continue;
        }
        const line = ids.get(c.action);
        if (!line || twice.has(c.action)) { unknown++; continue; }
        const card = byId.get(c.action) ?? {
            kind: 'action' as const, blockId: c.action, ends: [], sent: ctx.sent(c.action), twice: false,
            expect: { text: line.text, heading: line.heading, ...(line.due ? { due: line.due } : {}), ticked: line.ticked },
        };
        byId.set(c.action, card);
        const setOwner = (said: string): void => {
            const next = placeName(said, ctx.myNames, people);
            if (card.owner && card.owner.typed !== next.typed) card.twice = true;
            card.owner = next;
        };
        if (c.kind === 'owner') setOwner(c.to);
        else if (c.kind === 'due') {
            const due = day(c.due);
            if (due === undefined) { dropped++; continue; }
            if (card.due !== undefined && card.due !== due) card.twice = true;
            card.due = due;
        } else {
            if (c.kind === 'not-mine' && c.to !== undefined) setOwner(c.to);
            if (!card.ends.includes(c.kind)) card.ends.push(c.kind);
        }
    }

    const cards: ChangeCard[] = [];
    for (const l of ctx.lines) {
        const card = l.blockId ? byId.get(l.blockId) : undefined;
        if (!card || cards.includes(card)) continue;
        // What it already is changes nothing.
        if (card.owner?.chosen != null && sameOwner(card.owner.chosen, l.heading, ctx.myNames)) delete card.owner;
        if (card.due !== undefined && (card.due ?? '') === (l.due ?? '')) delete card.due;
        // Done on a ticked line is nothing to do only when it is the one end said; beside another end it stays a choice (keep it, or not).
        if (l.ticked && card.ends.length === 1 && card.ends[0] === 'done') card.ends = [];
        if (card.owner || card.due !== undefined || card.ends.length > 0) cards.push(card);
    }
    return { cards: [...cards, ...news], notes: raw.notes, unknown, dropped, ...(raw.more ? { more: true } : {}) };
}
