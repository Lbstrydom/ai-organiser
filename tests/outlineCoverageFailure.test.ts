/** A failure while looking for what was left out costs the reviewer a hint, never the outline. */
import { expect, it, vi } from 'vitest';

vi.mock('../src/services/presentationIr/outlineCoverage', () => ({ leftOutOf: () => { throw new Error('odd source'); } }));

import { buildStoryboardJudge } from '../src/services/chat/consultantCriticService';

it('the review still runs', async () => {
    const summarizeText = vi.fn(async () => ({ success: true, content: '[]' }));
    const judge = buildStoryboardJudge({ llmService: { summarizeText }, settings: { serviceType: 'cloud', cloudServiceType: 'claude' } } as never, [], { kind: 'summarise' });
    const board = { schemaVersion: 1, thesis: 'T', slides: [{ id: 's1', role: 'insight', action_title: 'The roof leaks', core_message: 'm', evidence_span_ids: [], suggested_visual: 'none', visual_data: { type: 'none' } }] };
    expect((await judge(board as never)).reviewed).toBe(true);
    expect(summarizeText).toHaveBeenCalledTimes(1);
});
