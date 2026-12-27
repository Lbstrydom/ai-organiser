/** To review or done, row by row of the rule, and what a remake may still replace once such a note is marked. */
import { describe, expect, it } from 'vitest';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { appendRevision, emptyLedger, type MeetingActionsLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import { buildReviewModel, type ReviewMeeting, type ScannedMeeting } from '../src/services/meetingPipeline/reviewModel';
import { untouchedActions } from '../src/services/meetingPipeline/remakeActions';

const MEETING = '11111111-2222-4333-8444-000000000001';
const MINE = ['### Owen', '- [ ] Draft the plan ^aio-aaaaaa'];
const THEIRS = ['### Anna', '- [ ] Book the hall ^aio-bbbbbb'];
const note = (lines: string[]): string => ['# Plan', '', '## Actions', '', ...lines, ''].join('\n');
const scanned = (lines: string[], actionsStatus: string, over: Partial<ScannedMeeting> = {}): ScannedMeeting =>
    ({ notePath: 'n.md', title: 'Plan', recorded: '2026-12-15', meetingId: MEETING, voice: false, parsed: parseMeetingActions(note(lines), ['Owen'], false), actionsStatus, ...over });
const of = async (m: ScannedMeeting, ledger: MeetingActionsLedger = emptyLedger(), mayBeMissing = false): Promise<ReviewMeeting> =>
    (await buildReviewModel([m], ledger, [], () => false, mayBeMissing)).meetings[0];

/** A ledger with one decision on the given action, made for other words than the note has now */
const decided = (blockId: string, state: 'dismissed' | 'queued', fingerprint = 'old'): MeetingActionsLedger =>
    appendRevision(emptyLedger(), `${MEETING}#${blockId}`, { fingerprint, text: 'x', decision: state === 'queued' ? 'send' : 'dismiss', state, kind: 'next_action', at: '2026-12-15T10:00:00Z', ...(state === 'queued' ? { exportId: 'e1' } : {}) }, 1);

describe('to review or done', () => {
    it('unreadable actions: to review until the note says reviewed', async () => {
        const blocked = { blocked: 'meeting-actions-heading-twice' };
        expect((await of(scanned(MINE, 'pending', blocked))).done).toBeUndefined();
        expect((await of(scanned(MINE, 'reviewed', blocked))).done).toBe(true);
    });

    it('an open action of the person, or one that did not go as meant, is to review whatever the mark says', async () => {
        for (const status of ['pending', 'reviewed']) {
            expect((await of(scanned(MINE, status))).done).toBeUndefined();
            expect((await of(scanned(MINE, status), decided('aio-aaaaaa', 'queued'))).done).toBeUndefined();
            expect((await of(scanned(MINE, status), decided('aio-aaaaaa', 'dismissed'))).done).toBeUndefined();
            expect((await of(scanned(['### Owen', '- [ ] No id yet'], status))).done).toBeUndefined();
        }
    });

    it('where decisions may be missing, reviewed is taken at its word only for actions nothing is recorded for', async () => {
        expect((await of(scanned(MINE, 'reviewed'), emptyLedger(), true)).done).toBe(true);
        expect((await of(scanned(MINE, 'pending'), emptyLedger(), true)).done).toBeUndefined();
        expect((await of(scanned(MINE, 'reviewed'), decided('aio-aaaaaa', 'queued'), true)).done).toBeUndefined();
        expect((await of(scanned(MINE, 'reviewed'), decided('aio-aaaaaa', 'dismissed'), true)).done).toBeUndefined();
    });

    it('only other people: to review until something is chosen or the note says reviewed', async () => {
        expect(await of(scanned(THEIRS, 'pending'))).toMatchObject({ unchosen: true });
        expect((await of(scanned(THEIRS, 'reviewed'))).done).toBe(true);
        expect((await of(scanned(THEIRS, ''))).done).toBe(true);
        expect((await of(scanned(THEIRS, 'pending'), decided('aio-bbbbbb', 'dismissed'))).done).toBeUndefined();
        expect((await of(scanned(['### Anna', '- [x] Booked ^aio-bbbbbb'], 'pending'))).done).toBe(true);
    });

    it('with an action of the person in the note, their decided one is enough, whatever others have open', async () => {
        expect((await of(scanned(['### Owen', '- [x] Drafted ^aio-aaaaaa', '', ...THEIRS], 'pending'))).done).toBe(true);
    });

    it('a note that never had an action stays open to a remake after it is marked reviewed', () => {
        const empty = (status: string): string => `---\naio-actions: ${status}\n---\n${note(['No actions.'])}`;
        for (const status of ['pending', 'reviewed', '"reviewed"']) expect(untouchedActions(empty(status), ['Owen'], new Set(), [])).not.toBeNull();
        // An information note has no section at all, and may have no record of what was written
        const info = (status: string): string => `---\naio-layout: info\naio-actions: ${status}\n---\n# Talk\n\n## Topics\n\nText.\n`;
        for (const status of ['pending', 'reviewed']) expect(untouchedActions(info(status), ['Owen'], new Set(), null)).toBe('');
        const full = `---\naio-actions: reviewed\n---\n${note(MINE)}`;
        expect(untouchedActions(full, ['Owen'], new Set(), [{ person: 'Owen', line: '- [ ] Draft the plan ^aio-aaaaaa' }])).toBeNull();
    });
});
