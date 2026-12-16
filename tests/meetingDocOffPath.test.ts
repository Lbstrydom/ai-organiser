/**
 * With documents off, the writer is byte-identical to the code before the feature (3c46c12e), also for a note that already holds a
 * documents block. The fixture was written by that code's `planWrite` and `replaceOwnedBlocks` over the same cases.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { planWrite, replaceOwnedBlocks } from '../src/services/meetingPipeline/meetingNoteWriter';
import { meetingDocumentsOn } from '../src/services/plaudImport/plaudGate';
import { NOTES, ID, content, options } from './helpers/meetingDocOffCases';

const golden = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/meetingDocOffPath.golden.json'), 'utf8')) as Record<string, unknown>;

describe('meeting documents: off', () => {
    it.each(Object.keys(NOTES))('writes %s as before', (name) => {
        const plan = planWrite(NOTES[name], { meetingId: ID, kind: 'meeting' }, content(), options('w1'));
        const second = planWrite(NOTES.untouched, { meetingId: ID, kind: 'meeting' }, { ...content(), title: 'Other' }, options('w2'));
        const replaced = plan.kind === 'write' && second.kind === 'write' ? replaceOwnedBlocks(plan.text, second.text) : null;
        expect({ plan, replaced }).toEqual(golden[name]);
    });

    it('is off by default', () => {
        expect(DEFAULT_SETTINGS.meetingDocuments).toBe(false);
        expect(meetingDocumentsOn(DEFAULT_SETTINGS)).toBe(false);
    });
});
