/**
 * Adding the Teams, Zoom or Meet transcript of a call to the note of its recording: finds and reads the transcript, compares it with the
 * recording, and gives the names window what it shows. It stores nothing: the window does that with the answer about the names
 * (`MeetingNamesService.answer`). Every effect is a port; every failure is a code.
 */
import { Result, err, ok } from '../../core/result';
import { logger } from '../../utils/logger';
import { NOT_SAME_CALL, nothingAdded, toStore, workOut, type AddedEvidence, type CallSource } from './addedEvidence';
import { ADD_CANCELLED, readSource, type SourcePick, type SourcePorts } from './addedSources';
import { transcriptText, type AddedTranscript } from './addedTranscript';
import type { Applied } from './confirmPlan';
import type { AddedFile } from './addedTranscriptStore';
import type { AddedChange } from './people/meetingNamesService';
import { correctLines, type CorrectionRule } from './transcriptCorrections';
import { renderLines, type TranscriptLine } from './transcriptFile';
import { MATCH, Stopped, matchCall, pacer, spoken } from './transcriptMatch';
import { parseMeetingTranscript } from './meetingTranscriptParse';
import type { NewTranscript } from './transcriptImport';

/** What the window holds for one meeting */
export interface AddedState {
    evidence: AddedEvidence;
    /** The file as it was found; null: there was none */
    opened: string | null;
    /** The recording was transcribed again since: nothing that was chosen for the old one still counts */
    stale: boolean;
    /** What the note was last made with, as the file said */
    applied?: Applied;
}
export interface Candidate { kind: 'file' | 'note'; path: string; name: string; /** YYYY-MM-DD, when it says one */ day: string }

export interface CallPorts extends SourcePorts {
    /** The recording's own transcript, when it may be read */
    transcriptOf(meetingId: string): Promise<Result<{ notePath: string; transcriptPath: string; lines: TranscriptLine[] }>>;
    readAdded(m: { meetingId: string; transcriptPath: string }): Promise<Result<AddedFile | null>>;
    corrections(): CorrectionRule[];
    /** Names of kept people, and terms the person listed */
    knownTerms(): string[];
    /** The keep-out rules for the note with this text in it */
    textAllowed(notePath: string, text: string): boolean;
    sha(text: string): Promise<string>;
    /** Meetings that were recorded and have a transcript, on this computer */
    recordings(): { meetingId: string; day: string }[];
    /** The meetings a transcript with this key was added to */
    addedTo(key: string): string[];
    notePathOf(meetingId: string): string | null;
    /** Transcript files, and notes made from a transcript */
    candidates(): Candidate[];
}

/** The note a call already has */
export interface SameCall { code: string; meetingId: string; notePath: string; name: string }
export const ALREADY_ADDED = 'meeting-transcript-already-added';
export const SAME_CALL = 'meeting-transcript-same-call';

const NEAR_DAYS = 1;
/** Recordings a new transcript is compared with */
const MAX_COMPARED = 20;
const nameOf = (path: string): string => (path.split('/').pop() ?? path).replace(/\.md$/i, '');
export const MAX_CANDIDATES = 12;
const daysApart = (a: string, b: string): number => Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000;

export class CallTranscripts {
    constructor(private readonly p: CallPorts) {}

    /** What was added before; null when nothing was. */
    open(meetingId: string, signal: AbortSignal): Promise<Result<AddedState | null>> {
        return this.run(async () => {
            const ours = await this.p.transcriptOf(meetingId);
            if (!ours.ok) return err(ours.error);
            const file = await this.p.readAdded({ meetingId, transcriptPath: ours.value.transcriptPath });
            if (!file.ok) return err(file.error);
            if (file.value === null) return ok(null);
            const { text, value } = file.value;
            const stale = value.transcriptSha256 !== (await this.p.sha(transcriptText(ours.value.lines)));
            const done = await this.compare(meetingId, value.sources, stale ? null : value, { opened: text, stale, applied: value.applied }, signal);
            // Transcribed again, and what was added does not fit any more: the person sees that it would be taken away.
            return !done.ok && done.error === NOT_SAME_CALL && stale ? ok({ evidence: nothingAdded(await this.p.sha(transcriptText(ours.value.lines))), opened: text, stale, applied: value.applied }) : done;
        });
    }

    add(meetingId: string, pick: SourcePick, before: AddedState | null, signal: AbortSignal): Promise<Result<AddedState>> {
        return this.run(async () => {
            const source = await readSource(pick, this.p, signal);
            if (!source.ok) return err(source.error);
            const there = before?.evidence.sources ?? [];
            // The same content again changes nothing.
            if (before && there.some((s) => s.key === source.value.key)) return ok(before);
            // Two pasted parts have the same name: a number tells them apart.
            let label = source.value.label;
            for (let n = 2; there.some((s) => s.label === label); n++) label = `${source.value.label} ${n}`;
            return this.compare(meetingId, [...there, { ...source.value, label }], wanted(before), before, signal);
        });
    }

    remove(meetingId: string, key: string, before: AddedState, signal: AbortSignal): Promise<Result<AddedState>> {
        const left = before.evidence.sources.filter((s) => s.key !== key);
        // What was found with a transcript that is gone is found again or not: only the rest is kept as wanted.
        if (left.length === 0) return Promise.resolve(ok({ ...before, evidence: nothingAdded(before.evidence.transcriptSha256) }));
        return this.run(() => this.compare(meetingId, left, wanted(before), before, signal, true));
    }

    /** The recording's transcript changed while the window was open: compare again. Ticks belonged to the old one. */
    again(meetingId: string, before: AddedState, signal: AbortSignal): Promise<Result<AddedState>> {
        return this.run(() => this.compare(meetingId, before.evidence.sources, null, { ...before, stale: true }, signal));
    }

    /** What goes with the answer. */
    change(meetingId: string, s: AddedState): AddedChange {
        return { transcriptSha256: s.evidence.transcriptSha256, opened: s.opened, next: toStore(meetingId, s.evidence) };
    }

    /** The note this call already has, before a transcript becomes a note of its own. Whatever goes wrong here means there is none. */
    async sameCall(t: NewTranscript, signal: AbortSignal = new AbortController().signal): Promise<SameCall | null> {
        const at = (code: string, meetingId: string): SameCall | null => { const notePath = this.p.notePathOf(meetingId); return notePath === null ? null : { code, meetingId, notePath, name: nameOf(notePath) }; };
        try {
            for (const id of this.p.addedTo(t.key)) { const there = at(ALREADY_ADDED, id); if (there) return there; }
            const near = this.p.recordings().filter((r) => daysApart(r.day, t.recorded) <= NEAR_DAYS).sort((a, b) => b.day.localeCompare(a.day)).slice(0, MAX_COMPARED);
            const read = near.length === 0 ? null : parseMeetingTranscript(t.text, t.format, { merge: false, split: true });
            if (!read?.ok) return null;
            const pace = pacer(signal);
            const theirs = await spoken(read.value.lines, pace);
            if (theirs.words.length > MATCH.maxWords) return null;
            for (const r of near) {
                const ours = await this.p.transcriptOf(r.meetingId);
                if (!ours.ok) continue;
                const mine = await spoken(ours.value.lines, pace);
                if (mine.words.length <= MATCH.maxWords && (await matchCall(mine, theirs, read.value.platform === 'meet', pace))) return at(SAME_CALL, r.meetingId);
            }
        } catch (e) {
            logger.warn('MeetingPipeline', `A new transcript could not be compared with the recordings (${e instanceof Error ? e.name : 'unknown'})`);
        }
        return null;
    }

    /** Transcripts of about the same day first; the others are found with the vault's own search. */
    candidates(meetingId: string | null, day: string): Candidate[] {
        return this.p.candidates()
            .filter((c) => c.day !== '' && day !== '' && daysApart(c.day, day) <= NEAR_DAYS && (c.kind === 'file' || this.p.noteInfo(c.path)?.meetingId !== meetingId))
            .sort((a, b) => daysApart(a.day, day) - daysApart(b.day, day) || a.name.localeCompare(b.name)).slice(0, MAX_CANDIDATES);
    }

    private async compare(meetingId: string, sources: readonly CallSource[], ticks: AddedTranscript | null, from: Pick<AddedState, 'opened' | 'stale' | 'applied'> | null, signal: AbortSignal, onlyFound = false): Promise<Result<AddedState>> {
        const ours = await this.p.transcriptOf(meetingId);
        if (!ours.ok) return err(ours.error);
        const { notePath, lines } = ours.value;
        for (const s of sources) if (!this.p.textAllowed(notePath, `${s.label}\n${renderLines(s.lines).join('\n')}`)) return err('plaud-process-kept-out');
        const side = { transcriptSha256: await this.p.sha(transcriptText(lines)), lines: correctLines(lines, this.p.corrections()) };
        const done = await workOut(side, sources, ticks, pacer(signal), this.p.knownTerms());
        if (!done.ok) return err(done.error);
        if (onlyFound) {
            done.value.fixes = done.value.fixes.filter((f) => f.places > 0);
            done.value.missing = done.value.missing.filter((m) => m.seconds > 0);
        }
        return ok({ evidence: done.value, opened: from?.opened ?? null, stale: from?.stale ?? false, ...(from?.applied ? { applied: from.applied } : {}) });
    }

    private async run<T>(work: () => Promise<Result<T>>): Promise<Result<T>> {
        try { return await work(); } catch (e) {
            if (e instanceof Stopped) return err(ADD_CANCELLED);
            logger.warn('MeetingPipeline', `A call transcript could not be compared (${e instanceof Error ? e.name : 'unknown'})`);
            return err('meeting-transcript-unreadable');
        }
    }
}

/** What is ticked now */
const wanted = (s: AddedState | null): AddedTranscript | null => (s ? toStore('', s.evidence) : null);
