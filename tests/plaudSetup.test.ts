/**
 * Guided Plaud setup: the closed command set with fixed arguments, the version rules, the board's ordering, and the structural promise
 * that no scheduled or pipeline path can name install or login.
 */
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { ChildSupervisor, type ChildLike, type CliDeps, type SpawnFn } from '../src/services/plaudImport/cliRunner';
import { createPlaudCli, type PlaudCliPort } from '../src/services/plaudImport/plaudCli';
import { PLAUD_CLI_CHECKED_VERSION, compareVersions, createPlaudSetup, parseVersion, resolveNpmEntry } from '../src/services/plaudImport/plaudSetup';
import { boardComplete, deriveBoard } from '../src/services/plaudImport/plaudSetupBoard';
import { ok } from '../src/core/result';

vi.stubGlobal('window', globalThis);

interface Script { out?: string; err?: string; code?: number }
type Handlers = { exit: Array<(c: number | null, s: string | null) => void>; close: Array<(c: number | null) => void> };

/** A child that, on the next turn, prints what the script says and closes. */
function scripted(script: Script): ChildLike {
    const h: Handlers = { exit: [], close: [] };
    const outCbs: Array<(c: string) => void> = [];
    const errCbs: Array<(c: string) => void> = [];
    const child: ChildLike = {
        pid: 1,
        stdout: { on: (_e, cb) => { outCbs.push(cb as (c: string) => void); } },
        stderr: { on: (_e, cb) => { errCbs.push(cb as (c: string) => void); } },
        on: ((event: 'error' | 'exit' | 'close', cb: never) => { if (event !== 'error') (h[event] as unknown[]).push(cb); return child; }) as ChildLike['on'],
        kill: () => true,
    };
    queueMicrotask(() => queueMicrotask(() => {
        if (script.out) outCbs.forEach((cb) => cb(script.out as string));
        if (script.err) errCbs.forEach((cb) => cb(script.err as string));
        h.exit.forEach((cb) => cb(script.code ?? 0, null));
        h.close.forEach((cb) => cb(script.code ?? 0));
    }));
    return child;
}

const NODE = '/n/bin/node';
const NPM = '/n/bin/node_modules/npm/bin/npm-cli.js';
const CLI = '/g/node_modules/@plaud-ai/cli/dist/index.js';

function rig(respond: (args: string[]) => Script, opts: { cliVersion?: string; npm?: boolean; node?: boolean; cli?: boolean } = {}) {
    const calls: Array<{ command: string; args: string[]; shell: unknown }> = [];
    const files: Record<string, string> = {};
    if (opts.node !== false) files[NODE] = '';
    if (opts.npm !== false) files[NPM] = '';
    if (opts.cli !== false) {
        files[CLI] = '';
        files['/g/node_modules/@plaud-ai/cli/package.json'] = JSON.stringify({ name: '@plaud-ai/cli', version: opts.cliVersion ?? PLAUD_CLI_CHECKED_VERSION });
    }
    const spawn: SpawnFn = (command, args, options) => { calls.push({ command, args, shell: options.shell }); return scripted(respond(args)); };
    const deps: CliDeps = {
        spawn,
        fs: { existsSync: (p) => p in files, readFileSync: (p) => { if (!(p in files)) throw new Error('ENOENT'); return files[p]; } },
        path: { join: (...p) => p.join('/').replace(/\/+/g, '/').replace(/[^/]+\/\.\.\//g, ''), dirname: (p) => p.slice(0, p.lastIndexOf('/')), isAbsolute: (p) => p.startsWith('/'), delimiter: ':' },
        env: {},
        platform: 'linux',
    };
    const where = { nodePath: () => NODE, cliEntry: () => CLI };
    const port: PlaudCliPort = { recent: () => Promise.resolve(ok([{ id: 'f_s_aaaaaa', title: 'A talk', recorded: '2026-01-01', duration: '1m' }])), transcript: () => Promise.reject(new Error('unused')), audioUrl: () => Promise.reject(new Error('unused')) };
    return { calls, setup: createPlaudSetup(() => deps, new ChildSupervisor(50, 4), where, port), deps };
}

describe('versions', () => {
    it('parses and compares', () => {
        expect(parseVersion('v20.11.1\n')).toEqual([20, 11, 1]);
        expect(parseVersion('nope')).toBeNull();
        expect(compareVersions('0.3.14', '0.3.15')).toBeLessThan(0);
        expect(compareVersions('0.10.0', '0.3.15')).toBeGreaterThan(0);
        expect(compareVersions('0.3.15', '0.3.15')).toBe(0);
    });
});

describe('detecting', () => {
    it('node 20+ is ok, older is a warning, absent is missing', async () => {
        expect((await rig(() => ({ out: 'v20.11.1\n' })).setup.node())).toMatchObject({ state: 'ok', value: '20.11.1' });
        expect((await rig(() => ({ out: 'v18.19.0\n' })).setup.node())).toMatchObject({ state: 'warn', code: 'plaud-setup-node-old' });
        expect((await rig(() => ({}), { node: false }).setup.node())).toMatchObject({ state: 'missing', code: 'plaud-setup-node-missing' });
        expect((await rig(() => ({ out: 'garbage' })).setup.node())).toMatchObject({ state: 'failed', code: 'plaud-setup-node-unreadable' });
    });
    it('the tool: version read from its package; older than the checked version warns; absent is missing', () => {
        expect(rig(() => ({})).setup.cli()).toMatchObject({ state: 'ok', value: PLAUD_CLI_CHECKED_VERSION });
        expect(rig(() => ({}), { cliVersion: '0.3.2' }).setup.cli()).toMatchObject({ state: 'warn', code: 'plaud-setup-cli-old' });
        expect(rig(() => ({}), { cli: false }).setup.cli()).toMatchObject({ state: 'missing', code: 'plaud-cli-missing' });
    });
    it('signed in is `plaud me` succeeding; the CLI sign-in error is signed out; anything else is "could not tell"', async () => {
        const good = rig(() => ({ out: 'someone@example.test\n' }));
        expect(await good.setup.signedIn()).toMatchObject({ state: 'ok' });
        expect(good.calls[0].args).toEqual([CLI, 'me']);
        expect(await rig(() => ({ err: '✗ [AUTH_REQUIRED] Not logged in. Run plaud login', code: 1 })).setup.signedIn()).toMatchObject({ state: 'missing', code: 'plaud-signed-out' });
        expect(await rig(() => ({ code: 1 })).setup.signedIn()).toMatchObject({ state: 'failed', code: 'plaud-cli-failed' });
    });
    it('the test lists the latest recording through the connector', async () => {
        const r = await rig(() => ({})).setup.latest();
        expect(r).toEqual({ ok: true, value: 'A talk' });
    });
});

describe('the only commands that can run, with fixed arguments and no shell', () => {
    it('install is node <npm-cli.js> install -g @plaud-ai/cli', async () => {
        const r = rig(() => ({ out: 'added 1 package' }));
        const out = await r.setup.install();
        expect(out.result.ok).toBe(true);
        expect(out.output).toContain('added 1 package');
        expect(r.calls).toEqual([{ command: NODE, args: [NPM, 'install', '-g', '@plaud-ai/cli'], shell: false }]);
    });
    it('login is node <cli> login', async () => {
        const r = rig(() => ({}));
        expect((await r.setup.login()).ok).toBe(true);
        expect(r.calls).toEqual([{ command: NODE, args: [CLI, 'login'], shell: false }]);
    });
    it('install without npm, without node, and a permission failure each say what to do', async () => {
        expect((await rig(() => ({}), { npm: false }).setup.install()).result).toEqual({ ok: false, error: 'plaud-setup-npm-missing' });
        expect((await rig(() => ({}), { node: false }).setup.install()).result).toEqual({ ok: false, error: 'plaud-setup-node-missing' });
        const denied = await rig(() => ({ err: 'npm ERR! code EACCES\nnpm ERR! permission denied', code: 243 })).setup.install();
        expect(denied.result).toEqual({ ok: false, error: 'plaud-setup-install-permission' });
        expect(denied.output).toContain('EACCES');
        expect((await rig(() => ({ err: 'ENOTFOUND registry', code: 1 })).setup.install()).result).toEqual({ ok: false, error: 'plaud-setup-install-failed' });
    });
    it('a failed sign-in is its own code', async () => {
        expect(await rig(() => ({ code: 1 })).setup.login()).toEqual({ ok: false, error: 'plaud-setup-login-failed' });
    });
    it('npm is found beside node on Windows and Unix layouts', () => {
        const { deps } = rig(() => ({}));
        expect(resolveNpmEntry(deps, NODE)).toEqual({ ok: true, value: NPM });
        expect(resolveNpmEntry({ ...deps, fs: { ...deps.fs, existsSync: () => false } }, NODE)).toEqual({ ok: false, error: 'plaud-setup-npm-missing' });
    });
});

describe('no scheduled or pipeline path can reach install or login', () => {
    it('the connector the import uses has exactly list, transcript and audio', () => {
        const { deps } = rig(() => ({}));
        const port = createPlaudCli(() => deps, new ChildSupervisor(50, 4), { nodePath: () => NODE, cliEntry: () => CLI });
        expect(Object.keys(port).sort()).toEqual(['audioUrl', 'recent', 'transcript']);
    });
    it('only the setup window, the board and the runtime import plaudSetup', () => {
        const root = path.resolve(__dirname, '..', 'src');
        const hits: string[] = [];
        const walk = (dir: string): void => {
            for (const name of fs.readdirSync(dir)) {
                const full = path.join(dir, name);
                if (fs.statSync(full).isDirectory()) walk(full);
                else if (full.endsWith('.ts') && /from ['"][^'"]*plaudSetup['"]/.test(fs.readFileSync(full, 'utf8'))) hits.push(path.relative(root, full).replace(/\\/g, '/'));
            }
        };
        walk(root);
        expect(hits.sort()).toEqual(['services/plaudImport/plaudRuntime.ts', 'services/plaudImport/plaudSetupBoard.ts', 'ui/modals/PlaudSetupModal.ts']);
    });
    it('the runtime builds the setup port but no scheduler, service or pipeline callback calls it', () => {
        const src = fs.readFileSync(path.resolve(__dirname, '..', 'src/services/plaudImport/plaudRuntime.ts'), 'utf8');
        expect(src.match(/\.setup\./g) ?? []).toHaveLength(0);
        expect(src).not.toMatch(/\blogout\b/);
    });
    it('no source file starts logout', () => {
        const root = path.resolve(__dirname, '..', 'src/services/plaudImport');
        for (const name of fs.readdirSync(root)) expect(fs.readFileSync(path.join(root, name), 'utf8')).not.toMatch(/['"]logout['"]/);
    });
});

describe('the board', () => {
    const okRow = { state: 'ok' as const, value: '1', code: null };
    const missing = { state: 'missing' as const, value: '', code: 'x' };
    it('offers nothing out of order', () => {
        const b = deriveBoard({ node: missing, cli: null, signin: null, test: null });
        expect(b.map((s) => s.action)).toEqual(['get-node', null, null, null]);
        expect(b[1].reachable).toBe(false);
    });
    it('install only once node is fine; sign-in only once the tool exists', () => {
        expect(deriveBoard({ node: okRow, cli: missing, signin: null, test: null }).map((s) => s.action)).toEqual([null, 'install', null, null]);
        expect(deriveBoard({ node: okRow, cli: okRow, signin: missing, test: null }).map((s) => s.action)).toEqual([null, null, 'login', null]);
        const old = { state: 'warn' as const, value: '0.1.0', code: 'plaud-setup-cli-old' };
        expect(deriveBoard({ node: okRow, cli: old, signin: okRow, test: null }).map((s) => s.action)).toEqual([null, 'install', null, null]);
    });
    it('an old node never offers install', () => {
        const old = { state: 'warn' as const, value: '18.0.0', code: 'plaud-setup-node-old' };
        expect(deriveBoard({ node: old, cli: missing, signin: null, test: null })[1].action).toBeNull();
    });
    it('complete only when every step passes; an old tool does not block', () => {
        const warnCli = { state: 'warn' as const, value: '0.1.0', code: 'plaud-setup-cli-old' };
        expect(boardComplete({ node: okRow, cli: warnCli, signin: okRow, test: okRow })).toBe(true);
        expect(boardComplete({ node: okRow, cli: okRow, signin: okRow, test: null })).toBe(false);
    });
});

import { DEFAULT_SETTINGS, migrateOldSettings } from '../src/core/settings';
import { plaudScheduleWanted } from '../src/services/plaudImport/plaudGate';

describe('the scheduled check defaults on, but waits for the feature and a working connection', () => {
    const on = (over: Record<string, unknown>) => ({ ...DEFAULT_SETTINGS, featureFlags: { ...DEFAULT_SETTINGS.featureFlags, 'plaud-import': true }, ...over } as typeof DEFAULT_SETTINGS);
    it('defaults: check on, hourly, never verified', () => {
        expect(DEFAULT_SETTINGS.plaudAutoCheck).toBe(true);
        expect(DEFAULT_SETTINGS.plaudAutoCheckIntervalMins).toBe(60);
        expect(DEFAULT_SETTINGS.plaudSetupVerifiedAt).toBeNull();
    });
    it('feature off: never wanted, whatever else is set', () => {
        expect(plaudScheduleWanted({ ...DEFAULT_SETTINGS, plaudSetupVerifiedAt: '2026-12-01T00:00:00.000Z' })).toBe(false);
    });
    it('feature on but never verified: not wanted; verified: wanted; check switched off: not wanted', () => {
        expect(plaudScheduleWanted(on({}))).toBe(false);
        expect(plaudScheduleWanted(on({ plaudSetupVerifiedAt: '2026-12-01T00:00:00.000Z' }))).toBe(true);
        expect(plaudScheduleWanted(on({ plaudSetupVerifiedAt: '2026-12-01T00:00:00.000Z', plaudAutoCheck: false }))).toBe(false);
    });
    it('migration: a missing or malformed marker is null, a valid one is kept, a stored false stays false', () => {
        const m = (o: Record<string, unknown>) => migrateOldSettings(o) as Record<string, unknown>;
        expect(m({}).plaudSetupVerifiedAt).toBeNull();
        expect(m({ plaudSetupVerifiedAt: 'soon' }).plaudSetupVerifiedAt).toBeNull();
        expect(m({ plaudSetupVerifiedAt: '2026-12-01T00:00:00.000Z' }).plaudSetupVerifiedAt).toBe('2026-12-01T00:00:00.000Z');
        expect(m({}).plaudAutoCheck).toBe(true);
        expect(m({ plaudAutoCheck: false }).plaudAutoCheck).toBe(false);
    });
});

describe('the setup port contains unexpected failures', () => {
    it('a rejecting connector makes latest() a Result error, not a rejection', async () => {
        const r = rig(() => ({}));
        const bad: PlaudCliPort = { recent: () => Promise.reject(new Error('boom')), transcript: () => Promise.reject(new Error('x')), audioUrl: () => Promise.reject(new Error('x')) };
        const setup = createPlaudSetup(() => r.deps, new ChildSupervisor(50, 4), { nodePath: () => NODE, cliEntry: () => CLI }, bad);
        expect(await setup.latest()).toEqual({ ok: false, error: 'plaud-cli-failed' });
    });
    it('a throwing output observer does not change how the command ends', async () => {
        const r = rig(() => ({ out: 'v20.1.0' }));
        const { runPlaud } = await import('../src/services/plaudImport/cliRunner');
        const res = await runPlaud(r.deps, new ChildSupervisor(50, 4), [], { node: NODE, entry: '--version', onOutput: () => { throw new Error('observer'); } });
        expect(res.ok).toBe(true);
    });
});
