/** Reconciliation keeps audio and transcript evidence apart: an audio note counts only while its audio is there. */
import { describe, it, expect } from 'vitest';
import { reconcileLedger, type ReconcileIo } from '../src/services/plaudImport/plaudReconcile';
import { err, ok } from '../src/core/result';
import type { PlaudLedger } from '../src/services/plaudImport/plaudLedger';

const ID = 'f_s_01a241ad9e387fa78d73057941c21841';
const AUDIO = 'AI Organiser/Recordings/Plaud/2026-12-04 Meeting.ogg';
const empty = (): PlaudLedger => ({ v: 1, entries: {}, seen: {}, pending: {}, lastImportAt: 0 } as unknown as PlaudLedger);
const head = `---\nsource: plaud\nplaud-id: ${ID}\nrecorded: 2026-12-04\n---\n\n# Meeting\n\n`;
const io = (files: Record<string, string>, present: string[], withExists = true, failing: string[] = []): ReconcileIo => ({
    readText: async (p) => ok(files[p] ?? null),
    ...(withExists ? { checkExists: async (p: string) => (failing.includes(p) ? err('plaud-check-failed') : ok(present.includes(p))) } : {}),
    today: () => '2026-12-06',
    nowIso: () => '2026-12-06T10:00:00.000Z',
});
const run = (files: Record<string, string>, present: string[], withExists = true, failing: string[] = []) =>
    reconcileLedger({ ledger: empty(), notes: Object.keys(files).filter((p) => !p.endsWith('.ogg.md')).map((path) => ({ path, plaudId: ID })), transcriptRoots: ['AI Organiser/Transcripts/Plaud'] } as never, io(files, present, withExists, failing));

describe('reconciling audio notes', () => {
    it('an import note counts when its audio is there, and the audio path is restored', async () => {
        const r = await run({ 'Inbox/a.md': `${head}![[${AUDIO}]]\n` }, [AUDIO]);
        expect(r.ledger.entries[ID]).toMatchObject({ state: 'imported', path: 'Inbox/a.md', audio: AUDIO });
    });
    it('does not count when the audio is missing or cannot be checked', async () => {
        expect((await run({ 'Inbox/a.md': `${head}![[${AUDIO}]]\n` }, [])).ledger.entries[ID]).toBeUndefined();
        expect((await run({ 'Inbox/a.md': `${head}![[${AUDIO}]]\n` }, [AUDIO], false)).ledger.entries[ID]).toBeUndefined();
    });
    it('a failed existence lookup is never evidence: the ledger is untouched, the path is reported, and the next run asks again', async () => {
        const files = { 'Inbox/a.md': `${head}![[${AUDIO}]]\n` };
        const failed = await run(files, [AUDIO], true, [AUDIO]);
        expect(failed.ledger.entries[ID]).toBeUndefined();
        expect(failed.changed).toBe(false);
        expect(failed.unreadable).toContain(AUDIO);
        // Same vault, lookup working again: now it counts.
        expect((await run(files, [AUDIO])).ledger.entries[ID]).toMatchObject({ state: 'imported', audio: AUDIO });
    });
    it('a failed lookup on one candidate never stops a later candidate with verified evidence', async () => {
        const OTHER = 'AI Organiser/Recordings/Plaud/2026-12-04 Other.ogg';
        const files = { 'Inbox/a.md': `${head}![[${AUDIO}]]\n`, 'Inbox/b.md': `${head}![[${OTHER}]]\n` };
        const r = await run(files, [OTHER], true, [AUDIO]);
        expect(r.ledger.entries[ID]).toMatchObject({ state: 'imported', path: 'Inbox/b.md', audio: OTHER });
    });
    it('a transcript-style note is unchanged', async () => {
        expect((await run({ 'Inbox/t.md': `${head}[00:01 - 00:02] A: hi\n` }, [])).ledger.entries[ID]).toMatchObject({ state: 'imported', path: 'Inbox/t.md' });
    });
    it('a transcript note that gained an unrelated embed is still a transcript import', async () => {
        const r = await run({ 'Inbox/t.md': `${head}[00:01 - 00:02] A: hi\n\n![[Other/missing.ogg]]\n` }, []);
        expect(r.ledger.entries[ID]).toMatchObject({ state: 'imported', path: 'Inbox/t.md' });
        expect(r.ledger.entries[ID]).not.toHaveProperty('audio');
    });
    it('a link block to a missing audio never falls through to a same-id ".ogg.md" sibling', async () => {
        const block = `<!-- aio:plaud -->\nPlaud recording: ![[${AUDIO}]] (2026-12-04, 1m)\n<!-- /aio:plaud -->\n`;
        const files = { 'Inbox/n.md': `${head}${block}`, [`${AUDIO}.md`]: head };
        expect((await run(files, [])).ledger.entries[ID]).toBeUndefined();
        expect((await run(files, [AUDIO])).ledger.entries[ID]).toMatchObject({ state: 'linked', sidecar: AUDIO });
    });
});
