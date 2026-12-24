/**
 * A recording that waits for its speakers' names says so on its own note: one owned block with a "Name the speakers" link. Through the real
 * runtimes on a simulated computer. All names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...(await orig<object>()), noticeWithAction: vi.fn() }));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import type { AnswerValue, NamesView } from '../src/services/meetingPipeline/people/meetingNamesService';
import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { NAMES_WAITING_START, NAMES_WAITING_TEXT, namesLink, putNamesWaiting, renderNamesWaiting, stripNamesWaiting } from '../src/services/meetingPipeline/namesWaitingBlock';
import { computer, importer, launcher, resetModel, rest, review, seedMeeting, stubWindow, type Computer } from './helpers/meetingNamesWorld';
import { idOf } from './helpers/testUtils';
import { logger } from '../src/utils/logger';

vi.setConfig({ testTimeout: 30_000 });

const running: PlaudRuntime[] = [];
const go = launcher(running);
const pathOf = (c: Computer, n: number): string => c.journal()[`rec${n}`].notePath;
const note = (c: Computer, n: number): string => c.files.get(pathOf(c, n))!;
const count = (text: string): number => text.split(NAMES_WAITING_START).length - 1;
const open = async (r: PlaudRuntime, n: number): Promise<NamesView> => { const v = await r.names.open(idOf(n)); if (!v.ok) throw new Error(v.error); return v.value; };
const NOBODY: AnswerValue = { present: [], labels: [] };
const named: AnswerValue = { labels: [{ label: 'Speaker 1', person: { name: 'Anna Berg' } }, { label: 'Speaker 2', person: { name: 'Carl Dahl' } }], present: [] };
const answer = async (r: PlaudRuntime, n: number, how: 'named' | 'labels'): Promise<void> => { await r.names.answer(idOf(n), how, how === 'named' ? named : NOBODY, (await open(r, n)).basis); await rest(r); };
const WAITING = { stage: 'kept-out', code: 'meeting-names-waiting' } as const;
const IMPORTED = '---\nsource: plaud\nplaud-id: rec1\nrecorded: 2026-12-02\naio-meeting-id: X\naio-note-type: meeting\n---\n\n# Meeting 1\n\n![[rec1.mp3]]\n';

beforeEach(() => { resetModel(); review.answer = 'accept'; stubWindow(); });
afterEach(() => { for (const r of running.splice(0)) r.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the block, pure', () => {
    it('sits below the title, once, and goes without a trace', () => {
        const block = renderNamesWaiting('Test', 'abc');
        const put = putNamesWaiting(IMPORTED, block);
        expect(put.ok && put.value).toBe(IMPORTED.replace('# Meeting 1\n\n', `# Meeting 1\n\n${block}\n\n`));
        const again = putNamesWaiting((put as { value: string }).value, block);
        expect(again.ok && again.value).toBe((put as { value: string }).value);
        expect(stripNamesWaiting((put as { value: string }).value)).toBe(IMPORTED);
        expect(stripNamesWaiting(IMPORTED)).toBe(IMPORTED);
    });
    it('says what to do and nothing about how it works, and its link names the meeting', () => {
        const block = renderNamesWaiting('My (vault', 'abc');
        expect(block).toContain(NAMES_WAITING_TEXT);
        expect(block).toContain('[Name the speakers](obsidian://ai-organiser-name-speakers?vault=My%20%28vault&meeting=abc)');
        expect(namesLink('V)', 'x')).toBe('obsidian://ai-organiser-name-speakers?vault=V%29&meeting=x');
        expect(block).not.toMatch(/journal|pipeline|kept-out|queue/i);
    });
    it('is left alone when its markers are damaged', () => {
        const damaged = `${IMPORTED}${NAMES_WAITING_START}\n${NAMES_WAITING_START}\n`;
        expect(putNamesWaiting(damaged, renderNamesWaiting('T', 'p.md')).ok).toBe(false);
        expect(stripNamesWaiting(damaged)).toBe(damaged);
    });
});

describe('a recording that waits', () => {
    it('shows the line once, aimed at its own note, however often the computer restarts', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        let r = await go(c);
        for (let i = 0; i < 3; i++) { r.stop(); r = await go(c); }
        for (const n of [1, 2]) {
            expect(c.journal()[`rec${n}`]).toMatchObject({ ...WAITING, namesLine: true });
            expect(count(note(c, n))).toBe(1);
            expect(note(c, n)).toContain(`# Meeting ${n}\n\n${NAMES_WAITING_START}\n> ${NAMES_WAITING_TEXT} [Name the speakers](${namesLink('Test', idOf(n))})`);
            expect(note(c, n)).toContain(`![[rec${n}.mp3]]`);
        }
        expect(note(c, 1)).not.toContain(idOf(2));
    });

    it('gives a meeting that already waits its line once, and does not put it back after the person deletes it', async () => {
        const c = importer();
        await seedMeeting(c, 1, undefined, WAITING);
        let r = await go(c);
        expect(count(note(c, 1))).toBe(1);
        c.files.set(pathOf(c, 1), stripNamesWaiting(note(c, 1)));
        r.stop(); r = await go(c);
        expect(count(note(c, 1))).toBe(0);
    });

    it('takes the line away when names are given, and the summary has none', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        expect(count(note(c, 1))).toBe(1);
        await answer(r, 1, 'named');
        expect(c.journal().rec1.stage).toBe('written');
        expect(note(c, 1)).not.toContain('aio:names-waiting');
        expect(note(c, 1)).toContain('Anna Berg');
        // The record of the line is cleared at the latest at the next start
        r.stop(); await go(c);
        expect(c.journal().rec1.namesLine).toBeUndefined();
    });

    it('takes the line away when the person skips naming, and a remake does not bring it back', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        await answer(r, 1, 'labels');
        expect(note(c, 1)).not.toContain('aio:names-waiting');
        const again = await r.processing.regenerate(pathOf(c, 1));
        expect(again.ok).toBe(true);
        expect(count(note(c, 1))).toBe(0);
    });

    it('does not reject the release when the line cannot be written, and logs it', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        expect(count(note(c, 1))).toBe(1);
        const warn = vi.spyOn(logger, 'warn');
        const vault = (r.processing as unknown as { vault: { readText(path: string): Promise<unknown> } }).vault;
        vi.spyOn(vault, 'readText').mockRejectedValue(new Error('disk gone'));
        await expect(r.processing.release('rec1')).resolves.toMatchObject({ ok: true });
        expect(warn).toHaveBeenCalledWith('MeetingPipeline', 'The names line could not be updated', expect.any(Error));
    });

    it('takes the line away when processing is handed back to the capture inbox', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        expect(count(note(c, 1))).toBe(1);
        expect((await r.processing.handToCaptureInbox('rec1')).ok).toBe(true);
        expect(note(c, 1)).not.toContain('aio:names-waiting');
        expect(note(c, 1)).not.toContain('aio-meeting-id');
    });

    it('does not add the line after a quick answer has already let the meeting go on', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const entry = c.journal().rec1;
        await answer(r, 1, 'labels');
        // The write that was still pending when the answer came
        await (r.processing as unknown as { showNamesLine(e: typeof entry): Promise<void> }).showNamesLine(entry);
        expect(note(c, 1)).not.toContain('aio:names-waiting');
    });

    it('takes away at start a line that was left behind after the answer', async () => {
        const c = importer();
        await seedMeeting(c, 1, undefined, { namesLine: true });
        c.settings.meetingNamesFirst = false;
        const put = putNamesWaiting(note(c, 1), renderNamesWaiting('Test', idOf(1)));
        c.files.set(pathOf(c, 1), (put as { value: string }).value);
        await go(c);
        expect(note(c, 1)).not.toContain('aio:names-waiting');
        expect(c.journal().rec1.namesLine).toBeUndefined();
    });

    it('takes away a leftover line at start even when the record of it was never saved', async () => {
        const c = importer();
        await seedMeeting(c, 1, undefined, { stage: 'failed', failedStage: 'generating', code: 'plaud-process-interrupted', attempts: 9 });
        const put = putNamesWaiting(note(c, 1), renderNamesWaiting('Test', idOf(1)));
        c.files.set(pathOf(c, 1), (put as { value: string }).value);
        await go(c);
        expect(note(c, 1)).not.toContain('aio:names-waiting');
    });

    it('leaves a note in a protected folder alone', async () => {
        const c = importer({ protectedFolders: ['0 Inbox'] });
        await seedMeeting(c, 1);
        const before = note(c, 1);
        await go(c);
        expect(note(c, 1)).toBe(before);
        expect(c.journal().rec1.namesLine).toBeUndefined();
    });

    it('writes nothing with names first off: the note and the entry are byte for byte as they were', async () => {
        const c = computer('alpha', { meetingNamesFirst: false, meetingNameSpeakers: false });
        c.settings.plaudImportDeviceId = c.local.get('ai-organiser-device') as string;
        await seedMeeting(c, 1, undefined, WAITING);
        const before = note(c, 1);
        const entry = JSON.stringify(c.journal().rec1);
        await go(c);
        expect(note(c, 1)).toBe(before);
        expect(JSON.stringify(c.journal().rec1)).toBe(entry);
    });
});
