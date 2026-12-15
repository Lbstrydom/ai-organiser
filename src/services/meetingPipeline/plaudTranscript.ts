/**
 * Plaud's own transcript as the pipeline's `TranscriptLine[]`, so a recording Plaud already transcribed is not transcribed again. Opt-in
 * (`meetingUsePlaudTranscript`). FAIL-CLOSED: anything that is not wholly readable is an error, and the recording is then transcribed
 * from its audio as before. Pure of Obsidian and of the CLI: the fetch is a port.
 */
import { Result, err, ok } from '../../core/result';
import { PLAUD_SEGMENT_LINE } from '../plaudImport/plaudTypes';
import { PROTECTED_CUES } from '../captureInbox/spokenTasks';
import { inert, speakerName } from './meetingTranscriptParse';
import { cleanSpeakerName } from './speakerLabels';
import type { JournalEntry } from './processingJournal';
import type { TranscriptLine } from './transcriptFile';

const SEGMENT = /^\[([\d:]+) - ([\d:]+)\] (.+)$/;
/** `Louis: text`, as Plaud prints a segment that has a speaker (`Louis: ` alone when nothing was said) */
const LABEL = /^([^:]{1,60}):(?:\s+(.*))?$/;

/** The tool prints minutes past an hour (`100:05`), so the parts are added up rather than read as a clock. */
const seconds = (clock: string): number => clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
/** Only the first part may pass 59, and a segment does not end before it starts. */
const isRange = (start: string, end: string): boolean => [start, end].every((c) => c.split(':').slice(1).every((part) => Number(part) < 60)) && seconds(start) <= seconds(end);

/**
 * The segment lines `parseTranscript` accepted, as lines with a start time and a speaker. Plaud prints the speaker of every segment it
 * has one for, so a label is read only when most lines carry one, and only when it is a plausible name or comes back: a transcript
 * without speakers keeps `Reminder: call Bob` as speech. Names are kept as set in Plaud. Null when a line is not a segment or nothing was said.
 */
export function plaudTranscriptLines(segments: readonly string[]): TranscriptLine[] | null {
    const rows: Array<{ at: number; text: string; label?: string; rest: string }> = [];
    for (const raw of segments) {
        const m = PLAUD_SEGMENT_LINE.test(raw) ? SEGMENT.exec(raw) : null;
        if (!m || !isRange(m[1], m[2])) return null;
        const label = LABEL.exec(m[3]);
        rows.push({ at: seconds(m[1]), text: m[3], rest: label?.[2] ?? '', ...(label ? { label: label[1].trim() } : {}) });
    }
    const uses = new Map<string, number>();
    for (const r of rows) if (r.label) uses.set(r.label, (uses.get(r.label) ?? 0) + 1);
    const labelled = rows.filter((r) => r.label).length * 2 > rows.length;
    const isSpeaker = (label: string): boolean => labelled && !PROTECTED_CUES.has(label.toLowerCase().replace(/\s+/g, ' ')) && (speakerName(label) || (uses.get(label) ?? 0) > 1);

    const lines = rows.map((r): TranscriptLine => {
        const speaker = r.label && isSpeaker(r.label) ? cleanSpeakerName(r.label) : '';
        const text = inert(speaker === '' ? r.text : r.rest).replace(/\s+/g, ' ').trim();
        return speaker === '' ? { at: r.at, text } : { at: r.at, speaker, text };
    }).filter((l) => l.text !== '');
    return lines.length > 0 ? lines : null;
}

/**
 * Whether the transcript ends close enough to the end of the recording to be the whole of it: within two minutes or a fifth of the
 * length, whichever is more (meetings end in silence). One Plaud has not finished would otherwise be kept for good. A recording left
 * running after the meeting fails this too, and is then transcribed from its audio: the safe side to be wrong on.
 * One that ends well after the recording does is not this recording's.
 */
export function coversRecording(segments: readonly string[], durationSec: number | null): boolean {
    if (durationSec === null) return true;
    const end = segments.reduce((last, raw) => Math.max(last, seconds(SEGMENT.exec(raw)?.[2] ?? '0')), 0);
    return Math.abs(end - durationSec) <= Math.max(120, durationSec * 0.2);
}

export interface PlaudTranscriptPorts {
    /** The segment lines of a recording, exactly as Plaud's tool prints them */
    fetch(plaudId: string, signal: AbortSignal): Promise<Result<string[]>>;
    /** The recording's length as Plaud lists it, or null when it is not known */
    durationSec(plaudId: string): number | null;
    /** Told the lines that will be used, so the people in them can be remembered. Its failure never changes the lines. */
    remember?(entry: JournalEntry, lines: readonly TranscriptLine[]): Promise<void>;
    log(message: string): void;
}

/**
 * Plaud's transcript of one recording, or the stable code of why there is none to use. Never rejects. One fetch at a time: the plugin runs at most two
 * Plaud commands at once, and two workers fetching together would leave the picker none.
 */
export function plaudTranscriptSource(p: PlaudTranscriptPorts): (entry: JournalEntry, signal: AbortSignal) => Promise<Result<TranscriptLine[]>> {
    let chain: Promise<unknown> = Promise.resolve();
    const one = async (entry: JournalEntry, signal: AbortSignal): Promise<Result<TranscriptLine[]>> => {
        if (signal.aborted) return err('plaud-cancelled');
        try {
            const got = await p.fetch(entry.plaudId, signal);
            if (signal.aborted) return err('plaud-cancelled');
            if (!got.ok) { p.log(`no Plaud transcript (${got.error})`); return err(got.error); }
            const lines = plaudTranscriptLines(got.value);
            if (!lines) { p.log('no Plaud transcript (nothing readable)'); return err('plaud-output-unreadable'); }
            if (!coversRecording(got.value, p.durationSec(entry.plaudId))) { p.log('no Plaud transcript (it does not end where the recording does)'); return err('plaud-transcript-incomplete'); }
            try { await p.remember?.(entry, lines); } catch (e) { p.log(`names not remembered (${e instanceof Error ? e.message : 'unknown'})`); }
            return ok(lines);
        } catch (e) {
            p.log(`no Plaud transcript (${e instanceof Error ? e.message : 'unknown'})`);
            return err('plaud-cli-failed');
        }
    };
    return (entry, signal) => {
        const run = chain.then(() => one(entry, signal));
        chain = run;
        return run;
    };
}
