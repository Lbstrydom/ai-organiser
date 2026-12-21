/** The smallest brief request, answer and figure: what the tests of the brief change is all they name. */
import { expect } from 'vitest';
import { buildBrief, isExecBrief, type BriefInput, type BriefReply, type ExecBriefV1, type Row } from '../../src/services/meetingPipeline/execBrief';
import type { Figure } from '../../src/services/meetingPipeline/glanceSections';

export const briefReply = (over: Partial<BriefReply> = {}): BriefReply => ({ bullets: [], worth: [], figures: [], options: [], dropped: 0, ...over });
export const briefInput = (rows: Row[], over: Partial<BriefInput> = {}): BriefInput => ({
    rows, later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Louis'], ...over,
});
export const figure = (label: string, value: string): Figure => ({ label, value, at: '01:00' });
/** The brief made from a request and an answer, which must be one the builder may make; a refusal throws with its code */
export const builtBrief = (i: BriefInput, r: BriefReply | null): ExecBriefV1 => {
    const made = buildBrief(i, r);
    if (!made.ok) throw new Error(made.error);
    expect(isExecBrief(made.value.brief)).toBe(true);
    return made.value.brief;
};
