/**
 * Where the text of a note reaches a model or an index, and what happens to `aio-attendees` there (the names of the notes about the people at a
 * meeting). Three classes: through `toModelText` (the property is removed), writes back (the text is the note's own, so it is kept whole), verbatim
 * (reads the opening properties as structure, never as prose for a model). A new reader of note text must be classified here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { toModelText } from '../src/utils/excalidrawContent';
import { noteForPrompt } from '../src/services/filing/aiFolderSuggest';
import { promptText } from '../src/services/prompts/sweepPrompts';
import { parseNote } from '../src/services/agentIndex/agentIndexService';
import { buildTeamCopy } from '../src/services/meetingPipeline/teamCopy';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';

const THROUGH = [
    'src/commands/canvasCommands.ts', 'src/commands/chatCommands.ts', 'src/commands/flashcardCommands.ts', 'src/commands/smartNoteCommands.ts', 'src/commands/summarizeCommands.ts', 'src/services/notebooklm/sourcePackService.ts', 'src/services/migrationService.ts',
    'src/ui/modals/MermaidChatModal.ts', 'src/ui/modals/UnifiedChatModal.ts',
    'src/main.ts', 'src/services/aiWorkspaces/contextPack.ts', 'src/services/audioNarration/audioNarrationService.ts', 'src/services/canvas/clusterBoard.ts',
    'src/services/chat/presentationSourceService.ts', 'src/services/chat/projectService.ts', 'src/services/contentExtractionService.ts',
    'src/services/multiSource/multiSourceOrchestrator.ts', 'src/services/presentationIr/outlineSourceText.ts', 'src/ui/chat/FreeChatModeHandler.ts', 'src/ui/modals/RelatedNotesModal.ts', 'src/ui/views/RelatedNotesView.ts',
    'src/utils/excalidrawContent.ts',
];
/** Readers that shape the text themselves and call the cut for kept things on it. */
const WITHOUT_KEPT = [
    'src/services/agentIndex/agentIndexService.ts', 'src/services/export/exportService.ts', 'src/services/filing/aiFolderSuggest.ts', 'src/services/notebooklm/sourcePackService.ts', 'src/services/prompts/sweepPrompts.ts',
    'src/services/vector/vectorStoreService.ts', 'src/utils/excalidrawContent.ts',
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
    it('and the list of files that leave out what is kept for later is the list in this test', () => {
        expect(sources('src').filter((p) => !p.endsWith('keptSection.ts') && /\bwithoutKept\(/.test(readFileSync(p, 'utf8'))).sort()).toEqual([...WITHOUT_KEPT].sort());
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

describe('what is kept for later is not the note', () => {
    const KEPT = `${NOTE}\n---\n\n## Kept for later\n\n### Source: Review (2026-01-02)\n> From: https://a.example\n\nSomebody else thinks so. #theirs [[Their note]]\n`;
    it('no AI and no search gets it, under either name', () => {
        for (const t of [KEPT, KEPT.replace('Kept for later', 'Pending Integration')]) {
            expect(toModelText(t)).not.toContain('Somebody else');
            expect(noteForPrompt(t).text).not.toContain('Somebody else');
            expect(promptText({ text: t } as never, 9999).text).not.toContain('Somebody else');
            expect(parseNote(t, [])).toMatchObject({ headings: ['Budget'], linkTexts: [], tags: [] });
        }
    });
    it('a note without it gives every reader the very same text', () => {
        const plain = '# Plain\n\n## Pending\n\nMine.\n';
        expect(toModelText(plain)).toBe(plain);
        expect(promptText({ text: plain } as never, 9999).text).toBe(plain);
    });
});

describe('what leaves the note for people', () => {
    it('Copy for the team does not contain the property', () => {
        expect(buildTeamCopy(NOTE, ['Owen'], false)).not.toContain('Anna Berg');
    });
    it('the Word export does not contain it', () => {
        const r = parseMeetingDocument(NOTE, { kind: 'meeting', basename: 'Budget', myNames: ['Owen'] });
        expect(JSON.stringify(r)).not.toContain('Anna Berg');
    });
});
