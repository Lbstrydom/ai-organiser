/** The spellings offered at filing read the content the note was written from only when it is the journal's own. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);

import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { computer, freeze, resetModel, seedMeeting } from './helpers/meetingNamesWorld';
import { sha256Hex } from '../src/services/attachmentDuplicateService';

beforeEach(() => { resetModel(); freeze(); });
afterEach(() => { vi.restoreAllMocks(); });

const CONTENT = JSON.stringify({ kind: 'voice', summary: 'We met with Kelvaro about the engines, and Kelvero sent a date.', actions: [], ideas: [] });
const hash = async (t: string): Promise<string> => sha256Hex(new TextEncoder().encode(t).buffer as ArrayBuffer);

async function world(contentSha256?: string) {
    const c = computer('alpha', {});
    const e = await seedMeeting(c, 1, [{ at: 0, speaker: 'Speaker 1', text: 'we met with Kelvaro about the engines and Kelvero sent a date' }], { stage: 'written', ...(contentSha256 ? { contentSha256 } : {}) });
    c.files.set(e.notePath, `---\naio-meeting-id: ${e.meetingId}\naio-note-type: meeting\n---\n\nWe met with Kalvero about the engines, and Kalvero sent a date.\n`);
    c.hidden.set(`.obsidian/plugins/x/plaud-processing/${e.meetingId}.json`, CONTENT);
    const runtime = new ProcessingRuntime(c.plugin, {
        actions: () => { throw new Error('no'); }, plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined,
    });
    await runtime.store.load();
    return { e, runtime };
}

describe('spellings corrected in a meeting note, from the runtime', () => {
    it('compares the note with the stored content and the transcript', async () => {
        const { e, runtime } = await world(await hash(CONTENT));
        expect(await runtime.editedSpellings(e.notePath)).toEqual([{ from: 'Kelvaro', to: 'Kalvero', count: 2 }, { from: 'Kelvero', to: 'Kalvero', count: 2 }]);
    });
    it('stored content that is not the journal\'s own offers nothing', async () => {
        const { e, runtime } = await world('f'.repeat(64));
        expect(await runtime.editedSpellings(e.notePath)).toEqual([]);
    });
    it('a note that is not a meeting of this computer offers nothing', async () => {
        const { runtime } = await world();
        expect(await runtime.editedSpellings('0 Inbox/Other.md')).toEqual([]);
    });
});
