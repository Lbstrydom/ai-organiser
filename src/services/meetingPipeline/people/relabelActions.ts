/**
 * Which actions of a finished note belong under another person once its speakers have other names. Pure: the note's lines, what is known
 * about them, and the person's choices go in; moves and questions come out. An action the person has decided on never moves.
 */
import type { ActionLine, ParsedActions } from '../meetingActions';
import { ownerHeading } from '../meetingNoteFormat';
import { isGenericSpeaker } from '../speakerLabels';
import { sameNameKey } from './meetingPeople';

/** The names the actions of a speaker were ever filed under: an action under another heading was put there by the person. */
export type FiledNames = { label: string; names: string[] }[];
/** A speaker and the name they have now. Without a name, the label is the name. */
export type SpeakerNames = readonly { label: string; name: string }[];

export interface KnownActions {
    /** Action id to the speaker labels its owner came from; no entry: not known */
    speakersOf: Readonly<Record<string, readonly string[]>>;
    filed: FiledNames;
}

/** What the person said about actions nobody can place. An empty label: leave them where they are. */
export interface ActionChoices {
    /** By owner heading */
    headings: ReadonlyMap<string, string>;
    /** By action id */
    actions: ReadonlyMap<string, string>;
}
export const noChoices: ActionChoices = { headings: new Map(), actions: new Map() };

export interface ActionMove { id: string; label: string; from: string; to: string }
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

export function planActions(parsed: ParsedActions, known: KnownActions, speakers: SpeakerNames, myNames: readonly string[], decided: ReadonlySet<string>, choices: ActionChoices = noChoices): ActionPlan {
    const plan: ActionPlan = { moves: [], learned: [], kept: 0, headings: [], unclear: [] };
    const now = new Map(speakers.filter((s) => isGenericSpeaker(s.label)).map((s) => [s.label, ownerHeading(s.name, myNames)]));
    const before = new Map(known.filed.map((f) => [f.label, new Set(f.names.map((n) => key(ownerHeading(n, myNames))))]));
    const free = (l: ActionLine): boolean => l.blockId !== undefined && !parsed.duplicateIds.has(l.blockId) && !decided.has(l.blockId);
    const asked = new Map<string, ActionPlan['headings'][number]>();

    const place = (l: ActionLine, label: string, chosen: boolean): void => {
        const to = now.get(label);
        if (to === undefined) return;
        const there = key(to) === key(l.heading);
        if (!free(l)) { if (!there) plan.kept++; return; }
        if (chosen) plan.learned.push({ id: l.blockId!, label });
        if (!there) plan.moves.push({ id: l.blockId!, label, from: l.heading, to });
    };

    const askHeading = (l: ActionLine): void => {
        const fits = [...before].filter(([label, names]) => now.has(label) && names.has(key(l.heading))).map(([label]) => label);
        const label = choices.headings.get(key(l.heading)) ?? (fits.length === 1 ? fits[0] : '');
        if (free(l)) {
            const q = asked.get(key(l.heading)) ?? { heading: l.heading, count: 0, label };
            q.count++;
            asked.set(key(l.heading), q);
        }
        if (label !== '') place(l, label, true);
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
        if (new Set(labels.map((x) => key(now.get(x)!))).size === 1) { place(l, labels[0], false); continue; }
        const label = choices.actions.get(l.blockId!) ?? '';
        if (free(l)) plan.unclear.push({ id: l.blockId!, text: l.text, labels, label });
        if (label !== '') place(l, label, true);
    }
    plan.headings = [...asked.values()];
    return keepTogether(parsed, plan);
}

/** An action written under another one stays with it: both go to the same place, or neither does. */
function keepTogether(parsed: ParsedActions, plan: ActionPlan): ActionPlan {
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
