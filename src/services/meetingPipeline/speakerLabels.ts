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

/** The name each label present in the lines gets: the first usable suggestion per label. The one decision both naming and remembering use. */
export function acceptedSpeakerNames(lines: readonly TranscriptLine[], names: readonly SpeakerName[]): Map<string, string> {
    const present = new Set(lines.map((l) => l.speaker).filter((s): s is string => !!s));
    const byLabel = new Map<string, string>();
    for (const n of names) {
        const clean = cleanSpeakerName(n.name);
        if (clean !== '' && present.has(n.label) && !byLabel.has(n.label)) byLabel.set(n.label, clean);
    }
    return byLabel;
}

/** The lines with every suggested label named; a label without a usable name, or a line without a label, is unchanged. */
export function applySpeakerNames(lines: readonly TranscriptLine[], names: readonly SpeakerName[]): TranscriptLine[] {
    const byLabel = acceptedSpeakerNames(lines, names);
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
    /** Told the names that were put on labels, so a later meeting can be given them as hints. Its failure never changes the lines. */
    remember?(names: string[]): Promise<void>;
}

/**
 * Name the `Speaker N` labels of a transcript. Nothing is sent while the setting is off, with fewer than two labels, or when the
 * consent check refuses. Fails open: any refusal or error gives the lines back unchanged.
 */
export async function nameSpeakersInLines(lines: TranscriptLine[], p: NamingPorts): Promise<TranscriptLine[]> {
    if (!p.enabled()) return lines;
    try {
        const speakers = [...new Set(lines.map((l) => l.speaker).filter((s): s is string => !!s))];
        if (speakers.length < 2) return lines;
        const allowed = await p.egressAllowed();
        if (!allowed.ok || p.aborted()) return lines;
        const labelled: LabelledTimedTranscript = {
            text: lines.map((l) => l.text).join('\n'),
            segments: lines.map((l, i) => ({ startMs: l.at * 1000, endMs: (lines[i + 1]?.at ?? l.at + 1) * 1000, text: l.text, ...(l.speaker ? { speaker: l.speaker } : {}) })),
            timestampSource: 'whisper-verbose-json', languageCode: 'und', speakers,
        };
        const found = await p.suggest(labelled);
        if (!found.ok) { p.log(`no speaker names (${found.error})`); return lines; }
        const named = applySpeakerNames(lines, found.value);
        const used = [...new Set(acceptedSpeakerNames(lines, found.value).values())];
        if (used.length > 0 && p.remember) {
            try { await p.remember(used); } catch (e) { p.log(`names not remembered (${e instanceof Error ? e.message : 'unknown'})`); }
        }
        return named;
    } catch (e) {
        p.log(`no speaker names (${e instanceof Error ? e.message : 'unknown'})`);
        return lines;
    }
}

const NAMED = /^(.+?) \((?:speaker|participant|guest|voice)\s*\d+\)$/i;

/** The named speakers of a transcript, one per line in order of first appearance (the minutes' participants list). '' when none. */
export function namedParticipants(lines: readonly TranscriptLine[]): string {
    const seen: string[] = [];
    for (const l of lines) {
        const name = l.speaker ? NAMED.exec(l.speaker)?.[1]?.trim() : undefined;
        if (name && !seen.some((s) => s.toLowerCase() === name.toLowerCase())) seen.push(name);
    }
    return seen.join('\n');
}

/** How many remembered people are kept: the hint list stays short enough for the prompt and the phrase list. */
export const KNOWN_PEOPLE_CAP = 100;

/**
 * The known-people list after a meeting named `found`: newly named people first (most recent first), keeping a spelling already listed, then the existing list, de-duplicated
 * case-insensitively, the person's own names left out, at most KNOWN_PEOPLE_CAP. Returns the existing array itself when nothing changes. Pure.
 */
export function mergeKnownPeople(existing: readonly string[], found: readonly string[], myNames: readonly string[]): readonly string[] {
    const mine = new Set(myNames.map((n) => n.trim().toLowerCase()));
    // A spelling already in the list (often typed by the person) wins over the transcript's casing.
    const spelling = new Map(existing.map((n) => [cleanSpeakerName(n).toLowerCase(), cleanSpeakerName(n)] as const));
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of [...found, ...existing]) {
        const clean = cleanSpeakerName(raw);
        const name = spelling.get(clean.toLowerCase()) ?? clean;
        const key = name.toLowerCase();
        if (name === '' || mine.has(key) || seen.has(key)) continue;
        seen.add(key);
        out.push(name);
        if (out.length >= KNOWN_PEOPLE_CAP) break;
    }
    const same = out.length === existing.length && out.every((n, i) => n === existing[i]);
    return same ? existing : out;
}

/** The hint list for the suggester: the person's own names, then the people they meet. */
export function namingHints(myNames: readonly string[], known: readonly string[]): string[] {
    const seen = new Set<string>();
    return [...myNames, ...known].map((n) => n.trim()).filter((n) => {
        const k = n.toLowerCase();
        if (n === '' || seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

export interface KnownPeoplePorts {
    get(): readonly string[];
    myNames(): readonly string[];
    set(next: string[]): void;
    save(): Promise<void>;
}

/**
 * The `remember` port over the setting: merges, sets, saves. A failed save leaves the list marked unsaved, so the next meeting saves it
 * even when it adds nobody new; the error still reaches the caller, which logs it and keeps the named lines.
 */
export function knownPeopleRemember(p: KnownPeoplePorts): (names: string[]) => Promise<void> {
    let unsaved = false;
    return async (names) => {
        const current = p.get();
        const next = mergeKnownPeople(current, names, p.myNames());
        if (next === current && !unsaved) return;
        if (next !== current) p.set([...next]);
        unsaved = true;
        await p.save();
        unsaved = false;
    };
}
