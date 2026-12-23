/**
 * What names mean for one meeting: when they are needed, how an answer reaches the lines, the participants and the actions, and the quotes
 * that show who is who. Pure.
 */
import type { RecordingKind } from '../../plaudImport/plaudTypes';
import type { MeetingAction } from '../meetingNoteFormat';
import { acceptedSpeakerNames, applySpeakerNames, isGenericSpeaker, namedParticipants } from '../speakerLabels';
import { distinctSpeakers, type TranscriptLine } from '../transcriptFile';
import { nameNow, presentNow, sameNameKey, type CombinedPeople } from './meetingPeople';
import type { Answer } from './peopleFile';

/** The names a generation used, kept with its content until the note is written. */
export interface AppliedNames {
    /** The answers that gave them */
    answers: string[];
    /** One entry per speaker of the transcript; an unnamed one has its label as its name */
    labels: { label: string; name: string }[];
    /** The speakers the answers were given for */
    speakersSha256: string;
}
export interface NamedLines extends AppliedNames { lines: TranscriptLine[]; present: string[] }

/** Nobody can say who spoke from this transcript alone: it has no speaker labels, or at least one `Speaker N`. Voice notes never wait. */
export function needsNames(kind: RecordingKind, lines: readonly TranscriptLine[]): boolean {
    if (kind !== 'meeting') return false;
    const speakers = distinctSpeakers(lines);
    return speakers.length === 0 || speakers.some(isGenericSpeaker);
}

/** What ties labels to a transcript: when and by whom each line was said, not the words, so fixing a typo keeps the names. */
export const speakersKey = (lines: readonly TranscriptLine[]): string => JSON.stringify(lines.map((l) => [Math.floor(l.at), l.speaker ?? '']));

/** The `Speaker N` labels to name, in order of first appearance. */
export const speakersToName = (lines: readonly TranscriptLine[]): string[] => distinctSpeakers(lines).filter(isGenericSpeaker);

/** Every speaker with the name they get; without one, the label */
export function labelsWith(lines: readonly TranscriptLine[], given: readonly { label: string; name: string }[]): AppliedNames['labels'] {
    const used = acceptedSpeakerNames(lines, given);
    return distinctSpeakers(lines).map((label) => ({ label, name: used.get(label) ?? label }));
}

export function applyAnswer(c: CombinedPeople, answer: Answer, ids: string[], lines: readonly TranscriptLine[]): NamedLines {
    const given = answer.labels.filter((l) => isGenericSpeaker(l.label)).map((l) => ({ label: l.label, name: nameNow(c, l) }));
    return {
        lines: applySpeakerNames(lines, given),
        answers: [...ids],
        speakersSha256: answer.speakersSha256 ?? '',
        labels: labelsWith(lines, given),
        // A speaker is listed under the same name as their lines.
        present: presentNow(c, answer).map((id) => { const l = answer.labels.find((x) => x.personId !== undefined && c.finalId(x.personId) === id); return l ? nameNow(c, l) : c.people.get(id)?.name ?? ''; }).filter((n) => n !== ''),
    };
}

/** The minutes' participants: the named speakers, then whoever was there without speaking. */
export function participantsWith(lines: readonly TranscriptLine[], present: readonly string[]): string {
    const out = namedParticipants(lines).split('\n').filter((n) => n !== '');
    for (const p of present) if (!out.some((n) => sameNameKey(n) === sameNameKey(p))) out.push(p);
    return out.join('\n');
}

const LABEL_AT_END = /\(((?:speaker|participant|guest|voice)\s*\d+)\)\s*$/i;

/**
 * The speaker labels each action's owner came from: the label the owner still carries; else every label that was given that name; none
 * for someone who was not a speaker. One entry per action, in order.
 */
export function speakersOfActions(actions: readonly MeetingAction[], labels: AppliedNames['labels']): string[][] {
    return actions.map((a) => {
        const owner = a.owner.trim();
        const carried = LABEL_AT_END.exec(owner)?.[1] ?? owner;
        const exact = labels.find((l) => isGenericSpeaker(l.label) && sameNameKey(l.label) === sameNameKey(carried));
        if (exact) return [exact.label];
        return labels.filter((l) => isGenericSpeaker(l.label) && sameNameKey(l.name) === sameNameKey(owner)).map((l) => l.label);
    });
}

// ---- quotes ---------------------------------------------------------------------------------------------------------------------

export interface Quote { at: number; text: string }
const QUOTE_CHARS = 200;

function shorten(text: string): string {
    const t = text.replace(/\s+/g, ' ').trim();
    if (t.length <= QUOTE_CHARS) return t;
    const cut = t.slice(0, QUOTE_CHARS - 1);
    const space = cut.lastIndexOf(' ');
    return `${(space > QUOTE_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Up to two quotes of a speaker: their first line of at least 5 words, and their longest usable line more than a minute away from it. */
export function pickQuotes(lines: readonly TranscriptLine[], speaker: string): Quote[] {
    const own = lines.filter((l) => l.speaker === speaker && l.text.trim() !== '');
    if (own.length === 0) return [];
    const longest = (list: readonly TranscriptLine[]): TranscriptLine => list.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    const first = own.find((l) => l.text.trim().split(/\s+/).length >= 5) ?? longest(own);
    const far = own.filter((l) => l !== first && Math.abs(l.at - first.at) > 60 && l.text.trim().length <= QUOTE_CHARS);
    return [first, ...(far.length > 0 ? [longest(far)] : [])].map((l) => ({ at: l.at, text: shorten(l.text) }));
}
