/**
 * Which actions of a finished note belong under another person once its speakers have other names. Pure: the note's lines, what is known
 * about them, and the person's choices go in; moves and questions come out. An action the person has decided on never moves.
 */
import type { ActionLine, ParsedActions } from '../meetingActions';
import { ownerHeading } from '../meetingNoteFormat';
import { isGenericSpeaker } from '../speakerLabels';
import { nearlySame } from '../addedEvidence';
import { sameNameKey } from './meetingPeople';

/** The names the actions of a speaker were ever filed under: an action under another heading was put there by the person. */
export type FiledNames = { label: string; names: string[] }[];
/** A speaker and the name they have now. Without a name, the label is the name. */
export type SpeakerNames = readonly { label: string; name: string }[];

export interface KnownActions {
    /** Action id to the speaker labels its owner came from; no entry: not known */
    speakersOf: Readonly<Record<string, readonly string[]>>;
    filed: FiledNames;
    /** Whether someone other than this speaker says a name in the meeting that the speaker does not have now: the owner may come from that, not from who was speaking */
    said?: (name: string, label: string, now: string) => boolean;
}

/** What the person said about actions nobody can place. An empty label: leave them where they are. */
export interface ActionChoices {
    /** By owner heading */
    headings: ReadonlyMap<string, string>;
    /** By action id */
    actions: ReadonlyMap<string, string>;
}
export const noChoices: ActionChoices = { headings: new Map(), actions: new Map() };

/**
 * `doubt`: whoever has the action now may be right, so it moves only when the person says so. `said`: their name is said in the meeting.
 * `back`: the speaker has had another name since, so the action was put back or left there.
 */
export interface ActionMove { id: string; label: string; from: string; to: string; doubt?: 'said' | 'back' }
export interface ActionPlan {
    moves: ActionMove[];
    /** Actions the person said belong to this speaker, also those that are already in the right place */
    learned: { id: string; label: string }[];
    /** Stay although they would move: decided on, or without an id */
    kept: number;
    /** Headings of which nothing says whose they are */
    headings: { heading: string; count: number; label: string }[];
    /** Actions of two speakers who had one name and now have two */
    unclear: { id: string; text: string; labels: string[]; label: string }[];
}

/** The names of a speaker that are remembered */
const NAMES_KEPT = 50;

/** What a window showed, checked again when the note is written. */
export interface RelabelRequest { moves: ActionMove[]; learned: ActionPlan['learned'] }

const key = (heading: string): string => sameNameKey(heading);

/** Looks names up in the words of a meeting. A name of five letters or more may be spelled a little differently there. */
export function saidIn(lines: readonly { speaker?: string; text: string }[]): (name: string, label: string, now: string) => boolean {
    const by = new Map<string, Set<string>>();
    for (const l of lines) for (const w of l.text.normalize('NFC').match(/[\p{L}\p{M}]+/gu) ?? []) if (w[0] !== w[0].toLowerCase() || w[0] === w[0].toUpperCase()) (by.get(w.toLowerCase()) ?? by.set(w.toLowerCase(), new Set()).get(w.toLowerCase())!).add(l.speaker ?? '');
    const found = new Map<string, Set<string>>();
    const speakersOf = (word: string): Set<string> => {
        const known = found.get(word);
        if (known) return known;
        const out = new Set(by.get(word));
        if (word.length >= 5) for (const [w, who] of by) if (w.length >= 5 && nearlySame(word, w)) for (const s of who) out.add(s);
        found.set(word, out);
        return out;
    };
    const wordsOf = (name: string): string[] => name.normalize('NFC').toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
    return (name, label, now) => {
        // "Anna" says nothing about Anna Berg when the speaker is Anna Holm now.
        const words = wordsOf(name).filter((w) => !wordsOf(now).includes(w));
        return words.filter((w) => w.length > 2 || words.length === 1).some((w) => [...speakersOf(w)].some((s) => s !== label));
    };
}

export function planActions(parsed: ParsedActions, known: KnownActions, speakers: SpeakerNames, myNames: readonly string[], decided: ReadonlySet<string>, choices: ActionChoices = noChoices): ActionPlan {
    const plan: ActionPlan = { moves: [], learned: [], kept: 0, headings: [], unclear: [] };
    const now = new Map(speakers.filter((s) => isGenericSpeaker(s.label)).map((s) => [s.label, ownerHeading(s.name, myNames)]));
    const before = new Map(known.filed.map((f) => [f.label, new Set(f.names.map((n) => key(ownerHeading(n, myNames))))]));
    const last = new Map(known.filed.map((f) => [f.label, f.names.length > 0 ? key(ownerHeading(f.names[f.names.length - 1], myNames)) : '']));
    const doubt = (l: ActionLine, label: string): ActionMove['doubt'] => {
        if (l.ownerKind === 'unassigned' || isGenericSpeaker(l.heading)) return undefined;
        if (before.get(label)?.has(key(l.heading)) && last.get(label) !== key(l.heading)) return 'back';
        return known.said?.(l.heading, label, now.get(label) ?? '') ? 'said' : undefined;
    };
    const free = (l: ActionLine): boolean => l.blockId !== undefined && !parsed.duplicateIds.has(l.blockId) && !decided.has(l.blockId);
    const asked = new Map<string, ActionPlan['headings'][number]>();

    /** `chosen`: by the person. `guessed`: the one speaker who had this name, not yet confirmed. */
    const place = (l: ActionLine, label: string, how: 'known' | 'chosen' | 'guessed'): void => {
        const to = now.get(label);
        if (to === undefined) return;
        const there = key(to) === key(l.heading);
        if (!free(l)) { if (!there) plan.kept++; return; }
        const unsure = there || how === 'chosen' ? undefined : doubt(l, label);
        if (how !== 'known' && !unsure) plan.learned.push({ id: l.blockId!, label });
        if (!there) plan.moves.push({ id: l.blockId!, label, from: l.heading, to, ...(unsure ? { doubt: unsure } : {}) });
    };

    const askHeading = (l: ActionLine): void => {
        const fits = [...before].filter(([label, names]) => now.has(label) && names.has(key(l.heading))).map(([label]) => label);
        const said = choices.headings.get(key(l.heading));
        const label = said ?? (fits.length === 1 ? fits[0] : '');
        if (free(l)) {
            const q = asked.get(key(l.heading)) ?? { heading: l.heading, count: 0, label };
            q.count++;
            asked.set(key(l.heading), q);
        }
        if (label !== '') place(l, label, said === undefined ? 'guessed' : 'chosen');
    };

    for (const l of parsed.lines) {
        const from = l.blockId === undefined || parsed.duplicateIds.has(l.blockId) || !Object.hasOwn(known.speakersOf, l.blockId) ? undefined : known.speakersOf[l.blockId];
        if (from === undefined) {
            // Nothing is known: whoever the heading belongs to. Unassigned is nobody's, and the person's own is not asked about.
            if (l.ownerKind !== 'other' || now.size === 0) continue;
            askHeading(l);
            continue;
        }
        const labels = from.filter((x) => now.has(x));
        // Moved by the person since it was written: it stays where they put it. Without a record of old headings, Unassigned is where a
        // speaker without a name was filed.
        const ours = labels.some((x) => before.get(x)?.has(key(l.heading)) ?? (l.ownerKind === 'unassigned')) || labels.some((x) => key(now.get(x)!) === key(l.heading));
        if (labels.length === 0 || !ours) {
            // Written before headings were noted: whether the person moved it is not known, so the heading is asked about.
            if (l.ownerKind === 'other' && labels.some((x) => !before.has(x))) askHeading(l);
            continue;
        }
        if (new Set(labels.map((x) => key(now.get(x)!))).size === 1) { place(l, labels[0], 'known'); continue; }
        const label = choices.actions.get(l.blockId!) ?? '';
        if (free(l)) plan.unclear.push({ id: l.blockId!, text: l.text, labels, label });
        if (label !== '') place(l, label, 'chosen');
    }
    plan.headings = [...asked.values()];
    return keepTogether(parsed, plan);
}

/** An action written under another one stays with it: both go to the same place, or neither does, and a doubt about one is about both. */
function keepTogether(parsed: ParsedActions, plan: ActionPlan): ActionPlan {
    const top = new Map(parsed.lines.map((l) => [l.blockId, l.under ?? l.line]));
    const doubts = new Map(plan.moves.flatMap((m) => (m.doubt ? [[top.get(m.id), m.doubt] as const] : [])));
    for (const m of plan.moves) { const d = doubts.get(top.get(m.id)); if (d) m.doubt = d; }
    const to = new Map(plan.moves.map((m) => [m.id, key(m.to)]));
    const at = new Map(parsed.lines.map((l) => [l.line, l]));
    const apart = new Set(parsed.lines.filter((l) => l.under !== undefined).filter((l) => {
        const top = at.get(l.under!);
        return to.get(top?.blockId ?? '') !== to.get(l.blockId ?? '');
    }).map((l) => l.under));
    if (apart.size === 0) return plan;
    const stays = new Set(parsed.lines.filter((l) => apart.has(l.under ?? l.line)).map((l) => l.blockId));
    const moves = plan.moves.filter((m) => !stays.has(m.id));
    return { ...plan, moves, kept: plan.kept + plan.moves.length - moves.length };
}

/**
 * What the window showed, against the note as it is now: null when one of those actions was decided on, changed place or is gone. What is
 * already where it should be needs no move.
 */
export function movesStillRight(parsed: ParsedActions, request: RelabelRequest, speakers: SpeakerNames, myNames: readonly string[], decided: ReadonlySet<string>): ActionMove[] | null {
    const lines = new Map(parsed.lines.filter((l) => l.blockId !== undefined && !parsed.duplicateIds.has(l.blockId)).map((l) => [l.blockId!, l]));
    const names = new Map(speakers.map((s) => [s.label, s.name]));
    const out: ActionMove[] = [];
    for (const m of request.moves) {
        const line = lines.get(m.id);
        const name = names.get(m.label);
        if (!line || name === undefined || decided.has(m.id)) return null;
        const to = ownerHeading(name, myNames);
        if (key(line.heading) === key(to)) continue;
        if (key(line.heading) !== key(m.from)) return null;
        out.push({ ...m, to });
    }
    return out;
}

/** The names used now, added to those the actions were filed under before. */
export function fileUnder(filed: FiledNames, speakers: SpeakerNames): FiledNames {
    const out = new Map(filed.map((f) => [f.label, [...f.names]]));
    for (const { label, name } of speakers) {
        if (!isGenericSpeaker(label)) continue;
        out.set(label, [...(out.get(label) ?? []).filter((n) => key(n) !== key(name)), name].slice(-NAMES_KEPT));
    }
    return [...out].map(([label, names]) => ({ label, names }));
}
