/**
 * Named speaker labels for the meeting pipeline. Pure.
 *
 * A grounded suggestion turns `Speaker 6` into `Kenneth (Speaker 6)` in the lines the minutes and the glance read: the name is what
 * the model files actions under, and the bracketed label keeps the line traceable to the transcript file (which is never rewritten).
 * `ownerHeading` files `Kenneth (Speaker 6)` under `Kenneth`.
 */
import type { Result } from '../../core/result';
import type { LabelledTimedTranscript } from '../transcriptTypes';
import type { TranscriptLine } from './transcriptFile';

export interface SpeakerName { label: string; name: string }

/** A name made safe to sit in a label and a participants list: one line, no brackets, colons or markup, at most 60 characters. */
export function cleanSpeakerName(name: string): string {
    return name.replace(/[\r\n]+/g, ' ').replace(/[()[\]{}<>:*#|`"]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
}

/** The lines with every suggested label named; a label without a usable name, or a line without a label, is unchanged. */
export function applySpeakerNames(lines: readonly TranscriptLine[], names: readonly SpeakerName[]): TranscriptLine[] {
    const byLabel = new Map<string, string>();
    for (const n of names) {
        const clean = cleanSpeakerName(n.name);
        if (clean !== '' && !byLabel.has(n.label)) byLabel.set(n.label, clean);
    }
    if (byLabel.size === 0) return [...lines];
    return lines.map((l) => {
        const name = l.speaker ? byLabel.get(l.speaker) : undefined;
        return name ? { ...l, speaker: `${name} (${l.speaker})` } : l;
    });
}

export interface NamingPorts {
    /** The pipeline's own setting (`meetingNameSpeakers`) */
    enabled(): boolean;
    /** The consent check for the LLM recipient, the same one generation passes */
    egressAllowed(): Promise<Result<void>>;
    /** The grounded suggester (one LLM call) */
    suggest(labelled: LabelledTimedTranscript): Promise<Result<SpeakerName[]>>;
    aborted(): boolean;
    log(message: string): void;
}

/** A diarization label (`Speaker 2`), as opposed to a person's name. */
const GENERIC = /^(?:speaker|participant|guest|voice)\s*\d+$/i;
export const isGenericSpeaker = (speaker: string): boolean => GENERIC.test(speaker.trim());

/**
 * Name the `Speaker N` labels of a transcript. Nothing is sent while the setting is off, with fewer than two labels, when every label
 * is already a person's name (a Teams, Zoom or Meet transcript, or a recording whose speakers were named at the source), or when the
 * consent check refuses. Only `Speaker N` labels are ever renamed. Fails open: any refusal or error gives the lines back unchanged.
 */
export async function nameSpeakersInLines(lines: TranscriptLine[], p: NamingPorts): Promise<TranscriptLine[]> {
    if (!p.enabled()) return lines;
    try {
        const speakers = [...new Set(lines.map((l) => l.speaker).filter((s): s is string => !!s))];
        if (speakers.length < 2 || !speakers.some(isGenericSpeaker)) return lines;
        const allowed = await p.egressAllowed();
        if (!allowed.ok || p.aborted()) return lines;
        const labelled: LabelledTimedTranscript = {
            text: lines.map((l) => l.text).join('\n'),
            segments: lines.map((l, i) => ({ startMs: l.at * 1000, endMs: (lines[i + 1]?.at ?? l.at + 1) * 1000, text: l.text, ...(l.speaker ? { speaker: l.speaker } : {}) })),
            timestampSource: 'whisper-verbose-json', languageCode: 'und', speakers,
        };
        const found = await p.suggest(labelled);
        if (!found.ok) { p.log(`no speaker names (${found.error})`); return lines; }
        return applySpeakerNames(lines, found.value.filter((n) => isGenericSpeaker(n.label)));
    } catch (e) {
        p.log(`no speaker names (${e instanceof Error ? e.message : 'unknown'})`);
        return lines;
    }
}

const NAMED = /^(.+?) \((?:speaker|participant|guest|voice)\s*\d+\)$/i;

/**
 * The named speakers of a transcript, one per line in order of first appearance (the minutes' participants list). '' when none. A named
 * label (`Kenneth (Speaker 6)`) gives its name; a speaker that is already a person's name (`Alice Jones` from a Teams transcript) is
 * itself; a bare `Speaker N` is nobody.
 */
export function namedParticipants(lines: readonly TranscriptLine[]): string {
    const seen: string[] = [];
    for (const l of lines) {
        const s = l.speaker?.trim();
        const name = !s || isGenericSpeaker(s) ? undefined : NAMED.exec(s)?.[1]?.trim() ?? cleanSpeakerName(s);
        if (name && !seen.some((s) => s.toLowerCase() === name.toLowerCase())) seen.push(name);
    }
    return seen.join('\n');
}
