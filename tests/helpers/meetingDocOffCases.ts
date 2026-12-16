/** Notes and contents for the proof that the writer is byte-identical while documents are off. */
import type { NoteContent } from '../../src/services/meetingPipeline/meetingNoteFormat';

export const ID = '11111111-2222-4333-8444-555555555555';
const block = (extra = ''): string => `<!-- aio:meeting-docs -->
## From the documents

Text copied from files. It was not necessarily said in the meeting.

<!-- aio:meeting-doc v=1 id=0123456789ab talk=0123456789ab sum=0123456789ab -->
### plan.pptx

> [!aio-document] Slide 1
<!-- /aio:meeting-doc -->
<!-- /aio:meeting-docs -->${extra}`;
const head = `---\naio-meeting-id: ${ID}\n---\n# 2026-01-01 09.00\n\n![[a.mp3]]\n`;

export const NOTES: Record<string, string> = {
    untouched: head,
    edited: `${head}\nMy own notes.\n`,
    withBlock: `${head}\n${block()}\n`,
    broken: `${head}\n<!-- aio:meeting-docs -->\nMy own.\n`,
    doubled: `${head}\n${block()}\n\n${block()}\n`,
    withActions: `${head}\n## Actions\n- [ ] mine\n`,
};

export const content = (): NoteContent => ({
    kind: 'meeting', title: 'Regional plan', glance: { purpose: 'Plan', keyFacts: [], options: [], nextSteps: ['Ship'] },
    actions: [{ text: 'Send the deck', owner: 'Anna' }], minutes: '## Minutes\nText',
}) as NoteContent;

export const options = (writeId: string) => {
    let n = 0;
    return { writeId, myNames: ['Louis'], importedHeadings: ['2026-01-01 09.00'], newId: () => `id${(n++).toString(36).padStart(4, '0')}` };
};
