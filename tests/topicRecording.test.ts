/**
 * A finished transcript, with speaker identification off and on: a topic's recording goes to its topic and leaves the main
 * transcript alone, text already in the main transcript is replaced only when the person says so, and both paths offer the clean-up.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { cleanup } = vi.hoisted(() => ({ cleanup: vi.fn() }));
vi.mock('../src/services/audioCleanupService', () => ({ offerPostTranscriptionCleanup: cleanup }));
vi.mock('../src/services/audioTranscriptionService', async (original) => ({
    ...await original<typeof import('../src/services/audioTranscriptionService')>(),
    transcribeAudioWithFullWorkflow: async () => ({ success: true, transcript: 'Recorded words.' }),
}));

import { App, createTFile } from './mocks/obsidian';
import { en } from '../src/i18n/en';
import { MinutesCreationModal } from '../src/ui/modals/MinutesCreationModal';

const AUDIO = createTFile('Audio/talk.mp3');
const LABELLED = { segments: [], languageCode: 'en', timestampSource: 'none' };

async function transcribe(speakers: boolean, { topic = false, main = '', replace = false } = {}) {
    const app = new App() as any;
    app.vault.getAbstractFileByPath = () => null;
    app.vault.createFolder = async () => undefined;
    app.vault.create = async () => undefined;
    const modal = new MinutesCreationModal(app, { app, settings: { pluginFolder: 'AI-Organiser' }, t: en } as any) as any;
    for (const name of ['updateAudioSectionUI', 'refreshSubmitButtonGate', 'renderSpeakerReviewSection']) modal[name] = vi.fn();
    modal.runSpeakerLabelling = vi.fn(async () => { modal.state.labelledTranscript = LABELLED; });
    modal.parseParticipantsForReview = () => [];
    modal.buildDetectedSpeakersFromLabelled = () => [];
    modal.confirmAction = vi.fn(async () => replace);
    modal.getTranscriptionProvider = async () => ({ provider: 'openai', apiKey: 'test' });
    modal.sectionRegistry = { hasTopics: () => topic, resolveSection: () => ({ name: 'Budget' }) };
    if (topic) modal.audioSectionAssignments.set(modal.audioKey({ resolvedFile: AUDIO, displayName: 'talk.mp3' }), 'budget');
    if (speakers) {
        modal.diarizationAvailable = true;
        modal.audioCoordinator = {
            shouldUseDiarization: () => true, canTranscribeNow: () => ({ allowed: true }),
            transcribeDiarized: async () => ({ ok: true, value: { transcriptText: 'Recorded words.', labelled: LABELLED, provider: 'deepgram', cost: {}, detectedLanguage: 'en' } }),
        };
    }
    Object.assign(modal.state, { date: '2026-12-15', title: 'Talk', outputFolder: 'Work/Minutes', transcript: main });
    await modal.handleTranscribeAudio({ type: 'audio', displayName: 'talk.mp3', resolvedFile: AUDIO });
    return modal;
}

beforeEach(() => cleanup.mockClear());

describe.each([['off', false], ['on', true]])('speaker identification %s', (_name, speakers) => {
    it('a topic recording goes to its topic and the main transcript stays', async () => {
        const modal = await transcribe(speakers, { topic: true, main: 'Main talk.' });
        expect(modal.state.transcript).toBe('Main talk.');
        expect(modal.transcriptItems).toMatchObject([{ sectionId: 'budget', content: 'Recorded words.' }]);
        expect(modal.state.labelledTranscript).toBeFalsy();
        expect(modal.state.savedTranscriptPath).toBeFalsy();
        expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it('a filled main transcript is kept and the new one added below, unless the person chooses to replace it', async () => {
        const kept = await transcribe(speakers, { main: 'Typed by hand.' });
        expect(kept.state.transcript).toBe('Typed by hand.\n\n---\n\nRecorded words.');
        // Speaker labels cover the new part only: making the note from them would drop the earlier text
        expect(kept.state.labelledTranscript).toBeNull();

        const replaced = await transcribe(speakers, { main: 'Typed by hand.', replace: true });
        expect(replaced.state.transcript).toBe('Recorded words.');
        expect(replaced.state.labelledTranscript).toBe(LABELLED);
    });

    it('an empty main transcript is filled without a question, and the clean-up is offered', async () => {
        const modal = await transcribe(speakers);
        expect(modal.state.transcript).toBe('Recorded words.');
        expect(modal.confirmAction).not.toHaveBeenCalled();
        expect(cleanup).toHaveBeenCalledTimes(1);
    });
});
