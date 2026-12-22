/**
 * Join the diarized transcripts of overlapping parts of one recording into one transcript with one set of speaker labels and
 * continuous timestamps. Pure and deterministic: no I/O, no clock.
 *
 * Each part labels its speakers on its own ("Speaker 1" in part 2 may be "Speaker 2" in part 1). The overlap between two parts is heard
 * by both, so it is the bridge: segments that cover the same time with the same words are the same speech, and the speakers who said
 * it are the same people. A speaker who cannot be matched with confidence stays a separate speaker and is counted: never a guess.
 *
 * Duplicate speech in the overlap is removed at word level where both parts have word timing (a run of equal words at equal times is
 * the anchor). Without such an anchor the join falls back to the time rule, which loses no speech and may repeat one segment.
 */
import type { TranscriptLine } from './transcriptFile';

export const STITCH_MIN_IOU = 0.5;
export const STITCH_MIN_TEXT_SIM = 0.6;
export const STITCH_MIN_SHARE = 0.7;
export const STITCH_MIN_MATCHED_MS = 3000;
export const STITCH_MIN_ANCHOR_WORDS = 4;
export const STITCH_ANCHOR_TOLERANCE_MS = 400;
export const STITCH_MAX_CANDIDATES = 8;
/** The most of one side of a join that is compared, per minute of overlap (and for an overlap of up to a minute) */
export const STITCH_MAX_WINDOW_SEGMENTS = 200;
export const STITCH_MAX_WINDOW_WORDS = 600;

export interface StitchWord { text: string; startMs: number; endMs: number }
export interface StitchSegment {
    /** Milliseconds from the start of the PART. */
    startMs: number;
    endMs: number;
    /** The part's own label for the speaker. */
    speaker?: string;
    text: string;
    words?: StitchWord[];
}
export interface StitchPart {
    index: number;
    /** Where the part starts in the whole recording. */
    startSec: number;
    segments: StitchSegment[];
    /** True when the default model answered this part after MAI was unavailable. */
    fellBack?: boolean;
}

export interface StitchReport {
    parts: number;
    speakers: number;
    /** Speaker links across a join that passed the confidence test. */
    matched: number;
    /** Speakers who spoke in an overlap but could not be matched with confidence. */
    uncertain: number;
    /** Speakers not heard in the overlap at all, so they could not be linked to an earlier part. */
    absentFromOverlap: number;
    /** Joins that fell back to time only (no word anchor). */
    unresolvedBoundaries: number;
    /** Parts the default model answered after MAI was unavailable. */
    modelFallbackParts: number;
}

export interface StitchResult { lines: TranscriptLine[]; report: StitchReport }
export interface StitchProbe { comparisons: number }

interface GSeg { start: number; end: number; speaker?: string; text: string; words?: StitchWord[]; part: number; tokens: Set<string> }

const norm = (t: string): string[] => t.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');
const overlapMs = (a: { start: number; end: number }, b: { start: number; end: number }): number => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
const unionMs = (a: { start: number; end: number }, b: { start: number; end: number }): number => Math.max(a.end, b.end) - Math.min(a.start, b.start);

function jaccard(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 && b.size === 0) return 0;
    let inter = 0;
    for (const t of a) if (b.has(t)) inter++;
    return inter / (a.size + b.size - inter);
}

function toGlobal(part: StitchPart): GSeg[] {
    const base = part.startSec * 1000;
    return part.segments
        .filter((s) => Number.isFinite(s.startMs) && Number.isFinite(s.endMs) && s.endMs >= s.startMs && typeof s.text === 'string')
        .map((s) => ({
            start: base + s.startMs, end: base + s.endMs, speaker: s.speaker, text: s.text, part: part.index,
            tokens: new Set(norm(s.text)),
            ...(s.words ? { words: s.words.filter((w) => Number.isFinite(w.startMs) && Number.isFinite(w.endMs)).map((w) => ({ text: w.text, startMs: base + w.startMs, endMs: base + w.endMs })) } : {}),
        }))
        .sort((x, y) => x.start - y.start || x.end - y.end);
}

interface Pair { a: GSeg; b: GSeg; score: number }

/** Candidate pairs by an indexed search: for each A segment, the nearest-start B segments (a fixed number each side). */
function pairSegments(A: GSeg[], B: GSeg[], probe?: StitchProbe): Pair[] {
    const pairs: Pair[] = [];
    for (const a of A) {
        let lo = 0; let hi = B.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (B[mid].start < a.start) lo = mid + 1; else hi = mid; }
        const from = Math.max(0, lo - STITCH_MAX_CANDIDATES);
        const to = Math.min(B.length, lo + STITCH_MAX_CANDIDATES);
        for (let j = from; j < to; j++) {
            const b = B[j];
            if (probe) probe.comparisons++;
            const inter = overlapMs(a, b);
            if (inter <= 0) continue;
            const iou = inter / Math.max(1, unionMs(a, b));
            if (iou < STITCH_MIN_IOU) continue;
            const sim = jaccard(a.tokens, b.tokens);
            if (sim < STITCH_MIN_TEXT_SIM) continue;
            pairs.push({ a, b, score: iou + sim });
        }
    }
    pairs.sort((x, y) => y.score - x.score || x.a.start - y.a.start || x.b.start - y.b.start);
    const usedA = new Set<GSeg>(); const usedB = new Set<GSeg>();
    const out: Pair[] = [];
    for (const p of pairs) {
        if (usedA.has(p.a) || usedB.has(p.b)) continue;
        usedA.add(p.a); usedB.add(p.b); out.push(p);
    }
    return out;
}

interface Anchor { a: number; b: number }

/** The start (in B's time) of the middle word of the longest run of equal words at equal times, or null. */
function findAnchor(A: GSeg[], B: GSeg[], winStart: number, winEnd: number, maxWords: number, probe?: StitchProbe): Anchor | null {
    const wa = A.flatMap((s) => s.words ?? []).filter((w) => w.startMs >= winStart && w.startMs < winEnd);
    const wb = B.flatMap((s) => s.words ?? []).filter((w) => w.startMs >= winStart && w.startMs < winEnd);
    if (wa.length === 0 || wb.length === 0) return null;
    if (wa.length > maxWords || wb.length > maxWords) return null;
    const ta = wa.map((w) => norm(w.text).join(''));
    const tb = wb.map((w) => norm(w.text).join(''));
    let best = 0; let bestEndJ = -1; let bestEndI = -1;
    let prev = new Array<number>(wb.length + 1).fill(0);
    for (let i = 1; i <= wa.length; i++) {
        const cur = new Array<number>(wb.length + 1).fill(0);
        for (let j = 1; j <= wb.length; j++) {
            if (probe) probe.comparisons++;
            if (ta[i - 1] !== '' && ta[i - 1] === tb[j - 1] && Math.abs(wa[i - 1].startMs - wb[j - 1].startMs) <= STITCH_ANCHOR_TOLERANCE_MS) {
                cur[j] = prev[j - 1] + 1;
                if (cur[j] > best) { best = cur[j]; bestEndJ = j - 1; bestEndI = i - 1; }
            }
        }
        prev = cur;
    }
    if (best < STITCH_MIN_ANCHOR_WORDS) return null;
    // Both sides of the SAME run: the middle word of the run in each part.
    const half = Math.floor(best / 2);
    return { a: wa[bestEndI - half].startMs, b: wb[bestEndJ - half].startMs };
}

interface Boundary { t: number; tA: number; anchored: boolean; paired?: Set<GSeg> }

export function stitchParts(partsIn: readonly StitchPart[], overlapSec: number, probe?: StitchProbe): StitchResult {
    const parts = [...partsIn].sort((a, b) => a.index - b.index);
    const report: StitchReport = { parts: parts.length, speakers: 0, matched: 0, uncertain: 0, absentFromOverlap: 0, unresolvedBoundaries: 0, modelFallbackParts: parts.filter((p) => p.fellBack).length };
    const segs = parts.map(toGlobal);
    let nextId = 0;
    const gmaps: Map<string, number>[] = [];
    const localOrder = (s: GSeg[]): string[] => { const seen: string[] = []; for (const g of s) if (g.speaker && !seen.includes(g.speaker)) seen.push(g.speaker); return seen; };

    const first = new Map<string, number>();
    for (const sp of localOrder(segs[0] ?? [])) first.set(sp, nextId++);
    gmaps.push(first);

    const bounds: Boundary[] = [];
    const overlapMsTotal = overlapSec * 1000;
    // A longer overlap holds more speech: the bounds grow with it (a minute or less keeps them as they were).
    const minutes = Math.max(1, Math.ceil(overlapSec / 60));
    const maxSegments = STITCH_MAX_WINDOW_SEGMENTS * minutes;
    const maxWords = STITCH_MAX_WINDOW_WORDS * minutes;
    for (let k = 0; k + 1 < parts.length; k++) {
        const winStart = parts[k + 1].startSec * 1000;
        const winEnd = winStart + overlapMsTotal;
        const A = segs[k].filter((s) => s.end > winStart && s.start < winEnd);
        const B = segs[k + 1].filter((s) => s.end > winStart && s.start < winEnd);
        const tooMany = A.length > maxSegments || B.length > maxSegments;
        const pairs = tooMany ? [] : pairSegments(A, B, probe);

        // Votes: local speaker of part k+1 -> global id of part k, weighted by shared milliseconds.
        const votes = new Map<string, Map<number, number>>();
        for (const p of pairs) {
            if (!p.a.speaker || !p.b.speaker) continue;
            const gid = gmaps[k].get(p.a.speaker);
            if (gid === undefined) continue;
            const m = votes.get(p.b.speaker) ?? new Map<number, number>();
            m.set(gid, (m.get(gid) ?? 0) + overlapMs(p.a, p.b));
            votes.set(p.b.speaker, m);
        }
        const cand: { local: string; gid: number; w: number }[] = [];
        for (const [local, m] of votes) {
            let total = 0; let bestG = -1; let bestW = 0;
            for (const [g, w] of [...m.entries()].sort((x, y) => x[0] - y[0])) { total += w; if (w > bestW) { bestW = w; bestG = g; } }
            if (bestG >= 0 && bestW / total >= STITCH_MIN_SHARE && bestW >= STITCH_MIN_MATCHED_MS) cand.push({ local, gid: bestG, w: bestW });
        }
        cand.sort((x, y) => y.w - x.w || x.local.localeCompare(y.local));
        const gmap = new Map<string, number>();
        const claimed = new Set<number>();
        for (const c of cand) { if (claimed.has(c.gid)) continue; claimed.add(c.gid); gmap.set(c.local, c.gid); report.matched++; }
        const spokeInWindow = new Set(B.map((s) => s.speaker).filter((x): x is string => !!x));
        for (const local of localOrder(segs[k + 1])) {
            if (gmap.has(local)) continue;
            gmap.set(local, nextId++);
            if (spokeInWindow.has(local)) report.uncertain++; else report.absentFromOverlap++;
        }
        gmaps.push(gmap);

        const anchor = tooMany ? null : findAnchor(A, B, winStart, winEnd, maxWords, probe);
        if (anchor) bounds.push({ t: anchor.b, tA: anchor.a, anchored: true });
        else { bounds.push({ t: winEnd, tA: winEnd, anchored: false, paired: new Set(pairs.filter((x) => [...x.b.tokens].every((t) => x.a.tokens.has(t))).map((x) => x.b)) }); report.unresolvedBoundaries++; }
    }

    const rawLines: { at: number; part: number; gid?: number; text: string }[] = [];
    for (let i = 0; i < parts.length; i++) {
        const left = i > 0 ? bounds[i - 1] : null;
        const right = i + 1 < parts.length ? bounds[i] : null;
        for (const s of segs[i]) {
            // The part before the join already has everything that ends by the cut (or by the window end, when there is no anchor).
            // Without an anchor only what the earlier part provably already has (a paired segment) is dropped: speech is never lost.
            if (left && (left.anchored ? s.end <= left.t : left.paired?.has(s) === true)) continue;
            // The earlier part is cut at ITS time for the anchor word, the later part at its own: the two may time one word differently.
            if (right && right.anchored && s.start >= right.tA) continue;
            let text = s.text; let at = s.start;
            const straddlesLeft = !!left && left.anchored && s.start < left.t;
            const straddlesRight = !!right && right.anchored && s.end > right.tA;
            if ((straddlesLeft || straddlesRight) && s.words && s.words.length > 0) {
                const kept = s.words.filter((w) => (!left || !left.anchored || w.startMs >= left.t) && (!right || !right.anchored || w.startMs < right.tA));
                if (kept.length === 0) continue;
                text = kept.map((w) => w.text).join(' ');
                at = kept[0].startMs;
            }
            if (text.trim() === '') continue;
            const gid = s.speaker !== undefined ? gmaps[i].get(s.speaker) : undefined;
            rawLines.push({ at, part: i, ...(gid !== undefined ? { gid } : {}), text });
        }
    }
    rawLines.sort((x, y) => x.at - y.at || x.part - y.part);
    const label = new Map<number, string>();
    const lines: TranscriptLine[] = rawLines.map((l) => {
        if (l.gid === undefined) return { at: l.at / 1000, text: l.text };
        if (!label.has(l.gid)) label.set(l.gid, `Speaker ${label.size + 1}`);
        return { at: l.at / 1000, speaker: label.get(l.gid), text: l.text };
    });
    report.speakers = label.size;
    return { lines, report };
}

/** One sentence for the transcript file and the meeting note. States every unconfirmed category; never says "all" when any exists. */
export function renderStitchSummary(r: StitchReport): string {
    const bits: string[] = [];
    if (r.uncertain > 0) bits.push(`${r.uncertain} uncertain`);
    if (r.absentFromOverlap > 0) bits.push(`${r.absentFromOverlap} not heard in an overlap (so not linked to an earlier part)`);
    const head = `Speakers linked across ${r.parts} parts: ${bits.length === 0 && r.unresolvedBoundaries === 0 ? 'all confirmed' : `${r.matched} confirmed${bits.length > 0 ? `, ${bits.join(', ')}` : ''}`}`;
    const tail: string[] = [];
    if (r.unresolvedBoundaries > 0) tail.push(`${r.unresolvedBoundaries} join${r.unresolvedBoundaries === 1 ? '' : 's'} aligned by time only; a few words may repeat`);
    if (r.modelFallbackParts > 0) tail.push(`the default model answered ${r.modelFallbackParts} part${r.modelFallbackParts === 1 ? '' : 's'}`);
    return `${head}${tail.length > 0 ? `; ${tail.join('; ')}` : ''}.`;
}

/** The structured counts for the transcript frontmatter. */
export function renderStitchCounts(r: StitchReport): string {
    return `matched=${r.matched} uncertain=${r.uncertain} absent=${r.absentFromOverlap} unresolved=${r.unresolvedBoundaries} fallback=${r.modelFallbackParts}`;
}
