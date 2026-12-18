/**
 * The glance marker of a brief note names its layout BEFORE `write=`: `<!-- aio:meeting-glance layout=brief write=<id> -->`. Every
 * reader of the marker matches either its start (`<!-- aio:meeting-glance`) or its end (` write=<id> -->`), so the note's owned block,
 * the "already written" check, the rename after the first write, the names publication, the spelling fix and the Word export read both
 * shapes alike. The red control puts the attribute after `write=` and shows the write-id readers miss it. The meeting is invented.
 */
import { describe, expect, it } from 'vitest';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { TASKS_BLOCK } from '../src/services/meetingPipeline/meetingDocs/taskBlock';
import { putOwned } from '../src/services/meetingPipeline/meetingDocs/ownedBlock';
import { GLANCE_CLOSE, GLANCE_OPEN, glanceMarkerHasWrite, glanceOpenLine, layoutEvidence, renderClassicGlance } from '../src/services/meetingPipeline/meetingNoteFormat';
import { blockSpan, planWrite, replaceOwnedBlocks } from '../src/services/meetingPipeline/meetingNoteWriter';
import { correctNoteText } from '../src/services/meetingPipeline/noteSpelling';

const ID = '00000001-1111-4111-8111-111111111111';
const OLD = `${GLANCE_OPEN} write=w1 -->`;
const NEW = `${GLANCE_OPEN} layout=brief write=w1 -->`;
const AFTER = `${GLANCE_OPEN} write=w1 layout=brief -->`;
const note = (marker: string): string => `---
aio-meeting-id: ${ID}
aio-note-type: meeting
aio-actions: pending
---

# Garden party

${marker}
## At a glance

The party is in the gardn.
${GLANCE_CLOSE}

## Actions

### Anna
- [ ] Order the hedge plants ^aio-faxkqv

<!-- aio:meeting-minutes -->
## Detailed minutes

- The gardn party (00:40)
<!-- /aio:meeting-minutes -->
`;
/** A reading made from a note with its marker line put back to the old shape, so the two can be compared byte for byte. */
const asOld = (text: string, marker: string): string => text.split(marker).join(OLD);

/** What each reader of the marker makes of a note. */
function readers(text: string, marker: string) {
    const span = blockSpan(text, GLANCE_OPEN, GLANCE_CLOSE);
    const plan = planWrite(text, { meetingId: ID, kind: 'meeting' }, {} as never, { writeId: 'w1', myNames: [] });
    const fresh = renderClassicGlance({ keyFacts: [], options: [], nextSteps: [], purpose: 'Plan it' }, 'w2');
    const replaced = replaceOwnedBlocks(text, fresh);
    const spelled = correctNoteText(text, [{ from: 'gardn', to: 'garden' }], null);
    const doc = parseMeetingDocument(text, { kind: 'meeting', basename: 'Garden party', myNames: ['Anna'] });
    const block = `${TASKS_BLOCK.open}\n${TASKS_BLOCK.heading}\n${TASKS_BLOCK.close}`;
    return {
        span: span === null ? null : text.slice(span.start, span.end).slice(marker.length),
        already: plan.kind,
        renamed: glanceMarkerHasWrite(text, 'w1'),
        named: text.includes(' write=w1 -->'),
        replaced,
        spelled: spelled.ok ? asOld(spelled.value.text, marker) : spelled.error,
        document: doc.ok ? doc.value.sections : doc.error,
        placed: asOld(putOwned(TASKS_BLOCK, text, block), marker),
    };
}

describe('the glance marker in both shapes', () => {
    it('is written with the layout before write=', () => {
        expect(glanceOpenLine('w1')).toBe(OLD);
        expect(glanceOpenLine('w1', 'brief')).toBe(NEW);
        expect(renderClassicGlance({ keyFacts: [], options: [], nextSteps: [] }, 'w1').split('\n')[0]).toBe(OLD);
    });
    it('reads the same through every reader', () => {
        const old = readers(note(OLD), OLD);
        const fresh = readers(note(NEW), NEW);
        expect(old.already).toBe('already');
        expect(old.renamed && old.named).toBe(true);
        expect(old.spelled).toContain('The party is in the garden.');
        expect(old.replaced).toContain('> [!aio-purpose] Purpose');
        expect(Array.isArray(old.document) && old.document.map((x) => x.id)).toEqual(['glance', 'actions', 'minutes']);
        // Without aio-layout: brief a brief marker leaves the layout unclear, and the spelling fix (a write) refuses it; with the
        // property it reads the same as the old shape
        expect(fresh.spelled).toBe('meeting-note-layout-unclear');
        const keyed = note(NEW).replace('aio-actions: pending\n', 'aio-actions: pending\naio-layout: brief\n');
        const spelled = correctNoteText(keyed, [{ from: 'gardn', to: 'garden' }], null);
        expect(spelled.ok && asOld(spelled.value.text, NEW).replace('aio-layout: brief\n', '')).toBe(old.spelled);
        expect({ ...fresh, spelled: old.spelled }).toEqual(old);
    });
    it('is evidence of the brief layout only in the new shape, and only outside fenced code', () => {
        expect(layoutEvidence(note(OLD))).toBe('classic');
        expect(layoutEvidence(note(NEW))).toBe('brief');
        expect(layoutEvidence(note(NEW).replace(/\n/g, '\r\n'))).toBe('brief');
        expect(layoutEvidence(note(OLD).replace('# Garden party\n', `# Garden party\n\n\`\`\`\n${NEW}\n\`\`\`\n`))).toBe('classic');
        expect(layoutEvidence(note(AFTER))).toBe('classic');
    });
    it('red control: the attribute after write= breaks the write-id readers', () => {
        const after = readers(note(AFTER), AFTER);
        expect(after.renamed).toBe(false);
        expect(after.named).toBe(false);
        expect(after.already).not.toBe('already');
    });
});
