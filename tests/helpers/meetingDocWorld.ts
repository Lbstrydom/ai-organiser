/** A meeting service over fake ports, with an invented deck. */
import { expect } from 'vitest';
import { err, ok } from '../../src/core/result';
import { MeetingDocumentsService, type DocumentsPorts } from '../../src/services/meetingPipeline/meetingDocs/meetingDocumentsService';
import { renderTranscriptFile } from '../../src/services/meetingPipeline/transcriptFile';
import type { SweepPolicy } from '../../src/services/inboxSweep/sweepGuard';
import { deck, parseXml, PNG_1PX } from './meetingDocFixtures';
import { neverStopped } from './testUtils';

export { neverStopped as signal };

export const ID = '11111111-2222-4333-8444-555555555555';
export const NOTE = 'Meetings/plan.md';
export const TALK = 'Transcripts/plan.md';
export const noteText = `---\naio-meeting-id: ${ID}\naio-note-type: meeting\n---\n# Plan\n`;
export const talk = (words = 'we should take the phased rollout option today'): string =>
    renderTranscriptFile(ID, 'op1', [{ at: 760, text: words }]);

export async function world(extra: Partial<DocumentsPorts> = {}) {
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
        files, enabled: true, stale: false, provider: 'claude', terms: [] as string[], broughtIn: [] as string[], protectedFolders: [] as string[], corrections: [] as string[],
        texts: [] as string[], pictures: 0, reply: '', pictureReply: '{"pictures":[{"p":"P1","text":"Total 4.2 MEUR"}]}', failNext: false, disk: new Map<string, Uint8Array>(), failEdit: false, failSave: false,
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
        sources: { fromVault: async (p: string) => ok({ name: p.split('/').pop() ?? p, vaultPath: p, bytes }), fromBytes: (name: string, b: Uint8Array) => ok({ name, bytes: b }), fromDisk: async (p: string) => (state.disk.has(p) ? ok({ name: p.split('\\').pop() ?? p, bytes: state.disk.get(p)! }) : err('meeting-docs-unreadable')) } as unknown as DocumentsPorts['sources'],
        pictures: {
            process: async () => ({ base64: 'aaaa', mediaType: 'image/png' }),
            pieces: async () => [{ base64: 'bbbb', mediaType: 'image/jpeg' }, { base64: 'cccc', mediaType: 'image/jpeg' }],
        },
        edit: async (path, _baseline, recompute) => {
            if (state.failEdit) return err('write-failed');
            const next = recompute(files.get(path) ?? '');
            if (!next.ok) return next;
            files.set(path, next.value);
            return ok(undefined);
        },
        saveDocumentFile: async (near, name, text) => {
            if (state.failSave) return err('meeting-docs-file-not-saved');
            const path = `${near.replace(/[^/]*$/, '')}${name}`;
            files.set(path, text);
            return ok(path);
        },
        bringIn: async (name) => { state.broughtIn.push(name); return ok(`Files/${name}`); },
        sha256: async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b.slice().buffer))].map((x) => x.toString(16).padStart(2, '0')).join(''),
        today: () => '2026-12-16',
        ...extra,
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
    return { service, state, start, bytes };
}

