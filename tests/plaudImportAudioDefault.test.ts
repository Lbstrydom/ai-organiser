/**
 * Import-audio mode is opt-in: with the default (`transcript`) the importer is byte-identical to before. Pins the CLI calls, the note
 * bytes, the ledger bytes and the link bytes, and that settings and old records are untouched by the new fields.
 */
import { describe, it, expect } from 'vitest';
import { PlaudService } from '../src/services/plaudImport/plaudService';
import { decodeLedger } from '../src/services/plaudImport/plaudLedger';
import { normaliseImportAs } from '../src/services/plaudImport/plaudTypes';
import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { makeRig, REC_A } from './helpers/plaudFakes';

const NOTE_A = '0 Inbox/2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks.md';
const PINNED_NOTE = '---\nsource: plaud\nplaud-id: f_s_01a241ad9e387fa78d73057941c21841\nrecorded: 2026-12-04\n---\n\n# Work Coordination: 2027 Presentation and Project Setbacks\n\n[00:01 - 00:13] Louis: Yeah, Monday.\n[00:13 - 00:16] Louis: Remind me to send the deck.\n';

describe('the default mode is the transcript import, unchanged', () => {
    it('is the shipped default, and anything else stored is coerced back to it', () => {
        expect(DEFAULT_SETTINGS.plaudImportAs).toBe('transcript');
        expect(normaliseImportAs(undefined)).toBe('transcript');
        expect(normaliseImportAs('banana')).toBe('transcript');
        expect(normaliseImportAs('audio')).toBe('audio');
        expect(migrateOldSettings({ plaudImportAs: 'banana' })?.plaudImportAs).toBe('transcript');
        expect(migrateOldSettings({ plaudImportAs: 'audio' })?.plaudImportAs).toBe('audio');
        expect(migrateOldSettings({})).not.toHaveProperty('plaudImportAs');
    });

    it('imports the same note, calls only the transcript command and records the same ledger entry', async () => {
        const rig = makeRig();
        rig.cli.recordings = [REC_A];
        const svc = new PlaudService(rig.env);
        const r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toEqual({ id: REC_A.id, status: 'imported', path: NOTE_A });
        expect(rig.vault.files.get(NOTE_A)).toBe(PINNED_NOTE);
        expect(rig.cli.transcriptCalls).toEqual([REC_A.id]);
        expect(rig.cli.audioUrlCalls).toEqual([]);
        expect(rig.audio.calls).toEqual([]);
        expect(rig.vault.binaryCreates).toEqual([]);
        const entry = rig.store.ledger.entries[REC_A.id];
        expect(Object.keys(entry).sort()).toEqual(['at', 'duration', 'path', 'recorded', 'state', 'title']);
        expect(Object.keys(rig.store.ledger).sort()).toEqual(['entries', 'lastImportAt', 'pending', 'seen', 'v']);
    });

    it('keeps the intent shape of a transcript import (no audio fields)', async () => {
        const rig = makeRig();
        const seen: string[] = [];
        rig.store.onSave = (next) => { seen.push(JSON.stringify(next.pending[REC_A.id] ?? null)); };
        await new PlaudService(rig.env).importMany([REC_A]);
        const intent = JSON.parse(seen[0]) as Record<string, unknown>;
        expect(Object.keys(intent).sort()).toEqual(['at', 'duration', 'hash', 'kind', 'path', 'recorded', 'title']);
    });

    it('links a transcript file exactly as before', async () => {
        const rig = makeRig();
        const NOTE = '0 Inbox/Weekly.md';
        rig.vault.files.set(NOTE, '# Weekly\n\nBody.\n');
        const r = await new PlaudService(rig.env).linkOne(REC_A, NOTE);
        const sidecar = 'AI Organiser/Transcripts/Plaud/2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks.md';
        expect(r).toEqual({ ok: true, value: { path: NOTE, sidecar } });
        expect(rig.vault.files.get(sidecar)).toBe(PINNED_NOTE);
        expect(rig.vault.files.get(NOTE)).toBe(`---\nplaud-id: ${REC_A.id}\n---\n# Weekly\n\nBody.\n\n<!-- aio:plaud -->\nPlaud recording: [[AI Organiser/Transcripts/Plaud/2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks|Work Coordination: 2027 Presentation and Project Setbacks]] (2026-12-04, 13m02s)\n<!-- /aio:plaud -->\n`);
        expect(rig.cli.audioUrlCalls).toEqual([]);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'linked', sidecar });
        expect(rig.store.ledger.entries[REC_A.id]).not.toHaveProperty('audio');
    });

    it('decodes and re-encodes a record written before the audio fields existed to the same bytes', () => {
        const old = {
            v: 1,
            entries: { f_s_aaaaaa: { state: 'imported', at: '2026-12-05T10:00:00.000Z', title: 'T', recorded: '2026-12-04', duration: '1m', path: '0 Inbox/a.md' }, f_s_bbbbbb: { state: 'linked', at: '2026-12-05T10:00:00.000Z', title: 'T', recorded: '2026-12-04', duration: '1m', path: '0 Inbox/b.md', sidecar: 'T/x.md' } },
            seen: { f_s_cccccc: { title: 'T', recorded: '2026-12-04', duration: '1m', firstSeenAt: 5 } },
            pending: {
                f_s_dddddd: { kind: 'import', path: '0 Inbox/d.md', hash: 'a'.repeat(64), at: 'x', title: 'T', recorded: '2026-12-04', duration: '1m' },
                f_s_eeeeee: { kind: 'link', phase: 'intent', notePath: '0 Inbox/e.md', sidecar: 'T/e.md', sidecarHash: 'b'.repeat(64), at: 'x', title: 'T', recorded: '2026-12-04', duration: '1m', ambiguous: true },
            },
            lastImportAt: 7,
        };
        const decoded = decodeLedger(JSON.parse(JSON.stringify(old)));
        expect(decoded.status).toBe('ok');
        expect(decoded.status === 'ok' && JSON.stringify(decoded.ledger)).toBe(JSON.stringify(old));
    });
});
