/** The one table of rows per kind of note (src/core/noteKind.ts), held against the approved design. */
import { describe, it, expect } from 'vitest';
import { FILE_NOTE, noteKind, rowsOf, type KindInput, type NoteKind, type PlanTargetKind } from '../src/core/noteKind';
import type { MenuFact } from '../src/core/menuGroups';

const input = (facts: MenuFact[], over: Partial<Omit<KindInput, 'facts'>> = {}): KindInput => ({ target: 'file', marked: false, touch: false, ...over, facts: new Set(facts) });
const kindOf = (facts: MenuFact[], over?: Partial<Omit<KindInput, 'facts'>>) => noteKind(input(facts, over));
const rows = (facts: MenuFact[], over?: Partial<Omit<KindInput, 'facts'>>) => rowsOf(kindOf(facts, over), input(facts, over));

describe('one thing, one kind', () => {
    const cases: [string, NoteKind, MenuFact[], PlanTargetKind?][] = [
        ['an ordinary note', 'note', ['note', 'adoptable']],
        ['a note in the inbox', 'inbox-note', ['note', 'inbox']],
        ['a meeting note in the inbox', 'meeting', ['note', 'meeting', 'inbox']],
        ['a meeting note with a hand-back heading', 'meeting', ['note', 'meeting', 'handback']],
        ['a meeting note that is mostly a link', 'meeting', ['note', 'meeting', 'mostly-link']],
        ['an empty note started for a coming meeting', 'coming-meeting', ['note', 'coming-meeting', 'empty', 'inbox']],
        ['a hand-back in the inbox', 'handback', ['note', 'handback', 'inbox', 'project']],
        ['an empty note in the inbox', 'empty', ['note', 'empty', 'inbox']],
        ['a project note that is mostly a video', 'link', ['note', 'project', 'web-links', 'mostly-link']],
        ['a long project note with a link', 'project', ['note', 'project', 'web-links']],
        ['a person in the inbox', 'person', ['note', 'person', 'inbox']],
        ['a picture', 'picture', ['picture']], ['a PDF', 'pdf', ['pdf']], ['a recording', 'sound', ['audio', 'mp3']],
        ['a canvas', 'canvas', ['canvas']], ['another file', 'other', []],
        ['a folder', 'folder', ['inbox'], 'folder'], ['several files', 'files', [], 'files'], ['nothing open', 'none', [], 'none'],
    ];
    it.each(cases)('%s: %s', (_name, kind, facts, target = 'file') => {
        expect(kindOf(facts, { target })).toBe(kind);
    });
    it('marked text counts whatever the note is', () => {
        expect(kindOf(['note', 'meeting'], { target: 'editor', marked: true })).toBe('marked');
    });
});

describe('the approved rows, in their fixed order', () => {
    const UPDATE = ['update-meeting-note', 'regenerate-meeting-summary'];
    it.each<[string, MenuFact[], unknown[]]>([
        ['meeting, nothing waits', ['note', 'meeting'], [UPDATE, 'add-to-meeting', 'share-meeting', FILE_NOTE]],
        ['meeting, names wait', ['note', 'meeting', 'names-waiting'], ['name-meeting-speakers', UPDATE, 'add-to-meeting', 'share-meeting', FILE_NOTE]],
        ['coming meeting', ['note', 'coming-meeting', 'inbox'], ['new-sketch', 'note-for-meeting']],
        ['inbox note', ['note', 'inbox'], ['make-google-task', 'bring-back-on', FILE_NOTE, 'smart-summarize']],
        ['video in the inbox', ['note', 'inbox', 'mostly-link'], ['smart-summarize', 'make-google-task', 'bring-back-on', FILE_NOTE]],
        ['ordinary note', ['note'], ['smart-summarize', 'enhance-note', 'chat-with-ai', 'find-related', 'make-google-task']],
        ['video', ['note', 'mostly-link'], ['smart-summarize', 'quick-peek', 'chat-with-ai', 'find-related', 'make-google-task']],
        ['empty', ['note', 'empty'], ['new-meeting-note', 'new-sketch', 'record-audio', 'chat-with-ai']],
        ['person in the inbox', ['note', 'person', 'inbox'], ['chat-with-ai', 'find-related', 'make-google-task', FILE_NOTE]],
        ['project', ['note', 'project'], ['smart-summarize', 'chat-with-ai', 'make-google-task', 'create-ai-context-pack']],
        ['hand-back in the inbox', ['note', 'handback', 'inbox'], ['review-ai-handback', FILE_NOTE]],
        ['minutes', ['note', 'minutes'], ['export-minutes-docx', 'smart-summarize', 'enhance-note', 'chat-with-ai', 'find-related', 'make-google-task']],
        ['picture', ['picture'], ['digitise-image', 'open-sketch-page']],
        ['recording', ['audio'], ['create-meeting-minutes', 'transcribe-audio', 'play-narration']],
    ])('%s', (_name, facts, expected) => {
        expect(rows(facts)).toEqual(expected);
    });
    it('an inbox folder starts with the inbox; another folder does not have it', () => {
        expect(rows(['inbox'], { target: 'folder' })[0]).toBe('process-inbox');
        expect(rows([], { target: 'folder' })).not.toContain('process-inbox');
    });
    it('a phone adds a task and a question to a meeting note, because the steps before them may need the computer', () => {
        expect(rows(['note', 'meeting', 'actions-pending'], { touch: true }).slice(-2)).toEqual(['make-google-task', 'chat-with-ai']);
        expect(rows(['note', 'meeting'], { touch: true }).slice(-2)).toEqual([FILE_NOTE, 'chat-with-ai']);
    });
});
