import { describe, expect, it } from 'vitest';
import { correctLines, correctText, parseCorrections } from '../src/services/meetingPipeline/transcriptCorrections';
import { phraseNames, ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';

const rules = (lines: string[]) => parseCorrections(lines).rules;

describe('transcript corrections: the list', () => {
    it('reads rules and hints; the right side of a rule is a hint too', () => {
        const c = parseCorrections(['Talenco -> Talinko', 'Makila → Mäkelä', '  Mäkelä  ', 'mai transcribe => MAI-Transcribe', '', 'broken ->', '-> nothing', 'a -> b -> c']);
        expect(c.rules).toEqual([
            { from: 'Talenco', to: 'Talinko' },
            { from: 'Makila', to: 'Mäkelä' },
            { from: 'mai transcribe', to: 'MAI-Transcribe' },
        ]);
        expect(c.hints).toEqual(['Talinko', 'Mäkelä', 'MAI-Transcribe']);
    });

    it('the first rule for a word wins; a rule that changes nothing is dropped', () => {
        expect(rules(['Talenco -> Talinko', 'talenco -> Other', 'Same -> Same', 'talinko -> Talinko'])).toEqual([
            { from: 'Talenco', to: 'Talinko' },
            { from: 'talinko', to: 'Talinko' },
        ]);
    });
});

describe('transcript corrections: applying them', () => {
    it('replaces whole words, ignoring case, with the right side as typed', () => {
        expect(correctText('The talenco engine. TALENCO said so; Talenco-built.', rules(['Talenco -> Talinko']))).toBe('The Talinko engine. Talinko said so; Talinko-built.');
    });

    it('leaves a word inside a longer word alone, in any script', () => {
        const r = rules(['Makila -> Mäkelä', 'ab -> XY']);
        expect(correctText('Makilan ja Makilassa, but Makila.', r)).toBe('Makilan ja Makilassa, but Mäkelä.');
        expect(correctText('äb abä ab 2ab ab2', r)).toBe('äb abä XY 2ab ab2');
    });

    it('matches phrases across any spacing, longest first, and never chains', () => {
        expect(correctText('the bolivia  power project', rules(['bolivia -> Bolivia', 'bolivia power -> Bolivia Power'])) ).toBe('the Bolivia Power project');
        expect(correctText('A then B', rules(['A -> B', 'B -> C']))).toBe('B then C');
    });

    it('treats the left side literally, not as a pattern', () => {
        expect(correctText('cost (est.) and costs', rules(['(est.) -> (estimate)']))).toBe('cost (estimate) and costs');
        expect(correctText('a.b axb', rules(['a.b -> AB']))).toBe('AB axb');
    });

    it('every case-insensitive match is replaced, whatever its case folding, and the right side keeps its own spacing', () => {
        expect(correctText('ς and Σ', rules(['σ -> sigma']))).toBe('sigma and sigma');
        expect(correctText('\u017Fun', rules(['sun -> Sun']))).toBe('Sun');
        expect(correctText('code', rules(['code -> A  B']))).toBe('A  B');
        expect(correctText('cost', rules(['cost -> $1 $& fee']))).toBe('$1 $& fee');
    });

    it('matches accented letters in either Unicode form, and leaves unmatched text exactly as it was', () => {
        const decomposed = 'Ma\u0308kela\u0308';
        expect(correctText(`at ${decomposed}`, rules(['Mäkelä -> WRT']))).toBe('at WRT');
        expect(correctText('at Makila', rules([`Makila -> ${decomposed}`]))).toBe('at Mäkelä');
        expect(correctText(decomposed, rules(['Talenco -> Talinko']))).toBe(decomposed);
    });

    it('changes what was said but not the speaker label, and gives the same lines back when nothing changes', () => {
        const lines: TranscriptLine[] = [{ at: 0, speaker: 'Talenco', text: 'Talenco is late' }, { at: 5, speaker: 'Speaker 2', text: 'yes' }];
        const out = correctLines(lines, rules(['Talenco -> Talinko']));
        expect(out).toEqual([{ at: 0, speaker: 'Talenco', text: 'Talinko is late' }, { at: 5, speaker: 'Speaker 2', text: 'yes' }]);
        expect(out[1]).toBe(lines[1]);
        expect(lines[0].text).toBe('Talenco is late');
        expect(correctLines(lines, [])).toBe(lines);
        expect(correctLines(lines, rules(['Absent -> Here']))).toBe(lines);
        expect(correctLines(lines, rules(['just a hint']))).toBe(lines);
    });
});

describe('transcript corrections: the step before generation', () => {
    type Naming = { nameSpeakers(lines: TranscriptLine[], signal: AbortSignal): Promise<TranscriptLine[]> };
    const run = (settings: object, lines: TranscriptLine[]) => {
        const fake = { deps: {}, plugin: { settings }, checkEgress: () => Promise.resolve({ ok: false, error: 'no-consent' }), rememberPeople: () => Promise.resolve() };
        return (ProcessingRuntime.prototype as unknown as Naming).nameSpeakers.call(fake, lines, new AbortController().signal);
    };
    const lines: TranscriptLine[] = [{ at: 0, speaker: 'Speaker 1', text: 'Talenco is late' }, { at: 4, speaker: 'Speaker 2', text: 'yes' }];

    it('hands corrected lines on, with naming off and when naming fails open', async () => {
        const list = { meetingTranscriptCorrections: ['Talenco -> Talinko'], meetingMyNames: [], meetingKnownPeople: [] };
        expect((await run({ ...list, meetingNameSpeakers: false }, lines))[0].text).toBe('Talinko is late');
        expect((await run({ ...list, meetingNameSpeakers: true }, lines))[0].text).toBe('Talinko is late');
    });

    it('an empty list hands back the very same lines', async () => {
        expect(await run({ meetingTranscriptCorrections: [], meetingMyNames: [], meetingKnownPeople: [], meetingNameSpeakers: false }, lines)).toBe(lines);
    });
});

describe('transcript corrections: settings and the phrase list', () => {
    it('defaults to empty and a stored value that is not a list of strings is reset', () => {
        expect(DEFAULT_SETTINGS.meetingTranscriptCorrections).toEqual([]);
        const bad = migrateOldSettings({ meetingTranscriptCorrections: 'Talenco -> Talinko' } as never) as { meetingTranscriptCorrections: unknown };
        expect(bad.meetingTranscriptCorrections).toEqual([]);
        const kept = migrateOldSettings({ meetingTranscriptCorrections: ['Talenco -> Talinko'] } as never) as { meetingTranscriptCorrections: unknown };
        expect(kept.meetingTranscriptCorrections).toEqual(['Talenco -> Talinko']);
    });

    it('an empty list leaves the phrase terms exactly as they were', () => {
        const people = ['Thorsten'];
        const on = phraseNames({ meetingNameSpeakers: true, meetingKnownPeople: people, meetingTranscriptCorrections: [] });
        expect(on).toBe(people);
        expect(phraseNames({ meetingNameSpeakers: false, meetingKnownPeople: people, meetingTranscriptCorrections: [] })).toEqual([]);
    });

    it('correction spellings join the phrase terms, whether or not speakers are named', () => {
        const list = ['Talenco -> Talinko', 'Mäkelä'];
        expect(phraseNames({ meetingNameSpeakers: true, meetingKnownPeople: ['Thorsten'], meetingTranscriptCorrections: list })).toEqual(['Thorsten', 'Talinko', 'Mäkelä']);
        expect(phraseNames({ meetingNameSpeakers: false, meetingKnownPeople: ['Thorsten'], meetingTranscriptCorrections: list })).toEqual(['Talinko', 'Mäkelä']);
    });
});
