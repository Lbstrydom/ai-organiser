// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { err, ok } from '../src/core/result';
import { MeetingDocumentsService, type DocumentsPorts } from '../src/services/meetingPipeline/meetingDocs/meetingDocumentsService';
import { renderTranscriptFile } from '../src/services/meetingPipeline/transcriptFile';
import type { SweepPolicy } from '../src/services/inboxSweep/sweepGuard';
import { deck, parseXml, PNG_1PX } from './helpers/meetingDocFixtures';

const ID = '11111111-2222-4333-8444-555555555555';
const NOTE = 'Meetings/plan.md';
const TALK = 'Transcripts/plan.md';
const signal = (): AbortSignal => new AbortController().signal;
const noteText = `---\naio-meeting-id: ${ID}\naio-note-type: meeting\n---\n# Plan\n`;
const talk = (words = 'we should take the phased rollout option today'): string =>
    renderTranscriptFile(ID, 'op1', [{ at: 760, text: words }]);

async function world() {
    const png = new Uint8Array(Buffer.from(PNG_1PX, 'base64'));
    new DataView(png.buffer).setUint32(16, 800);
    new DataView(png.buffer).setUint32(20, 600);
    const bytes = await deck((p) => {
        const s = p.addSlide();
        s.addText('Phased rollout option', { x: 1, y: 0.2, w: 5, h: 0.5 });
        s.addText('Start in 2027', { x: 1, y: 2, w: 5, h: 0.5 });
        s.addImage({ data: `image/png;base64,${Buffer.from(png).toString('base64')}`, x: 4, y: 1, w: 5, h: 4 });
    });
    const files = new Map<string, string>([[NOTE, noteText], [TALK, talk()]]);
    const state = {
        files, enabled: true, stale: false, provider: 'claude', terms: [] as string[], protectedFolders: [] as string[], corrections: [] as string[],
        texts: [] as string[], pictures: 0, reply: '', pictureReply: '{"pictures":[{"p":"P1","text":"Total 4.2 MEUR"}]}', failNext: false, failEdit: false,
    };
    const policy = (): SweepPolicy => ({ protectedFolders: state.protectedFolders, excludedFolders: [], excludedTags: [], excludedProperties: [], excludedTerms: state.terms, maxNoteChars: 1e9 }) as unknown as SweepPolicy;
    const ports: DocumentsPorts = {
        enabled: () => state.enabled,
        readText: async (p) => ok(files.get(p) ?? null),
        transcriptPaths: () => [TALK],
        journalTranscript: () => undefined,
        recordedMs: () => null,
        inboxFiles: () => ({ files: [], claimed: new Set() }),
        policy,
        writable: () => true,
        corrections: () => state.corrections,
        recipient: () => ({ provider: state.provider, host: '', deployment: 'm' }),
        consentStale: async () => state.stale,
        providerChars: () => 60_000,
        outputLimit: () => 16_000,
        canReadImages: () => true,
        askText: async (prompt) => {
            state.texts.push(prompt);
            if (state.failNext) { state.failNext = false; return { success: false, error: 'x' }; }
            return { success: true, content: state.reply || '{"links":[{"t":"T1","d":["D1.2"]}]}' };
        },
        askPictures: async () => { state.pictures++; return { success: true, content: state.pictureReply }; },
        reader: { parseXml, openPdf: async () => err('corrupt') },
        sources: { fromVault: async (p: string) => ok({ name: p.split('/').pop() ?? p, vaultPath: p, bytes }), fromDisk: async () => err('meeting-docs-unreadable') } as unknown as DocumentsPorts['sources'],
        pictures: { process: async () => ({ base64: 'aaaa', mediaType: 'image/png' }) },
        edit: async (path, _baseline, recompute) => {
            if (state.failEdit) return err('write-failed');
            const next = recompute(files.get(path) ?? '');
            if (!next.ok) return next;
            files.set(path, next.value);
            return ok(undefined);
        },
        sha256: async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b.slice().buffer))].map((x) => x.toString(16).padStart(2, '0')).join(''),
        today: () => '2026-12-16',
    };
    const service = new MeetingDocumentsService(ports);
    const start = async (pictures = true) => {
        expect((await service.open(NOTE)).ok).toBe(true);
        const picked = await service.read({ vaultPath: 'Docs/plan.pptx' }, { notes: false, hidden: false });
        if (!picked.ok) throw new Error(picked.error);
        const chosen = [{ picked: picked.value, pictures }];
        const run = service.confirm(chosen);
        if (!run.ok) throw new Error(run.error);
        return { run: run.value, chosen };
    };
    return { service, state, start };
}

const full = async (w: Awaited<ReturnType<typeof world>>) => {
    const { run, chosen } = await w.start();
    expect((await w.service.readPictures(run, signal(), () => {})).ok).toBe(true);
    const found = await w.service.find(run, signal(), () => {});
    if (!found.ok) throw new Error(found.error);
    return { run, chosen, links: found.value.links };
};

describe('one run', () => {
    it('shows what it will send, sends that, and writes only the ticked links', async () => {
        const w = await world();
        const before = w.state.files.get(NOTE);
        const { run, links } = await full(w);
        expect(run.preview).toMatchObject({ requests: 2, transcriptSends: 1, files: [{ name: 'plan.pptx', places: 1, compared: 1, pictures: 1 }] });
        expect([w.state.pictures, w.state.texts.length]).toEqual([1, 1]);
        expect(links).toHaveLength(1);
        expect(w.state.files.get(NOTE)).toBe(before);
        expect(await w.service.add(run, [0])).toEqual(ok({ added: 1 }));
        const note = w.state.files.get(NOTE) ?? '';
        expect(note).toContain('[[Docs/plan.pptx|plan.pptx]]');
        expect(note).toContain('> On the slide: Start in 2027');
        expect(note).toContain('1 picture was read by AI.');
        expect(await w.service.add(run, [0])).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
        const opened = await w.service.open(NOTE);
        expect(opened.ok && opened.value.sources).toMatchObject([{ name: 'plan.pptx', changed: false }]);
        expect((await w.service.remove(NOTE, opened.ok ? opened.value.sources[0].id : '')).ok).toBe(true);
        expect(w.state.files.get(NOTE)).toBe(before);
    });

    it('sends nothing for a run that was dropped, replaced or made up', async () => {
        const w = await world();
        const first = (await w.start()).run;
        const second = (await w.start()).run;
        for (const run of [first, { preview: second.preview }]) {
            expect(await w.service.readPictures(run, signal(), () => {})).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
            expect(await w.service.find(run, signal(), () => {})).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
        }
        w.service.drop();
        expect((await w.service.find(second, signal(), () => {})).ok).toBe(false);
        expect([w.state.pictures, w.state.texts.length]).toEqual([0, 0]);
    });

    const changes: Array<[string, (w: Awaited<ReturnType<typeof world>>) => void, string]> = [
        ['the provider', (w) => { w.state.provider = 'openai'; }, 'meeting-docs-recipient-changed'],
        ['the setting', (w) => { w.state.enabled = false; }, 'meeting-docs-run-ended'],
        ['the stored consent', (w) => { w.state.stale = true; }, 'plaud-process-consent-stale'],
        ['a protected folder', (w) => { w.state.protectedFolders = ['Docs']; }, 'meeting-docs-kept-out'],
        ['a keep-out word in the document', (w) => { w.state.terms = ['2027']; }, 'meeting-docs-kept-out'],
        ['a keep-out word in a picture', (w) => { w.state.terms = ['MEUR']; }, 'meeting-docs-kept-out'],
        ['the transcript', (w) => { w.state.files.set(TALK, talk('a different thing was said here today')); }, 'meeting-docs-transcript-changed'],
        ['the corrections list', (w) => { w.state.corrections = ['rollout => roll-out']; }, 'meeting-docs-transcript-changed'],
        ['the meeting id', (w) => { w.state.files.set(NOTE, '# gone'); }, 'meeting-docs-not-meeting'],
    ];
    it.each(changes)('stops before the next request when %s changes', async (_name, change, code) => {
        const w = await world();
        const { run } = await w.start();
        expect((await w.service.readPictures(run, signal(), () => {})).ok).toBe(true);
        change(w);
        expect(await w.service.find(run, signal(), () => {})).toMatchObject({ ok: false, error: code });
        expect(w.state.texts).toHaveLength(0);
        expect(await w.service.find(run, signal(), () => {})).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
    });

    it('writes nothing for a run that ends while the note is read, and keeps nothing of an earlier meeting', async () => {
        const w = await world();
        const { run } = await full(w);
        const before = w.state.files.get(NOTE);
        const pending = w.service.add(run, [0]);
        w.service.drop();
        expect(await pending).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
        expect(w.state.files.get(NOTE)).toBe(before);
        const { chosen } = await w.start(false);
        expect((await w.service.open('Meetings/other.md')).ok).toBe(false);
        expect(w.service.confirm(chosen)).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
    });

    it('sends no picture after Cancel', async () => {
        const w = await world();
        const { run } = await w.start();
        const stop = new AbortController();
        const pending = w.service.readPictures(run, stop.signal, () => {});
        stop.abort();
        expect(await pending).toMatchObject({ ok: false, error: 'meeting-docs-cancelled' });
        expect(w.state.pictures).toBe(0);
    });

    it('sends only the missing request again after a failure, and keeps the run when the write fails', async () => {
        const w = await world();
        const { run } = await w.start(false);
        w.state.failNext = true;
        expect(await w.service.find(run, signal(), () => {})).toMatchObject({ ok: false, error: 'meeting-docs-find-failed' });
        const found = await w.service.find(run, signal(), () => {});
        expect(found.ok && found.value.links).toHaveLength(1);
        expect(w.state.texts).toHaveLength(2);
        expect(await w.service.add(run, [7])).toMatchObject({ ok: false, error: 'meeting-docs-run-ended' });
        w.state.failEdit = true;
        expect(await w.service.add(run, [0])).toMatchObject({ ok: false, error: 'write-failed' });
        w.state.failEdit = false;
        expect((await w.service.add(run, [0])).ok).toBe(true);
        expect(w.state.pictures).toBe(0);
    });
});
