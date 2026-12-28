import { describe, it, expect } from 'vitest';
import { linksByPath } from '../src/services/filing/filingContext';
import { buildNoteLink, taskNoteLink } from '../src/services/filing/noteLink';

const path = '0 Inbox/Weekly meeting.md';
const sent = (link: string) => [{ tasks: [{ state: 'exported', wire: { notes: `From meeting: Weekly\n${link}` } }] }];
const made = (filingOn: boolean) => taskNoteLink({ linkOn: true, filingOn, vaultName: 'Test', meetingId: '00000000-0000-0000-0000-000000000000', path })!;

describe('whether moving a note breaks a link a task carries', () => {
    it('does for a link by path', () => {
        expect(linksByPath(sent(made(false)), path)).toBe(true);
    });

    it('does not for a link by the meeting id, a link to another note, or no record', () => {
        expect(linksByPath(sent(made(true)), path)).toBe(false);
        expect(linksByPath(sent(buildNoteLink('Test', 'x')), path)).toBe(false);
        expect(linksByPath(sent(made(false)), '1 Projects/Weekly meeting.md')).toBe(false);
        expect(linksByPath([{ tasks: [{}] }], path)).toBe(false);
        // Approved and never handed over: no link exists yet
        expect(linksByPath([{ tasks: [{ state: 'approved', wire: { notes: made(false) } }] }], path)).toBe(false);
    });
});
