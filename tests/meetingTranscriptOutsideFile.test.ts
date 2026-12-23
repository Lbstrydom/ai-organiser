/** A new meeting note from a transcript file that lies outside the vault, driven as a person does. All names are invented. */
// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const picker = vi.hoisted(() => ({ paths: [] as string[] | null }));
vi.mock('../src/ui/utils/filePickers', () => ({ tryNativeFilePicker: vi.fn(async () => picker.paths), openVaultFilePicker: vi.fn() }));
vi.mock('obsidian', async (orig) => (await import('./helpers/domObsidian')).domObsidian(await orig()));
vi.mock('../src/ui/modals/ConfirmationModal', () => ({ confirmWithModal: vi.fn(async () => true) }));
vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...(await orig<object>()), noticeWithAction: vi.fn() }));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { Platform } from 'obsidian';
import { en } from '../src/i18n/en';
import { TRANSCRIPT_MAX_BYTES } from '../src/services/meetingPipeline/transcriptImport';
import { AddTranscriptModal } from '../src/ui/modals/AddTranscriptModal';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { all, closeAll, importer, meetings, press, run, settle, start, top, type World } from './helpers/callWindow';
import { resetModel } from './helpers/meetingNamesWorld';

installObsidianDomShims();
vi.setConfig({ testTimeout: 60_000 });

const t = en.callTranscript;
const VTT = 'WEBVTT\n\na/1-0\n00:00:03.000 --> 00:00:05.000\n<v Carl Ek>Morning. First the harbour budget.</v>\n\na/2-0\n00:00:09.000 --> 00:00:14.000\n<v Anna Berg>I will send the revised numbers by Friday.</v>\n';

let dir = '';
const file = (name: string, content: string | Uint8Array): string => {
    const path = join(dir, name);
    writeFileSync(path, content);
    const day = new Date('2026-11-05T12:00:00Z');
    utimesSync(path, day, day);
    return path;
};

beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'aio-outside-')); (window as { require?: unknown }).require = createRequire(join(process.cwd(), 'package.json')); });
afterAll(() => { delete (window as { require?: unknown }).require; rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { resetModel(); picker.paths = []; });
afterEach(() => { closeAll(); (Platform as { isMobile: boolean }).isMobile = false; });

async function open(over: object = {}): Promise<World> {
    const w = await start(importer({ meetingTranscriptImport: true, meetingAddTranscript: false, ...over }));
    await run(w, 'import-meeting-transcript');
    return w;
}
const choose = async (w: World, path: string): Promise<void> => { picker.paths = [path]; await press(w, t.chooseFile); };
const imported = (w: World): Array<{ audioPath: string; transcriptPath?: string; source?: { format?: string; recorded?: string } }> =>
    Object.values(w.c.journal()).filter((e) => (e as { source?: unknown }).source) as never;
const alertText = (): string => top().querySelector('[role="alert"]')!.textContent ?? '';

describe('a new note from a file on this computer', () => {
    it('opens with call transcripts off: the vault and the computer, and nothing to paste in', async () => {
        await open();
        expect(top().querySelector('textarea')).toBeNull();
        expect(top().querySelector('input[type="date"]')).toBeNull();
        expect(all().map((b) => b.textContent)).toEqual([t.chooseFile, t.chooseVault]);
    });

    it('has the box to paste in while call transcripts are on', async () => {
        await open({ meetingAddTranscript: true });
        expect(top().querySelector('textarea')).not.toBeNull();
        expect(all().map((b) => b.textContent)).toContain(t.chooseFile);
    });

    it('has no computer button on a phone', async () => {
        (Platform as { isMobile: boolean }).isMobile = true;
        await open();
        expect(all().map((b) => b.textContent)).toEqual([t.chooseVault]);
    });

    it('says nothing when the file dialog is cancelled', async () => {
        const w = await open();
        const writes = w.c.writes.length;
        await press(w, t.chooseFile);
        expect(alertText()).toBe('');
        expect(all().every((b) => !b.disabled)).toBe(true);
        expect(w.c.writes).toHaveLength(writes);
    });

    it('makes the note, keeps no outside path, and knows the same file the next time', async () => {
        const w = await open();
        const path = file('Harbour sync.vtt', VTT);
        await choose(w, path);
        expect(meetings(w)).toHaveLength(1);
        expect(meetings(w)[0]).toContain('0 Inbox/2026-11-05 ');
        const [e] = imported(w);
        expect(e.source).toMatchObject({ format: 'vtt', recorded: '2026-11-05' });
        expect(e.audioPath).toBe(e.transcriptPath);
        expect(JSON.stringify(w.c.journal())).not.toContain('aio-outside-');
        await run(w, 'import-meeting-transcript');
        await choose(w, path);
        expect(alertText()).not.toBe('');
        expect(meetings(w)).toHaveLength(1);
    });

    it.each([
        ['too large', 'big.vtt', new Uint8Array(TRANSCRIPT_MAX_BYTES + 1), 'meeting-transcript-too-large'],
        ['not a Word file', 'broken.docx', 'not a zip', 'meeting-transcript-unreadable'],
        ['of another format', 'slides.pdf', 'x', 'meeting-transcript-unreadable'],
        ['not there', null, '', 'meeting-transcript-file-gone'],
    ] as const)('refuses a file that is %s, and can be used again', async (_what, name, content, code) => {
        const w = await open();
        await choose(w, name === null ? join(dir, 'missing.vtt') : file(name, content));
        expect(alertText()).toContain(en.guidance[code].message);
        expect(all().every((b) => !b.disabled)).toBe(true);
        expect(meetings(w)).toHaveLength(0);
        expect(imported(w)).toHaveLength(0);
    });

    it('claims nothing when the window is closed while working', async () => {
        const opened: AddTranscriptModal[] = [];
        const real = AddTranscriptModal.prototype.onOpen;
        vi.spyOn(AddTranscriptModal.prototype, 'onOpen').mockImplementation(function (this: AddTranscriptModal) { opened.push(this); real.call(this); });
        const w = await open();
        picker.paths = [file('Closed early.vtt', VTT)];
        all().find((b) => b.textContent === t.chooseFile)!.click();
        opened[0].close();
        await settle(w);
        expect(meetings(w)).toHaveLength(0);
        expect(imported(w)).toHaveLength(0);
        expect(document.body.textContent).not.toContain(t.making);
    });
});
