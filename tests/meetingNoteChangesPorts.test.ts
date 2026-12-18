/** The model port of "Tell this note what changed": its output budget fits the largest reply the caps allow, and a cut-off reply is an error. */
import { describe, expect, it, vi } from 'vitest';

const calls: Array<{ maxTokens?: number }> = [];
let reply: { success: boolean; content?: string; truncated?: boolean } = { success: true, content: '{}' };
vi.mock('../src/services/llmFacade', () => ({
    pluginContext: () => ({}),
    summarizeText: async (_c: unknown, _p: string, o: { maxTokens?: number }) => { calls.push(o); return reply; },
}));

import { err, ok } from '../src/core/result';
import { noteChangesPorts } from '../src/services/meetingPipeline/noteChanges/noteChangesPorts';
import { CHANGES_INCOMPLETE, CHANGES_READ_FAILED } from '../src/services/meetingPipeline/noteChanges/noteChangesService';
import { CHANGES_MAX, CHANGE_CHARS, CHARS_PER_TOKEN, JSON_CHARS, NOTES_MAX, NOTE_CHARS, OUTPUT_BUDGET, REPLY_MAX_CHARS, fitFor } from '../src/services/meetingPipeline/noteChanges/readChanges';

const ports = noteChangesPorts({ settings: { meetingMyNames: [] } } as never, { processing: {}, names: {}, actions: {} } as never);
const signal = new AbortController().signal;

describe('the model port (M3)', () => {
    it('asks with a budget sized to the bounded batch', async () => {
        await ports.ask('prompt', signal, OUTPUT_BUDGET);
        expect(calls[0].maxTokens).toBe(OUTPUT_BUDGET);
        // The budget is the longest reply the caps allow at two characters a token, and fitFor asks for exactly it when the model has room.
        expect(OUTPUT_BUDGET).toBe(Math.ceil(REPLY_MAX_CHARS / CHARS_PER_TOKEN));
        expect(REPLY_MAX_CHARS).toBe(CHANGES_MAX * CHANGE_CHARS + NOTES_MAX * NOTE_CHARS + JSON_CHARS);
        expect(fitFor(OUTPUT_BUDGET)?.maxTokens).toBe(OUTPUT_BUDGET);
    });

    it('a reply cut off at the limit is incomplete, never a reading', async () => {
        reply = { success: true, content: '{"changes": [{"kind": "done", "action": "aaa', truncated: true };
        expect(await ports.ask('prompt', signal, OUTPUT_BUDGET)).toEqual(err(CHANGES_INCOMPLETE));
        reply = { success: false, error: 'cut', truncated: true } as typeof reply;
        expect(await ports.ask('prompt', signal, OUTPUT_BUDGET)).toEqual(err(CHANGES_INCOMPLETE));
        reply = { success: false };
        expect(await ports.ask('prompt', signal, OUTPUT_BUDGET)).toEqual(err(CHANGES_READ_FAILED));
        reply = { success: true, content: '{}' };
        expect(await ports.ask('prompt', signal, OUTPUT_BUDGET)).toEqual(ok('{}'));
    });
});
