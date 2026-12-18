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
import { readFileSync, existsSync } from 'node:fs';
import * as nodePath from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    EPOCH, NEVER_RECORDED, OutputWriter, SourceReader, STAGE_B_MAX, diskFs, fixtureMeeting, planDispatch, readJournal, runTrial, vaultMeeting, within,
    type JournalLine, type Provider, type RunOptions, type TrialFs, type TrialMeeting,
} from './execLayoutHarness';

const P = nodePath;
const FIXTURES = P.resolve(__dirname, 'fixtures');
const fixture = (name: string): string => P.join(FIXTURES, name);
const REHEARSAL = ['townhall.json', 'partner.json', 'legal.json', 'handover.json'];

/** Writes go to memory; reads come from memory, else (read only) from the repository's fixtures */
function memoryFs(): TrialFs & { files: Map<string, Buffer> } {
    const files = new Map<string, Buffer>();
    const key = (p: string): string => P.resolve(p).toLowerCase();
    return {
        files,
        readBytes: (p) => files.get(key(p)) ?? (within(p, FIXTURES) && existsSync(p) ? readFileSync(p) : null),
        exists: (p) => files.has(key(p)) || (within(p, FIXTURES) && existsSync(p)),
        realpath: (p) => P.resolve(p),
        writeText: (p, text) => { files.set(key(p), Buffer.from(text)); },
        appendLine: (p, line) => { files.set(key(p), Buffer.concat([files.get(key(p)) ?? Buffer.alloc(0), Buffer.from(`${line}\n`)])); },
        removeTree: (p) => { for (const k of [...files.keys()]) if (within(k, p)) files.delete(k); },
    };
}

const ROOT = P.resolve('C:/tmp/exec-layout-trial-memory');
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
const text = (fs: ReturnType<typeof memoryFs>, rel: string): string => fs.files.get(P.join(ROOT, rel).toLowerCase())?.toString('utf8') ?? '';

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
        const journal = readJournal(fs, ROOT);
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
        const r = await runTrial({ ...opts, meetings: () => { const m = meetings(); fs.files.set(fixture('legal.json').toLowerCase(), Buffer.from('{}')); tampered = true; return m; } });
        expect(tampered).toBe(true);
        expect(text(fs, 'out/stale.md')).toBe('');
        expect(r.changed.map((c) => P.basename(c.path))).toEqual(['legal.json']);
        expect(r.status).toBe('FAIL');
        expect(readJournal(fs, ROOT).filter((j) => j.type === 'run')).toHaveLength(4);
        expect(text(fs, 'report.md').trim().split('\n')).toHaveLength(2);
    });
});

describe('where the trial may read and write', () => {
    it('the output root may be neither in the vault nor hold it, and neither be nor hold a source', () => {
        const fs = memoryFs();
        const vault = P.resolve('C:/vault');
        const no = (root: string, sources: string[] = []): string | null => new OutputWriter(fs, root, { vault, sources: () => sources }).refusal();
        expect(no(P.join(vault, 'trial'))).toBe('root-inside-vault');
        expect(no(vault)).toBe('root-inside-vault');
        expect(no(P.resolve('C:/'))).toBe('root-holds-vault');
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
        expect(reader.permit(P.resolve('C:/elsewhere/note.md'))).toEqual({ ok: false, error: 'outside-roots' });
        expect(reader.read(fixture('legal.json'))).toEqual({ ok: false, error: 'not-allowed' });
        expect(reader.permit(fixture('legal.json'))).toBeNull();
        expect(reader.read(fixture('legal.json')).ok).toBe(true);
        reader.seal();
        expect(reader.permit(fixture('partner.json'))).toEqual({ ok: false, error: 'sealed' });
        expect(reader.read(fixture('partner.json'))).toEqual({ ok: false, error: 'not-allowed' });
    });

    it('a vault note is read with its record or sidecar and transcript only, and the 21 Dec meeting never', () => {
        const fs = memoryFs();
        const vault = P.resolve('C:/vault-memory');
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

describe('Stage B with a fake provider: write-ahead, reuse, interruption and the approval', () => {
    /** The rehearsal as Stage B: the four invented meetings are eligible; the provider is counted and never real */
    const stageB = (fs: TrialFs, provider: Provider, approved: number, redispatch: string[] = []): RunOptions => ({
        ...rehearsal(fs), stageB: { provider, providerName: 'fake', model: 'fake-model', approved, redispatch: new Set(redispatch) },
    });
    const replyFor = (prompt: string): string => {
        const first = /\n(D1|N1|A1): /.exec(prompt)?.[1] ?? 'D1';
        return JSON.stringify({ bullets: [{ kind: 'upshot', text: 'The main matter stands', ids: [first] }], worth: [] });
    };

    it('journals dispatching before each call, keeps the reply, and reuses it after a restart and after out/ is deleted', async () => {
        const fs = memoryFs();
        let calls = 0;
        const provider: Provider = async (prompt) => {
            const before = readJournal(fs, ROOT).filter((j) => j.type === 'dispatch');
            // Write-ahead: the attempt is on disk before the provider sees the prompt
            expect(before[before.length - 1]).toMatchObject({ state: 'dispatching' });
            calls++;
            return { text: replyFor(prompt), served: 'fake-model-1', inputTokens: 10, outputTokens: 5 };
        };
        const first = await runTrial(stageB(fs, provider, 5));
        expect(calls).toBe(4);
        expect(first.notes.filter((n) => !n.control).map((n) => n.stageB?.state)).toEqual(['done', 'done', 'done', 'done']);
        const states = readJournal(fs, ROOT).filter((j): j is Extract<JournalLine, { type: 'dispatch' }> => j.type === 'dispatch').map((j) => j.state);
        expect(states).toEqual(['dispatching', 'done', 'dispatching', 'done', 'dispatching', 'done', 'dispatching', 'done']);
        // Restart: nothing is sent again
        const again = await runTrial(stageB(fs, provider, 5));
        expect(calls).toBe(4);
        expect(again.notes.filter((n) => !n.control).map((n) => n.stageB?.state)).toEqual(['reused', 'reused', 'reused', 'reused']);
        // The disposable outputs are gone; the journal and its replies are not
        fs.removeTree(P.join(ROOT, 'out'));
        await runTrial(stageB(fs, provider, 5));
        expect(calls).toBe(4);
    });

    it('stops at an attempt that never finished, until the owner approves dispatching that note again', async () => {
        const fs = memoryFs();
        let calls = 0;
        // A crash between dispatching and the outcome of the first call: the journal holds the dispatching line and no outcome
        const opts = stageB(fs, async (p) => {
            calls++;
            if (calls === 1) throw Object.assign(new Error('killed'), { kill: true });
            return { text: replyFor(p) };
        }, 5);
        // Emulate the kill: drop the failed line the harness wrote, as a dead process would never have written it
        await runTrial(opts);
        const lines = readJournal(fs, ROOT);
        const firstFailed = lines.findIndex((j) => j.type === 'dispatch' && j.state === 'failed');
        const kept = lines.filter((_, i) => i !== firstFailed);
        fs.writeText(P.join(ROOT, 'journal.jsonl'), `${kept.map((j) => JSON.stringify(j)).join('\n')}\n`);
        const interrupted = kept.find((j) => j.type === 'dispatch' && j.state === 'dispatching') as Extract<JournalLine, { type: 'dispatch' }>;
        const before = calls;
        await expect(runTrial(stageB(fs, async () => { calls++; return { text: '{}' }; }, 5))).rejects.toThrow(/never finished/);
        expect(calls).toBe(before);
        // Approved again by the owner: the old attempt is marked abandoned, and the new one counts against the approval
        const ok = await runTrial(stageB(fs, async (p) => { calls++; return { text: replyFor(p) }; }, 5, [interrupted.note]));
        expect(ok.notes.find((n) => n.id === interrupted.note)?.stageB?.state).toBe('done');
        // Exactly one new call: the other notes' replies are reused
        expect(calls).toBe(before + 1);
        expect(ok.notes.filter((n) => !n.control && n.id !== interrupted.note).map((n) => n.stageB?.state)).toEqual(['reused', 'reused', 'reused']);
        expect(readJournal(fs, ROOT).some((j) => j.type === 'dispatch' && j.note === interrupted.note && j.state === 'abandoned' && j.attempt === interrupted.attempt)).toBe(true);
    });

    it('stops when the approved dispatches are used up, and never dispatches more than five whatever is approved', async () => {
        const fs = memoryFs();
        let calls = 0;
        const failing: Provider = async () => { calls++; throw Object.assign(new Error('503'), { code: 'unavailable' }); };
        await expect(runTrial(stageB(fs, failing, 2))).rejects.toThrow(/used up/);
        expect(calls).toBe(2);
        const dispatched = (): number => readJournal(fs, ROOT).filter((j) => j.type === 'dispatch' && j.state === 'dispatching').length;
        expect(dispatched()).toBe(2);
        // No automatic retry: a failed attempt is journalled and spends its approval
        expect(readJournal(fs, ROOT).filter((j) => j.type === 'dispatch' && j.state === 'failed')).toHaveLength(2);
        const journal = Array.from({ length: 5 }, (_, i): JournalLine => ({ type: 'dispatch', epoch: EPOCH, at: '', note: `n${i}`, sources: 's', prompt: 'p', provider: 'x', model: 'y', attempt: 1, state: 'dispatching' }))
            .flatMap((d) => [d, { ...d, state: 'failed', code: 'x' } as JournalLine]);
        expect(planDispatch(journal, { note: 'new', sources: 's', prompt: 'q' }, 50, new Set(), ROOT)).toEqual({ kind: 'exhausted', used: STAGE_B_MAX });
        // Another epoch's attempts are not counted against this one
        expect(planDispatch(journal.map((j) => ({ ...j, epoch: 'older' })), { note: 'new', sources: 's', prompt: 'q' }, 5, new Set(), ROOT)).toEqual({ kind: 'dispatch', attempt: 1 });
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
        expect(report.canary?.complete).toBe(true);
        expect(report.changed).toEqual([]);
        expect(report.status).not.toBe('INCOMPLETE');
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
