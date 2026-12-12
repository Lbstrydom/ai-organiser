import { describe, it, expect } from 'vitest';
import { guessRecordingKind, parseDurationSec, refineRecordingKind } from '../src/services/plaudImport/plaudTypes';

describe('recording kinds', () => {
    it('parses the durations the CLI prints', () => {
        expect(parseDurationSec('13m02s')).toBe(782);
        expect(parseDurationSec('1h02m10s')).toBe(3730);
        expect(parseDurationSec('45s')).toBe(45);
        expect(parseDurationSec('')).toBeNull();
        expect(parseDurationSec('soon')).toBeNull();
    });

    it('guesses a voice note under five minutes, a meeting otherwise or when unknown', () => {
        expect(guessRecordingKind('4m59s')).toBe('voice');
        expect(guessRecordingKind('5m00s')).toBe('meeting');
        expect(guessRecordingKind('nonsense')).toBe('meeting');
    });

    it('refines only a guessed kind, never a chosen one', () => {
        expect(refineRecordingKind('voice', 'guessed', 2, 200)).toBe('meeting');
        expect(refineRecordingKind('meeting', 'guessed', 1, 600)).toBe('voice');
        expect(refineRecordingKind('meeting', 'guessed', 1, 3600)).toBe('meeting');
        expect(refineRecordingKind('voice', 'chosen', 3, 200)).toBe('voice');
        expect(refineRecordingKind('meeting', 'chosen', 1, 60)).toBe('meeting');
    });
});
