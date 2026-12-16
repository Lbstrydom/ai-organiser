/**
 * The import path of the Plaud service against fakes: discovery window, skip-done, hide and unhide, import with write-ahead, name
 * collisions, recovery of an interrupted import, concurrency, and that nothing here can reach an LLM provider.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { PlaudService } from '../src/services/plaudImport/plaudService';
import { importedText, makeRig, REC_A, REC_B, REC_C, DAY, SEGMENTS, sha256, type Rig } from './helpers/plaudFakes';

let rig: Rig;
let svc: PlaudService;
beforeEach(() => {
    rig = makeRig();
    rig.cli.recordings = [REC_A, REC_B, REC_C];
    svc = new PlaudService(rig.env);
});

const list = async () => {
    const r = await svc.listNew();
    if (!r.ok) throw new Error(r.error);
    return r.value;
};

describe('listNew', () => {
    it('lists new recordings newest first and remembers them as seen', async () => {
        const l = await list();
        expect(l.rows.map((r) => r.id)).toEqual([REC_B.id, REC_A.id, REC_C.id]);
        expect(Object.keys(rig.store.ledger.seen).sort()).toEqual([REC_A.id, REC_B.id, REC_C.id].sort());
    });

    it('hides what a vault note already carries, which is how the seeded recording is known', async () => {
        rig.vault.files.set('0 Inbox/2026-12-04 Work coordination.md', '---\nsource: plaud\nplaud-id: f_s_01a241ad9e387fa78d73057941c21841\nrecorded: 2026-12-04\n---\n\n# Work coordination\n');
        const l = await list();
        expect(l.rows.map((r) => r.id)).not.toContain(REC_A.id);
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'imported', path: '0 Inbox/2026-12-04 Work coordination.md', recorded: '2026-12-04' });
    });

    it('queries at least the look-back period, and further back for an unticked older recording', async () => {
        await list();
        expect(rig.cli.recentCalls[0]).toBe(15);
        rig.cli.recentCalls = [];
        // Import only the newest, then come back: the older, unticked one is still reachable.
        await svc.importMany([REC_B]);
        rig.clock.now += 1 * DAY;
        const l = await list();
        expect(l.rows.map((r) => r.id)).toContain(REC_A.id);
        expect(l.rows.map((r) => r.id)).toContain(REC_C.id);
    });

    it('widens the window to the last import when that is older than the look-back', async () => {
        rig.store.ledger.lastImportAt = rig.clock.now - 30 * DAY;
        await list();
        expect(rig.cli.recentCalls[0]).toBe(31);
    });

    it('caps the window at 365 days and says so', async () => {
        rig.store.ledger.lastImportAt = rig.clock.now - 500 * DAY;
        const l = await list();
        expect(rig.cli.recentCalls[0]).toBe(365);
        expect(l.cut).toBe(true);
    });

    it('stops anchoring on an unresolved recording after 90 days, and prunes one the CLI no longer returns', async () => {
        rig.store.ledger.seen[REC_C.id] = { title: REC_C.title, recorded: '2026-11-28', duration: '40m10s', firstSeenAt: 1 };
        rig.store.ledger.seen['f_s_old000000'] = { title: 'Old', recorded: '2026-08-01', duration: '1m00s', firstSeenAt: 1 };
        await list();
        // 2026-11-28 is 8 days back, inside the 14-day floor; 2026-08-01 is 127 days back and does not anchor.
        expect(rig.cli.recentCalls[0]).toBe(15);
        rig.store.ledger.seen['f_s_gone000000'] = { title: 'Deleted upstream', recorded: '2026-12-01', duration: '1m00s', firstSeenAt: 1 };
        await list();
        expect(rig.store.ledger.seen['f_s_gone000000']).toBeUndefined();
    });

    it('reports the date actually queried', async () => {
        const l = await list();
        expect(l.since).toBe('2026-11-21');
    });

    it('is refused on another computer and when the record is unreadable', async () => {
        rig.settings.owns = false;
        expect(await svc.listNew()).toEqual({ ok: false, error: 'plaud-other-device' });
        rig.settings.owns = true;
        rig.cli.recentError = 'plaud-signed-out';
        expect(await svc.listNew()).toEqual({ ok: false, error: 'plaud-signed-out' });
    });
});

describe('importMany', () => {
    it('writes the raw transcript with the three properties, and nothing else', async () => {
        const r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toMatchObject({ id: REC_A.id, status: 'imported' });
        const path = '0 Inbox/2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks.md';
        expect(rig.vault.files.get(path)).toBe(importedText(REC_A));
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'imported', path });
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.store.ledger.lastImportAt).toBe(rig.clock.now);
    });

    it('imports only what was ticked and does not offer it again', async () => {
        await svc.importMany([REC_A]);
        expect(rig.vault.creates).toHaveLength(1);
        const l = await list();
        expect(l.rows.map((r) => r.id)).toEqual([REC_B.id, REC_C.id]);
    });

    it('saves the intent before it creates the note, and creates nothing when that save fails', async () => {
        let intentSeen = false;
        rig.store.onSave = (next) => {
            if (next.pending[REC_A.id]) {
                intentSeen = rig.vault.creates.length === 0;
                expect(next.pending[REC_A.id]).toMatchObject({ kind: 'import', hash: sha256(importedText(REC_A)) });
            }
        };
        await svc.importMany([REC_A]);
        expect(intentSeen).toBe(true);

        const rig2 = makeRig();
        rig2.cli.recordings = [REC_B];
        rig2.store.failOnSave = 1;
        const r = await new PlaudService(rig2.env).importMany([REC_B]);
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'failed', code: 'plaud-ledger-unsaved' });
        expect(rig2.vault.creates).toHaveLength(0);
    });

    it('keeps the intent when the last save fails, and recovery finishes the record without a second note', async () => {
        rig.store.failOnSave = 2;
        const r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'imported', warning: 'plaud-ledger-unsaved' });
        expect(rig.store.ledger.pending[REC_A.id]).toBeDefined();
        await svc.recover();
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.store.ledger.entries[REC_A.id].state).toBe('imported');
        expect(rig.vault.creates).toHaveLength(1);
    });

    it('suffixes a taken name instead of overwriting', async () => {
        rig.vault.files.set('0 Inbox/2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks.md', 'mine');
        await svc.importMany([REC_A]);
        expect(rig.vault.files.get('0 Inbox/2026-12-04 Work Coordination - 2027 Presentation and Project Setbacks.md')).toBe('mine');
        expect(rig.vault.creates[0]).toMatch(/Setbacks \(2\)\.md$/);
    });

    it('reports a batch with mixed outcomes and keeps the failed one retryable', async () => {
        rig.cli.failTranscript.set(REC_B.id, 'plaud-transcript-empty');
        const r = await svc.importMany([REC_A, REC_B, REC_C]);
        expect(r.ok && r.value.items.map((i) => i.status)).toEqual(['imported', 'failed', 'imported']);
        expect(r.ok && r.value.isPartial).toBe(true);
        expect(r.ok && r.value.errors).toEqual([{ source: REC_B.id, error: 'plaud-transcript-empty' }]);
        expect(rig.store.ledger.entries[REC_B.id]).toBeUndefined();
    });

    it('stops at a fatal CLI error and leaves the rest not attempted', async () => {
        rig.cli.failTranscript.set(REC_A.id, 'plaud-signed-out');
        const r = await svc.importMany([REC_A, REC_B]);
        expect(r.ok && r.value.items.map((i) => i.status)).toEqual(['failed', 'not-attempted']);
        expect(rig.cli.transcriptCalls).toEqual([REC_A.id]);
    });

    it('writes nothing into a protected folder or a folder that cannot be used', async () => {
        rig.vault.protectedPrefixes = ['0 Inbox'];
        let r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'failed', code: 'plaud-folder-protected' });
        rig.vault.protectedPrefixes = [];
        rig.settings.importFolder = '../outside';
        r = await svc.importMany([REC_A]);
        expect(r.ok && r.value.items[0]).toMatchObject({ code: 'plaud-folder-invalid' });
        expect(rig.vault.creates).toHaveLength(0);
    });

    it('rejects an id that cannot be a Plaud id before the CLI is asked', async () => {
        const r = await svc.importMany([{ ...REC_A, id: 'x; rm -rf /' }]);
        expect(r.ok && r.value.items[0]).toMatchObject({ status: 'failed', code: 'plaud-id-invalid' });
        expect(rig.cli.transcriptCalls).toEqual([]);
    });

    it('does not import a recording that was handled while the window was open', async () => {
        await svc.importMany([REC_A]);
        const again = await svc.importMany([REC_A]);
        expect(again.ok && again.value.items[0].status).toBe('already-handled');
        expect(rig.vault.creates).toHaveLength(1);
    });

    it('gives the second of two simultaneous calls plaud-busy', async () => {
        let release: () => void = () => undefined;
        rig.cli.gate = new Promise<void>((r) => { release = r; });
        const first = svc.importMany([REC_A]);
        const second = await svc.importMany([REC_B]);
        expect(second).toEqual({ ok: false, error: 'plaud-busy' });
        release();
        const done = await first;
        expect(done.ok).toBe(true);
        expect(rig.vault.creates).toHaveLength(1);
    });

    it('does not start later rows after an abort', async () => {
        let release: () => void = () => undefined;
        rig.cli.gate = new Promise<void>((r) => { release = r; });
        const running = svc.importMany([REC_A, REC_B]);
        svc.abort();
        release();
        const r = await running;
        expect(r.ok && r.value.items.map((i) => i.status)).toEqual(['not-attempted', 'not-attempted']);
        expect(rig.vault.creates).toHaveLength(0);
    });
});

describe('hide and unhide', () => {
    it('hides for good, lists the hidden from the record alone, and unhides', async () => {
        await list();
        const hidden = await svc.declineMany([REC_C]);
        expect(hidden.ok).toBe(true);
        let l = await list();
        expect(l.rows.map((r) => r.id)).not.toContain(REC_C.id);
        expect(l.hidden.map((h) => h.id)).toEqual([REC_C.id]);
        expect(l.hidden[0].entry.title).toBe(REC_C.title);
        // Even when the CLI is not asked about it any more, the hidden row stays reachable.
        rig.cli.recordings = [];
        l = await list();
        expect(l.hidden).toHaveLength(1);
        // One incomplete answer from Plaud must not bring an ignored recording back as new.
        rig.cli.recordings = [REC_C];
        l = await list();
        expect(l.rows).toHaveLength(0);
        expect(l.hidden).toHaveLength(1);
        await svc.restore(REC_C.id);
        rig.cli.recordings = [REC_C];
        l = await list();
        expect(l.rows.map((r) => r.id)).toContain(REC_C.id);
        expect(l.hidden).toHaveLength(0);
    });

    it('does not hide something already imported', async () => {
        await svc.importMany([REC_A]);
        const r = await svc.declineMany([REC_A]);
        expect(r.ok && r.value.items[0].status).toBe('already-handled');
        expect(rig.store.ledger.entries[REC_A.id].state).toBe('imported');
    });
});

describe('recover (import)', () => {
    const intent = (path: string, text: string) => ({ kind: 'import' as const, path, hash: sha256(text), at: 'x', title: REC_A.title, recorded: REC_A.recorded, duration: REC_A.duration });

    it('takes a note with the intended bytes as the import', async () => {
        const text = importedText(REC_A);
        rig.vault.files.set('0 Inbox/a.md', text);
        rig.store.ledger.pending[REC_A.id] = intent('0 Inbox/a.md', text);
        await svc.recover();
        expect(rig.store.ledger.entries[REC_A.id]).toMatchObject({ state: 'imported', path: '0 Inbox/a.md' });
        expect(rig.store.ledger.pending).toEqual({});
    });

    it('drops an intent whose note was never created, so the recording shows again', async () => {
        rig.store.ledger.pending[REC_A.id] = intent('0 Inbox/a.md', 'x');
        await svc.recover();
        expect(rig.store.ledger.pending).toEqual({});
        expect(rig.store.ledger.entries[REC_A.id]).toBeUndefined();
    });

    it('leaves other bytes at the path to the person, and resolves on their choice', async () => {
        rig.vault.files.set('0 Inbox/a.md', 'something else entirely');
        rig.store.ledger.pending[REC_A.id] = intent('0 Inbox/a.md', 'x');
        await svc.recover();
        expect(rig.store.ledger.pending[REC_A.id].ambiguous).toBe(true);
        const l = await list();
        expect(l.check.map((c) => c.id)).toEqual([REC_A.id]);
        expect(l.rows.map((r) => r.id)).not.toContain(REC_A.id);
        await svc.resolvePending(REC_A.id, 'is-import');
        expect(rig.store.ledger.entries[REC_A.id].state).toBe('imported');
        expect(rig.store.ledger.pending).toEqual({});
    });
});

describe('nothing reaches a provider', () => {
    it('is built from a CLI, a vault and a record only', () => {
        expect(Object.keys(rig.env).filter((k) => /llm|provider|model|ai/i.test(k))).toEqual([]);
        expect(SEGMENTS.length).toBeGreaterThan(0);
    });

    it('the importer module graph imports no provider, LLM or adapter module', () => {
        const seen = new Set<string>();
        const bad: string[] = [];
        const visit = (file: string): void => {
            if (seen.has(file)) return;
            seen.add(file);
            const text = readFileSync(file, 'utf8');
            for (const m of text.matchAll(/^\s*(?:import|export)\s(?:[^'"\n]*?from\s+)?['"]([^'"]+)['"]/gm)) {
                const spec = m[1];
                if (!spec.startsWith('.')) continue;
                const target = resolve(dirname(file), spec);
                const path = [`${target}.ts`, join(target, 'index.ts')].find((c) => existsSync(c));
                if (!path) continue;
                if (/[\\/](?:adapters|prompts|llm|embeddings)[\\/]|[\\/]services[\\/](?:llmFacade|cloudService|localService|ragService)\.ts$/i.test(path)) bad.push(`${file} -> ${path}`);
                // Follow only the importer's own files: what it pulls from the wider code base is judged by the pattern above.
                if (/[\\/]services[\\/]plaudImport[\\/]/.test(path)) visit(path);
            }
        };
        visit(resolve(__dirname, '../src/services/plaudImport/plaudService.ts'));
        expect(seen.size).toBeGreaterThan(3); // vacuous-pass guard: the walk really followed imports
        expect(bad).toEqual([]);
    });
});

describe('checkNew and handled', () => {
    it('counts new recordings and imports, hides and links nothing', async () => {
        const before = JSON.stringify(rig.store.ledger.entries);
        const r = await svc.checkNew();
        expect(r).toEqual({ ok: true, value: 3 });
        expect(JSON.stringify(rig.store.ledger.entries)).toBe(before);
        expect(rig.vault.files.size).toBe(0);
    });

    it('lists an imported recording as handled, greyed, and no longer as new', async () => {
        await svc.importMany([REC_B]);
        const l = await list();
        expect(l.rows.map((r) => r.id)).not.toContain(REC_B.id);
        expect(l.handled.map((h) => h.id)).toContain(REC_B.id);
        expect(await svc.checkNew()).toEqual({ ok: true, value: 2 });
    });
});
