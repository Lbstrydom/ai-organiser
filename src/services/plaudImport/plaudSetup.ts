/**
 * Guided Plaud setup: what the setup window may run, and nothing else.
 *
 * This is a SEPARATE port from `PlaudCliPort` on purpose. The port the import, the picker, the scheduled check and the meeting pipeline use
 * (`plaudCli.ts`) has no install and no login; only this module has them, and only the setup window imports it (`tests/plaudSetup.test.ts`
 * scans every other module). So a scheduled path can never start either: it has no way to name them.
 *
 * Every command is a member of the closed `SetupCommand` set and its argument list is fixed here: `shell: false`, nothing built from text.
 * `npm install -g @plaud-ai/cli` runs as `node <npm-cli.js> install -g @plaud-ai/cli`, because a `npm.cmd` shim cannot be started without
 * a shell on current Node. Never run: `logout`, or anything that changes the account.
 */
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import { ChildSupervisor, resolveEntry, resolveNode, runPlaud, type CliDeps } from './cliRunner';
import type { CliLocation, PlaudCliPort } from './plaudCli';

export const PLAUD_CLI_PACKAGE = '@plaud-ai/cli';
/** The CLI version the importer's output format was checked against. An older tool is warned about, never refused. */
export const PLAUD_CLI_CHECKED_VERSION = '0.3.15';
export const MIN_NODE_MAJOR = 20;
const INSTALL_TIMEOUT_MS = 180_000;
/** Sign-in waits for a person in a browser. */
const LOGIN_TIMEOUT_MS = 300_000;
const SHORT_TIMEOUT_MS = 20_000;
/** The tail of an install's output the window shows. */
const OUTPUT_TAIL_CHARS = 1500;

export type StepState = 'ok' | 'warn' | 'missing' | 'failed';

export interface SetupRow {
    state: StepState;
    /** A version number, or empty */
    value: string;
    /** A guidance code when the row is not ok */
    code: string | null;
}

export interface InstallOutcome {
    result: Result<void>;
    /** The last part of what the install printed (for the window; never persisted) */
    output: string;
}

/** What the setup window may do. */
export interface PlaudSetupPort {
    node(): Promise<SetupRow>;
    cli(): SetupRow;
    /** Explicit click only. */
    install(signal?: AbortSignal): Promise<InstallOutcome>;
    signedIn(signal?: AbortSignal): Promise<SetupRow>;
    /** Explicit click only. Opens Plaud's own browser sign-in. */
    login(signal?: AbortSignal): Promise<Result<void>>;
    /** The test: the latest recording, listed. */
    latest(signal?: AbortSignal): Promise<Result<string>>;
}

/** `v20.11.1` -> [20, 11, 1]; null when it is not a version. */
export function parseVersion(text: string): [number, number, number] | null {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(text);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative when a is older than b. */
export function compareVersions(a: string, b: string): number {
    const x = parseVersion(a);
    const y = parseVersion(b);
    if (!x || !y) return 0;
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
}

const tail = (text: string): string => (text.length > OUTPUT_TAIL_CHARS ? `…${text.slice(-OUTPUT_TAIL_CHARS)}` : text).trim();

/** The npm entry file that ships beside a Node install (`<node dir>/node_modules/npm/bin/npm-cli.js`, or `<prefix>/lib/...` on Unix). */
export function resolveNpmEntry(deps: CliDeps, node: string): Result<string> {
    const dir = deps.path.dirname(node);
    const tailParts = ['node_modules', 'npm', 'bin', 'npm-cli.js'];
    for (const candidate of [deps.path.join(dir, ...tailParts), deps.path.join(dir, '..', 'lib', ...tailParts)]) {
        if (deps.fs.existsSync(candidate)) return ok(candidate);
    }
    return err('plaud-setup-npm-missing');
}

const permissionDenied = (text: string): boolean => /EACCES|EPERM|permission denied|operation not permitted/i.test(text);

function createPlaudSetupCore(getDeps: () => CliDeps | null, supervisor: ChildSupervisor, where: CliLocation, port: PlaudCliPort): PlaudSetupPort {
    return {
        async node() {
            const deps = getDeps();
            if (!deps) return { state: 'failed', value: '', code: 'plaud-desktop-only' };
            const node = resolveNode(deps, where.nodePath());
            if (!node.ok) return { state: 'missing', value: '', code: 'plaud-setup-node-missing' };
            // `node --version`: the first argument is the flag, not a script.
            let printed = '';
            const r = await runPlaud(deps, supervisor, [], { node: node.value, entry: '--version', timeoutMs: SHORT_TIMEOUT_MS, onOutput: (out) => { printed = out; } });
            const v = r.ok ? parseVersion(printed) : null;
            if (!v) return { state: 'failed', value: '', code: 'plaud-setup-node-unreadable' };
            const value = `${v[0]}.${v[1]}.${v[2]}`;
            return v[0] < MIN_NODE_MAJOR ? { state: 'warn', value, code: 'plaud-setup-node-old' } : { state: 'ok', value, code: null };
        },

        cli() {
            const deps = getDeps();
            if (!deps) return { state: 'failed', value: '', code: 'plaud-desktop-only' };
            const entry = resolveEntry(deps, where.cliEntry());
            if (!entry.ok) return { state: 'missing', value: '', code: 'plaud-cli-missing' };
            let version = '';
            try {
                const pkg = JSON.parse(deps.fs.readFileSync(deps.path.join(deps.path.dirname(deps.path.dirname(entry.value)), 'package.json'), 'utf8')) as { version?: unknown };
                if (typeof pkg.version === 'string') version = pkg.version;
            } catch {
                // An unreadable package file only means no version to show.
            }
            return version !== '' && compareVersions(version, PLAUD_CLI_CHECKED_VERSION) < 0
                ? { state: 'warn', value: version, code: 'plaud-setup-cli-old' }
                : { state: 'ok', value: version, code: null };
        },

        async install(signal) {
            const deps = getDeps();
            if (!deps) return { result: err('plaud-desktop-only'), output: '' };
            const node = resolveNode(deps, where.nodePath());
            if (!node.ok) return { result: err('plaud-setup-node-missing'), output: '' };
            const npm = resolveNpmEntry(deps, node.value);
            if (!npm.ok) return { result: err(npm.error), output: '' };
            let out = '';
            let errText = '';
            const r = await runPlaud(deps, supervisor, ['install', '-g', PLAUD_CLI_PACKAGE], {
                node: node.value, entry: npm.value, signal, timeoutMs: INSTALL_TIMEOUT_MS, onOutput: (o, e) => { out = o; errText = e; },
            });
            const output = tail(`${out}\n${errText}`);
            if (r.ok) return { result: ok(undefined), output };
            const all = `${out}\n${errText}`;
            if (r.error === 'plaud-cancelled' || r.error === 'plaud-cli-timeout') return { result: err(r.error), output };
            logger.warn('PlaudImport', 'The Plaud tool could not be installed');
            return { result: err(permissionDenied(all) ? 'plaud-setup-install-permission' : 'plaud-setup-install-failed'), output };
        },

        async signedIn(signal) {
            const deps = getDeps();
            if (!deps) return { state: 'failed', value: '', code: 'plaud-desktop-only' };
            const node = resolveNode(deps, where.nodePath());
            const entry = resolveEntry(deps, where.cliEntry());
            if (!node.ok || !entry.ok) return { state: 'missing', value: '', code: 'plaud-cli-missing' };
            const r = await runPlaud(deps, supervisor, ['me'], { node: node.value, entry: entry.value, signal, timeoutMs: SHORT_TIMEOUT_MS });
            if (r.ok) return { state: 'ok', value: '', code: null };
            // Only the CLI's own sign-in code means signed out; any other failure is "could not tell", never a false "signed out".
            return r.error === 'plaud-signed-out' ? { state: 'missing', value: '', code: 'plaud-signed-out' } : { state: 'failed', value: '', code: r.error };
        },

        async login(signal) {
            const deps = getDeps();
            if (!deps) return err('plaud-desktop-only');
            const node = resolveNode(deps, where.nodePath());
            const entry = resolveEntry(deps, where.cliEntry());
            if (!node.ok || !entry.ok) return err('plaud-cli-missing');
            const r = await runPlaud(deps, supervisor, ['login'], { node: node.value, entry: entry.value, signal, timeoutMs: LOGIN_TIMEOUT_MS });
            if (r.ok) return ok(undefined);
            return err(r.error === 'plaud-cancelled' || r.error === 'plaud-cli-timeout' ? r.error : 'plaud-setup-login-failed');
        },

        async latest(signal) {
            // `recent` counts DAYS, so a quiet day or weekend must not read as "no recordings": look back a month and take the newest.
            const r = await port.recent(LATEST_LOOKBACK_DAYS, signal);
            if (!r.ok) return err(r.error);
            const newest = [...r.value].sort((a, b) => b.recorded.localeCompare(a.recorded))[0];
            return ok(newest ? newest.title : '');
        },
    };
}

/** How far the setup test looks for the latest recording. */
const LATEST_LOOKBACK_DAYS = 30;

const FAILED_ROW: SetupRow = { state: 'failed', value: '', code: 'plaud-cli-failed' };

/** The setup port with every operation contained: an unexpected throw becomes a failed row or a `Result` error, never a rejection. */
export function createPlaudSetup(getDeps: () => CliDeps | null, supervisor: ChildSupervisor, where: CliLocation, port: PlaudCliPort): PlaudSetupPort {
    const core = createPlaudSetupCore(getDeps, supervisor, where, port);
    const contain = async <T>(what: string, fn: () => Promise<T> | T, fallback: T): Promise<T> => {
        try {
            return await fn();
        } catch (e) {
            logger.warn('PlaudImport', `The setup step "${what}" failed unexpectedly`, e);
            return fallback;
        }
    };
    return {
        node: () => contain('node', () => core.node(), FAILED_ROW),
        cli: () => { try { return core.cli(); } catch (e) { logger.warn('PlaudImport', 'The setup step "cli" failed unexpectedly', e); return FAILED_ROW; } },
        install: (signal) => contain('install', () => core.install(signal), { result: err('plaud-setup-install-failed'), output: '' }),
        signedIn: (signal) => contain('signin', () => core.signedIn(signal), FAILED_ROW),
        login: (signal) => contain('login', () => core.login(signal), err('plaud-setup-login-failed')),
        latest: (signal) => contain('latest', () => core.latest(signal), err('plaud-cli-failed')),
    };
}
