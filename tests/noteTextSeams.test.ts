/**
 * Where the text of a note reaches a model or an index, and what happens to `aio-attendees` there (the names of the notes about the people at a
 * meeting). Three classes: through `toModelText` (the property is removed), writes back (the text is the note's own, so it is kept whole), verbatim
 * (reads the opening properties as structure, never as prose for a model). A new reader of note text must be classified here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { toModelText } from '../src/utils/excalidrawContent';
import { buildTeamCopy } from '../src/services/meetingPipeline/teamCopy';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';

const THROUGH = [
    'src/main.ts', 'src/services/aiWorkspaces/contextPack.ts', 'src/services/audioNarration/audioNarrationService.ts', 'src/services/canvas/clusterBoard.ts',
    'src/services/chat/presentationSourceService.ts', 'src/services/chat/projectService.ts', 'src/services/contentExtractionService.ts',
    'src/services/multiSource/multiSourceOrchestrator.ts', 'src/services/presentationIr/outlineSourceText.ts', 'src/ui/chat/FreeChatModeHandler.ts', 'src/ui/modals/RelatedNotesModal.ts', 'src/ui/views/RelatedNotesView.ts',
    'src/utils/excalidrawContent.ts',
];
/** Text that is written back to the note: the property stays, because the note is its own. */
const WRITES_BACK = ['src/services/rhythm/attendeeLinks.ts', 'src/services/rhythm/raiseTopic.ts', 'src/services/meetingPipeline/meetingNoteFormat.ts'];
/** Read as structure through the metadata cache or the allow-listed keys: names of linked notes are links, not text. */
const VERBATIM = ['src/services/rhythm/personMeetings.ts', 'src/services/agentIndex/agentIndexProjection.ts'];

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p.replace(/\\/g, '/')] : []; });
}

describe('every reader that feeds note text to a model goes through toModelText', () => {
    it('the list of files that call it is the list in this test', () => {
        const callers = sources('src').filter((p) => /\btoModelText\(/.test(readFileSync(p, 'utf8'))).sort();
        expect(callers).toEqual([...THROUGH].sort());
    });
    it('the other classes are files that exist', () => {
        for (const p of [...WRITES_BACK, ...VERBATIM]) expect(statSync(p).isFile()).toBe(true);
    });
});

const NOTE = '---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\naio-attendees:\n  - "[[5 People/Anna Berg]]"\n  - "[[5 People/Ben Olsen]]"\nrecorded: 2026-12-16\n---\n# Budget\n\nThe aio-attendees list in the text stays.\n';

describe('toModelText and the attendees property', () => {
    it('removes it from the opening properties, and nothing else', () => {
        const out = toModelText(NOTE);
        expect(out).not.toContain('Anna Berg');
        expect(out).toBe('---\naio-meeting-id: 11111111-2222-4333-8444-555555555555\naio-note-type: meeting\nrecorded: 2026-12-16\n---\n# Budget\n\nThe aio-attendees list in the text stays.\n');
    });
    it('a note without it comes back as the same string, also when the words are in the body', () => {
        const plain = '---\nrecorded: 2026-12-16\n---\nThe aio-attendees list in the text stays.\n';
        expect(toModelText(plain)).toBe(plain);
        const none = '# Plain\n';
        expect(toModelText(none)).toBe(none);
    });
    it('a property further down in a body that only looks like properties is not touched', () => {
        const body = '# Title\n\n---\naio-attendees:\n  - x\n---\n';
        expect(toModelText(body)).toBe(body);
    });
    it('a note whose property is the only one leaves no empty block', () => {
        expect(toModelText('---\naio-attendees:\n  - "[[A]]"\n---\nBody\n')).toBe('Body\n');
    });
});

describe('what leaves the note for people', () => {
    it('Copy for the team does not contain the property', () => {
        expect(buildTeamCopy(NOTE, ['Louis'], false)).not.toContain('Anna Berg');
    });
    it('the Word export does not contain it', () => {
        const r = parseMeetingDocument(NOTE, { kind: 'meeting', basename: 'Budget', myNames: ['Louis'] });
        expect(JSON.stringify(r)).not.toContain('Anna Berg');
    });
});
