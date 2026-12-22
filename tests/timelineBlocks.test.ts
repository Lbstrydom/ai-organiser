import { describe, it, expect } from 'vitest';
import {
    normaliseTimelineBlock, timelineTableBlocks, timelineTexts, coerceTemporalRefs, coerceTextRefs, irExhibitVocabulary,
    MAX_TIMELINE_MILESTONES, TIMELINE_NOTES, type TimelineBlock,
} from '../src/services/presentationIr/timelineBlocks';
import {
    parseTemporalToken, isValidIsoDate, checkTemporalRef, checkTextRef, verifyTemporalRefs, checkMilestone,
    type TemporalRef, type TextRef,
} from '../src/services/presentationIr/evidenceGrounding';
import { validateDeckIr, type SlideDeckIr } from '../src/services/presentationIr/slideIr';
import type { EvidenceSpan } from '../src/services/presentationIr/consultantStoryboard';

const PLANNED = { kind: 'planned' } as const;
const ms = (label: string, date: string, extra: Record<string, unknown> = {}) => ({ label, date, provenance: PLANNED, ...extra });
const deckOf = (block: unknown, extra: Record<string, unknown> = {}): unknown => ({
    schemaVersion: 2, title: 'T', slides: [{ id: 's1', type: 'content', title: 'Plan', blocks: [block] }], ...extra,
});
const blocksOf = (d: SlideDeckIr) => d.slides[0].blocks as unknown as Array<Record<string, unknown>>;

const SPAN_TEXT = 'The Harbor Lights pilot opens on 12 March 2025 and the rollout follows in March 2026, with Phase Two Handover after that. Review in 2027.';
const catalog: EvidenceSpan[] = [{ id: 'e1', source_ref: 'note.md', text: SPAN_TEXT }];
const at = (s: string) => ({ start: SPAN_TEXT.indexOf(s), end: SPAN_TEXT.indexOf(s) + s.length });

describe('timeline normalisation (degrade, never reject)', () => {
    it('sorts dated milestones chronologically, with a warning, and keeps every milestone', () => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [ms('Go live', '2025-09'), ms('Kick-off', '2025-01-15'), ms('Pilot', '2025-04')] });
        expect(n.block?.scale).toBe('dates');
        expect(n.block?.milestones.map((m) => m.label)).toEqual(['Kick-off', 'Pilot', 'Go live']);
        expect(n.warnings.join()).toMatch(/reordered/);
    });

    it('already ordered input yields no reorder warning', () => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [ms('A', '2025'), ms('B', '2026')] });
        expect(n.warnings.join()).not.toMatch(/reordered/);
    });

    it('a partial date sits at the start of its period; ties order day, month, year', () => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [ms('Year', '2025'), ms('Month', '2025-01'), ms('Day', '2025-01-01')] });
        expect(n.block?.milestones.map((m) => m.label)).toEqual(['Day', 'Month', 'Year']);
    });

    it('readable date forms are canonicalised to ISO and keep their precision', () => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [ms('A', 'March 2025'), ms('B', '12 March 2025')] });
        expect(n.block?.milestones.map((m) => m.date)).toEqual(['2025-03', '2025-03-12']);
    });

    it('an unparsable date turns the whole timeline into phases, each date kept as written, with a visible note', () => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [ms('Pilot', '2025-04'), ms('Rollout', 'soon-ish'), ms('Review', '2025-02-30')] });
        expect(n.block?.scale).toBe('phases');
        expect(n.block?.note).toBe(TIMELINE_NOTES.datesNotParsed);
        expect(n.block?.milestones.map((m) => m.phase)).toEqual(['2025-04', 'soon-ish', '2025-02-30']);
        expect(n.block?.milestones.map((m) => m.label)).toEqual(['Pilot', 'Rollout', 'Review']);   // order given
    });

    // Changed with the display-text fix: the degrade note is a warning (a notice), never a table caption.
    it('more than 12 milestones becomes a table of all of them, with the note as a warning', () => {
        const many = Array.from({ length: 14 }, (_, i) => ms(`Step ${i + 1}`, `2025-${String((i % 12) + 1).padStart(2, '0')}`));
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: many });
        expect(n.block).toBeNull();
        const table = n.fallback[0] as unknown as { kind: string; rows: string[][]; caption?: string; headers: string[] };
        expect(table.kind).toBe('table');
        expect(table.rows).toHaveLength(14);
        expect(table.caption).toBeUndefined();
        expect(n.warnings.join(' ')).toContain('too many milestones');
        expect(table.headers).toEqual(['Milestone', 'Date', 'Status', 'Provenance']);
        expect(MAX_TIMELINE_MILESTONES).toBe(12);
    });

    it('200+ milestones paginate into several tables, none truncated', () => {
        const many = Array.from({ length: 450 }, (_, i) => ms(`Step ${i + 1}`, '2025'));
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: many });
        const rows = n.fallback.flatMap((b) => (b as unknown as { rows: string[][] }).rows);
        expect(rows).toHaveLength(450);
    });

    it('one milestone becomes a paragraph holding it; none becomes nothing; garbage never throws', () => {
        const one = normaliseTimelineBlock({ kind: 'timeline', scale: 'dates', milestones: [ms('Only', '2025')] });
        expect(one.block).toBeNull();
        expect(one.fallback).toEqual([{ kind: 'paragraph', text: '2025: Only' }]);
        expect(normaliseTimelineBlock({ kind: 'timeline' }).fallback).toEqual([]);
        expect(() => normaliseTimelineBlock(null)).not.toThrow();
        expect(() => normaliseTimelineBlock({ kind: 'timeline', milestones: [42, null, 'x', { label: 7 }] })).not.toThrow();
    });

    it('stray keys and bad status are dropped, missing provenance is planned, and the result is idempotent', () => {
        const raw = { kind: 'timeline', scale: 'dates', junk: 1, milestones: [
            { label: 'A', date: '2025', status: 'weird', extra: true },
            { label: 'B', date: '2026', status: 'done' },
        ] };
        const n = normaliseTimelineBlock(raw);
        expect(n.block?.milestones[0]).toEqual({ label: 'A', date: '2025', provenance: { kind: 'planned' } });
        expect(n.block?.milestones[1].status).toBe('done');
        expect(normaliseTimelineBlock(n.block).block).toEqual(n.block);
    });

    it('the table keeps every text and reads status and provenance in words', () => {
        const n = normaliseTimelineBlock({ kind: 'timeline', scale: 'phases', milestones: [
            { label: 'Discover', phase: 'Phase One', status: 'done', provenance: { kind: 'sourced', textRefId: 't1' } },
            { label: 'Deliver', phase: 'Phase Two', provenance: PLANNED },
        ] });
        const t = timelineTableBlocks(n.block as TimelineBlock)[0] as unknown as { rows: string[][]; headers: string[] };
        expect(t.headers[1]).toBe('Phase');
        expect(t.rows[0]).toEqual(['Discover', 'Phase One', 'Done', 'Sourced']);
        expect(t.rows[1]).toEqual(['Deliver', 'Phase Two', '—', 'Planned']);
        expect(timelineTexts(n.block as TimelineBlock)).toContain('Phase Two');
    });
});

describe('temporal references: dates', () => {
    it('parses full dates, a year only and a month only, at their own precision', () => {
        expect(parseTemporalToken('2025-03-12')).toEqual({ iso: '2025-03-12', precision: 'day' });
        expect(parseTemporalToken('12 March 2025')).toEqual({ iso: '2025-03-12', precision: 'day' });
        expect(parseTemporalToken('March 12, 2025')).toEqual({ iso: '2025-03-12', precision: 'day' });
        expect(parseTemporalToken('March 2025')).toEqual({ iso: '2025-03', precision: 'month' });
        expect(parseTemporalToken('Sept 2025')).toEqual({ iso: '2025-09', precision: 'month' });
        expect(parseTemporalToken('2027')).toEqual({ iso: '2027', precision: 'year' });
    });
    it('rejects an invalid calendar date and a vague phrase', () => {
        expect(parseTemporalToken('2025-02-30')).toBeNull();
        expect(parseTemporalToken('31 April 2025')).toBeNull();
        expect(parseTemporalToken('2025-13')).toBeNull();
        expect(parseTemporalToken('next spring')).toBeNull();
        expect(isValidIsoDate('2024-02-29')).toBe(true);
        expect(isValidIsoDate('2025-02-29')).toBe(false);
    });

    const ref = (token: string, iso: string, precision: TemporalRef['precision']): TemporalRef => ({ spanId: 'e1', token, locator: at(token), precision, iso, state: 'invalid' });

    it('verifies a token found at its locator that parses to its iso at its precision', () => {
        expect(checkTemporalRef(ref('12 March 2025', '2025-03-12', 'day'), catalog).state).toBe('verified');
        expect(checkTemporalRef(ref('March 2026', '2026-03', 'month'), catalog).state).toBe('verified');
        expect(checkTemporalRef(ref('2027', '2027', 'year'), catalog).state).toBe('verified');
    });
    it('invalid: token not at its locator, span missing, locator outside, iso or precision disagrees', () => {
        const good = ref('12 March 2025', '2025-03-12', 'day');
        expect(checkTemporalRef({ ...good, locator: at('March 2026') }, catalog).reason).toMatch(/not at its locator/);
        expect(checkTemporalRef({ ...good, spanId: 'zz' }, catalog).reason).toMatch(/does not resolve/);
        expect(checkTemporalRef({ ...good, locator: { start: 0, end: 99999 } }, catalog).reason).toMatch(/outside/);
        expect(checkTemporalRef({ ...good, iso: '2025-03-13' }, catalog).reason).toMatch(/parses to/);
        expect(checkTemporalRef({ ...good, precision: 'month', iso: '2025-03' }, catalog).reason).toMatch(/precision/);
        expect(checkTemporalRef(undefined, catalog).state).toBe('invalid');
    });
    it('an invalid calendar date in the span is never verified', () => {
        const bad: EvidenceSpan[] = [{ id: 'b1', source_ref: 'x', text: 'Freeze on 2025-02-30 per the note.' }];
        const r: TemporalRef = { spanId: 'b1', token: '2025-02-30', locator: { start: 10, end: 20 }, precision: 'day', iso: '2025-02-30', state: 'verified' };
        expect(checkTemporalRef(r, bad).state).toBe('invalid');
    });
    it('verifyTemporalRefs recomputes the state and never trusts a stored one', () => {
        const refs = { a: { ...ref('2027', '2027', 'year'), state: 'invalid' as const }, b: { ...ref('2027', '2028', 'year'), state: 'verified' as const } };
        const out = verifyTemporalRefs(refs, catalog) as Record<string, TemporalRef>;
        expect(out.a.state).toBe('verified');
        expect(out.b.state).toBe('invalid');
        expect(out.b.reason).toBeTruthy();
    });
});

describe('text references and milestone-level agreement', () => {
    const t1: TextRef = { spanId: 'e1', text: 'Phase Two Handover', locator: at('Phase Two Handover'), state: 'verified' };
    const d1: TemporalRef = { spanId: 'e1', token: '12 March 2025', locator: at('12 March 2025'), precision: 'day', iso: '2025-03-12', state: 'verified' };

    it('a text reference is verified only for an exact substring at its locator', () => {
        expect(checkTextRef({ ...t1, state: 'invalid' }, catalog).state).toBe('verified');
        expect(checkTextRef({ ...t1, text: 'Phase two handover' }, catalog).state).toBe('invalid');
        expect(checkTextRef({ ...t1, locator: at('Review') }, catalog).state).toBe('invalid');
    });

    const dated = (date: string, id = 'd1') => ({ date, provenance: { kind: 'sourced' as const, temporalRefId: id } });
    const phased = (phase: string, id = 't1') => ({ phase, provenance: { kind: 'sourced' as const, textRefId: id } });

    it('a valid reference on the right date is verified', () => {
        expect(checkMilestone(dated('2025-03-12'), { d1 }, {}).state).toBe('verified');
    });
    it('a valid reference on a WRONG date is invalid, with the reason, never corrected', () => {
        const c = checkMilestone(dated('2025-03-13'), { d1 }, {});
        expect(c.state).toBe('invalid');
        expect(c.reason).toMatch(/2025-03-13 differs/);
    });
    it('a precision mismatch is invalid (a month where the evidence says a day)', () => {
        const c = checkMilestone(dated('2025-03'), { d1 }, {});
        expect(c.state).toBe('invalid');
        expect(c.reason).toMatch(/precision/);
    });
    it('an unverified or missing reference is invalid', () => {
        expect(checkMilestone(dated('2025-03-12'), { d1: { ...d1, state: 'invalid', reason: 'x' } }, {}).state).toBe('invalid');
        expect(checkMilestone(dated('2025-03-12', 'nope'), { d1 }, {}).reason).toMatch(/not found/);
        expect(checkMilestone({ date: '2025', provenance: { kind: 'sourced' } }, { d1 }, {}).state).toBe('invalid');
        expect(checkMilestone(dated('2025-03-12', '__proto__'), { d1 }, {}).state).toBe('invalid');
    });
    it('a sourced phase must equal the reference text after NFC, trimming and whitespace collapse (case kept)', () => {
        expect(checkMilestone(phased('  Phase   Two Handover '), {}, { t1 }).state).toBe('verified');
        const nfd = 'Cafe\u0301';
        const nfc: TextRef = { spanId: 'e1', text: 'Caf\u00E9', locator: { start: 0, end: 4 }, state: 'verified' };
        expect(checkMilestone(phased(nfd, 'c'), {}, { c: nfc }).state).toBe('verified');
        const wrong = checkMilestone(phased('Phase Three Handover'), {}, { t1 });
        expect(wrong.state).toBe('invalid');
        expect(wrong.reason).toMatch(/Phase Two Handover/);
        expect(checkMilestone(phased('phase two handover'), {}, { t1 }).state).toBe('invalid');
    });
    it('a planned milestone makes no evidence claim', () => {
        expect(checkMilestone({ date: '2030', provenance: { kind: 'planned' } }, {}, {}).state).toBe('verified');
    });

    it('the deck tables degrade: malformed entries dropped, unknown state fails closed, __proto__ ignored', () => {
        const out = coerceTemporalRefs({
            ok: { spanId: 'e1', token: '2027', locator: { start: 1, end: 5 }, precision: 'year', iso: '2027' },
            bad1: { spanId: 'e1' }, bad2: 'x', __proto__: { spanId: 'e1' },
            '': { spanId: 'e1', token: '2027', locator: { start: 1, end: 5 }, precision: 'year', iso: '2027' },
        });
        expect(Object.keys(out ?? {})).toEqual(['ok']);
        expect(out?.ok.state).toBe('invalid');
        expect(coerceTextRefs([])).toBeUndefined();
    });
});

describe('through validateDeckIr (policy gate and annotation)', () => {
    const block = {
        kind: 'timeline', scale: 'dates', milestones: [
            { label: 'Pilot opens', date: '2025-03-12', provenance: { kind: 'sourced', temporalRefId: 'd1' } },
            { label: 'Rollout', date: '2026-03-01', provenance: { kind: 'sourced', temporalRefId: 'd2' } },
        ],
    };
    const refs = {
        d1: { spanId: 'e1', token: '12 March 2025', locator: at('12 March 2025'), precision: 'day', iso: '2025-03-12', state: 'verified' },
        d2: { spanId: 'e1', token: 'March 2026', locator: at('March 2026'), precision: 'month', iso: '2026-03', state: 'verified' },
    };
    it('member on: the timeline is kept, the milestone whose date disagrees with its evidence is marked, not corrected', () => {
        const r = validateDeckIr(deckOf(block, { temporalRefs: refs }), { policy: { timeline: true, tree: false }, evidence: catalog });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const tl = blocksOf(r.value)[0] as unknown as TimelineBlock;
        expect(tl.kind).toBe('timeline');
        expect(tl.milestones[0].invalid).toBeUndefined();
        expect(tl.milestones[1].invalid).toMatch(/precision/);
        expect(tl.milestones[1].date).toBe('2026-03-01');   // never silently corrected
        expect(r.value.temporalRefs?.d1.state).toBe('verified');
    });
    it('a client-supplied invalid mark is recomputed, not trusted', () => {
        const forged = { ...block, milestones: block.milestones.map((m) => ({ ...m, invalid: 'forged' })) };
        const r = validateDeckIr(deckOf(forged, { temporalRefs: { ...refs, d2: { ...refs.d2, precision: 'day', iso: '2026-03-01', token: '2026-03-01', locator: { start: 0, end: 10 } } } }), { policy: { timeline: true, tree: false }, evidence: catalog });
        // d2's token is not at its locator in the catalog: it is recomputed invalid, whatever its stored state says
        const tl = blocksOf((r as { value: SlideDeckIr }).value)[0] as unknown as TimelineBlock;
        expect(tl.milestones.every((m) => m.invalid !== 'forged')).toBe(true);
    });
    it('member off (or a null policy): the same deck degrades to a table of every milestone, nothing rejected', () => {
        for (const opts of [{ policy: null }, { policy: { timeline: false, tree: false } }]) {
            const r = validateDeckIr(deckOf(block, { temporalRefs: refs }), opts);
            expect(r.ok).toBe(true);
            if (!r.ok) continue;
            const b = blocksOf(r.value)[0] as unknown as { kind: string; rows: string[][] };
            expect(b.kind).toBe('table');
            expect(b.rows.map((x) => x[0])).toEqual(['Pilot opens', 'Rollout']);
        }
    });
    it('a malformed timeline never fails the deck, with the member on or off', () => {
        for (const policy of [{ timeline: true, tree: true }, { timeline: false, tree: false }]) {
            expect(validateDeckIr(deckOf({ kind: 'timeline', scale: 7, milestones: 'nope', stray: true }), { policy }).ok).toBe(true);
            expect(validateDeckIr(deckOf({ kind: 'timeline', milestones: [{ label: 'x' }] }), { policy }).ok).toBe(true);
        }
    });
    it('exhibit vocabulary is offered only while a member is on', () => {
        expect(irExhibitVocabulary(null)).toEqual([]);
        expect(irExhibitVocabulary({ timeline: true, tree: false })).toEqual(['timeline']);
        expect(irExhibitVocabulary({ timeline: true, tree: true })).toEqual(['timeline', 'tree']);
    });
});
