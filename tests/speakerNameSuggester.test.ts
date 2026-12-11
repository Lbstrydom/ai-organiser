/**
 * Voice memory phase 1: name suggestions from the conversation.
 * Grounding is deterministic: a suggestion survives only if its quote is
 * present verbatim near the stated time and contains the name.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const summarizeMock = vi.fn();
vi.mock('../src/services/llmFacade', () => ({
    summarizeText: (...args: unknown[]) => summarizeMock(...args),
    pluginContext: (p: unknown) => p,
}));
vi.mock('../src/utils/busyIndicator', () => ({
    withBusyIndicator: async (_p: unknown, fn: () => Promise<unknown>) => fn(),
}));

import {
    groundSuggestions,
    parseSuggestionPayload,
    selectPromptUtterances,
    isAcousticProvider,
    suggestSpeakerNames,
    collectSpeakerHints,
} from '../src/services/speakerNames/speakerNameSuggester';
import { buildSpeakerNamePrompt } from '../src/services/speakerNames/speakerNamePrompt';
import type { LabelledTimedTranscript } from '../src/services/transcriptTypes';
import type AIOrganiserPlugin from '../src/main';

function labelled(): LabelledTimedTranscript {
    const segments = [
        { startMs: 1_000, endMs: 4_000, text: 'Good morning everyone, let us start.', speaker: 'Speaker 1' },
        { startMs: 5_000, endMs: 9_000, text: "Hi, I'm Anna and I lead the budget work.", speaker: 'Speaker 2' },
        { startMs: 10_000, endMs: 13_000, text: 'Thanks, Anna. Mikko, can you go next?', speaker: 'Speaker 1' },
        { startMs: 14_000, endMs: 18_000, text: 'Sure, two points from my side.', speaker: 'Speaker 3' },
    ];
    return {
        text: segments.map((s) => s.text).join(' '),
        segments,
        timestampSource: 'whisper-verbose-json',
        languageCode: 'en',
        speakers: ['Speaker 1', 'Speaker 2', 'Speaker 3'],
    };
}

function plugin(enabled: boolean): AIOrganiserPlugin {
    return { settings: { suggestSpeakerNamesFromConversation: enabled } } as unknown as AIOrganiserPlugin;
}

beforeEach(() => { summarizeMock.mockReset(); });

describe('groundSuggestions', () => {
    const good = { label: 'Speaker 2', name: 'Anna', basis: 'self-introduced', quote: "Hi, I'm Anna", atMs: 5_000 };

    it('keeps a suggestion whose quote is verbatim, near the time, and contains the name', () => {
        const out = groundSuggestions([good], labelled());
        expect(out).toEqual([{ label: 'Speaker 2', name: 'Anna', basis: 'self-introduced', quote: "Hi, I'm Anna", atMs: 5_000 }]);
    });

    it('drops a quote that is not in the transcript', () => {
        expect(groundSuggestions([{ ...good, quote: 'Hello, my name is Anna' }], labelled())).toEqual([]);
    });

    it('drops a quote that is real but far from the reported time', () => {
        expect(groundSuggestions([{ ...good, atMs: 600_000 }], labelled())).toEqual([]);
    });

    it('drops a quote that does not contain the name', () => {
        expect(groundSuggestions([{ ...good, name: 'Mikko' }], labelled())).toEqual([]);
    });

    it('drops an unknown label, a bad basis and non-string fields without throwing', () => {
        const bad = [
            { ...good, label: 'Speaker 9' },
            { ...good, basis: 'guess' },
            { ...good, name: 42 },
            { ...good, atMs: 'soon' },
            null,
            'x',
        ] as unknown as Array<Record<string, unknown>>;
        expect(groundSuggestions(bad.filter(Boolean) as never, labelled())).toEqual([]);
    });

    it('drops both entries when two labels claim the same name', () => {
        const a = { ...good };
        const b = { label: 'Speaker 3', name: 'Anna', basis: 'addressed', quote: 'Thanks, Anna', atMs: 10_000 };
        expect(groundSuggestions([a, b], labelled())).toEqual([]);
    });

    it('drops both entries when one label gets two names', () => {
        const l = labelled();
        l.segments.push({ startMs: 20_000, endMs: 22_000, text: "Actually I'm Anni, sorry.", speaker: 'Speaker 2' });
        const second = { label: 'Speaker 2', name: 'Anni', basis: 'self-introduced', quote: "I'm Anni", atMs: 20_000 };
        expect(groundSuggestions([{ ...good }, second], l)).toEqual([]);
    });

    it('rejects "Thanks, Anna" as a self-introduction even from the label that said it', () => {
        const thanks = { label: 'Speaker 1', name: 'Anna', basis: 'self-introduced', quote: 'Thanks, Anna', atMs: 10_000 };
        expect(groundSuggestions([thanks], labelled())).toEqual([]);
    });

    it('rejects the referred basis (a name said about someone) entirely', () => {
        const ref = { label: 'Speaker 3', name: 'Anna', basis: 'referred', quote: 'Thanks, Anna', atMs: 10_000 };
        expect(groundSuggestions([ref], labelled())).toEqual([]);
    });

    it('rejects a self-introduction attributed to a label that did not say it', () => {
        expect(groundSuggestions([{ ...good, label: 'Speaker 1' }], labelled())).toEqual([]);
    });

    it('rejects an addressed name given to a speaker who is not next', () => {
        const wrong = { label: 'Speaker 2', name: 'Mikko', basis: 'addressed', quote: 'Mikko, can you go next', atMs: 10_000 };
        expect(groundSuggestions([wrong], labelled())).toEqual([]);
    });

    it('rejects an addressed name when the quoter is the label', () => {
        const self = { label: 'Speaker 1', name: 'Anna', basis: 'addressed', quote: 'Thanks, Anna', atMs: 10_000 };
        expect(groundSuggestions([self], labelled())).toEqual([]);
    });

    it('applies the addressed rule: the name goes to the NEXT speaker', () => {
        const next = { label: 'Speaker 3', name: 'Mikko', basis: 'addressed', quote: 'Mikko, can you go next', atMs: 10_000 };
        expect(groundSuggestions([next], labelled())).toHaveLength(1);
    });
});

describe('parseSuggestionPayload', () => {
    it('reads JSON wrapped in a code fence or prose', () => {
        const raw = 'Here you go:\n```json\n{"suggestions":[{"label":"Speaker 2","name":"Anna"}]}\n```';
        expect(parseSuggestionPayload(raw)).toHaveLength(1);
    });
    it('returns null for garbage, a missing array and truncated JSON', () => {
        expect(parseSuggestionPayload('no json here')).toBeNull();
        expect(parseSuggestionPayload('{"other":1}')).toBeNull();
        expect(parseSuggestionPayload('{"suggestions":[{"label":"Speaker')).toBeNull();
    });
    it('keeps valid rows when others are null or primitives', () => {
        const raw = '{"suggestions":[null,1,"x",[],{"label":"Speaker 2","name":"Anna"}]}';
        expect(parseSuggestionPayload(raw)).toEqual([{ label: 'Speaker 2', name: 'Anna' }]);
    });
});

describe('selectPromptUtterances and the prompt', () => {
    it('includes opening lines, caps the size, and skips empty text', () => {
        const l = labelled();
        l.segments.push({ startMs: 20_000, endMs: 21_000, text: '   ', speaker: 'Speaker 1' });
        const picked = selectPromptUtterances(l, []);
        expect(picked.length).toBe(4);
        expect(picked.every((u) => u.text.trim().length > 0)).toBe(true);
    });

    it('keeps the short reply after a name so the next speaker is visible', () => {
        const l = labelled();
        l.segments = [
            { startMs: 400_000, endMs: 401_000, text: 'Mikko, can you go next?', speaker: 'Speaker 1' },
            { startMs: 402_000, endMs: 403_000, text: 'ok.', speaker: 'Speaker 2' },
            { startMs: 404_000, endMs: 405_000, text: 'Budget estimates are ready.', speaker: 'Speaker 3' },
        ];
        const picked = selectPromptUtterances(l, []);
        expect(picked.map((u) => u.text)).toContain('ok.');
    });

    it('builds an XML prompt that states the next-speaker rule and the no-guess rule', () => {
        const prompt = buildSpeakerNamePrompt(selectPromptUtterances(labelled(), ['Anna']), ['Speaker 1'], ['Anna']);
        expect(prompt).toContain('<task>');
        expect(prompt).toContain('<requirements>');
        expect(prompt).toContain('<output_format>');
        expect(prompt).toMatch(/NEXT speaker/);
        expect(prompt).toMatch(/Never guess/);
        expect(prompt).toContain('Known participants: Anna');
    });
});

describe('isAcousticProvider', () => {
    it('is true only for the diarization lanes', () => {
        expect(isAcousticProvider('deepgram')).toBe(true);
        expect(isAcousticProvider('azure-speech')).toBe(true);
        expect(isAcousticProvider('whisper')).toBe(false);
        expect(isAcousticProvider(undefined)).toBe(false);
    });
});

describe('suggestSpeakerNames', () => {
    it('returns grounded suggestions from the model reply', async () => {
        summarizeMock.mockResolvedValue({
            success: true,
            content: '{"suggestions":[{"label":"Speaker 2","name":"Anna","basis":"self-introduced","quote":"Hi, I\'m Anna","atMs":5000},{"label":"Speaker 3","name":"Zed","basis":"referred","quote":"Zed here","atMs":14000}]}',
        });
        const r = await suggestSpeakerNames(plugin(true), labelled(), []);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value.map((s) => s.name)).toEqual(['Anna']);
    });

    it('returns an err Result (never throws) when the model call fails or throws', async () => {
        summarizeMock.mockResolvedValue({ success: false, error: 'boom' });
        expect((await suggestSpeakerNames(plugin(true), labelled(), [])).ok).toBe(false);
    });

    it('returns err (not an empty success) for a truncated reply', async () => {
        summarizeMock.mockResolvedValue({ success: true, content: '{"suggestions":[{"label":"Speaker 2","na' });
        const r = await suggestSpeakerNames(plugin(true), labelled(), []);
        expect(r).toEqual({ ok: false, error: 'unparseable-response' });
    });

    it('survives a null row mixed with a valid one end to end', async () => {
        summarizeMock.mockResolvedValue({
            success: true,
            content: '{"suggestions":[null,{"label":"Speaker 2","name":"Anna","basis":"self-introduced","quote":"Hi, I\'m Anna","atMs":5000}]}',
        });
        const r = await suggestSpeakerNames(plugin(true), labelled(), []);
        expect(r.ok && r.value.map((x) => x.name)).toEqual(['Anna']);
    });

    it('scales the output budget with the speaker count', async () => {
        summarizeMock.mockResolvedValue({ success: true, content: '{"suggestions":[]}' });
        await suggestSpeakerNames(plugin(true), labelled(), []);
        const opts = summarizeMock.mock.calls[0][2] as { maxTokens: number };
        expect(opts.maxTokens).toBe(512 + 160 * 3);
    });

    it('returns an err Result when the model call rejects', async () => {
        summarizeMock.mockImplementation(async () => { throw new Error('network'); });
        const r = await suggestSpeakerNames(plugin(true), labelled(), []);
        expect(r).toEqual({ ok: false, error: 'network' });
    });

    it('makes no call for fewer than two speakers', async () => {
        const one = { ...labelled(), speakers: ['Speaker 1'] };
        const r = await suggestSpeakerNames(plugin(true), one, []);
        expect(r).toEqual({ ok: true, value: [] });
        expect(summarizeMock).not.toHaveBeenCalled();
    });
});

describe('collectSpeakerHints', () => {
    const reply = {
        success: true,
        content: '{"suggestions":[{"label":"Speaker 2","name":"Anna","basis":"self-introduced","quote":"Hi, I\'m Anna","atMs":5000}]}',
    };

    it('builds hints keyed by label when on and acoustic', async () => {
        summarizeMock.mockResolvedValue(reply);
        const hints = await collectSpeakerHints(plugin(true), 'azure-speech', labelled(), []);
        expect(hints).toEqual({ 'Speaker 2': { name: 'Anna', quote: "Hi, I'm Anna", atMs: 5_000, source: 'conversation' } });
    });

    it('returns {} and makes NO model call when the setting is off', async () => {
        expect(await collectSpeakerHints(plugin(false), 'deepgram', labelled(), [])).toEqual({});
        expect(summarizeMock).not.toHaveBeenCalled();
    });

    it('returns {} and makes NO model call on the Whisper lane', async () => {
        expect(await collectSpeakerHints(plugin(true), 'whisper', labelled(), [])).toEqual({});
        expect(await collectSpeakerHints(plugin(true), undefined, labelled(), [])).toEqual({});
        expect(summarizeMock).not.toHaveBeenCalled();
    });

    it('returns {} when the model call fails', async () => {
        summarizeMock.mockResolvedValue({ success: false, error: 'x' });
        expect(await collectSpeakerHints(plugin(true), 'deepgram', labelled(), [])).toEqual({});
    });
});
