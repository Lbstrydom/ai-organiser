/**
 * The recording is the only lasting copy until its transcript is in the vault. The minutes window offers no clean-up (and the storage
 * setting deletes nothing) when the transcript was not saved, and nothing is written into a protected folder.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { cleanup, extraction, notices } = vi.hoisted(() => ({ cleanup: vi.fn(), extraction: vi.fn(), notices: [] as string[] }));
vi.mock('obsidian', async () => ({ ...await import('./mocks/obsidian'), Notice: class { constructor(m: string) { notices.push(m); } hide() { /* nothing */ } } }));
vi.mock('../src/services/audioCleanupService', () => ({ offerPostTranscriptionCleanup: cleanup }));
vi.mock('../src/services/audioTranscriptionService', async (original) => ({
    ...await original<typeof import('../src/services/audioTranscriptionService')>(),
    transcribeAudioWithFullWorkflow: async () => ({ success: true, transcript: 'What was said.' }),
}));

vi.mock('../src/services/minutes/multiSegmentMinutes', async (original) => ({ ...await original<object>(), runMultiSegmentExtraction: extraction }));

import { App, createTFile } from './mocks/obsidian';
import { en } from '../src/i18n/en';
import { MinutesCreationModal } from '../src/ui/modals/MinutesCreationModal';
import { MinutesService } from '../src/services/minutesService';

const AUDIO = createTFile('Audio/talk.mp3');

function setup(protectedFolders: string[] = [], create: () => Promise<unknown> = async () => undefined) {
    const app = new App() as any;
    const created = { files: [] as string[], folders: [] as string[] };
    app.vault.getAbstractFileByPath = () => null;
    app.vault.createFolder = async (p: string) => { created.folders.push(p); };
    app.vault.create = async (p: string) => { await create(); created.files.push(p); };
    const plugin = { app, settings: { pluginFolder: 'AI-Organiser', protectedFolders, postRecordingStorage: 'delete' }, t: en } as any;
    return { app, plugin, created };
}

async function transcribe(s: ReturnType<typeof setup>) {
    const modal = new MinutesCreationModal(s.app, s.plugin) as any;
    for (const name of ['updateAudioSectionUI', 'runSpeakerLabelling', 'refreshSubmitButtonGate']) modal[name] = vi.fn();
    modal.getTranscriptionProvider = async () => ({ provider: 'openai', apiKey: 'test' });
    Object.assign(modal.state, { date: '2026-12-15', title: 'Talk', outputFolder: 'Work/Minutes', transcript: '' });
    await modal.handleTranscribeAudio({ type: 'audio', displayName: 'talk.mp3', resolvedFile: AUDIO });
    return modal;
}

beforeEach(() => { cleanup.mockClear(); extraction.mockClear(); notices.length = 0; });

describe('the recording is only offered for clean-up once its transcript is saved', () => {
    it('saved: the clean-up is offered', async () => {
        const s = setup();
        const modal = await transcribe(s);
        expect(s.created.files).toEqual([modal.state.savedTranscriptPath]);
        expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it('the save failed: no clean-up, the text stays in the window, and the person is told', async () => {
        const modal = await transcribe(setup([], async () => { throw new Error('disk full'); }));
        expect(cleanup).not.toHaveBeenCalled();
        expect(modal.state.transcript).toBe('What was said.');
        expect(modal.state.savedTranscriptPath).toBeFalsy();
        expect(notices.some((n) => n.includes(en.guidance['transcript-not-saved'].message))).toBe(true);
    });

    it.each([['Work'], ['Work/Minutes/2026-12-15 Talk']])('protected folder %s: not even a folder is made, and no clean-up', async (folder) => {
        const s = setup([folder]);
        await transcribe(s);
        expect(s.created).toEqual({ files: [], folders: [] });
        expect(cleanup).not.toHaveBeenCalled();
        expect(notices.some((n) => n.includes(en.guidance['minutes-folder-protected'].message))).toBe(true);
    });
});

describe('minutes are not written into a protected folder', () => {
    const metadata = { date: '2026-12-15', title: 'Talk' };
    it.each([['Work'], ['Work/Minutes/2026-12-15 Talk']])('protected folder %s: refuses before anything is written or sent', async (folder) => {
        const s = setup([folder]);
        const service = new MinutesService(s.plugin);
        const content = vi.spyOn(service, 'generateMinutesContent');
        await expect(service.generateMinutes({ metadata, transcript: 'x', outputFolder: 'Work/Minutes' } as any)).rejects.toThrow('minutes-folder-protected');
        expect(await service.generateMultiSegmentMinutes({ metadata, segments: [], outputFolder: 'Work/Minutes' } as any)).toEqual({ ok: false, error: 'minutes-folder-protected' });
        expect(content).not.toHaveBeenCalled();
        expect(extraction).not.toHaveBeenCalled();
        expect(s.created).toEqual({ files: [], folders: [] });
    });
});
