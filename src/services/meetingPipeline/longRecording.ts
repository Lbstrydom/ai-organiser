/**
 * Transcribe one long recording in overlapping parts and stitch the results. Pure of Obsidian, providers and FFmpeg: every effect is a
 * port, so cancellation, resume and failure are testable without a process or a network.
 *
 * Durability: each finished part is written to a sidecar and recorded in `entry.split.done` (hash + model) BEFORE the next is
 * counted, so a retry after a crash or a failed part pays only for the parts that did not finish. Parts run in a small pool, the journal
 * is mutated one write at a time, a failure or cancellation stops the rest and waits for them to settle, and the temp audio is always
 * disposed.
 */
import { Result, err, ok } from '../../core/result';
import { SPLIT_MAX_PARALLEL, planSplit, type RouteLimit, type SplitPlan } from '../azure/speechLimits';
import type { SplitSource } from '../audioSplitService';
import type { JournalEntry, SplitRecord } from './processingJournal';
import { renderStitchCounts, renderStitchSummary, stitchParts, type StitchPart, type StitchReport, type StitchSegment } from './speakerStitch';
import type { TranscriptLine, TranscriptMade, TranscriptMeta } from './transcriptFile';

export interface PartResult {
    segments: StitchSegment[];
    model: 'default' | 'mai-transcribe';
    /** Names and terms this part was heard with, and those that did not fit */
    hints?: number;
    hintsLeft?: number;
}

export interface LongPorts {
    /** Pass 1: the re-encoded source the parts are cut from. Called only when a part is missing. */
    prepare(entry: JournalEntry, signal: AbortSignal): Promise<Result<SplitSource>>;
    dispose(src: SplitSource): void;
    cut(src: SplitSource, index: number, startSec: number, lenSec: number, signal: AbortSignal): Promise<Result<Uint8Array>>;
    /** The consent and the snapshot, checked before each part is sent. */
    beforePart(entry: JournalEntry): Promise<Result<void>>;
    /** `refused`: call and await it before a second request without names and terms, so that no later part asks with them again. */
    transcribePart(bytes: Uint8Array, index: number, signal: AbortSignal, entry: JournalEntry, refused: () => Promise<Result<void>>): Promise<Result<PartResult>>;
    /** A stored part, or null when it is absent, unreadable or does not hash to `sha256`. A read FAULT is an error, not null. */
    loadPart(entry: JournalEntry, index: number, sha256: string): Promise<Result<PartResult | null>>;
    savePart(entry: JournalEntry, index: number, part: PartResult): Promise<Result<string>>;
    saveEntry(entry: JournalEntry): Promise<Result<void>>;
}

export interface LongOutcome {
    entry: JournalEntry;
    lines: TranscriptLine[];
    report: StitchReport;
    meta: TranscriptMeta;
    made: TranscriptMade;
}

/** One answer for the whole recording: the smallest number, and how many parts had names and terms when that differs. */
export function madeOfParts(parts: readonly PartResult[]): TranscriptMade {
    const hints = parts.map((p) => p.hints ?? 0);
    const heard = hints.filter((n) => n > 0).length;
    const left = Math.max(0, ...parts.map((p) => p.hintsLeft ?? 0));
    return { model: parts.every((p) => p.model === parts[0].model) ? parts[0].model : 'mixed', hints: Math.min(...hints), ...(heard > 0 && heard < parts.length ? { parts: `${heard}/${parts.length}` } : {}), ...(left > 0 ? { left } : {}) };
}

/** The plan a recording of this length gets under this limit. */
export function planFor(durationSec: number, limit: RouteLimit): SplitPlan {
    return planSplit(durationSec, limit);
}

export async function transcribeInParts(entryIn: JournalEntry, ports: LongPorts, signal: AbortSignal): Promise<Result<LongOutcome>> {
    const rec0 = entryIn.split;
    if (!rec0) return err('plaud-process-split-failed');
    const plan: SplitPlan = {
        partCount: rec0.partCount, partSec: rec0.partSec, overlapSec: rec0.overlapSec,
        startsSec: Array.from({ length: rec0.partCount }, (_, i) => i * (rec0.partSec - rec0.overlapSec)),
    };

    // Journal writes go one at a time, each on the latest entry.
    let entry = entryIn;
    let chain: Promise<unknown> = Promise.resolve();
    const change = (edit: (split: SplitRecord) => SplitRecord): Promise<Result<void>> => {
        const run = chain.then(async (): Promise<Result<void>> => {
            const cur = entry.split;
            if (!cur) return err('plaud-process-split-failed');
            const next: JournalEntry = { ...entry, split: edit(cur) };
            const saved = await ports.saveEntry(next);
            if (!saved.ok) return err(saved.error);
            entry = next;
            return ok(undefined);
        });
        chain = run.catch(() => undefined);
        return run;
    };
    const record = (index: number, sha: string, model: 'default' | 'mai-transcribe'): Promise<Result<void>> => change((cur) => ({ ...cur, done: { ...cur.done, [String(index)]: { sha256: sha, model } } }));
    const refused = (): Promise<Result<void>> => change((cur) => ({ ...cur, hintsRefused: true }));

    const results = new Map<number, PartResult>();
    const missing: number[] = [];
    for (let i = 0; i < plan.partCount; i++) {
        const done = rec0.done[String(i)];
        if (!done) { missing.push(i); continue; }
        const loaded = await ports.loadPart(entryIn, i, done.sha256);
        if (!loaded.ok) return err(loaded.error);
        if (loaded.value) results.set(i, loaded.value); else missing.push(i);
    }
    if (signal.aborted) return err('plaud-cancelled');

    if (missing.length > 0) {
        const prepared = await ports.prepare(entry, signal);
        if (!prepared.ok) return err(prepared.error);
        const src = prepared.value;
        const stop = new AbortController();
        const onAbort = (): void => stop.abort();
        if (signal.aborted) stop.abort(); else signal.addEventListener('abort', onAbort, { once: true });
        let failure: string | null = null;
        let next = 0;
        const worker = async (): Promise<void> => {
            try { await run(); } catch (e) { failure ??= 'plaud-process-split-failed'; stop.abort(); void e; }
        };
        const run = async (): Promise<void> => {
            while (!stop.signal.aborted) {
                const at = next++;
                if (at >= missing.length) return;
                const i = missing[at];
                const bytes = await ports.cut(src, i, plan.startsSec[i], plan.partSec, stop.signal);
                if (!bytes.ok) { failure ??= bytes.error; stop.abort(); return; }
                // Consent is checked after the cut, immediately before the bytes are sent: a revocation during the cut still stops it.
                const ok1 = await ports.beforePart(entry);
                if (!ok1.ok) { failure ??= ok1.error; stop.abort(); return; }
                const heard = await ports.transcribePart(bytes.value, i, stop.signal, entry, refused);
                if (!heard.ok) { failure ??= heard.error; stop.abort(); return; }
                if (stop.signal.aborted) return;
                const sha = await ports.savePart(entry, i, heard.value);
                if (!sha.ok) { failure ??= sha.error; stop.abort(); return; }
                const rec = await record(i, sha.value, heard.value.model);
                if (!rec.ok) { failure ??= rec.error; stop.abort(); return; }
                results.set(i, heard.value);
            }
        };
        try {
            await Promise.all(Array.from({ length: Math.min(rec0.oneAtATime ? 1 : SPLIT_MAX_PARALLEL, missing.length) }, () => worker()));
        } finally {
            signal.removeEventListener('abort', onAbort);
            ports.dispose(src);
        }
        if (signal.aborted) return err('plaud-cancelled');
        if (failure) return err(failure);
    }

    const parts: StitchPart[] = [];
    for (let i = 0; i < plan.partCount; i++) {
        const r = results.get(i);
        if (!r) return err('plaud-process-split-failed');
        parts.push({ index: i, startSec: plan.startsSec[i], segments: r.segments, fellBack: r.model === 'default' && rec0.snapshot.model === 'mai-transcribe' });
    }
    const stitched = stitchParts(parts, plan.overlapSec);
    if (stitched.lines.length === 0) return err('plaud-process-transcribe-failed');
    return ok({
        entry, lines: stitched.lines, report: stitched.report, made: madeOfParts(Array.from({ length: plan.partCount }, (_, i) => results.get(i)!)),
        meta: { parts: plan.partCount, stitch: renderStitchSummary(stitched.report), counts: renderStitchCounts(stitched.report) },
    });
}

/** A fresh split record for a recording. */
export function newSplitRecord(opId: string, audioSha256: string, durationSec: number, plan: SplitPlan, snapshot: SplitRecord['snapshot']): SplitRecord {
    return { v: 1, opId, audioSha256, durationSec, partCount: plan.partCount, partSec: plan.partSec, overlapSec: plan.overlapSec, snapshot, done: {} };
}
