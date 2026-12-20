import { describe, expect, it } from 'vitest';
import { talkTimes } from '../src/services/meetingPipeline/talkTimes';
import { leanMinutes } from '../src/services/meetingPipeline/leanMinutes';
import { settleEvidence } from '../src/services/minutes/minutesEvidence';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';

/** A long invented talk: filler in every minute, and a few rare words said in one place each */
const filler = (n: number): TranscriptLine[] => Array.from({ length: n }, (_, i) => ({ at: i * 20, speaker: 'Anna', text: `Well then, we go on with the next matter here, number ${i}.` }));
const talk = (): TranscriptLine[] => {
    const lines = filler(120);
    lines[30] = { at: 600, speaker: 'Ben', text: 'The turbine gearbox failed inspection and the supplier Wartburg promised a replacement.' };
    lines[31] = { at: 620, speaker: 'Ben', text: 'The replacement gearbox arrives in February.' };
    lines[90] = { at: 1800, speaker: 'Cleo', text: 'Lisbon hosts the conference, with sponsorship from Nordvik.' };
    lines[10] = { at: 200, speaker: 'Cleo', text: 'Conference sponsorship was discussed.' };
    lines[100] = { at: 2000, speaker: 'Cleo', text: 'Conference sponsorship was discussed.' };
    return lines;
};

describe('when a thing without a time of its own was said', () => {
    it('finds the place whose rare words the sentence holds', () => {
        const at = talkTimes(talk()).at('The turbine gearbox failed inspection, so the supplier Wartburg sends a replacement.');
        expect(at).not.toBeNull();
        expect(at!).toBeGreaterThanOrEqual(580);
        expect(at!).toBeLessThanOrEqual(640);
        const other = talkTimes(talk()).at('Lisbon hosts the conference sponsored by Nordvik.');
        expect(other!).toBeGreaterThanOrEqual(1780);
        expect(other!).toBeLessThanOrEqual(1820);
    });
    it('gives no time when the words are common, few, or in two places alike', () => {
        const t = talkTimes(talk());
        expect(t.at('We go on with the next matter here.')).toBeNull();
        expect(t.at('Gearbox')).toBeNull();
        expect(t.at('Conference sponsorship was discussed.')).toBeNull();
        expect(t.at('Something about quarterly budgets, forecasts and hiring.')).toBeNull();
    });
    it('gives no time when the same words stand in two stretches that are close together', () => {
        const lines = filler(120);
        lines[30] = { at: 600, text: 'The turbine gearbox failed inspection and supplier Wartburg promised a replacement.' };
        lines[34] = { at: 690, text: 'The turbine gearbox failed inspection and supplier Wartburg promised a replacement.' };
        expect(talkTimes(lines).at('The turbine gearbox failed inspection at supplier Wartburg.')).toBeNull();
        // Unrelated talk before them changes nothing
        expect(talkTimes([{ at: 0, text: 'Opening remarks about nothing.' }, ...lines]).at('The turbine gearbox failed inspection at supplier Wartburg.')).toBeNull();
    });
    it('stays fast on a talk whose lines share one time', () => {
        const lines: TranscriptLine[] = Array.from({ length: 6000 }, (_, i) => ({ at: 0, text: i % 2 === 0 ? 'The turbine gearbox failed inspection at Wartburg supplier today.' : 'Well then, number ' + i }));
        const t0 = Date.now();
        talkTimes(lines).at('The turbine gearbox failed inspection at Wartburg supplier today, again.');
        expect(Date.now() - t0).toBeLessThan(2000);
    });
    it('gives no time without a talk', () => {
        expect(talkTimes([]).at('The turbine gearbox failed inspection at Wartburg.')).toBeNull();
    });
});

describe('how the meeting went, with the talk', () => {
    // Twelve points, each with words of its own said once, at the minute given: updates, then a discussion, then updates
    const SPOT = [[2, 'quartz', 'inform'], [5, 'harbour', 'inform'], [8, 'tariff', 'inform'], [11, 'glacier', 'inform'],
        [17, 'pylon', 'consult'], [20, 'ledger', 'consult'], [23, 'orchard', 'consult'], [26, 'tundra', 'consult'],
        [32, 'cobalt', 'inform'], [35, 'meadow', 'inform'], [38, 'saffron', 'inform'], [41, 'lantern', 'inform']] as const;
    const LINES: TranscriptLine[] = [...filler(135), ...SPOT.map(([m, w]) => ({ at: m * 60 + 5, text: `The ${w} ${w}dale question needs ${w}ish handling by ${w}worth.` }))];
    const raw = {
        metadata: { title: 'x', date: '2026-12-16' }, participants: [{ name: 'Anna' }], agenda: [], decisions: [], actions: [], risks: [], open_questions: [], deferred_items: [],
        notable_points: SPOT.map(([, w, f]) => ({ text: `The ${w} ${w}dale question needs ${w}ish handling by ${w}worth.`, function: f })),
    };
    const lean = (withTalk: boolean) => leanMinutes(settleEvidence(raw, LINES, { day: '2026-12-16' }), '', { agenda: [], endSeconds: 45 * 60, ...(withTalk ? { lines: LINES } : {}) });
    it('places points by their words, so the line appears for an ordinary meeting', () => {
        expect(lean(true).parts?.shape).toBe('**How it went:** updates 0–15 min · discussion 15–30 min · updates 30–45 min');
    });
    it('leaves the line out without the talk, and never changes the body with it', () => {
        expect(lean(false).parts?.shape).toBe('');
        expect(lean(true).render(new Set())).toBe(lean(false).render(new Set()));
        expect(lean(true).outline.filter((l) => !l.startsWith('**How'))).toEqual(lean(false).outline);
    });
});
