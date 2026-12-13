import type { LabelledTimedTranscript, TimedSegment } from '../../src/services/transcriptTypes';

export function labelled(segments: Array<{ text: string; speaker?: string; id?: number }>): LabelledTimedTranscript {
    return {
        text: segments.map((s) => s.text).join(' '),
        segments: segments.map((s, i) => ({
            startMs: i * 1000,
            endMs: (i + 1) * 1000,
            text: s.text,
            id: s.id,
            speaker: s.speaker,
        })),
        timestampSource: 'whisper-verbose-json',
        languageCode: 'en',
        speakers: [],
    };
}

export function segment(startMs: number, endMs: number, text: string, id?: number): TimedSegment {
    return id === undefined ? { startMs, endMs, text } : { startMs, endMs, text, id };
}
