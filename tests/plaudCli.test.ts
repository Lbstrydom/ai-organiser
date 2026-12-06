/**
 * The CLI port and its runner against a fake child process: only `recent` and `transcript` reach the command line, ids are checked first,
 * nothing is run through a shell, output is bounded, and the supervisor owns every child until it really exits.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ChildSupervisor, resolveEntry, resolveNode, runPlaud, type CliDeps, type ChildLike, type SpawnFn, type SpawnOptions } from '../src/services/plaudImport/cliRunner';
import { clampDays, createPlaudCli } from '../src/services/plaudImport/plaudCli';
import { decodeLedger, emptyLedger } from '../src/services/plaudImport/plaudLedger';

vi.stubGlobal('window', globalThis);

type Handlers = { error: Array<(e: Error & { code?: string }) => void>; exit: Array<(c: number | null, s: string | null) => void>; close: Array<(c: number | null) => void> };

class FakeChild implements ChildLike {
    pid: number | undefined = 4242;
    handlers: Handlers = { error: [], exit: [], close: [] };
    out: Array<(c: string) => void> = [];
    err: Array<(c: string) => void> = [];
    kills: Array<string | undefined> = [];
    ignoreTerm = false;
    stdout = { on: (_e: 'data', cb: (c: string | Uint8Array) => void) => { this.out.push(cb as (c: string) => void); }, removeAllListeners: () => { this.out = []; } };
    stderr = { on: (_e: 'data', cb: (c: string | Uint8Array) => void) => { this.err.push(cb as (c: string) => void); }, removeAllListeners: () => { this.err = []; } };
    on(event: 'error' | 'exit' | 'close', cb: never): this {
        (this.handlers[event] as unknown[]).push(cb);
        return this;
    }
    kill(signal?: string): boolean {
        this.kills.push(signal);
        if (signal === 'SIGKILL' || !this.ignoreTerm) queueMicrotask(() => this.finish(null));
        return true;
    }
    removeAllListeners(): this {
        return this;
    }
    emitOut(text: string): void { this.out.forEach((cb) => cb(text)); }
    emitErr(text: string): void { this.err.forEach((cb) => cb(text)); }
    exit(code: number | null): void { this.handlers.exit.forEach((cb) => cb(code, null)); }
    close(code: number | null): void { this.handlers.close.forEach((cb) => cb(code)); }
    finish(code: number | null): void { this.exit(code); this.close(code); }
}

function rig(opts: { files?: Record<string, string>; env?: Record<string, string>; platform?: string } = {}) {
    const children: FakeChild[] = [];
    const calls: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
    const spawn: SpawnFn = (command, args, options) => {
        const c = new FakeChild();
        children.push(c);
        calls.push({ command, args, options });
        return c;
    };
    const files = opts.files ?? {};
    const deps: CliDeps = {
        spawn,
        fs: { existsSync: (p) => p in files, readFileSync: (p) => { if (!(p in files)) throw new Error('ENOENT'); return files[p]; } },
        path: { join: (...p) => p.join('/').replace(/\/+/g, '/').replace(/[^/]+\/\.\.\//g, ''), dirname: (p) => p.slice(0, p.lastIndexOf('/')), isAbsolute: (p) => p.startsWith('/'), delimiter: ':' },
        env: opts.env ?? {},
        platform: opts.platform ?? 'linux',
    };
    return { deps, children, calls, supervisor: new ChildSupervisor(2000, 2) };
}

const OPTS = { node: '/usr/bin/node', entry: '/cli/dist/index.js' };
afterEach(() => vi.useRealTimers());

describe('locating the programs', () => {
    const files = {
        '/npm/bin/node': '',
        '/npm/lib/node_modules/@plaud-ai/cli/dist/index.js': '',
        '/npm/lib/node_modules/@plaud-ai/cli/package.json': JSON.stringify({ name: '@plaud-ai/cli' }),
        '/elsewhere/node_modules/@plaud-ai/cli/dist/index.js': '',
        '/elsewhere/node_modules/@plaud-ai/cli/package.json': JSON.stringify({ name: 'something-else' }),
    };
    it('finds node and the entry file on PATH', () => {
        const { deps } = rig({ files, env: { PATH: '/nothing:/npm/bin' } });
        expect(resolveNode(deps, '')).toEqual({ ok: true, value: '/npm/bin/node' });
        expect(resolveEntry(deps, '')).toEqual({ ok: true, value: '/npm/lib/node_modules/@plaud-ai/cli/dist/index.js' });
    });
    it('refuses an entry file that belongs to another package, and a missing install', () => {
        const { deps } = rig({ files, env: { PATH: '/elsewhere' } });
        expect(resolveEntry(deps, '')).toEqual({ ok: false, error: 'plaud-cli-missing' });
        expect(resolveEntry(deps, '/elsewhere/node_modules/@plaud-ai/cli/dist/index.js')).toEqual({ ok: false, error: 'plaud-cli-missing' });
        expect(resolveNode(rig({ files: {}, env: { PATH: '/x' } }).deps, '')).toEqual({ ok: false, error: 'plaud-cli-missing' });
    });
    it('takes an absolute override only when it exists', () => {
        const { deps } = rig({ files });
        expect(resolveNode(deps, '/npm/bin/node').ok).toBe(true);
        expect(resolveNode(deps, 'node').ok).toBe(false);
        expect(resolveNode(deps, '/nope/node').ok).toBe(false);
    });
});

describe('the port', () => {
    const files = {
        '/npm/bin/node': '',
        '/npm/lib/node_modules/@plaud-ai/cli/dist/index.js': '',
        '/npm/lib/node_modules/@plaud-ai/cli/package.json': JSON.stringify({ name: '@plaud-ai/cli' }),
    };
    const make = () => {
        const r = rig({ files, env: { PATH: '/npm/bin' } });
        const port = createPlaudCli(() => r.deps, r.supervisor, { nodePath: () => '', cliEntry: () => '' });
        return { ...r, port };
    };

    it('runs node on the entry file with an argument array and no shell', async () => {
        const r = make();
        const p = r.port.recent(7);
        r.children[0].emitOut('\nRecordings in the last 7 days: 0\n');
        r.children[0].finish(0);
        expect(await p).toEqual({ ok: true, value: [] });
        expect(r.calls[0].command).toBe('/npm/bin/node');
        expect(r.calls[0].args).toEqual(['/npm/lib/node_modules/@plaud-ai/cli/dist/index.js', 'recent', '-d', '7']);
        expect(r.calls[0].options.shell).toBe(false);
    });

    it('clamps the days', async () => {
        expect([clampDays(0), clampDays(-5), clampDays(400), clampDays(7.9), clampDays(NaN)]).toEqual([1, 1, 365, 7, 1]);
    });

    it('checks the id before anything is started, and asks only for the raw transcript block', async () => {
        const r = make();
        for (const bad of ['', 'a b', '--help', 'f_s_1; calc', '../x', 'x'.repeat(81), 'abc']) {
            expect(await r.port.transcript(bad)).toEqual({ ok: false, error: 'plaud-id-invalid' });
        }
        expect(r.calls).toHaveLength(0);
        const p = r.port.transcript('f_s_aaaaaaaa');
        r.children[0].emitOut('Transcript: T\n\n[00:01 - 00:02] A: hi\n');
        r.children[0].finish(0);
        expect((await p).ok).toBe(true);
        expect(r.calls[0].args.slice(1)).toEqual(['transcript', 'f_s_aaaaaaaa', '--block', 'transaction']);
    });

    it('maps the CLI failure to a stable code, even when it exits 0', async () => {
        const r = make();
        const p = r.port.transcript('f_s_aaaaaaaa');
        r.children[0].emitOut('✗ [FETCH_FAILED] Failed to fetch transcript.\n');
        r.children[0].emitErr('Error: API error: 404 Not Found\n');
        r.children[0].finish(1);
        expect(await p).toEqual({ ok: false, error: 'plaud-cli-failed' });
        const q = r.port.recent(1);
        r.children[1].emitOut('✗ [AUTH_REQUIRED] sign in with plaud login\n');
        r.children[1].finish(0);
        expect(await q).toEqual({ ok: false, error: 'plaud-signed-out' });
    });

    it('reports a missing install without starting anything', async () => {
        const r = rig({ files: {}, env: { PATH: '/x' } });
        const port = createPlaudCli(() => r.deps, r.supervisor, { nodePath: () => '', cliEntry: () => '' });
        expect(await port.recent(1)).toEqual({ ok: false, error: 'plaud-cli-missing' });
        expect(await createPlaudCli(() => null, r.supervisor, { nodePath: () => '', cliEntry: () => '' }).recent(1)).toEqual({ ok: false, error: 'plaud-desktop-only' });
    });
});

describe('runPlaud', () => {
    it('keeps output that arrives between exit and close', async () => {
        const r = rig();
        const p = runPlaud(r.deps, r.supervisor, ['transcript', 'x'], OPTS);
        const c = r.children[0];
        c.emitOut('Transcript: T\n\n[00:01 - 00:02] A: one\n');
        c.exit(0);
        c.emitOut('[00:02 - 00:03] A: two\n');
        c.close(0);
        const out = await p;
        expect(out.ok && out.value.stdout).toContain('A: two');
    });

    it('settles once and discards late output after an overflow, and asks the child to stop', async () => {
        const r = rig();
        const p = runPlaud(r.deps, r.supervisor, ['recent'], OPTS);
        const c = r.children[0];
        c.emitErr('x'.repeat(70 * 1024));
        expect(await p).toEqual({ ok: false, error: 'plaud-output-unreadable' });
        c.emitOut('late');
        c.close(0);
        expect(c.kills).toEqual([undefined]);
    });

    it('settles a timeout at once; a child that ignores the first kill is killed after the delay and counted until it exits', async () => {
        vi.useFakeTimers();
        const r = rig();
        const p = runPlaud(r.deps, r.supervisor, ['recent'], { ...OPTS, timeoutMs: 1000 });
        const c = r.children[0];
        c.ignoreTerm = true;
        await vi.advanceTimersByTimeAsync(1000);
        expect(await p).toEqual({ ok: false, error: 'plaud-cli-timeout' });
        expect(c.kills).toEqual([undefined]);
        expect(r.supervisor.unexited()).toBe(1);
        await vi.advanceTimersByTimeAsync(2000);
        expect(c.kills).toEqual([undefined, 'SIGKILL']);
        await vi.advanceTimersByTimeAsync(0);
        expect(r.supervisor.unexited()).toBe(0);
    });

    it('cancels on abort, and not at all when already aborted', async () => {
        const r = rig();
        const ctl = new AbortController();
        const p = runPlaud(r.deps, r.supervisor, ['recent'], { ...OPTS, signal: ctl.signal });
        ctl.abort();
        expect(await p).toEqual({ ok: false, error: 'plaud-cancelled' });
        expect(await runPlaud(r.deps, r.supervisor, ['recent'], { ...OPTS, signal: ctl.signal })).toEqual({ ok: false, error: 'plaud-cancelled' });
        expect(r.children).toHaveLength(1);
    });

    it('starts at most two children that have not exited, then says plaud-cli-stuck, and killAll still reaches both', async () => {
        vi.useFakeTimers();
        const r = rig();
        const results: Array<Promise<unknown>> = [];
        for (let i = 0; i < 2; i++) {
            const p = runPlaud(r.deps, r.supervisor, ['recent'], { ...OPTS, timeoutMs: 100 });
            r.children[i].ignoreTerm = true;
            // A child that never exits, even after SIGKILL.
            r.children[i].kill = (s?: string) => { r.children[i].kills.push(s); return true; };
            await vi.advanceTimersByTimeAsync(100);
            results.push(p);
        }
        expect(await Promise.all(results)).toEqual([{ ok: false, error: 'plaud-cli-timeout' }, { ok: false, error: 'plaud-cli-timeout' }]);
        expect(await runPlaud(r.deps, r.supervisor, ['recent'], OPTS)).toEqual({ ok: false, error: 'plaud-cli-stuck' });
        expect(r.children).toHaveLength(2);
        r.supervisor.killAll();
        expect(r.children.map((c) => c.kills.length)).toEqual([r.children[0].kills.length, r.children[1].kills.length]);
        expect(r.children.every((c) => c.kills.length >= 2)).toBe(true);
    });

    it('reports a start that fails, and an error event', async () => {
        const r = rig();
        r.deps.spawn = () => { throw new Error('boom'); };
        expect(await runPlaud(r.deps, r.supervisor, ['recent'], OPTS)).toEqual({ ok: false, error: 'plaud-cli-missing' });
        const r2 = rig();
        const p = runPlaud(r2.deps, r2.supervisor, ['recent'], OPTS);
        r2.children[0].pid = undefined;
        r2.children[0].handlers.error.forEach((cb) => cb(Object.assign(new Error('spawn'), { code: 'ENOENT' })));
        expect(await p).toEqual({ ok: false, error: 'plaud-cli-missing' });
        expect(r2.supervisor.unexited()).toBe(0);
    });
});

describe('the record codec', () => {
    it('round trips and treats absent as a first run', () => {
        expect(decodeLedger(undefined)).toEqual({ status: 'ok', ledger: emptyLedger() });
        const full = { v: 1, entries: { f_s_aaaaaaaa: { state: 'declined', at: 'x', title: 't', recorded: '2026-12-01', duration: '1m' } }, seen: {}, pending: {}, lastImportAt: 5 };
        const d = decodeLedger(JSON.parse(JSON.stringify(full)));
        expect(d.status === 'ok' && d.ledger).toEqual(full);
    });
    it('is corrupt, never empty, for anything else', () => {
        for (const bad of [null, 'x', [], { v: 2 }, { v: 1 }, { v: 1, entries: { 'bad id': { state: 'imported', at: 'x', title: 't', recorded: '2026-12-01', duration: '' } }, seen: {}, pending: {} }, { v: 1, entries: { f_s_aaaaaaaa: { state: 'maybe', at: 'x', title: 't', recorded: '2026-12-01', duration: '' } }, seen: {}, pending: {} }, { v: 1, entries: {}, seen: {}, pending: { f_s_aaaaaaaa: { kind: 'import', path: 'p', hash: 'nothex', at: 'x', title: 't', recorded: '2026-12-01', duration: '' } } }, { v: 1, entries: {}, seen: {}, pending: {}, lastImportAt: 'soon' }]) {
            expect(decodeLedger(bad).status).toBe('corrupt');
        }
    });
});
