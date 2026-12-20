/** Taking the claim off a note removes each property whole, and only from a note that still belongs to the entry. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);

import { ProcessingRuntime } from '../src/services/meetingPipeline/processingRuntime';
import { computer, freeze, resetModel, seedMeeting } from './helpers/meetingNamesWorld';
import { readFrontmatterRecord } from '../src/utils/frontmatterKeys';

beforeEach(() => { resetModel(); freeze(); });
afterEach(() => { vi.restoreAllMocks(); });

async function world(note: (id: string) => string) {
    const c = computer('alpha', {});
    const e = await seedMeeting(c, 1, undefined, { stage: 'transcribed' });
    c.files.set(e.notePath, note(e.meetingId));
    const runtime = new ProcessingRuntime(c.plugin, {
        actions: () => { throw new Error('no'); }, plaudLedger: () => ({ v: 1, entries: {}, pending: {} }) as never, sidecarFolder: () => 'AI-Organiser/Transcripts/Plaud', importFolder: () => '0 Inbox', ownsImport: () => true, emit: () => undefined,
    });
    await runtime.store.load();
    return { c, e, runtime };
}

describe('handing a note back to the capture inbox', () => {
    it('removes a block-list property whole', async () => {
        const { c, e, runtime } = await world((id) => `---\nsource: plaud\naio-meeting-id: ${id}\naio-note-type: meeting\naio-actions:\n  - one\n  - two\nrecorded: 2026-12-02\n---\n\n# Body\n`);
        const r = await runtime.handToCaptureInbox(e.plaudId);
        expect(r.ok).toBe(true);
        const text = c.files.get(e.notePath) as string;
        expect(text).not.toMatch(/- one|aio-actions/);
        expect(Object.keys(readFrontmatterRecord(text) ?? {}).sort()).toEqual(['recorded', 'source']);
    });

    it('leaves a note that now belongs to another meeting alone', async () => {
        const { c, e, runtime } = await world((id) => `---\naio-meeting-id: ${id}\n---\n\nx\n`);
        const other = `---\naio-meeting-id: 99999999-1111-4111-8111-111111111111\naio-note-type: meeting\n---\n\ny\n`;
        // The note is replaced between the read and the write: the first read still sees the old text.
        const vault = c.plugin.app.vault as unknown as Record<string, (f: { path: string }) => Promise<string>>;
        const orig = c.files.get(e.notePath) as string;
        let first = true;
        for (const name of ['read', 'cachedRead']) {
            const real = vault[name].bind(vault);
            vault[name] = async (f) => { if (first && f.path === e.notePath) { first = false; return orig; } return real(f); };
        }
        c.files.set(e.notePath, other);
        const r = await runtime.handToCaptureInbox(e.plaudId);
        expect(r.ok).toBe(false);
        expect(c.files.get(e.notePath)).toBe(other);
    });
});
