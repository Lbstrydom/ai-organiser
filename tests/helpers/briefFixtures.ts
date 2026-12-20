/** The smallest brief request, answer and figure: what the tests of the brief change is all they name. */
import type { BriefInput, BriefReply, Row } from '../../src/services/meetingPipeline/execBrief';
import type { Figure } from '../../src/services/meetingPipeline/glanceSections';

export const briefReply = (over: Partial<BriefReply> = {}): BriefReply => ({ bullets: [], worth: [], figures: [], options: [], dropped: 0, ...over });
export const briefInput = (rows: Row[], over: Partial<BriefInput> = {}): BriefInput => ({
    rows, later: [], agenda: [], header: { attendees: [], apologies: [], documents: [] }, checks: '', shape: '', reader: ['Louis'], ...over,
});
export const figure = (label: string, value: string): Figure => ({ label, value, at: '01:00' });
