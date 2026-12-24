/** A picture dropped into a meeting note does not go out unseen: a document to send has no pictures, and names no file as if it were a text. */
import { expect, it } from 'vitest';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { buildTeamCopy } from '../src/services/meetingPipeline/teamCopy';

const NOTE = `---
aio-meeting-id: 3f2a9c10-1111-4222-8333-444455556666
aio-note-type: meeting
---
# Garden

![[above.png]]

<!-- aio:meeting-glance write=w1 -->
> [!summary] In short
> A garden.

![[inside.png]]
<!-- /aio:meeting-glance -->

## Actions
**Me (Robin)**
- [ ] Order the plants ^aio-aaaaaa
![[among actions.png]]
`;

it('neither the document nor the copy for the team carries a dropped picture', () => {
    const doc = parseMeetingDocument(NOTE, { kind: 'meeting', basename: 'Garden', myNames: ['Robin'] });
    expect(JSON.stringify(doc)).toContain('Order the plants');
    expect(JSON.stringify(doc)).not.toMatch(/\.png/);
    const team = buildTeamCopy(NOTE, ['Robin'], false);
    expect(team.plain).toContain('Order the plants');
    expect(team.plain + team.html).not.toMatch(/\.png/);
});
