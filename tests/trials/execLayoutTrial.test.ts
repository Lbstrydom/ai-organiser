/**
 * The read-only trial of the brief layout (plan meeting-note-exec-layout §9, Campaign Contract C4–C9).
 *
 * Always: the harness's own guards, on a memory file system that reads the fixtures from the repository and writes nothing to disk:
 * the control's four planted faults are caught (and a control missing one voids the run), the output root refuses the vault and the
 * sources, the reader refuses what it was not given and any data.json, a changed source fails the run, the journal is write-ahead and
 * append-only, and Stage B stops at an interrupted attempt and at the approval.
 *
 * Only with EXEC_TRIAL=1: one real run on disk, writing only under EXEC_TRIAL_ROOT (default C:/tmp/exec-layout-trial).
 *  - Stage A, rehearsal (the control and four invented meetings, no vault; EXEC_TRIAL_SET=control for the control alone):
 *      EXEC_TRIAL=1 EXEC_TRIAL_ROOT="C:/tmp/exec-layout-trial" npx vitest run tests/trials/execLayoutTrial.test.ts
 *  - Stage A, the vault notes listed in <root>/notes.json (vault-relative paths), the control first:
 *      EXEC_TRIAL=1 EXEC_TRIAL_VAULT="C:/obsidian/Second Brain" EXEC_TRIAL_ROOT="C:/tmp/exec-layout-trial" EXEC_TRIAL_MY_NAMES="Louis Strydom,Louis" npx vitest run tests/trials/execLayoutTrial.test.ts
 *  - Stage B (model calls through the running Obsidian's own provider, over CDP; only after the owner's approval in chat): the Stage A
 *    vault command plus EXEC_TRIAL_STAGE_B=1 EXEC_TRIAL_APPROVED=5 EXEC_TRIAL_CDP_PORT=9222 (and, after an interrupted attempt the owner
 *    approved again, EXEC_TRIAL_REDISPATCH=<meeting id>). At most 5 dispatched attempts per epoch, retries included.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    EPOCH, LENS, NEVER_RECORDED, OutputWriter, acceptance, SourceReader, STAGE_B_MAX, diskFs, fixtureMeeting, planDispatch, readJournal, runTrial, vaultMeeting, within,
    type JournalLine, type Provider, type RunOptions, type TrialFs, type TrialMeeting,
} from './execLayoutHarness';
import { ITEM_LABEL, WORTH_KNOWING_MAX } from '../../src/services/meetingPipeline/execBrief';

const P = nodePath;
const FIXTURES = P.resolve(__dirname, 'fixtures');
const fixture = (name: string): string => P.join(FIXTURES, name);
const REHEARSAL = ['townhall.json', 'partner.json', 'legal.json', 'handover.json'];

/** Writes go to memory; reads come from memory, else (read only) from the repository's fixtures */
function memoryFs(): TrialFs & { files: Map<string, Buffer>; links: Map<string, string> } {
    const files = new Map<string, Buffer>();
    /** Emulated links: a path that leads elsewhere, as a symbolic link or a junction does */
    const links = new Map<string, string>();
    const key = (p: string): string => P.resolve(p);
    const real = (p: string): string => {
        let at = P.resolve(p);
        for (let i = 0; i < 20; i++) {
            const hit = [...links].find(([l]) => within(at, l));
            if (!hit) return at;
            at = P.join(hit[1], P.relative(hit[0], at));
        }
        return at;
    };
    return {
        files, links,
        readBytes: (p) => files.get(key(real(p))) ?? (within(real(p), FIXTURES) && existsSync(real(p)) ? readFileSync(real(p)) : null),
        exists: (p) => files.has(key(real(p))) || (within(real(p), FIXTURES) && existsSync(real(p))),
        realpath: real,
        isLink: (p) => links.has(key(p)),
        writeText: (p, text) => { files.set(key(real(p)), Buffer.from(text)); },
        appendLine: (p, line) => { const k = key(real(p)); files.set(k, Buffer.concat([files.get(k) ?? Buffer.alloc(0), Buffer.from(`${line}\n`)])); },
        removeTree: (p) => { for (const k of [...files.keys()]) if (within(k, p)) files.delete(k); },
    };
}

// Roots that are absolute on every platform: `/x` resolves to the current drive on Windows and stays `/x` elsewhere
const ROOT = P.resolve('/tmp/exec-layout-trial-memory');
const BUDGET = { provider: 'azure-claude', language: 'American English' };
const clock = (): (() => Date) => { let t = Date.parse('2026-12-18T10:00:00Z'); return () => new Date((t += 1000)); };

function rehearsal(fs: TrialFs, over: Partial<RunOptions> & { files?: string[]; reply?: string } = {}): RunOptions {
    const reader = new SourceReader(fs, [FIXTURES]);
    const names = ['control.json', ...(over.files ?? REHEARSAL)];
    for (const n of [...names, over.reply ?? 'control-reply.json']) reader.permit(fixture(n));
    return {
        reader, fs, mode: 'rehearsal', budget: BUDGET, now: clock(),
        writer: new OutputWriter(fs, ROOT, { sources: () => reader.sources() }),
        meetings: () => names.map((n) => fixtureMeeting(reader, fixture(n), n === 'control.json' ? fixture(over.reply ?? 'control-reply.json') : null, ['Louis'])),
        ...over,
    };
}
const text = (fs: ReturnType<typeof memoryFs>, rel: string): string => fs.files.get(P.join(ROOT, rel))?.toString('utf8') ?? '';

describe('the dress rehearsal (Stage A, no model)', () => {
    it('the control runs first and its four planted faults are caught; the four invented meetings pass A1–A8', async () => {
        const fs = memoryFs();
        const r = await runTrial(rehearsal(fs));
        expect(r.canary).toEqual({ caught: { duplicate: true, numberBullet: true, unplacedBullet: true, worthCap: true }, complete: true });
        expect(r.notes[0].control).toBe(true);
        expect(r.notes.map((n) => [n.name, n.stageA.pass, n.stageA.problems])).toEqual(r.notes.map((n) => [n.name, true, []]));
        expect(r.changed).toEqual([]);
        expect(r.empty).toEqual([]);
        expect(r.status).toBe('PASS');
        // The control's bullets: the unplaced and the ungrounded one dropped with their reasons, the grounded one kept
        expect(r.notes[0].bullets).toEqual({ kept: 1, dropped: [{ text: 'The workshop room is booked', reason: 'not-placed-at-top' }, { text: 'Sign-off waits 3 more weeks', reason: 'ungrounded-number' }] });
        // The outputs, the journal and the run log; nothing is written outside the root
        const report = text(fs, 'out/report.md');
        expect(report).toContain('# Exec layout trial: PASS');
        expect(report).toContain('all four planted faults caught');
        expect(report).toContain('Every source is unchanged after the run.');
        for (const k of fs.files.keys()) expect(within(k, ROOT)).toBe(true);
        expect([...fs.files.keys()].filter((k) => k.endsWith('.brief.md'))).toHaveLength(5);
        const refs = JSON.parse(text(fs, 'out/2026-12-01 Control meeting.refs.json')) as { epoch: string; homes: Record<string, string> };
        expect(refs.epoch).toBe(EPOCH);
        expect(refs.homes).toMatchObject({ R1: 'twice', N1: 'alsoDiscussed', N7: 'alsoDiscussed', N8: 'alsoDiscussed', N2: 'worth', D1: 'decided', Q1: 'open', A3: 'next' });
        const journal = readJournal(fs, ROOT).lines;
        expect(journal.map((j) => [j.type, j.type === 'run' ? j.status ?? 'start' : '']).flat()).toEqual(['run', 'start', 'run', 'PASS']);
        expect(text(fs, 'report.md')).toMatch(/stage A PASS: 5 notes, canary complete/);
    });

    it('a control whose reply lacks a planted fault voids the run (the instrument is checked, not trusted)', async () => {
        const fs = memoryFs();
        const r = await runTrial(rehearsal(fs, { files: [], reply: 'control.json' }));
        // control.json is no reply: nothing is planted in the Bottom line, so the bullets cannot be caught
        expect(r.canary?.complete).toBe(false);
        expect(r.status).toBe('INCOMPLETE');
        expect(text(fs, 'out/report.md')).toContain('A PLANTED FAULT WAS MISSED');
    });

    it('re-running re-creates out/ and keeps the journal; a source changed during the run fails it', async () => {
        const fs = memoryFs();
        await runTrial(rehearsal(fs));
        fs.writeText(P.join(ROOT, 'out', 'stale.md'), 'old');
        const opts = rehearsal(fs);
        const meetings = opts.meetings;
        // Planted: the fixture's bytes change between the reading and the re-check
        let tampered = false;
        const r = await runTrial({ ...opts, meetings: () => { const m = meetings(); fs.files.set(fixture('legal.json'), Buffer.from('{}')); tampered = true; return m; } });
        expect(tampered).toBe(true);
        expect(text(fs, 'out/stale.md')).toBe('');
        expect(r.changed.map((c) => P.basename(c.path))).toEqual(['legal.json']);
        expect(r.status).toBe('FAIL');
        expect(readJournal(fs, ROOT).lines.filter((j) => j.type === 'run')).toHaveLength(4);
        expect(text(fs, 'report.md').trim().split('\n')).toHaveLength(2);
    });
});

describe('where the trial may read and write', () => {
    it('the output root may be neither in the vault nor hold it, and neither be nor hold a source', () => {
        const fs = memoryFs();
        const vault = P.resolve('/vault');
        const no = (root: string, sources: string[] = []): string | null => new OutputWriter(fs, root, { vault, sources: () => sources }).refusal();
        expect(no(P.join(vault, 'trial'))).toBe('root-inside-vault');
        expect(no(vault)).toBe('root-inside-vault');
        expect(no(P.resolve('/'))).toBe('root-holds-vault');
        expect(no(ROOT, [P.join(ROOT, 'note.md')])).toBe('root-and-source-overlap');
        expect(no(ROOT, [ROOT])).toBe('root-and-source-overlap');
        expect(no(P.join(FIXTURES, 'out'), [FIXTURES])).toBe('root-and-source-overlap');
        expect(no(ROOT, [P.join(vault, 'note.md')])).toBeNull();
        // A run with a refused root writes nothing at all
        const w = new OutputWriter(fs, P.join(vault, 'trial'), { vault, sources: () => [] });
        expect(() => w.resetOut()).toThrow(/root-inside-vault/);
        expect(() => new OutputWriter(fs, ROOT, { sources: () => [] }).writeOut('../escape.md', 'x')).toThrow(/left out/);
        expect(fs.files.size).toBe(0);
    });

    it('the reader reads only what it was given, never a data.json, nothing once sealed, and only inside its roots', () => {
        const fs = memoryFs();
        const reader = new SourceReader(fs, [FIXTURES]);
        expect(reader.permit(fixture('data.json'))).toEqual({ ok: false, error: 'never-data-json' });
        expect(reader.permit(P.resolve('/elsewhere/note.md'))).toEqual({ ok: false, error: 'outside-roots' });
        expect(reader.read(fixture('legal.json'))).toEqual({ ok: false, error: 'not-allowed' });
        expect(reader.permit(fixture('legal.json'))).toBeNull();
        expect(reader.read(fixture('legal.json')).ok).toBe(true);
        reader.seal();
        expect(reader.permit(fixture('partner.json'))).toEqual({ ok: false, error: 'sealed' });
        expect(reader.read(fixture('partner.json'))).toEqual({ ok: false, error: 'not-allowed' });
    });

    it('a vault note is read with its record or sidecar and transcript only, and the 21 Dec meeting never', () => {
        const fs = memoryFs();
        const vault = P.resolve('/vault-memory');
        const plugin = P.join(vault, '.obsidian/plugins/ai-organiser');
        const legal = JSON.parse(readFileSync(fixture('legal.json'), 'utf8')) as { id: string; sidecar: unknown };
        const note = `---\naio-meeting-id: ${legal.id}\naio-note-type: meeting\nrecorded: 2026-11-22\n---\n# Legal\n`;
        fs.writeText(P.join(vault, 'Meetings/Legal.md'), note);
        fs.writeText(P.join(plugin, 'plaud-processing', `${legal.id}.json`), JSON.stringify(legal.sidecar));
        fs.writeText(P.join(plugin, 'data.json'), '{"secret":1}');
        const reader = new SourceReader(fs, [vault]);
        const m = vaultMeeting(reader, vault, plugin, 'Meetings/Legal.md', ['Louis']);
        expect(m.source).toBe('legacy');
        expect(m.approximate).toBe(true);
        expect(m.input.rows.map((r) => r.kind)).toEqual(['action', 'action', 'action', 'action', 'action', 'decision', 'inform-point']);
        expect(reader.sources().map((s) => P.basename(s)).sort()).toEqual([`${legal.id}.json`, `${legal.id}.record.json`, 'Legal.md'].sort());
        fs.writeText(P.join(vault, 'Meetings/Later.md'), note.replace('2026-11-22', NEVER_RECORDED));
        expect(() => vaultMeeting(new SourceReader(fs, [vault]), vault, plugin, 'Meetings/Later.md', ['Louis'])).toThrow(/never reads/);
    });
});

describe('H2: links are judged where they lead', () => {
    const vault = P.resolve('/vault-memory');
    const note = P.join(vault, 'Meetings', 'Legal.md');
    const writer = (fs: TrialFs, sources: string[] = []): OutputWriter => new OutputWriter(fs, ROOT, { vault, sources: () => sources });

    it('a journal, run log, reply or out folder that is a link into the vault or onto a source is refused, and nothing is written', () => {
        for (const [link, write] of [
            ['journal.jsonl', (w: OutputWriter) => w.journal({ x: 1 })],
            ['report.md', (w: OutputWriter) => w.runLog('x')],
            ['journal-replies', (w: OutputWriter) => w.reply('abc-a1', { x: 1 })],
            ['out', (w: OutputWriter) => w.writeOut('a.md', 'x')],
        ] as const) {
            const fs = memoryFs();
            fs.writeText(note, 'the note');
            fs.links.set(P.join(ROOT, link), link === 'journal.jsonl' || link === 'report.md' ? note : P.join(vault, 'Meetings'));
            expect(() => write(writer(fs))).toThrow(/target-is-a-link/);
            expect(fs.files.get(note)?.toString()).toBe('the note');
            expect([...fs.files.keys()]).toEqual([note]);
        }
        // A link onto a source outside the vault is refused as well
        const fs = memoryFs();
        const source = fixture('legal.json');
        fs.links.set(P.join(ROOT, 'report.md'), source);
        expect(() => writer(fs, [source]).runLog('x')).toThrow(/target-is-a-link/);
        // The root itself as a link into the vault: refused before anything else
        const linked = memoryFs();
        linked.links.set(ROOT, P.join(vault, 'trial'));
        expect(writer(linked).refusal()).toBe('root-inside-vault');
        expect(() => writer(linked).journal({ x: 1 })).toThrow(/root-inside-vault/);
    });

    it('a source permitted through a link that leads outside the roots, or to a data.json, is refused', () => {
        const fs = memoryFs();
        const alias = P.join(vault, 'Meetings', 'alias.md');
        fs.links.set(alias, P.resolve('/elsewhere/secret.md'));
        const settings = P.join(vault, 'Meetings', 'settings.md');
        fs.links.set(settings, P.join(vault, '.obsidian', 'plugins', 'ai-organiser', 'data.json'));
        const reader = new SourceReader(fs, [vault]);
        expect(reader.permit(alias)).toEqual({ ok: false, error: 'outside-roots' });
        expect(reader.permit(settings)).toEqual({ ok: false, error: 'never-data-json' });
    });

    /** A link the system does not let this user make: only these mean "skip"; any other error is a real failure */
    const NOT_PERMITTED = new Set(['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);
    function onDisk(body: (base: string, vaultDir: string, root: string, w: OutputWriter) => void, ctx: { skip(): void }): void {
        const base = mkdtempSync(P.join(tmpdir(), 'exec-trial-link-'));
        try {
            const vaultDir = P.join(base, 'vault');
            const root = P.join(base, 'root');
            mkdirSync(vaultDir, { recursive: true });
            mkdirSync(root, { recursive: true });
            writeFileSync(P.join(vaultDir, 'note.md'), 'the note');
            const w = new OutputWriter(diskFs(), root, { vault: vaultDir, sources: () => [] });
            try {
                body(base, vaultDir, root, w);
            } catch (e) {
                const code = (e as { code?: unknown }).code;
                if (typeof code === 'string' && NOT_PERMITTED.has(code) && (e as { syscall?: unknown }).syscall === 'symlink') { ctx.skip(); return; }
                throw e;
            }
        } finally {
            rmSync(base, { recursive: true, force: true });
        }
    }
    it('on disk: a journal that is a symbolic link to a file in a vault is refused and the file is untouched', (ctx) => {
        onDisk((_base, vaultDir, root, w) => {
            const target = P.join(vaultDir, 'note.md');
            symlinkSync(target, P.join(root, 'journal.jsonl'), 'file');
            expect(() => w.journal({ x: 1 })).toThrow(/target-is-a-link/);
            expect(readFileSync(target, 'utf8')).toBe('the note');
        }, ctx);
    });
    it('on disk: an out folder that is a junction (or folder link) into the vault is refused, nothing lands in the vault', (ctx) => {
        onDisk((_base, vaultDir, root, w) => {
            // A junction needs no special rights on Windows; elsewhere the type is ignored and a folder link is made
            symlinkSync(vaultDir, P.join(root, 'out'), 'junction');
            expect(() => w.writeOut('x.md', 'x')).toThrow(/target-is-a-link/);
            expect(() => w.resetOut()).toThrow(/target-is-a-link/);
            expect(existsSync(P.join(vaultDir, 'x.md'))).toBe(false);
            expect(readFileSync(P.join(vaultDir, 'note.md'), 'utf8')).toBe('the note');
        }, ctx);
    });
    it('only a symlink permission error skips: any other error fails the test', () => {
        const ctx = { skipped: false, skip(): void { this.skipped = true; } };
        expect(() => onDisk(() => { throw Object.assign(new Error('boom'), { code: 'ENOENT', syscall: 'symlink' }); }, ctx)).toThrow('boom');
        expect(() => onDisk(() => { throw Object.assign(new Error('denied'), { code: 'EPERM', syscall: 'open' }); }, ctx)).toThrow('denied');
        expect(ctx.skipped).toBe(false);
        onDisk(() => { throw Object.assign(new Error('no rights'), { code: 'EPERM', syscall: 'symlink' }); }, ctx);
        expect(ctx.skipped).toBe(true);
    });
});

describe('Stage B with a fake provider: write-ahead, reuse, interruption and the approval', () => {
    /** The rehearsal as Stage B: the four invented meetings are eligible; the provider is counted and never real */
    const stageB = (fs: TrialFs, provider: Provider, approved: number, redispatch: string[] = [], over: Parameters<typeof rehearsal>[1] = {}): RunOptions => ({
        ...rehearsal(fs, over), stageB: { provider, providerName: 'fake', model: 'fake-model', approved, redispatch: new Set(redispatch) },
    });
    /** A grounded upshot on the first decision the request lists (every rehearsal meeting has one) */
    const replyFor = (prompt: string, words = 'The main matter stands'): string => {
        const first = /\b(D\d+)\b/.exec(prompt)?.[1] ?? 'D1';
        return JSON.stringify({ bullets: [{ kind: 'upshot', text: words, ids: [first] }], worth: [] });
    };
    const key = (p: string): string => P.resolve(p);

    it('journals dispatching before each call, keeps the reply, and reuses it after a restart and after out/ is deleted', async () => {
        const fs = memoryFs();
        let calls = 0;
        const provider: Provider = async (prompt) => {
            const before = readJournal(fs, ROOT).lines.filter((j) => j.type === 'dispatch');
            // Write-ahead: the attempt is on disk before the provider sees the prompt
            expect(before[before.length - 1]).toMatchObject({ state: 'dispatching' });
            calls++;
            return { text: replyFor(prompt), served: 'fake-model-1', inputTokens: 10, outputTokens: 5 };
        };
        const first = await runTrial(stageB(fs, provider, 5));
        expect(calls).toBe(4);
        expect(first.notes.filter((n) => !n.control).map((n) => n.stageB?.state)).toEqual(['done', 'done', 'done', 'done']);
        expect(acceptance(first)).toEqual({ pass: true, why: [] });
        const states = readJournal(fs, ROOT).lines.filter((j): j is Extract<JournalLine, { type: 'dispatch' }> => j.type === 'dispatch').map((j) => j.state);
        expect(states).toEqual(['dispatching', 'done', 'dispatching', 'done', 'dispatching', 'done', 'dispatching', 'done']);
        // Restart: nothing is sent again
        const again = await runTrial(stageB(fs, provider, 5));
        expect(calls).toBe(4);
        expect(again.notes.filter((n) => !n.control).map((n) => n.stageB?.state)).toEqual(['reused', 'reused', 'reused', 'reused']);
        expect(again.status).toBe('PASS');
        // The disposable outputs are gone; the journal and its replies are not
        fs.removeTree(P.join(ROOT, 'out'));
        await runTrial(stageB(fs, provider, 5));
        expect(calls).toBe(4);
    });

    it('M5: a changed source is never answered by the old reply, even with the same prompt; a kept reply that changed is not used', async () => {
        const fs = memoryFs();
        let calls = 0;
        await runTrial(stageB(fs, async (p) => { calls++; return { text: replyFor(p, 'The first reply') }; }, 5));
        expect(calls).toBe(4);
        // legal.json gains a field no reading uses: the prompt stays the same, the source does not
        const legal = JSON.parse(readFileSync(fixture('legal.json'), 'utf8')) as Record<string, unknown>;
        fs.files.set(key(fixture('legal.json')), Buffer.from(JSON.stringify({ ...legal, unused: 1 })));
        const prompts: string[] = [];
        const second = await runTrial(stageB(fs, async (p) => { calls++; prompts.push(p); return { text: replyFor(p, 'The second reply') }; }, 6));
        expect(calls).toBe(5);
        const legalNote = second.notes.find((n) => n.name === 'rehearsal legal')!;
        expect(legalNote.stageB?.state).toBe('done');
        const dispatches = readJournal(fs, ROOT).lines.filter((j): j is Extract<JournalLine, { type: 'dispatch'; state: 'done' }> => j.type === 'dispatch' && j.state === 'done' && j.note === legalNote.id);
        expect(dispatches).toHaveLength(2);
        expect(dispatches[0].prompt).toBe(dispatches[1].prompt);
        expect(dispatches[0].sources).not.toBe(dispatches[1].sources);
        expect(dispatches[0].replyFile).not.toBe(dispatches[1].replyFile);
        // Each reply is kept under its own name, and the reuse reads the second one
        const third = await runTrial(stageB(fs, async () => { calls++; return { text: '{}' }; }, 6));
        expect(calls).toBe(5);
        expect(third.notes.find((n) => n.name === 'rehearsal legal')?.bullets.kept).toBe(1);
        expect(text(fs, `journal-replies/${dispatches[1].replyFile}.json`)).toContain('The second reply');
        expect(text(fs, `journal-replies/${dispatches[0].replyFile}.json`)).toContain('The first reply');
        // A kept reply whose bytes changed is not used: the note fails, nothing is sent
        fs.writeText(P.join(ROOT, 'journal-replies', `${dispatches[1].replyFile}.json`), JSON.stringify({ epoch: EPOCH, note: legalNote.id, text: 'tampered' }));
        const fourth = await runTrial(stageB(fs, async () => { calls++; return { text: '{}' }; }, 6));
        expect(calls).toBe(5);
        expect(fourth.notes.find((n) => n.name === 'rehearsal legal')?.stageB?.state).toBe('reply-missing-or-changed');
        expect(fourth.status).toBe('FAIL');
        // A kept reply cut off mid-file (truncated JSON): the same FAIL for this note, the run still ends with its report, nothing is sent
        const keptReply = P.join(ROOT, 'journal-replies', `${dispatches[1].replyFile}.json`);
        fs.writeText(keptReply, '{"epoch":"exec-brief-v1","note":"');
        const fifth = await runTrial(stageB(fs, async () => { calls++; return { text: '{}' }; }, 6));
        expect(calls).toBe(5);
        expect(fifth.notes.find((n) => n.name === 'rehearsal legal')?.stageB?.state).toBe('reply-missing-or-changed');
        expect(fifth.status).toBe('FAIL');
        expect(text(fs, 'out/report.md')).toContain('# Exec layout trial: FAIL');
    });

    it('stops at an attempt that never finished, until the owner approves dispatching that note again; the stop is a FAIL with a report', async () => {
        const fs = memoryFs();
        let calls = 0;
        // A crash between dispatching and the outcome of the first call: the journal holds the dispatching line and no outcome
        const opts = stageB(fs, async (p) => {
            calls++;
            if (calls === 1) throw Object.assign(new Error('killed'), { kill: true });
            return { text: replyFor(p) };
        }, 5);
        // Emulate the kill: drop the failed line the harness wrote, as a dead process would never have written it
        const crashed = await runTrial(opts);
        expect(crashed.status).toBe('FAIL');
        const lines = readJournal(fs, ROOT).lines;
        const firstFailed = lines.findIndex((j) => j.type === 'dispatch' && j.state === 'failed');
        const kept = lines.filter((_, i) => i !== firstFailed);
        fs.writeText(P.join(ROOT, 'journal.jsonl'), `${kept.map((j) => JSON.stringify(j)).join('\n')}\n`);
        const interrupted = kept.find((j) => j.type === 'dispatch' && j.state === 'dispatching') as Extract<JournalLine, { type: 'dispatch' }>;
        const before = calls;
        const stopped = await runTrial(stageB(fs, async () => { calls++; return { text: '{}' }; }, 5));
        expect(calls).toBe(before);
        expect(stopped.status).toBe('FAIL');
        expect(stopped.stageB?.stopped).toMatch(/never finished/);
        expect(stopped.changed).toEqual([]);
        expect(text(fs, 'out/report.md')).toContain('Stage B: STOPPED');
        expect(acceptance(stopped).pass).toBe(false);
        // Approved again by the owner: the old attempt is marked abandoned, and the new one counts against the approval
        const ok = await runTrial(stageB(fs, async (p) => { calls++; return { text: replyFor(p) }; }, 5, [interrupted.note]));
        expect(ok.notes.find((n) => n.id === interrupted.note)?.stageB?.state).toBe('done');
        // Exactly one new call: the other notes' replies are reused
        expect(calls).toBe(before + 1);
        expect(ok.notes.filter((n) => !n.control && n.id !== interrupted.note).map((n) => n.stageB?.state)).toEqual(['reused', 'reused', 'reused']);
        expect(ok.status).toBe('PASS');
        expect(readJournal(fs, ROOT).lines.some((j) => j.type === 'dispatch' && j.note === interrupted.note && j.state === 'abandoned' && j.attempt === interrupted.attempt)).toBe(true);
    });

    it('a journal line cut off by a killed run stops Stage B before any call, with a FAIL report that names the line', async () => {
        const fs = memoryFs();
        let calls = 0;
        const provider: Provider = async (p) => { calls++; return { text: replyFor(p) }; };
        await runTrial(stageB(fs, provider, 5));
        expect(calls).toBe(4);
        const path = P.join(ROOT, 'journal.jsonl');
        const whole = text(fs, 'journal.jsonl');
        const count = whole.trimEnd().split('\n').length;
        fs.writeText(path, `${whole}{"type":"dispatch","epoch":"exec-br`);
        const r = await runTrial(stageB(fs, provider, 5));
        expect(calls).toBe(4);
        expect(r.status).toBe('FAIL');
        expect(r.stageB?.stopped).toContain(`line ${count + 1} of journal.jsonl`);
        expect(text(fs, 'out/report.md')).toContain(`line ${count + 1} of journal.jsonl`);
        // The entries of this run stand on lines of their own after the torn one, and nothing of the journal was changed
        expect(readJournal(fs, ROOT).broken).toEqual([count + 1]);
        expect(readJournal(fs, ROOT).lines.slice(-2).map((j) => j.type === 'run' && (j.status ?? 'start'))).toEqual(['start', 'FAIL']);
        expect(text(fs, 'journal.jsonl').startsWith(`${whole}{"type":"dispatch","epoch":"exec-br\n`)).toBe(true);
        // Stage A makes no call and needs no attempts, so it is not stopped
        expect((await runTrial(rehearsal(fs))).status).toBe('PASS');
    });

    describe('a journal line that reads but is no whole entry', () => {
        const AT = '2026-12-18T20:36:05.090Z';
        const SHA = 'a'.repeat(64);
        const run = { type: 'run', epoch: EPOCH, at: AT, stage: 'A', mode: 'control', sources: [{ path: 'C:/x.json', sha256: SHA }] };
        const base = { type: 'dispatch', epoch: EPOCH, at: AT, note: 'n', sources: SHA, prompt: SHA, attempt: 1 };
        const dispatching = { ...base, provider: 'p', model: 'm', state: 'dispatching' };
        const done = { ...base, state: 'done', served: 'm', inputTokens: 10, outputTokens: null, latencyMs: 5, reply: SHA, replyFile: `${SHA}-a1` };
        const failed = { ...base, state: 'failed', code: 'x' };
        const abandoned = { ...base, state: 'abandoned' };
        const without = (o: object, k: string): object => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k));
        const read = (entry: unknown): { lines: JournalLine[]; broken: number[] } => {
            const fs = memoryFs();
            fs.writeText(P.join(ROOT, 'journal.jsonl'), `${JSON.stringify(entry)}\n`);
            return readJournal(fs, ROOT);
        };
        const whole = { run, finished: { ...run, stage: 'B', status: 'PASS' }, dispatching, done, failed, abandoned };
        it.each(Object.entries(whole))('a whole entry is read: %s', (_, entry) => { expect(read(entry)).toEqual({ lines: [entry], broken: [] }); });
        it('a done entry of the first version of the harness, without the name of its reply, is read', () => {
            const old = without(done, 'replyFile') as JournalLine;
            expect(read(old)).toEqual({ lines: [old], broken: [] });
            // It still counts as done: nothing is sent for it again
            expect(planDispatch([old], { note: 'n', sources: SHA, prompt: SHA }, 5, new Set(), ROOT)).toMatchObject({ kind: 'reuse', attempt: 1 });
        });

        const missing = Object.entries({ run, dispatching, done: without(done, 'replyFile'), failed, abandoned })
            .flatMap(([name, entry]) => Object.keys(entry).map((k): [string, object] => [`${name} without ${k}`, without(entry, k)]));
        const bad: Array<[string, unknown]> = [
            ['an empty object', {}], ['no object', 5], ['a list', []], ['null', null], ['an unknown type', { ...run, type: 'note' }],
            ['an unknown state', { ...dispatching, state: 'sent' }], ['an unknown stage', { ...run, stage: 'C' }], ['an unknown status', { ...run, status: 'OK' }],
            ...[0, -1, 1.5, '1', null].map((attempt): [string, unknown] => [`attempt ${JSON.stringify(attempt)}`, { ...dispatching, attempt }]),
            ['an empty epoch', { ...dispatching, epoch: '' }], ['a note that is no text', { ...dispatching, note: 7 }], ['a time that is none', { ...dispatching, at: 'then' }],
            ['sources that are no list', { ...run, sources: 'x' }], ['a source without its hash', { ...run, sources: [{ path: 'x' }] }],
            ['tokens that are no number', { ...done, inputTokens: '10' }], ['a latency that is none', { ...done, latencyMs: null }], ['a reply file that is no name', { ...done, replyFile: 5 }],
            ...['../../x', '..\\\\x', 'a/b', 'C:x', '..', 'x.json'].flatMap((p): Array<[string, unknown]> => [[`a reply file that leads elsewhere: ${p}`, { ...done, replyFile: p }], [`a prompt that leads elsewhere: ${p}`, { ...without(done, 'replyFile'), prompt: p }]]),
        ];
        it.each([...missing, ...bad])('is broken: %s', (_, entry) => { expect(read(entry)).toEqual({ lines: [], broken: [1] }); });

        it.each<[string, object]>([['{}', {}], ['a dispatch without its attempt', without(dispatching, 'attempt')], ['an unknown state', { ...dispatching, state: 'sent' }]])('stops Stage B before any call: %s', async (_, entry) => {
            const fs = memoryFs();
            let calls = 0;
            fs.writeText(P.join(ROOT, 'journal.jsonl'), `${JSON.stringify(entry)}\n`);
            const r = await runTrial(stageB(fs, async (p) => { calls++; return { text: replyFor(p) }; }, 5));
            expect(calls).toBe(0);
            expect(r.status).toBe('FAIL');
            expect(r.stageB?.stopped).toContain('line 1 of journal.jsonl');
        });
    });

    it('a source that changed since it was read stops Stage B before any call', async () => {
        const fs = memoryFs();
        let calls = 0;
        const opts = stageB(fs, async (p) => { calls++; return { text: replyFor(p) }; }, 5);
        const r = await runTrial({ ...opts, meetings: () => { const m = opts.meetings(); fs.files.set(key(fixture('legal.json')), Buffer.from('{}')); return m; } });
        expect(calls).toBe(0);
        expect(r.status).toBe('FAIL');
        expect(r.stageB?.stopped).toMatch(/a source changed since it was read: .*legal\.json/);
        expect(r.changed.map((c) => P.basename(c.path))).toEqual(['legal.json']);
    });

    it('the persona questions name the sections, the label and the limit the note has', () => {
        expect(LENS.handover).toContain(`Does Worth knowing hold at most ${WORTH_KNOWING_MAX} lines`);
        expect(LENS.epp).toContain(`"${ITEM_LABEL.proposed}"`);
        for (const l of Object.values(LENS)) expect(l).not.toContain('undefined');
    });

    it('stops when the approved dispatches are used up, and never dispatches more than five whatever is approved', async () => {
        const fs = memoryFs();
        let calls = 0;
        const failing: Provider = async () => { calls++; throw Object.assign(new Error('503'), { code: 'unavailable' }); };
        const r = await runTrial(stageB(fs, failing, 2));
        expect(r.status).toBe('FAIL');
        expect(r.stageB?.stopped).toMatch(/used up/);
        expect(calls).toBe(2);
        const dispatched = (): number => readJournal(fs, ROOT).lines.filter((j) => j.type === 'dispatch' && j.state === 'dispatching').length;
        expect(dispatched()).toBe(2);
        // No automatic retry: a failed attempt is journalled and spends its approval
        expect(readJournal(fs, ROOT).lines.filter((j) => j.type === 'dispatch' && j.state === 'failed')).toHaveLength(2);
        const journal = Array.from({ length: 5 }, (_, i): JournalLine => ({ type: 'dispatch', epoch: EPOCH, at: '', note: `n${i}`, sources: 's', prompt: 'p', provider: 'x', model: 'y', attempt: 1, state: 'dispatching' }))
            .flatMap((d) => [d, { ...d, state: 'failed', code: 'x' } as JournalLine]);
        expect(planDispatch(journal, { note: 'new', sources: 's', prompt: 'q' }, 50, new Set(), ROOT)).toEqual({ kind: 'exhausted', used: STAGE_B_MAX });
        // Another epoch's attempts are not counted against this one
        expect(planDispatch(journal.map((j) => ({ ...j, epoch: 'older' })), { note: 'new', sources: 's', prompt: 'q' }, 5, new Set(), ROOT)).toEqual({ kind: 'dispatch', attempt: 1 });
    });

    it('M2/M4/M6: a failed call or a reply that fails B1/B2 is a FAIL that the acceptance check rejects', async () => {
        const failed = await runTrial(stageB(memoryFs(), async () => { throw Object.assign(new Error('503'), { code: 'unavailable' }); }, 5));
        expect(failed.status).toBe('FAIL');
        expect(acceptance(failed).why.some((w) => /Stage B failed \(unavailable\)/.test(w))).toBe(true);
        // A reply whose only bullet is ungrounded: no model bullet is kept, so B2 fails
        const ungrounded = await runTrial(stageB(memoryFs(), async (p) => ({ text: replyFor(p, 'It costs 999 more') }), 5));
        expect(ungrounded.notes.filter((n) => !n.control).every((n) => n.stageB?.state === 'done' && n.stageB.pass === false)).toBe(true);
        expect(ungrounded.status).toBe('FAIL');
        expect(acceptance(ungrounded).pass).toBe(false);
    });

    describe('M1: no call before the control has proven the instrument', () => {
        const spy = (): { provider: Provider; calls: () => number } => { let n = 0; return { provider: async () => { n++; return { text: '{}' }; }, calls: () => n }; };
        it('the control missing', async () => {
            const s = spy();
            const fs = memoryFs();
            const opts = stageB(fs, s.provider, 5);
            const r = await runTrial({ ...opts, meetings: () => opts.meetings().filter((m) => !m.control) });
            expect(s.calls()).toBe(0);
            expect(r.status).toBe('INCOMPLETE');
            expect(r.stageB?.refused).toBe('the control was not loaded');
            expect(text(fs, 'out/report.md')).toContain('REFUSED at the gate, no call made');
        });
        for (const fault of ['duplicate', 'numberBullet', 'unplacedBullet', 'worthCap'] as const) {
            it(`a missed planted fault: ${fault}`, async () => {
                const s = spy();
                const opts = stageB(memoryFs(), s.provider, 5);
                // The control's reply or reading altered so that exactly this fault is no longer planted
                const r = await runTrial({ ...opts, meetings: () => opts.meetings().map((m) => (m.control ? withoutFault(m, fault) : m)) });
                expect(r.canary?.caught[fault]).toBe(false);
                expect(s.calls()).toBe(0);
                expect(r.status).toBe('INCOMPLETE');
                expect(r.stageB?.refused).toMatch(/a planted fault was missed/);
            });
        }
        it('a meeting that did not load', async () => {
            const s = spy();
            const opts = stageB(memoryFs(), s.provider, 5);
            const r = await runTrial({ ...opts, meetings: () => { opts.meetings(); throw new Error('exec-trial: legal.json: missing'); } });
            expect(s.calls()).toBe(0);
            expect(r.status).toBe('INCOMPLETE');
        });
    });
});

/** The control with one planted fault taken out, so the canary must miss it */
function withoutFault(m: TrialMeeting, fault: 'duplicate' | 'numberBullet' | 'unplacedBullet' | 'worthCap'): TrialMeeting {
    const reply = JSON.parse(m.reply!) as { bullets: Array<{ text: string }>; worth: string[] };
    if (fault === 'duplicate') return { ...m, input: { ...m.input, rows: m.input.rows.map((r) => { if (r.id !== m.planted!.duplicate) return r; const { twice: _twice, ...kept } = r; return kept; }) } };
    if (fault === 'numberBullet') reply.bullets = reply.bullets.filter((b) => b.text !== m.planted!.numberBullet);
    if (fault === 'unplacedBullet') reply.bullets = reply.bullets.filter((b) => b.text !== m.planted!.unplacedBullet);
    if (fault === 'worthCap') reply.worth = reply.worth.slice(0, 5);
    return { ...m, reply: JSON.stringify(reply) };
}

describe('the acceptance check the run on disk uses', () => {
    it('rejects a run where one invented meeting fails a Stage A check, though the canary is complete', async () => {
        const fs = memoryFs();
        const opts = rehearsal(fs);
        // Planted: the legal meeting gains a point that repeats its decision's words and is not marked twice, so A3 cannot hold
        const plant = (m: TrialMeeting): TrialMeeting => {
            const decision = m.input.rows.find((r) => r.kind === 'decision')!;
            return { ...m, input: { ...m.input, rows: [...m.input.rows, { id: 'N9', kind: 'inform-point', text: decision.text }] } };
        };
        const r = await runTrial({ ...opts, meetings: () => opts.meetings().map((m) => (m.name === 'rehearsal legal' ? plant(m) : m)) });
        expect(r.canary?.complete).toBe(true);
        expect(r.status).toBe('FAIL');
        const a = acceptance(r);
        expect(a.pass).toBe(false);
        expect(a.why.some((w) => w.startsWith('rehearsal legal: A3'))).toBe(true);
    });
});

// ---- the real run, only on request -----------------------------------------------------------------------------------------------

const on = process.env.EXEC_TRIAL === '1';
describe.skipIf(!on)('the trial on disk (EXEC_TRIAL=1)', () => {
    it('runs Stage A (and Stage B only when asked for and approved), writing only under the root', async () => {
        const fs = diskFs();
        const root = P.resolve(process.env.EXEC_TRIAL_ROOT ?? 'C:/tmp/exec-layout-trial');
        const vault = process.env.EXEC_TRIAL_VAULT ? P.resolve(process.env.EXEC_TRIAL_VAULT) : undefined;
        const names = (process.env.EXEC_TRIAL_MY_NAMES ?? '').split(',').map((n) => n.trim()).filter((n) => n !== '');
        const reader = new SourceReader(fs, vault ? [vault, FIXTURES] : [FIXTURES]);
        const meetings = (): TrialMeeting[] => {
            const out: TrialMeeting[] = [];
            for (const n of ['control.json', 'control-reply.json']) reader.permit(fixture(n));
            out.push(fixtureMeeting(reader, fixture('control.json'), fixture('control-reply.json'), names));
            if (!vault) {
                // EXEC_TRIAL_SET=control: the control alone
                if (process.env.EXEC_TRIAL_SET !== 'control') for (const n of REHEARSAL) { reader.permit(fixture(n)); out.push(fixtureMeeting(reader, fixture(n), null, names)); }
                return out;
            }
            // The list of notes is the owner's, outside the vault and the repository; it is read, never a source of the run
            const list = process.env.EXEC_TRIAL_NOTES ?? P.join(root, 'notes.json');
            const notes = JSON.parse(readFileSync(list, 'utf8')) as string[];
            const plugin = process.env.EXEC_TRIAL_PLUGIN_DIR ?? P.join(vault, '.obsidian', 'plugins', 'ai-organiser');
            for (const n of notes) out.push(vaultMeeting(reader, vault, plugin, n, names));
            return out;
        };
        const stageB = process.env.EXEC_TRIAL_STAGE_B === '1';
        if (stageB && (!vault || !process.env.EXEC_TRIAL_APPROVED || !process.env.EXEC_TRIAL_CDP_PORT)) throw new Error('exec-trial: Stage B needs EXEC_TRIAL_VAULT, EXEC_TRIAL_APPROVED and EXEC_TRIAL_CDP_PORT');
        const report = await runTrial({
            reader, fs, mode: vault ? 'vault' : process.env.EXEC_TRIAL_SET === 'control' ? 'control' : 'rehearsal', now: () => new Date(),
            budget: { provider: process.env.EXEC_TRIAL_PROVIDER ?? 'azure-claude', ...(process.env.EXEC_TRIAL_MODEL ? { model: process.env.EXEC_TRIAL_MODEL } : {}), language: 'American English' },
            writer: new OutputWriter(fs, root, { ...(vault ? { vault } : {}), sources: () => reader.sources() }),
            meetings,
            ...(stageB ? { stageB: await obsidianStageB(Number(process.env.EXEC_TRIAL_CDP_PORT), Number(process.env.EXEC_TRIAL_APPROVED), (process.env.EXEC_TRIAL_REDISPATCH ?? '').split(',').filter((x) => x !== '')) } : {}),
        });
        // An acceptance run passes only as PASS: a failed check anywhere (Stage A or B) fails the test, with its reasons
        const accepted = acceptance(report);
        expect(accepted.why).toEqual([]);
        expect(report.status).toBe('PASS');
    }, 600_000);
});

/**
 * Stage B's provider: the plugin's own configured provider in the running Obsidian (test mode, CDP), `llmService.summarizeText` with the
 * request's bounds. No command, no note write. Loaded only when Stage B was asked for.
 */
async function obsidianStageB(port: number, approved: number, redispatch: string[]): Promise<NonNullable<RunOptions['stageB']>> {
    const { chromium } = await import('@playwright/test');
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const pages = browser.contexts().flatMap((c) => c.pages());
    type Plugin = { settings: { cloudServiceType?: string; cloudModel?: string }; llmService: { summarizeText(p: string, o: object): Promise<{ success: boolean; content?: string; truncated?: boolean; error?: string }> } };
    const hasPlugin = async (p: (typeof pages)[number]): Promise<boolean> => p.evaluate(() => Boolean((window as unknown as { app?: { plugins?: { plugins?: Record<string, unknown> } } }).app?.plugins?.plugins?.['ai-organiser']));
    let page: (typeof pages)[number] | undefined;
    for (const p of pages) if (await hasPlugin(p)) { page = p; break; }
    if (!page) throw new Error('exec-trial: no Obsidian window with the plugin on that port');
    const found = page;
    const configured = await found.evaluate(() => { const s = ((window as unknown as { app: { plugins: { plugins: Record<string, Plugin> } } }).app.plugins.plugins['ai-organiser']).settings; return { provider: s.cloudServiceType ?? 'unknown', model: s.cloudModel ?? 'unknown' }; });
    return {
        providerName: configured.provider, model: configured.model, approved, redispatch: new Set(redispatch),
        provider: async (prompt, o) => {
            const r = await found.evaluate(async ({ prompt: text, maxTokens, timeoutMs }) => {
                const plugin = (window as unknown as { app: { plugins: { plugins: Record<string, Plugin> } } }).app.plugins.plugins['ai-organiser'];
                return plugin.llmService.summarizeText(text, { maxTokens, timeoutMs, disableThinking: true });
            }, { prompt, maxTokens: o.maxTokens, timeoutMs: o.timeoutMs });
            if (!r.success || !r.content) throw Object.assign(new Error('the call failed'), { code: 'call-failed' });
            // summarizeText reports no served model id and no token counts: the journal says so rather than guess
            return { text: r.content, truncated: r.truncated === true };
        },
    };
}
