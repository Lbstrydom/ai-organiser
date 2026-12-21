/**
 * What the transcripts of the call itself say about a recording: who its speakers probably are, which names and numbers are written
 * differently, what the recording does not have. Worked out from scratch each time, from the transcripts and nothing else, so opening it
 * again shows the same. Only what the person ticks goes on (`toStore`). Local: nothing is sent.
 */
import { Result, err, ok } from '../../core/result';
import { asStored, displayName, usableFix, type AddedSource, type AddedTranscript } from './addedTranscript';
import { differences, holes, likeness, missingLines, splitSpeaker, type FixRow, type Hole, type MissingGroup, type SplitLine } from './transcriptDiff';
import { MATCH, judgeSpeakers, matchCall, spoken, type Compared, type Pace, type Spoken, type Verdict } from './transcriptMatch';
import type { TranscriptPlatform } from './meetingTranscriptParse';
import type { TranscriptLine } from './transcriptFile';

export const MAX_SOURCES = 5;
/** Of all added transcripts of a meeting together */
export const MAX_ADDED_CHARS = 2_000_000;
export const NOT_SAME_CALL = 'meeting-transcript-not-same-call';
export const ADDED_TOO_LARGE = 'meeting-transcript-too-large';

/** A transcript that was added. `ownNote`: the meeting note that was made from it before. */
export interface CallSource extends AddedSource { ownNote?: string }

export interface SpeakerHint { label: string; verdict: Verdict; /** Most words first, as they can be shown */ names: string[]; places: number; outside: boolean; with: string[] }
/** `on`: the person wants it. Never true by itself: only as it was stored before. */
export interface FixChoice extends FixRow {
    on: boolean;
    /** The right spelling is known from elsewhere, or several wrong ones lead to it. Shown first; it ticks nothing. */
    likely: boolean;
}
export interface MissingChoice extends MissingGroup { who: string[]; on: boolean }
export interface SplitChoice { label: string; lines: SplitLine[]; counts: { name: string; lines: number }[]; on: boolean }

export interface AddedEvidence {
    /** The recording's transcript it was worked out for */
    transcriptSha256: string;
    sources: CallSource[];
    platforms: TranscriptPlatform[];
    /** The part of the recording they cover, in seconds */
    stretch: { from: number; to: number };
    speakers: SpeakerHint[];
    /** People of the call who are nobody's clear match */
    alsoSpoke: string[];
    /** Much of the call is not in the recording */
    much: boolean;
    fixes: FixChoice[];
    missing: MissingChoice[];
    splits: SplitChoice[];
    holes: Hole[];
}

/** The recording's side. `lines`: with the person's own corrections, one for one with the stored ones. */
export interface OurSide { transcriptSha256: string; lines: readonly TranscriptLine[] }

const fixKey = (f: FixRow['fix']): string => JSON.stringify([f.from, f.to, f.in?.at ?? null, f.in?.nth ?? null]);
/** Two fixes for the same words at the same place: only one of them can hold. */
export const sameWords = (a: FixRow['fix'], b: FixRow['fix']): boolean => a.from.toLowerCase() === b.from.toLowerCase() && a.in?.at === b.in?.at && a.in?.nth === b.in?.nth;
const charsOf = (sources: readonly AddedSource[]): number => sources.reduce((n, s) => n + s.lines.reduce((m, l) => m + l.text.length + (l.speaker?.length ?? 0), 0), 0);

/** A tick counts for the lines that were shown with it: with a new line among them the person is asked again. */
function allSeen(before: readonly string[], now: readonly string[]): boolean {
    const left = new Map<string, number>();
    for (const x of before) left.set(x, (left.get(x) ?? 0) + 1);
    return now.every((x) => { const n = left.get(x) ?? 0; left.set(x, n - 1); return n > 0; });
}
const lineKeys = (lines: readonly TranscriptLine[]): string[] => asStored(lines).map((l) => JSON.stringify([l.at, l.speaker ?? null, l.text]));
const splitKeys = (lines: readonly SplitLine[]): string[] => lines.map((s) => JSON.stringify([s.in.at, s.in.nth ?? 1, s.speaker]));

const wordsOf = (name: string): string[] => name.toLowerCase().split(/[\s,]+/).filter((w) => w !== '');
/**
 * Who of the people that were named for this meeting is meant by a full name of the call (`Jan Ek`): the one who was named by a part of
 * it (`Jan`), when nobody else in the call has that part and nobody else was named by one.
 */
export function namedByPart(full: string, there: readonly string[], inCall: readonly string[]): string | undefined {
    const parts = new Set(wordsOf(full));
    const own = [...new Set(there)].filter((n) => wordsOf(n).length === 1 && parts.has(wordsOf(n)[0]));
    return own.length === 1 && inCall.filter((n) => wordsOf(n).includes(wordsOf(own[0])[0])).length === 1 ? own[0] : undefined;
}
const SAME_NAME = 0.75;
/** Both names have a word that is the same, or nearly: `Marike` and `Marieke Vos` */
export const maybeSame = (a: string, b: string): boolean => wordsOf(a).some((x) => wordsOf(b).some((y) => likeness(x, y) >= SAME_NAME));
/** One name may be the other, spelled differently or not in full: each word of the shorter one is nearly a word of the longer one */
export function nearlySame(a: string, b: string): boolean {
    const [short, long] = [wordsOf(a), wordsOf(b)].sort((x, y) => x.length - y.length);
    const left = [...long];
    return short.length > 0 && short.every((x) => { const i = left.findIndex((y) => likeness(x, y) >= SAME_NAME); if (i >= 0) left.splice(i, 1); return i >= 0; });
}

/** Marks the spellings that are probably right: a name or term that is known, or one that was misheard in two ways. Numbers never are. */
function markLikely(rows: FixChoice[], known: readonly string[]): void {
    const ways = new Map<string, Set<string>>();
    const words = (s: string): string[] => s.normalize('NFC').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w !== '');
    const key = (s: string): string => words(s).join(' ');
    // Every run of words in a known name, so "Talinko" and "Talinko Systems" are both found.
    const all = new Set(known.flatMap((k) => { const w = words(k).slice(0, 12); return w.flatMap((_x, i) => w.slice(i).map((_y, n) => w.slice(i, i + n + 1).join(' '))); }));
    for (const { fix, kind } of rows) if (kind === 'name') (ways.get(key(fix.to)) ?? ways.set(key(fix.to), new Set()).get(key(fix.to))!).add(key(fix.from));
    for (const r of rows) r.likely = r.kind === 'name' && (all.has(key(r.fix.to)) || ways.get(key(r.fix.to))!.size > 1);
}

/**
 * Compare every transcript with the recording. `ticks`: what was wanted before, as it was stored or as the window has it. A transcript of
 * another call is refused, and so is more than can be compared without holding up the window. `known`: names and terms known from elsewhere.
 */
export async function workOut(ours: OurSide, given: readonly CallSource[], ticks: Pick<AddedTranscript, 'fixes' | 'lines' | 'splits'> | null, pace: Pace, known: readonly string[] = []): Promise<Result<AddedEvidence>> {
    if (given.length > MAX_SOURCES || charsOf(given) > MAX_ADDED_CHARS) return err(ADDED_TOO_LARGE);
    const sources = given.map((s) => ({ ...s, lines: asStored(s.lines) }));
    const mine = await spoken(ours.lines, pace);
    if (mine.words.length > MATCH.maxWords) return err(ADDED_TOO_LARGE);
    const heard = new Map<string, Spoken>();
    let words = 0;
    for (const s of sources) {
        const t = await spoken(s.lines, pace);
        words += t.words.length;
        if (words > MATCH.maxWords) return err(ADDED_TOO_LARGE);
        heard.set(s.key, t);
    }
    const files: Compared[] = [];
    // By content, not by when it was added: the result must not depend on the order.
    for (const s of [...sources].sort((a, b) => (a.key < b.key ? -1 : 1))) {
        const theirs = heard.get(s.key)!;
        const match = await matchCall(mine, theirs, s.platform === 'meet', pace);
        if (match === null) return err(NOT_SAME_CALL);
        files.push({ theirs, match });
    }

    const labels = [...new Set(sources.flatMap((s) => s.lines.flatMap((l) => l.speaker ?? [])))];
    const spelled = new Map<string, number>();
    for (const l of labels) { const n = displayName(l)?.toLowerCase(); if (n !== undefined) spelled.set(n, (spelled.get(n) ?? 0) + 1); }
    /** As it can be shown: two people of one name are told apart by what the platform wrote */
    const shown = (label: string): string | null => { const n = displayName(label); return n !== null && spelled.get(n.toLowerCase())! > 1 ? label : n; };

    const judged = judgeSpeakers(mine, files, displayName);
    const clear = new Map(judged.filter((j) => j.verdict === 'clear').map((j) => [j.theirs[0], j.label]));
    /** Who a line belongs to in the summary: our own speaker when it is clear who that is, so the name the person confirms is used */
    const whose = (label: string): string | null => clear.get(label) ?? shown(label);
    const named = (lines: readonly TranscriptLine[]): TranscriptLine[] => lines.map(({ at, speaker, text }) => { const who = speaker === undefined ? null : whose(speaker); return { at, ...(who === null ? {} : { speaker: who }), text }; });
    const people = (lines: readonly TranscriptLine[]): string[] => [...new Set(lines.flatMap((l) => (l.speaker === undefined ? [] : shown(l.speaker) ?? [])))];

    const fixes: FixChoice[] = (await differences(mine, files, pace)).filter((r) => usableFix(r.fix)).map((r) => ({ ...r, on: false, likely: false }));
    for (const f of ticks?.fixes ?? []) {
        const row = fixes.find((r) => fixKey(r.fix) === fixKey(f));
        // Stored before and not found any more: it stays what the person chose.
        if (row) row.on = true; else fixes.push({ fix: f, kind: /\d/.test(f.from) ? 'number' : 'name', places: 0, at: f.in?.at ?? 0, quote: '', on: true, likely: false });
    }
    markLikely(fixes, [...known, ...labels.flatMap((l) => shown(l) ?? [])]);
    const lost = await missingLines(mine, files, pace);
    const missing: MissingChoice[] = lost.groups.map((g) => ({ ...g, lines: asStored(named(g.lines)), who: people(g.lines), on: (ticks?.lines ?? []).some((l) => l.where === g.where && allSeen(lineKeys(l.lines), lineKeys(named(g.lines)))) }));
    for (const l of ticks?.lines ?? []) if (!missing.some((m) => m.where === l.where)) missing.push({ where: l.where, lines: l.lines, seconds: 0, who: [...new Set(l.lines.flatMap((x) => x.speaker ?? []))], on: true });
    const splits: SplitChoice[] = judged.filter((j) => j.verdict === 'mixed').flatMap((j) => {
        const lines = splitSpeaker(mine, files, j.label, (l) => shown(l) !== null);
        const by = new Map<string, number>();
        for (const l of lines) by.set(shown(l.speaker)!, (by.get(shown(l.speaker)!) ?? 0) + 1);
        // All of it to one person says nothing that naming the speaker does not say.
        return by.size < 2 ? [] : [{ label: j.label, lines: lines.map((l) => ({ ...l, speaker: whose(l.speaker)! })), counts: [...by].map(([name, n]) => ({ name, lines: n })), on: allSeen(splitKeys((ticks?.splits ?? []).filter((s) => s.label === j.label)), splitKeys(lines.map((l) => ({ ...l, speaker: whose(l.speaker)! })))) }];
    });

    const said = new Map<string, number>();
    for (const s of sources) for (const l of s.lines) if (l.speaker !== undefined) said.set(l.speaker, (said.get(l.speaker) ?? 0) + l.text.length);
    return ok({
        transcriptSha256: ours.transcriptSha256, sources, platforms: [...new Set(sources.map((s) => s.platform))],
        stretch: { from: Math.min(...files.map((f) => f.match.stretch.from)), to: Math.max(...files.map((f) => f.match.stretch.to)) },
        speakers: judged.map((j) => ({ label: j.label, verdict: j.verdict, names: j.theirs.flatMap((l) => shown(l) ?? []), places: j.places, outside: j.outside, with: j.with })),
        alsoSpoke: [...said].filter(([l]) => !clear.has(l)).sort((a, b) => b[1] - a[1]).flatMap(([l]) => shown(l) ?? []),
        much: lost.much, fixes, missing, splits,
        holes: files.flatMap((f) => holes(mine, f)).sort((a, b) => a.from - b.from),
    });
}

/** Only what is ticked, and the transcripts themselves: what Confirm keeps. Null when no transcript is left. */
export function toStore(meetingId: string, e: AddedEvidence): AddedTranscript | null {
    if (e.sources.length === 0) return null;
    return {
        meetingId, transcriptSha256: e.transcriptSha256,
        fixes: e.fixes.filter((f) => f.on).map((f) => f.fix),
        splits: e.splits.filter((s) => s.on).flatMap((s) => s.lines),
        lines: e.missing.filter((m) => m.on).map(({ where, lines }) => ({ where, lines })),
        sources: e.sources.map(({ label, key, platform, lines }) => ({ label, key, platform, lines })),
    };
}
export const nothingAdded = (transcriptSha256: string): AddedEvidence => ({ transcriptSha256, sources: [], platforms: [], stretch: { from: 0, to: 0 }, speakers: [], alsoSpoke: [], much: false, fixes: [], missing: [], splits: [], holes: [] });
