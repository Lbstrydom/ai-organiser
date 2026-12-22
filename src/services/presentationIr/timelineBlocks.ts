/**
 * Timeline block (plan §7.1, §7.3): one IR leaf block `{ kind: 'timeline', scale, milestones }`.
 * The IR accepts the block loosely (every field `unknown`, so it stays a plain ZodObject for the
 * block union); this module owns the strict shape, the normaliser and the lossless fallbacks.
 * Schemas degrade, never reject: a timeline that does not fit is turned into plain blocks
 * (a phases timeline, a table of every milestone, or a paragraph), keeping every text.
 *
 * Geometry lives in `timelineLayout.ts`; the verifier of the evidence references it cites lives
 * next to the other evidence code in `evidenceGrounding.ts`.
 */

import { z } from 'zod';
import type { LeafBlock } from './slideIr';
import {
    checkMilestone, isValidIsoDate, isoPrecision, parseTemporalToken, verifyTemporalRefs, verifyTextRefs,
    type MilestoneProvenance, type TemporalRef, type TextRef,
} from './evidenceGrounding';
import type { EvidenceSpan } from './consultantStoryboard';
import { logger } from '../../utils/logger';
import { registerInternalText } from './displayText';

export const MAX_TIMELINE_MILESTONES = 12;
export const MIN_TIMELINE_MILESTONES = 2;
const MAX_TEXT = 2_048;
const MAX_ROWS_PER_TABLE = 200;
const MAX_REF_ID = 64;

export const TIMELINE_STATUSES = ['done', 'current', 'planned'] as const;
export type TimelineStatus = typeof TIMELINE_STATUSES[number];

/**
 * Fixed English notes about a degraded timeline (not model text). They are notices for the deck's
 * checks, never slide text: registered as internal annotations, so a leak onto a slide is rejected.
 */
export const TIMELINE_NOTES = {
    datesNotParsed: 'Dates not parsed: shown as phases, in the order given.',
    tooMany: 'Shown as a table: too many milestones.',
    noRoom: 'Shown as a table: the labels do not fit the timeline.',
    off: 'Shown as a table.',
} as const;
/** The provenance word of a milestone whose evidence does not agree with it (a typed table value). */
export const UNVERIFIED_WORD = 'unverified';
registerInternalText('timeline', [...Object.values(TIMELINE_NOTES), `(${UNVERIFIED_WORD}:`]);

export interface TimelineMilestone {
    label: string;
    /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD` on a dates timeline (kept as written on a degraded one). */
    date?: string;
    phase?: string;
    status?: TimelineStatus;
    provenance: MilestoneProvenance;
    /** Why the milestone's evidence reference does not agree with it; set by `resolveTimeline`. */
    invalid?: string;
}

export interface TimelineBlock {
    kind: 'timeline';
    scale: 'dates' | 'phases';
    milestones: TimelineMilestone[];
    /** A visible note ("dates not parsed"); never model text. */
    note?: string;
}

/** The loose IR member: every field is checked by `normaliseTimelineBlock`, not by Zod. */
export const LooseTimelineBlockSchema = z.object({
    kind: z.literal('timeline'),
    scale: z.unknown().optional(),
    milestones: z.unknown().optional(),
    note: z.unknown().optional(),
}).strict();

export interface TimelineRefs {
    readonly temporalRefs?: Readonly<Record<string, TemporalRef>>;
    readonly textRefs?: Readonly<Record<string, TextRef>>;
}

export interface NormalisedTimeline {
    /** The strict, ordered timeline, or null when it degraded to `fallback`. */
    block: TimelineBlock | null;
    fallback: LeafBlock[];
    warnings: string[];
}

const clip = (s: string): string => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1).trimEnd()}…` : s);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim().length > 0 ? clip(v.trim()) : undefined);

function refId(v: unknown): string | undefined {
    return typeof v === 'string' && v.length > 0 && v.length <= MAX_REF_ID ? v : undefined;
}

function coerceProvenance(v: unknown): MilestoneProvenance {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
        const o = v as { kind?: unknown; temporalRefId?: unknown; textRefId?: unknown };
        // Only an explicit or absent 'planned' is exempt from evidence; an unknown kind is
        // treated as sourced without a reference, so it shows as unverified (audit r1 M17). An
        // unknown kind's reference ids are dropped, so they can never verify it (audit r3 H1).
        if (o.kind === 'sourced') {
            const t = refId(o.temporalRefId);
            const x = refId(o.textRefId);
            return { kind: 'sourced', ...(t ? { temporalRefId: t } : {}), ...(x ? { textRefId: x } : {}) };
        }
        if (o.kind !== undefined && o.kind !== 'planned') return { kind: 'sourced' };
    }
    return { kind: 'planned' };
}

/** A position in time for ordering: the START of the period; ties order day, then month, then year. */
export function datePosition(iso: string): { t: number; rank: number } | null {
    if (!isValidIsoDate(iso)) return null;
    const [y, m = 1, d = 1] = iso.split('-').map(Number);
    const date = new Date(0);
    date.setUTCFullYear(y, m - 1, d);
    date.setUTCHours(0, 0, 0, 0);
    const p = isoPrecision(iso);
    return { t: date.getTime(), rank: p === 'day' ? 0 : p === 'month' ? 1 : 2 };
}

function milestoneLine(m: TimelineMilestone): string {
    const when = m.date ?? m.phase;
    return when ? `${when}: ${m.label}` : m.label;
}

/** Every text a timeline carries, in reading order (checks, grounding, the fallback). */
export function timelineTexts(b: TimelineBlock): string[] {
    return [...b.milestones.flatMap((m) => [m.label, ...(m.date ? [m.date] : []), ...(m.phase ? [m.phase] : [])]), ...(b.note ? [b.note] : [])];
}

/** The provenance column value: a typed state, never the reviewer's reason (that is a notice). */
function provenanceWord(m: TimelineMilestone): string {
    const base = m.provenance.kind === 'sourced' ? 'Sourced' : 'Planned';
    return m.invalid ? `${base}, ${UNVERIFIED_WORD}` : base;
}

/** The reviewer's finding for a milestone whose evidence does not agree with it (a notice, never slide text). */
export function unverifiedNote(m: Pick<TimelineMilestone, 'label' | 'invalid'>): string {
    return `Milestone "${m.label}" is ${UNVERIFIED_WORD}: ${m.invalid ?? ''}`;
}

const STATUS_WORD: Record<TimelineStatus, string> = { done: 'Done', current: 'Current', planned: 'Planned' };
export const timelineStatusWord = (s: TimelineStatus | undefined): string => (s ? STATUS_WORD[s] : '—');

/**
 * A timeline as a full table of every milestone (label, date or phase, status, provenance),
 * in pages of at most 200 rows. Lossless: status and provenance are their own typed columns.
 * Why it is a table (and any unverified reason) is a notice for the caller, never a caption.
 */
export function timelineTableBlocks(b: TimelineBlock): LeafBlock[] {
    const headers = ['Milestone', b.scale === 'dates' ? 'Date' : 'Phase', 'Status', 'Provenance'];
    const rows = b.milestones.map((m) => [m.label, (b.scale === 'dates' ? m.date : m.phase) ?? m.date ?? m.phase ?? '—', timelineStatusWord(m.status), provenanceWord(m)]);
    const out: LeafBlock[] = [];
    for (let i = 0; i < rows.length; i += MAX_ROWS_PER_TABLE) {
        out.push({ kind: 'table', headers, rows: rows.slice(i, i + MAX_ROWS_PER_TABLE) });
    }
    return out;
}

interface Parsed { label: string; date?: string; phase?: string; status?: TimelineStatus; provenance: MilestoneProvenance; invalid?: string }

function parseMilestones(raw: unknown, warnings: string[]): Parsed[] {
    if (!Array.isArray(raw)) return [];
    const out: Parsed[] = [];
    for (const r of raw) {
        if (!r || typeof r !== 'object' || Array.isArray(r)) { warnings.push('a milestone that is not an object was dropped'); continue; }
        const o = r as Record<string, unknown>;
        const date = str(o.date);
        const phase = str(o.phase);
        const label = str(o.label) ?? date ?? phase;
        if (!label) { warnings.push('a milestone with no text was dropped'); continue; }
        const status = (TIMELINE_STATUSES as readonly unknown[]).includes(o.status) ? (o.status as TimelineStatus) : undefined;
        const invalid = str(o.invalid);
        out.push({ label, ...(date ? { date } : {}), ...(phase ? { phase } : {}), ...(status ? { status } : {}), provenance: coerceProvenance(o.provenance), ...(invalid ? { invalid } : {}) });
    }
    return out;
}

/** Annotate each milestone with the reason its evidence reference does not agree (audit r3 H1). */
export function resolveTimeline(b: TimelineBlock, refs: TimelineRefs): TimelineBlock {
    const milestones = b.milestones.map((m) => {
        const { invalid: _old, ...rest } = m;
        void _old;
        const c = checkMilestone(m, refs.temporalRefs, refs.textRefs);
        return c.state === 'invalid' ? { ...rest, invalid: c.reason ?? 'not verified' } : rest;
    });
    return { ...b, milestones };
}

/**
 * The timeline as rendered blocks: a strict, ordered timeline when it fits (a phases timeline,
 * with a note, when a date does not parse), else its lossless fallback. Idempotent. `refs` are the
 * deck's temporal and text references: given, every milestone is re-checked against them (validation
 * time); omitted (render time, where the deck's tables are not at hand), the marks already on the
 * milestones are kept.
 */
export function normaliseTimelineBlock(block: unknown, refs?: TimelineRefs): NormalisedTimeline {
    const warnings: string[] = [];
    const o = block && typeof block === 'object' && !Array.isArray(block) ? block as Record<string, unknown> : {};
    const parsed = parseMilestones(o.milestones, warnings);
    const note = str(o.note);

    if (parsed.length === 0) return { block: null, fallback: [], warnings: [...warnings, 'a timeline without milestones was dropped'] };
    if (parsed.length < MIN_TIMELINE_MILESTONES) {
        // Lossless: the evidence check still runs, and status, provenance and any unverified mark are kept (audit r1 H1).
        let only = parsed[0] as TimelineMilestone;
        if (refs) {
            const canonical = only.date !== undefined ? parseTemporalToken(only.date) : null;
            const c = checkMilestone(canonical ? { ...only, date: canonical.iso } : only, refs.temporalRefs, refs.textRefs);
            const { invalid: _old, ...rest } = only;
            void _old;
            only = c.state === 'invalid' ? { ...rest, invalid: c.reason ?? 'not verified' } : rest;
        }
        if (only.invalid) warnings.push(unverifiedNote(only));
        // Status and provenance are typed: a milestone that carries either keeps them as table columns, never words appended to its label.
        if (only.status || only.provenance.kind === 'sourced' || only.invalid) {
            warnings.push('a one-milestone timeline became a one-row table');
            const one: TimelineBlock = { kind: 'timeline', scale: only.date !== undefined ? 'dates' : 'phases', milestones: [only] };
            return { block: null, fallback: timelineTableBlocks(one), warnings };
        }
        warnings.push('a one-milestone timeline became a paragraph');
        return { block: null, fallback: [{ kind: 'paragraph', text: clip(milestoneLine(only)) }], warnings };
    }

    // Which scale? Dates only when every milestone has a date that parses; otherwise phases.
    const canon = parsed.map((m) => (m.date !== undefined ? parseTemporalToken(m.date) : null));
    const allDated = canon.every((c) => c !== null);
    const wantsDates = o.scale === 'dates' || (o.scale !== 'phases' && parsed.every((m) => m.date !== undefined));
    let scale: 'dates' | 'phases';
    let extraNote: string | undefined;
    let milestones: TimelineMilestone[];
    if (wantsDates && allDated) {
        scale = 'dates';
        milestones = parsed.map((m, i) => {
            const c = canon[i] as { iso: string };
            const { phase: _p, ...rest } = m;
            void _p;
            return { ...rest, date: c.iso };
        });
        const order = milestones.map((m, i) => ({ m, i, pos: datePosition(m.date as string) as { t: number; rank: number } }));
        order.sort((a, b) => a.pos.t - b.pos.t || a.pos.rank - b.pos.rank || a.i - b.i);
        if (order.some((e, k) => e.i !== k)) warnings.push('milestones were reordered chronologically');
        milestones = order.map((e) => e.m);
    } else {
        scale = 'phases';
        if (wantsDates && !allDated) { extraNote = TIMELINE_NOTES.datesNotParsed; warnings.push('a date did not parse: the timeline became phases'); }
        // A date kept as written becomes the phase; an explicit phase wins.
        milestones = parsed.map((m) => ({ ...m, ...((m.phase ?? m.date) ? { phase: m.phase ?? m.date } : {}) }));
    }

    const noteText = [extraNote, note].filter((x): x is string => !!x).join(' ') || undefined;
    let strict: TimelineBlock = { kind: 'timeline', scale, milestones, ...(noteText ? { note: clip(noteText) } : {}) };
    if (refs) strict = resolveTimeline(strict, refs);

    if (milestones.length > MAX_TIMELINE_MILESTONES) {
        warnings.push(TIMELINE_NOTES.tooMany);
        for (const m of strict.milestones) if (m.invalid) warnings.push(unverifiedNote(m));
        return { block: null, fallback: timelineTableBlocks(strict), warnings };
    }
    return { block: strict, fallback: timelineTableBlocks(strict), warnings };
}

// ── Deck-level reference tables (carried like bindings; degrade, never reject) ──

const MAX_DECK_REFS = 200;
const MAX_SPAN_ID = 120;
const PRECISIONS: readonly string[] = ['year', 'month', 'day'];

function coerceLocator(v: unknown): { start: number; end: number } | null {
    if (!v || typeof v !== 'object') return null;
    const { start, end } = v as { start?: unknown; end?: unknown };
    return typeof start === 'number' && typeof end === 'number' && Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start
        ? { start, end } : null;
}

/** Scan bound for a reference table: bounds work on a hostile object without silently hiding valid entries behind junk. */
const MAX_REF_SCAN = 5_000;

/**
 * Walk a reference table and keep the first `MAX_DECK_REFS` entries that `build` accepts, so
 * malformed entries never push valid ones out of the cap (audit r1 M5). The walk is bounded, and
 * an overflow is logged, never silent.
 */
function coerceRefs<R>(v: unknown, build: (r: Record<string, unknown>) => R | null): Record<string, R> | undefined {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const src = v as Record<string, unknown>;
    const out: Record<string, R> = {};
    let kept = 0;
    let scanned = 0;
    for (const id in src) {
        if (!Object.prototype.hasOwnProperty.call(src, id)) continue;
        if (++scanned > MAX_REF_SCAN) { logger.warn('Timeline', `reference table scan stopped at ${MAX_REF_SCAN} entries`); break; }
        const r = src[id];
        if (id.length === 0 || id.length > MAX_REF_ID || id === '__proto__' || !r || typeof r !== 'object' || Array.isArray(r)) continue;
        const built = build(r as Record<string, unknown>);
        if (!built) continue;
        if (kept >= MAX_DECK_REFS) { logger.warn('Timeline', `reference table capped at ${MAX_DECK_REFS} valid entries; the rest were not kept`); break; }
        out[id] = built;
        kept++;
    }
    return kept > 0 ? out : undefined;
}

/** Keep only well-formed temporal references; an unknown or missing state is `invalid` (fail closed). */
export function coerceTemporalRefs(v: unknown): Record<string, TemporalRef> | undefined {
    return coerceRefs<TemporalRef>(v, (r) => {
        const loc = coerceLocator(r.locator);
        if (typeof r.spanId !== 'string' || r.spanId.length === 0 || r.spanId.length > MAX_SPAN_ID) return null;
        if (typeof r.token !== 'string' || r.token.length === 0 || r.token.length > 64) return null;
        if (!loc || typeof r.iso !== 'string' || !PRECISIONS.includes(r.precision as string)) return null;
        const state = r.state === 'verified' ? 'verified' : 'invalid';
        return {
            spanId: r.spanId, token: r.token, locator: loc, precision: r.precision as TemporalRef['precision'], iso: r.iso, state,
            ...(typeof r.reason === 'string' ? { reason: r.reason.slice(0, 200) } : {}),
        };
    });
}

export function coerceTextRefs(v: unknown): Record<string, TextRef> | undefined {
    return coerceRefs<TextRef>(v, (r) => {
        const loc = coerceLocator(r.locator);
        if (typeof r.spanId !== 'string' || r.spanId.length === 0 || r.spanId.length > MAX_SPAN_ID) return null;
        if (typeof r.text !== 'string' || r.text.length === 0 || r.text.length > MAX_TEXT || !loc) return null;
        const state = r.state === 'verified' ? 'verified' : 'invalid';
        return {
            spanId: r.spanId, text: r.text, locator: loc, state,
            ...(typeof r.reason === 'string' ? { reason: r.reason.slice(0, 200) } : {}),
        };
    });
}

const NOT_CHECKED = 'evidence was not available to verify it';

function markUnverified<R extends TemporalRef | TextRef>(refs: Record<string, R> | undefined): Record<string, R> | undefined {
    if (!refs) return undefined;
    return Object.fromEntries(Object.entries(refs).map(([id, r]) => [id, { ...r, state: 'invalid', reason: NOT_CHECKED } as R]));
}

/**
 * The references a milestone is checked against (audit r1 M19). A stored `state: 'verified'` is a
 * claim, never proof: with the evidence catalog the state is recomputed by the verifiers; without
 * it every reference counts as unverified, so a forged or stale reference cannot clear a mark.
 */
export function resolveDeckRefs(raw: { temporalRefs?: unknown; textRefs?: unknown }, evidence?: readonly EvidenceSpan[]): TimelineRefs {
    const t = coerceTemporalRefs(raw.temporalRefs);
    const x = coerceTextRefs(raw.textRefs);
    if (evidence) return { temporalRefs: verifyTemporalRefs(t, evidence), textRefs: verifyTextRefs(x, evidence) };
    return { temporalRefs: markUnverified(t), textRefs: markUnverified(x) };
}

// ── Vocabulary offered to the IR model (plan §2.5): only while the policy member is on ──

export type ExhibitId = 'timeline' | 'tree';

/** The timeline and tree blocks the IR model may write: each only while its policy member is on. */
export function irExhibitVocabulary(policy: { readonly timeline: boolean; readonly tree: boolean } | null | undefined): readonly ExhibitId[] {
    return [...(policy?.timeline ? ['timeline' as const] : []), ...(policy?.tree ? ['tree' as const] : [])];
}

const EXHIBIT_PROMPT_LINES: Record<ExhibitId, string> = {
    timeline: '{ "kind": "timeline", "scale": "dates"|"phases", "milestones": [ { "label": string, "date"?: "YYYY"|"YYYY-MM"|"YYYY-MM-DD", "phase"?: string, "status"?: "done"|"current"|"planned", "provenance": { "kind": "sourced"|"planned" } } ] }   // 2–12 milestones; a "dates" timeline gives every milestone a date, a "phases" one a phase; "sourced" only when the input states that date or phase',
    tree: '{ "kind": "tree", "type": "issue"|"org"|"workstream", "nodes": [ { "id": string, "label": string, "role": "root"|"branch"|"leaf" } ], "edges": [ { "from": string, "to": string, "kind": "decomposes"|"reports-to"|"contains" } ] }   // one root, at most 15 nodes and three levels below the root; "reports-to" runs from the report to the manager',
};

export function exhibitPromptLines(ids: readonly ExhibitId[]): string[] {
    return ids.map((id) => `- ${EXHIBIT_PROMPT_LINES[id]}`);
}
