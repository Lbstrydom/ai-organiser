// @vitest-environment happy-dom
/** Typed tasks and dropped files over the real processing runtime: the first writing, the remake, and a join that races either. Invented meeting. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ai = vi.hoisted(() => ({ calls: [] as Array<{ prompt: string; options: any }>, answer: (_p: string, _o: any): any => ({ success: false }), during: async (): Promise<void> => undefined }));
vi.mock('../src/services/llmFacade', () => ({
    pluginContext: () => ({}),
    summarizeText: async (_c: unknown, prompt: string, options: any) => { ai.calls.push({ prompt, options }); await ai.during(); return ai.answer(prompt, options); },
}));
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import type { AIOrganiserSettings } from '../src/core/settings';
import { archiveContent, archiveSection, readPlaceholderText } from '../src/services/meetingPipeline/join/placeholderText';
import { pendingOf, withPending } from '../src/services/meetingPipeline/join/pendingUpdate';
import { notesPath } from '../src/services/meetingPipeline/noteChanges/myNotes';
import type { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { freeze, resetModel, seedMeeting, type Computer } from './helpers/meetingNamesWorld';
import { isGlance, isWhole, modelReply as reply, rest, startRuntime as start, wholeComputer as make } from './helpers/wholeMeetingWorld';

const LINES: TranscriptLine[] = [
    { at: 0, speaker: 'Anna', text: 'Shall we plan the hedge and the garden party today?' },
    { at: 20, speaker: 'Ben', text: "I'll order the hedge plants from the nursery this week." },
];
const ANSWER = {
    metadata: { title: 'Garden' }, participants: [], agenda: [], risks: [], notable_points: [], open_questions: [], deferred_items: [], decisions: [],
    actions: [{ text: 'Order the hedge plants', owner: 'Ben', quote: "I'll order the hedge plants from the nursery", source_timecodes: ['00:20'], state: 'agreed', weight: 'main' }],
};
const BODY = 'Ask about the drainage\n- [ ] Call the nursery\n';
const archive = (id: string): string => {
    const parts = readPlaceholderText(BODY);
    return `---\naio-notes-of: ${id}\n---\n\n${archiveSection('Untitled', archiveContent(parts.properties, BODY), { from: 'From "{title}"', again: 'From "{title}"' }, false)}\n`;
};
const ON: Partial<AIOrganiserSettings> = { meetingDocuments: true };
const count = (text: string, words: string): number => text.split(words).length - 1;

async function world(over: Partial<AIOrganiserSettings>, joined = true) {
    const c: Computer = make(over);
    const entry = await seedMeeting(c, 1, LINES);
    if (joined) c.files.set(notesPath(entry.transcriptPath!), archive(entry.meetingId));
    const r: ProcessingRuntime = start(c);
    return { c, entry, r, note: () => c.files.get(entry.notePath) ?? '' };
}

beforeEach(() => {
    freeze();
    resetModel();
    ai.calls = [];
    ai.during = async () => undefined;
    ai.answer = (_p, o) => (isWhole(o) ? reply(ANSWER) : isGlance(o) ? reply({ title: 'Garden', subtitle: 'The garden was planned.', sections: [] }) : { success: false });
});
afterEach(() => { vi.useRealTimers(); });

describe('the first summary', () => {
    it('has the typed task in its list once, and reads the words but not the task', async () => {
        const w = await world(ON);
        await w.r.start(); await rest(w.r); w.r.stop();
        expect(count(w.note(), '- [ ] Call the nursery')).toBe(1);
        const whole = ai.calls.find((x) => isWhole(x.options))!;
        expect(whole.prompt).toContain('Ask about the drainage');
        expect(whole.prompt).not.toContain('Call the nursery');
    });
    it('a note joined while it is being written still gets its task in, once', async () => {
        const w = await world(ON, false);
        let done = false;
        ai.during = async () => { if (!done) { done = true; w.c.files.set(notesPath(w.entry.transcriptPath!), archive(w.entry.meetingId)); } };
        await w.r.start(); await rest(w.r); w.r.stop();
        expect(count(w.note(), '- [ ] Call the nursery')).toBe(1);
    });
    it('off: the note is what it was without the notes file', async () => {
        const same = (t: string): string => t.replace(/\^aio-\w{6}/g, '^aio-id').replace(/write=[\w-]+/g, 'write=id');
        const off = await world({});
        await off.r.start(); await rest(off.r); off.r.stop();
        const none = await world({}, false);
        await none.r.start(); await rest(none.r); none.r.stop();
        expect(same(off.note())).toBe(same(none.note()));
        expect(off.note()).not.toContain('Call the nursery');
    });
});

describe('a remake', () => {
    it('takes off the mark it answers, keeps the person\'s action and makes no second one', async () => {
        const w = await world(ON);
        await w.r.start(); await rest(w.r);
        w.c.files.set(w.entry.notePath, withPending(w.note(), '1'));
        expect(pendingOf(w.note())).toBe('r1');
        const done = await w.r.regenerate(w.entry.notePath, undefined, { keepActions: true });
        w.r.stop();
        expect(done.ok).toBe(true);
        expect(pendingOf(w.note())).toBeNull();
        expect(count(w.note(), 'Call the nursery')).toBe(1);
    });
    it('leaves the mark of something added while it was being made', async () => {
        const w = await world(ON);
        await w.r.start(); await rest(w.r);
        w.c.files.set(w.entry.notePath, withPending(w.note(), '1'));
        let done = false;
        ai.during = async () => { if (!done) { done = true; w.c.files.set(w.entry.notePath, withPending(w.note(), '2')); w.c.tick(w.entry.notePath); } };
        expect((await w.r.regenerate(w.entry.notePath, undefined, { keepActions: true })).ok).toBe(true);
        w.r.stop();
        expect(pendingOf(w.note())).toBe('r2');
    });
});
