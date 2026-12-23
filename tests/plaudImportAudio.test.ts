/**
 * Import-audio mode of the Plaud service against fakes: import and link write the audio and a note that embeds it, in a recoverable order;
 * the two-artifact recovery matrix; the guards; the size guidance; and that the signed link is never stored.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { PlaudService } from '../src/services/plaudImport/plaudService';
import { decodeLedger } from '../src/services/plaudImport/plaudLedger';
import { readFrontmatterRecord } from '../src/utils/frontmatterKeys';
import { err, ok } from '../src/core/result';
import { emptyJournal } from '../src/services/captureInbox/captureTypes';
import { scanInbox, type CaptureVaultPort } from '../src/services/captureInbox/captureScanner';
import { FAKE_AUDIO_URL, makeRig, OGG, REC_A, REC_B, sha256, type Rig } from './helpers/plaudFakes';
import * as nodeCrypto from 'node:crypto';
import { sha256Hex as sha } from './helpers/byteFixtures';

const AUDIO_A = 'AI Organiser/Recordings/Plaud/2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks.ogg';
const NOTE_A = '0 Inbox/2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks.md';

let rig: Rig;
let svc: PlaudService;
beforeEach(() => {
    rig = makeRig();
    rig.settings.importAs = 'audio';
    rig.cli.recordings = [REC_A, REC_B];
    svc = new PlaudService(rig.env);
});

const importBoth = async () => {
    const r = await svc.importMany([REC_A]);
    if (!r.ok) throw new Error(r.error);
    return r.value;
};

describe('import as audio', () => {
    it('writes the audio, then a note that embeds it, and records both', async () => {
        rig.audio.next = OGG(100);
        const res = await importBoth();
        expect(res.items[0]).toMatchObject({ id: REC_A.id, status: 'imported', path: NOTE_A });
        expect(rig.vault.binaries.get(AUDIO_A)).toEqual(OGG(100));
        expect(rig.vault.binaryCreates).toEqual([AUDIO_A]);
        const note = rig.vault.files.get(NOTE_A) ?? '';
        expect(note).toContain(`![[${AUDIO_A}]]`);
        expect(readFrontmatterRecord(note)).toMatchObject({ source: 'plaud', 'plaud-id': REC_A.id });
        expect(note).not.toContain('[00:');
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'imported', path: NOTE_A, audio: AUDIO_A });
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.cli.transcriptCalls).toEqual([]);
        expect(rig.cli.audioUrlCalls).toEqual([REC_A.id]);
    });

    it('keeps the write-ahead intent for both files until both exist', async () => {
        const seen: unknown[] = [];
        rig.store.onSave = (next) => { seen.push(next.pending[REC_A.id]); };
        await importBoth();
        expect(seen[0]).toMatchObject({ kind: 'import', path: NOTE_A, audio: AUDIO_A, audioHash: sha(OGG()), hash: sha256(rig.vault.files.get(NOTE_A) ?? '') });
    });

    it('does nothing for a recording that is already handled', async () => {
        await importBoth();
        rig.cli.audioUrlCalls = [];
        const res = await importBoth();
        expect(res.items[0].status).toBe('already-handled');
        expect(rig.cli.audioUrlCalls).toEqual([]);
    });

    it('stops the batch when the capture inbox is not ready, before any CLI call', async () => {
        rig.settings.captureReady = false;
        const r = await svc.importMany([REC_A, REC_B]);
        expect(r.ok && r.value.items.map((i) => [i.status, i.code])).toEqual([['failed', 'plaud-audio-needs-capture'], ['not-attempted', 'plaud-audio-needs-capture']]);
        expect(rig.cli.audioUrlCalls).toEqual([]);
    });

    it('refuses an audio folder inside an inbox folder or kept out, before any CLI call', async () => {
        rig.env.sidecarEligibility = () => err('plaud-sidecar-in-inbox');
        let r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0].code).toBe('plaud-audio-folder-in-inbox');
        rig.env.sidecarEligibility = () => err('plaud-sidecar-kept-out');
        r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0].code).toBe('plaud-audio-folder-kept-out');
        expect(rig.cli.audioUrlCalls).toEqual([]);
        expect(rig.vault.binaryCreates).toEqual([]);
    });

    it('a refused link on one recording does not stop the next', async () => {
        rig.cli.audioUrls.set(REC_A.id, FAKE_AUDIO_URL.replace('https:', 'http:'));
        const r = await svc.importMany([REC_A, REC_B]);
        expect(r.ok && r.value.items.map((i) => [i.id, i.status, i.code])).toEqual([[REC_A.id, 'failed', 'plaud-audio-url-invalid'], [REC_B.id, 'imported', undefined]]);
        expect(rig.vault.binaries.size).toBe(1);
    });

    it('maps a failed download to its code and writes nothing', async () => {
        for (const code of ['plaud-audio-download-failed', 'plaud-audio-too-large', 'plaud-audio-missing']) {
            rig.audio.fail = code;
            const r = await svc.importMany([REC_A]);
            expect(r.ok && r.value.items[0]).toMatchObject({ status: 'failed', code });
        }
        expect(rig.vault.binaryCreates).toEqual([]);
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.store.ledger.entries).toEqual({});
    });

    it('reports a CLI audio failure', async () => {
        rig.cli.failAudioUrl.set(REC_A.id, 'plaud-audio-missing');
        const r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'failed', code: 'plaud-audio-missing' });
    });

    it('rolls the audio back when the note cannot be written, only while the bytes are ours', async () => {
        rig.vault.failCreate = '.md';
        let r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0].status).toBe('failed');
        expect(rig.vault.binaries.has(AUDIO_A)).toBe(false);
        expect(rig.vault.trashed).toEqual([AUDIO_A]);
        expect(rig.store.ledger.pending).toEqual({});
        // the person's own file at that path is never trashed
        rig.vault.trashed = [];
        rig.vault.failCreate = '.md';
        rig.audio.next = OGG(80);
        const real = rig.vault.createAudio.bind(rig.vault);
        rig.vault.createAudio = async (p, b) => { const res = await real(p, b); rig.vault.binaries.set(p, new Uint8Array([9, 9, 9])); return res; };
        r = await svc.importMany([REC_B]);
        expect(rig.vault.trashed).toEqual([]);
        expect(rig.store.ledger.pending[REC_B.id]).toMatchObject({ ambiguous: true });
    });

    it('does not overwrite an existing file: names stay unique', async () => {
        rig.vault.binaries.set(AUDIO_A, new Uint8Array([1]));
        rig.vault.files.set(NOTE_A, 'mine');
        await importBoth();
        expect(rig.vault.binaries.get(AUDIO_A)).toEqual(new Uint8Array([1]));
        expect([...rig.vault.binaries.keys()].some((k) => k.endsWith('(2).ogg'))).toBe(true);
        expect(rig.vault.files.get(NOTE_A)).toBe('mine');
    });

    it('warns by size: over the capture limit, and over the capture ceiling', async () => {
        rig.settings.captureLimit = 50;
        rig.audio.next = OGG(100);
        let r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'imported', notice: 'plaud-audio-over-capture-limit' });
        rig.settings.captureLimit = 10 * 1024 * 1024;
        rig.audio.next = OGG(40);
        r = await svc.importMany([REC_B]);
        expect(r.ok && r.value.items[0].notice).toBeUndefined();
        const big = new Uint8Array(26 * 1024 * 1024);
        big.set([0x4f, 0x67, 0x67, 0x53]);
        rig.audio.next = big;
        rig.cli.recordings.push({ ...REC_B, id: 'f_s_dddddddddddddddddddd', title: '12-06 Long' });
        r = await svc.importMany([{ ...REC_B, id: 'f_s_dddddddddddddddddddd', title: '12-06 Long' }]);
        expect(r.ok && r.value.items[0].notice).toBe('plaud-audio-over-capture-ceiling');
    });
});

describe('the signed link is never stored or logged', () => {
    it('appears in no ledger save, no written file, no result', async () => {
        const saved: string[] = [];
        rig.store.onSave = (next) => { saved.push(JSON.stringify(next)); };
        const res = await svc.importMany([REC_A]);
        const everything = JSON.stringify(res) + saved.join('') + [...rig.vault.files.values()].join('') + JSON.stringify(rig.store.ledger) + [...rig.vault.files.keys(), ...rig.vault.binaries.keys()].join('');
        expect(everything).not.toContain('X-Amz');
        expect(everything).not.toContain('SECRETSIGNATURE');
        expect(rig.audio.seenUrls).toEqual([FAKE_AUDIO_URL]);
    });
});

describe('recovery of an interrupted audio import', () => {
    const INTENT = (over: Record<string, unknown> = {}) => ({ kind: 'import' as const, path: NOTE_A, hash: sha256('x'), audio: AUDIO_A, audioHash: sha(OGG()), at: '2026-12-06T10:00:00.000Z', title: REC_A.title, recorded: REC_A.recorded, duration: REC_A.duration, ...over });
    const NOTE_OK = `---\nsource: plaud\nplaud-id: ${REC_A.id}\nrecorded: 2026-12-04\n---\n\n# x\n\n![[${AUDIO_A}]]\n`;
    const recover = async () => { const r = await svc.recover(); expect(r.ok).toBe(true); return rig.store.ledger; };
    const setPending = (p: ReturnType<typeof INTENT>) => { rig.store.ledger.pending[REC_A.id] = p; };

    it('note and audio both ours: imported', async () => {
        setPending(INTENT());
        rig.vault.files.set(NOTE_A, NOTE_OK);
        rig.vault.binaries.set(AUDIO_A, OGG());
        const l = await recover();
        expect(l.entries[REC_A.id]).toMatchObject({ state: 'imported', path: NOTE_A, audio: AUDIO_A });
        expect(l.pending).toEqual({});
    });

    it('note matches but the audio is missing, changed or unreadable: never imported', async () => {
        for (const prep of [() => undefined, () => rig.vault.binaries.set(AUDIO_A, new Uint8Array([1, 2])), () => rig.vault.unreadable.add(AUDIO_A)]) {
            rig = makeRig(); rig.settings.importAs = 'audio'; svc = new PlaudService(rig.env);
            setPending(INTENT());
            rig.vault.files.set(NOTE_A, NOTE_OK);
            prep();
            const l = await recover();
            expect(l.entries[REC_A.id]).toBeUndefined();
            expect(l.pending[REC_A.id]).toBeDefined();
        }
        expect(rig.store.ledger.pending[REC_A.id].ambiguous).toBeUndefined();
    });

    it('missing and changed audio become "check this one"; unreadable waits', async () => {
        setPending(INTENT());
        rig.vault.files.set(NOTE_A, NOTE_OK);
        expect((await recover()).pending[REC_A.id].ambiguous).toBe(true);
    });

    it('no note and no audio: the intent is dropped', async () => {
        setPending(INTENT());
        expect((await recover()).pending).toEqual({});
    });

    it('no note, our audio: trashed and dropped; other bytes: kept for the person', async () => {
        setPending(INTENT());
        rig.vault.binaries.set(AUDIO_A, OGG());
        let l = await recover();
        expect(rig.vault.trashed).toEqual([AUDIO_A]);
        expect(l.pending).toEqual({});
        setPending(INTENT());
        rig.vault.binaries.set(AUDIO_A, new Uint8Array([5]));
        l = await recover();
        expect(l.pending[REC_A.id].ambiguous).toBe(true);
        expect(rig.vault.binaries.has(AUDIO_A)).toBe(true);
    });

    it('"it is the import" needs the audio to be there and ours', async () => {
        setPending(INTENT({ ambiguous: true }));
        rig.vault.files.set(NOTE_A, 'other');
        expect(await svc.resolvePending(REC_A.id, 'is-import')).toEqual({ ok: false, error: 'plaud-audio-missing' });
        expect(rig.store.ledger.pending[REC_A.id]).toBeDefined();
        rig.vault.binaries.set(AUDIO_A, OGG());
        expect((await svc.resolvePending(REC_A.id, 'is-import')).ok).toBe(true);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'imported', audio: AUDIO_A });
    });

    it('crashing at each save leaves a state recovery settles', async () => {
        for (let n = 1; n <= 2; n++) {
            rig = makeRig(); rig.settings.importAs = 'audio'; svc = new PlaudService(rig.env);
            rig.store.failOnSave = n;
            await svc.importMany([REC_A]);
            const r = await new PlaudService(rig.env).recover();
            expect(r.ok).toBe(true);
            const l = rig.store.ledger;
            const e = l.entries[REC_A.id];
            // exactly one of: a committed import with both files, a retained intent flagged for the person, or nothing left behind
            if (e) {
                expect(rig.vault.files.has(e.path ?? '') && rig.vault.binaries.has(e.audio ?? '')).toBe(true);
                expect(l.pending[REC_A.id]).toBeUndefined();
            } else if (l.pending[REC_A.id]) {
                expect(l.pending[REC_A.id].ambiguous).toBe(true);
            } else {
                expect(rig.vault.binaries.size).toBe(0);
                expect([...rig.vault.files.keys()].filter((k) => k.endsWith('.md'))).toEqual([]);
            }
        }
    });
});

describe('link as audio', () => {
    const NOTE = '0 Inbox/Weekly sync notes.md';
    const NOTE_TEXT = '---\ntags: [work]\n---\n\n# Weekly sync\n\nWe talked about the roadmap.\n';
    beforeEach(() => { rig.vault.files.set(NOTE, NOTE_TEXT); });

    it('writes the audio and inserts the owned block with an embed, insertion only', async () => {
        const r = await svc.linkOne(REC_A, NOTE);
        expect(r.ok && r.value).toMatchObject({ path: NOTE, sidecar: AUDIO_A });
        const text = rig.vault.files.get(NOTE) ?? '';
        expect(text).toContain('<!-- aio:plaud -->');
        expect(text).toContain(`![[${AUDIO_A}]]`);
        expect(text).toContain('We talked about the roadmap.');
        expect(readFrontmatterRecord(text)).toMatchObject({ 'plaud-id': REC_A.id, tags: ['work'] });
        expect(rig.vault.binaries.has(AUDIO_A)).toBe(true);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'linked', path: NOTE, sidecar: AUDIO_A });
        expect(rig.cli.transcriptCalls).toEqual([]);
    });

    it('records the intent as binary', async () => {
        const seen: unknown[] = [];
        rig.store.onSave = (next) => { seen.push(next.pending[REC_A.id]); };
        await svc.linkOne(REC_A, NOTE);
        expect(seen[0]).toMatchObject({ kind: 'link', phase: 'intent', binary: true, sidecar: AUDIO_A, sidecarHash: sha(OGG()) });
    });

    it('rolls the audio back when the person declines the review', async () => {
        rig.vault.review = 'reject';
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'rejected' });
        expect(rig.vault.binaries.size).toBe(0);
        expect(rig.vault.files.get(NOTE)).toBe(NOTE_TEXT);
        expect(rig.store.ledger.pending).toEqual({});
    });

    it('the gates still apply: capture must be ready, the audio folder must be eligible', async () => {
        rig.settings.captureReady = false;
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-link-needs-capture' });
        rig.settings.captureReady = true;
        rig.env.sidecarEligibility = () => err('plaud-sidecar-in-inbox');
        expect(await svc.linkOne(REC_A, NOTE)).toEqual({ ok: false, error: 'plaud-audio-folder-in-inbox' });
        expect(rig.cli.audioUrlCalls).toEqual([]);
    });

    it('recovers a crash after the audio was written but before the note was edited', async () => {
        rig.vault.applyLink = async () => { throw new Error('crash'); };
        await svc.linkOne(REC_A, NOTE);
        const l = rig.store.ledger;
        expect(l.pending[REC_A.id]).toMatchObject({ kind: 'link', binary: true });
        const r = await new PlaudService(rig.env).recover();
        expect(r.ok).toBe(true);
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.vault.binaries.size).toBe(0);
    });

    it('a note that links, with the audio missing or changed, stays unresolved', async () => {
        for (const prep of [() => rig.vault.binaries.delete(AUDIO_A), () => rig.vault.binaries.set(AUDIO_A, new Uint8Array([7]))]) {
            rig = makeRig(); rig.settings.importAs = 'audio'; svc = new PlaudService(rig.env); rig.vault.files.set(NOTE, NOTE_TEXT);
            await svc.linkOne(REC_A, NOTE);
            const entry = rig.store.ledger.entries[REC_A.id];
            delete rig.store.ledger.entries[REC_A.id];
            rig.store.ledger.pending[REC_A.id] = { kind: 'link', phase: 'note-edited', binary: true, notePath: NOTE, sidecar: AUDIO_A, sidecarHash: sha(OGG()), at: entry.at, title: entry.title, recorded: entry.recorded, duration: entry.duration };
            prep();
            await svc.recover();
            expect(rig.store.ledger.entries[REC_A.id]).toBeUndefined();
            expect(rig.store.ledger.pending[REC_A.id].ambiguous).toBe(true);
            expect(rig.vault.trashed).toEqual([]);
        }
    });

    it('recovers a committed link as linked, never trashing the audio', async () => {
        const first = await svc.linkOne(REC_A, NOTE);
        expect(first.ok).toBe(true);
        const entry = rig.store.ledger.entries[REC_A.id];
        delete rig.store.ledger.entries[REC_A.id];
        rig.store.ledger.pending[REC_A.id] = { kind: 'link', phase: 'note-edited', binary: true, notePath: NOTE, sidecar: AUDIO_A, sidecarHash: sha(OGG()), at: entry.at, title: entry.title, recorded: entry.recorded, duration: entry.duration };
        await svc.recover();
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'linked', sidecar: AUDIO_A });
        expect(rig.vault.trashed).toEqual([]);
    });
});

describe('the capture inbox reads the audio as audio', () => {
    it('an imported note with an embed is one capture with one audio attachment and no transcript', async () => {
        await importBoth();
        const note = rig.vault.files.get(NOTE_A) ?? '';
        const port: CaptureVaultPort = {
            listFiles: () => [
                { path: NOTE_A, extension: 'md', ctime: 5000, mtime: 5000, size: note.length },
                { path: AUDIO_A, extension: 'ogg', ctime: 5000, mtime: 5000, size: 64 },
            ],
            readText: async (p) => (p === NOTE_A ? ok(note) : err('capture-file-missing')),
            resolveAttachments: (_p, text) => ({ resolved: text !== undefined && text.includes(AUDIO_A) ? [AUDIO_A] : [], unresolvedMedia: [] }),
            digestOf: async () => ok('d'.repeat(64)),
            referrersOf: (p) => (p === AUDIO_A ? [NOTE_A] : []),
        };
        const out = await scanInbox(port, {
            config: { inboxFolders: ['0 Inbox'], destinationRoot: 'Areas', since: 1000, onOpen: false, onOpenMaxPerRun: 3, maxPerRun: 10, maxAttachmentBytes: 10 * 1024 * 1024, minWords: 3, digitiseImages: false, maxImagesPerCapture: 3, maxTextChars: 12000, stabilityMs: 0, requireMarker: false },
            policy: { excludedFolders: [], excludedTags: [], excludedProperties: [], excludedTerms: [], protectedFolders: [], maxNoteChars: 20000 },
            journal: emptyJournal(),
            isSwept: async () => false,
            transcriptRoots: () => ['AI Organiser/Transcripts/Plaud'],
        });
        if (!out.ok) throw new Error(out.error);
        expect(out.ok).toBe(true);
        expect(out.value.captures).toHaveLength(1);
        expect(out.value.captures[0].attachments.map((a) => [a.path, a.kind])).toEqual([[AUDIO_A, 'audio']]);
        expect(out.value.captures[0].missingAttachments).toEqual([]);
    });
});

describe('refuses a recordings folder that cannot be linked to', () => {
    it('writes nothing for a folder with a link delimiter', async () => {
        rig.env.audioFolder = () => 'Recordings/Client#1/Plaud';
        const r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'failed', code: 'plaud-audio-folder-unsafe' });
        expect(rig.cli.audioUrlCalls).toEqual([]);
        expect(rig.vault.binaryCreates).toEqual([]);
    });
});

describe('the ledger record', () => {
    it('keeps the audio fields through the codec and rejects half of them', async () => {
        await importBoth();
        const round = decodeLedger(JSON.parse(JSON.stringify(rig.store.ledger)));
        expect(round.status).toBe('ok');
        expect(round.status === 'ok' && round.ledger.entries[REC_A.id].audio).toBe(AUDIO_A);
        const half = { v: 1, entries: {}, seen: {}, pending: { [REC_A.id]: { kind: 'import', path: 'a.md', hash: 'a'.repeat(64), audio: 'a.ogg', at: 'x', title: 't', recorded: '2026-12-04', duration: '1m' } } };
        expect(decodeLedger(half).status).toBe('corrupt');
    });
});

describe('import as auto: Plaud transcript, audio only when it has none', () => {
    beforeEach(() => { rig.settings.importAs = 'auto'; rig.audio.next = OGG(100); });

    it('takes the transcript and fetches no audio when Plaud has one', async () => {
        const res = await importBoth();
        expect(res.items[0]).toMatchObject({ id: REC_A.id, status: 'imported' });
        expect(rig.cli.transcriptCalls).toEqual([REC_A.id]);
        expect(rig.cli.audioUrlCalls).toEqual([]);
        expect(rig.vault.binaryCreates).toEqual([]);
    });

    it('fetches the audio only for a recording whose transcript is empty', async () => {
        rig.cli.failTranscript.set(REC_A.id, 'plaud-transcript-empty');
        const r = await svc.importMany([REC_A, REC_B]);
        expect(r.ok && r.value.items.map((i) => [i.id, i.status])).toEqual([[REC_A.id, 'imported'], [REC_B.id, 'imported']]);
        expect(rig.cli.audioUrlCalls).toEqual([REC_A.id]);
        expect(rig.vault.binaryCreates).toEqual([AUDIO_A]);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ audio: AUDIO_A });
        expect(rig.store.ledger.entries[REC_B.id]?.audio).toBeUndefined();
    });

    it('fetches the audio when Plaud made no transcript at all, and "transcript" does not', async () => {
        rig.cli.failTranscript.set(REC_A.id, 'plaud-transcript-none');
        const r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'imported' });
        expect(rig.cli.transcriptCalls).toEqual([REC_A.id]);
        expect(rig.cli.audioUrlCalls).toEqual([REC_A.id]);
        rig.settings.importAs = 'transcript';
        rig.cli.failTranscript.set(REC_B.id, 'plaud-transcript-none');
        const t = await svc.importMany([REC_B]);
        expect(t.ok && t.value.items[0]).toMatchObject({ status: 'failed', code: 'plaud-transcript-none' });
        expect(rig.cli.audioUrlCalls).toEqual([REC_A.id]);
    });

    it('says so when the people named before the import have no place, and only then', async () => {
        rig.cli.failTranscript.set(REC_A.id, 'plaud-transcript-empty');
        const r = await svc.importMany([REC_A, REC_B], { present: { [REC_A.id]: [{ name: 'Anna Berg' }], [REC_B.id]: [{ name: 'Anna Berg' }] } });
        expect(r.ok && r.value.items.map((i) => i.presentUnused)).toEqual([undefined, true]);
    });

    it('any other transcript failure stays a failure and sends no audio anywhere', async () => {
        rig.cli.failTranscript.set(REC_A.id, 'plaud-cli-failed');
        const r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'failed', code: 'plaud-cli-failed' });
        expect(rig.cli.audioUrlCalls).toEqual([]);
        expect(rig.vault.binaryCreates).toEqual([]);
    });

    it('an empty transcript with the capture inbox not ready explains what to set up', async () => {
        rig.settings.captureReady = false;
        rig.cli.failTranscript.set(REC_A.id, 'plaud-transcript-empty');
        const r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'failed', code: 'plaud-audio-needs-capture' });
    });
});
