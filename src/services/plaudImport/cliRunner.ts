/**
 * Runs the user's installed Plaud CLI. Desktop only; the Node modules arrive through `CliDeps` (production: `nodeCliDeps()`, tests: fakes).
 *
 * The CLI is a Node program, and on Windows `plaud` is a `.cmd` shim, which cannot be started without a shell. So the plugin starts
 * `node <cli entry file> <arguments>` itself: `shell: false`, arguments as an array, nothing built from text. No shell, no batch file.
 *
 * Settlement and cleanup are separate. The Result settles once (on `close` after a normal run, so output delivered after `exit` is kept;
 * at once on overflow, timeout or cancellation). The child itself is owned by the plugin-scoped `ChildSupervisor`, which keeps its exit
 * observer and the kill escalation until the process has really exited, and refuses to start more children while too many are still alive.
 */
import { Result, ok, err } from '../../core/result';
import { desktopRequire } from '../../utils/desktopRequire';
import { logger } from '../../utils/logger';
import { cliErrorOf } from './plaudParse';
import { PLAUD_CLI_TIMEOUT_MS, PLAUD_KILL_ESCALATION_MS, PLAUD_MAX_UNEXITED_CHILDREN, PLAUD_STDERR_CAP_BYTES, PLAUD_STDOUT_CAP_BYTES } from './plaudTypes';

interface StreamLike {
    setEncoding?(encoding: string): unknown;
    on(event: 'data', cb: (chunk: string | Uint8Array) => void): unknown;
    removeAllListeners?(): unknown;
}

export interface ChildLike {
    pid?: number;
    stdout: StreamLike | null;
    stderr: StreamLike | null;
    on(event: 'error', cb: (e: Error & { code?: string }) => void): unknown;
    on(event: 'exit', cb: (code: number | null, signal: string | null) => void): unknown;
    on(event: 'close', cb: (code: number | null) => void): unknown;
    kill(signal?: string): boolean;
    removeAllListeners?(): unknown;
}

export interface SpawnOptions { shell: false; windowsHide: true; stdio: ['ignore', 'pipe', 'pipe']; env: Record<string, string | undefined> }
export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildLike;

/** The slice of Node that locating and starting the CLI needs. */
export interface CliDeps {
    spawn: SpawnFn;
    fs: { existsSync(p: string): boolean; readFileSync(p: string, enc: 'utf8'): string };
    path: { join(...p: string[]): string; dirname(p: string): string; isAbsolute(p: string): boolean; delimiter: string };
    env: Record<string, string | undefined>;
    platform: string;
}

/** Production dependencies, or null where there is no Node (mobile). */
export function nodeCliDeps(): CliDeps | null {
    const cp = desktopRequire<typeof import('child_process')>('child_process');
    const fs = desktopRequire<typeof import('fs')>('fs');
    const path = desktopRequire<typeof import('path')>('path');
    const proc = desktopRequire<{ env: Record<string, string | undefined>; platform: string }>('process');
    const processLike = proc ?? (typeof process !== 'undefined' ? process : undefined);
    if (!cp || !fs || !path || !processLike) return null;
    return {
        spawn: (command, args, options) => cp.spawn(command, args, options) as unknown as ChildLike,
        fs,
        path,
        env: processLike.env,
        platform: processLike.platform,
    };
}

// ---- locating the programs -------------------------------------------------------------------------------------------------------

const pathDirs = (deps: CliDeps): string[] => (deps.env.PATH ?? deps.env.Path ?? '').split(deps.path.delimiter).map((d) => d.trim().replace(/^"|"$/g, '')).filter((d) => d !== '');

/** The Node program: the setting when given, else the first `node` on PATH (Obsidian's own executable is never used: it is not Node). */
export function resolveNode(deps: CliDeps, override: string): Result<string> {
    const typed = override.trim();
    if (typed !== '') return deps.path.isAbsolute(typed) && deps.fs.existsSync(typed) ? ok(typed) : err('plaud-cli-missing');
    const names = deps.platform === 'win32' ? ['node.exe'] : ['node'];
    for (const dir of pathDirs(deps)) {
        for (const name of names) {
            const candidate = deps.path.join(dir, name);
            if (deps.fs.existsSync(candidate)) return ok(candidate);
        }
    }
    return err('plaud-cli-missing');
}

const isPlaudPackage = (deps: CliDeps, entry: string): boolean => {
    try {
        const pkg = JSON.parse(deps.fs.readFileSync(deps.path.join(deps.path.dirname(deps.path.dirname(entry)), 'package.json'), 'utf8')) as { name?: unknown };
        return pkg.name === '@plaud-ai/cli';
    } catch {
        return false;
    }
};

/**
 * The CLI's entry file (`dist/index.js` of `@plaud-ai/cli`): the setting when given, else the global npm layout next to a PATH entry
 * (`<dir>/node_modules/...` on Windows, `<dir>/../lib/node_modules/...` elsewhere). The file must exist and belong to that package.
 */
export function resolveEntry(deps: CliDeps, override: string): Result<string> {
    const tail = ['node_modules', '@plaud-ai', 'cli', 'dist', 'index.js'];
    const typed = override.trim();
    if (typed !== '') return deps.path.isAbsolute(typed) && typed.toLowerCase().endsWith('.js') && deps.fs.existsSync(typed) && isPlaudPackage(deps, typed) ? ok(typed) : err('plaud-cli-missing');
    for (const dir of pathDirs(deps)) {
        for (const candidate of [deps.path.join(dir, ...tail), deps.path.join(dir, '..', 'lib', ...tail)]) {
            if (deps.fs.existsSync(candidate) && isPlaudPackage(deps, candidate)) return ok(candidate);
        }
    }
    return err('plaud-cli-missing');
}

// ---- the supervisor --------------------------------------------------------------------------------------------------------------

interface Tracked {
    child: ChildLike;
    exited: boolean;
    timer: number | null;
}

/** Owns every child the plugin started until it has really exited. One per plugin. */
export class ChildSupervisor {
    private readonly live = new Set<Tracked>();

    constructor(private readonly escalationMs = PLAUD_KILL_ESCALATION_MS, private readonly maxUnexited = PLAUD_MAX_UNEXITED_CHILDREN) {}

    /** Children started and not yet exited (a child that was told to stop but has not exited still counts). */
    unexited(): number {
        return this.live.size;
    }

    canSpawn(): boolean {
        return this.live.size < this.maxUnexited;
    }

    track(child: ChildLike): Tracked {
        const t: Tracked = { child, exited: false, timer: null };
        this.live.add(t);
        const gone = (): void => {
            t.exited = true;
            if (t.timer !== null) window.clearTimeout(t.timer);
            t.timer = null;
            this.live.delete(t);
        };
        child.on('exit', gone);
        // Listeners go only when stdio has closed (output can still arrive between exit and close), and after the runner's own close handler ran.
        child.on('close', () => {
            queueMicrotask(() => {
                child.stdout?.removeAllListeners?.();
                child.stderr?.removeAllListeners?.();
                child.removeAllListeners?.();
            });
        });
        // A spawn that failed has no process; any other error leaves the child tracked until it exits.
        child.on('error', () => {
            if (child.pid === undefined) gone();
        });
        return t;
    }

    /** Ask the child to stop; escalate to SIGKILL when no exit arrives. The record stays until an exit is observed. */
    terminate(t: Tracked): void {
        if (t.exited) return;
        try {
            t.child.kill();
        } catch (e) {
            logger.warn('PlaudImport', 'The Plaud command could not be asked to stop', e);
        }
        if (t.timer !== null) return;
        t.timer = window.setTimeout(() => {
            t.timer = null;
            if (t.exited) return;
            try {
                t.child.kill('SIGKILL');
            } catch (e) {
                logger.warn('PlaudImport', 'The Plaud command could not be killed', e);
            }
        }, this.escalationMs);
    }

    /** Teardown: ask every tracked child to stop; does not wait. */
    killAll(): void {
        for (const t of [...this.live]) this.terminate(t);
    }
}

// ---- one run ---------------------------------------------------------------------------------------------------------------------

export interface RunOptions {
    node: string;
    /** The first argument after the program: a script file, or `--version` for the version check */
    entry: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    /** The code a `NOT_FOUND` / `NO_AUDIO` CLI failure maps to (only the audio command asks for it) */
    notFoundCode?: string;
    /** Called once with everything the command printed, at the moment it ends (the setup window shows an install's output). */
    onOutput?: (stdout: string, stderr: string) => void;
}

export interface CliOutput { stdout: string; stderr: string }

/** Runs one CLI command. Never rejects. */
export function runPlaud(deps: CliDeps, supervisor: ChildSupervisor, args: readonly string[], opts: RunOptions): Promise<Result<CliOutput>> {
    return new Promise((resolve) => {
        if (opts.signal?.aborted) return resolve(err('plaud-cancelled'));
        if (!supervisor.canSpawn()) return resolve(err('plaud-cli-stuck'));
        let child: ChildLike;
        try {
            child = deps.spawn(opts.node, [opts.entry, ...args], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: deps.env });
        } catch (e) {
            logger.warn('PlaudImport', 'The Plaud command could not be started', e);
            return resolve(err('plaud-cli-missing'));
        }
        const tracked = supervisor.track(child);
        let stdout = '';
        let stderr = '';
        let exitCode: number | null = null;
        let settled = false;
        let onAbort: (() => void) | null = null;
        const timeout = window.setTimeout(() => finish(err('plaud-cli-timeout'), true), opts.timeoutMs ?? PLAUD_CLI_TIMEOUT_MS);

        function finish(result: Result<CliOutput>, stop: boolean): void {
            if (settled) return;
            settled = true;
            window.clearTimeout(timeout);
            if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
            if (stop) supervisor.terminate(tracked);
            resolve(result);
        }
        onAbort = () => finish(err('plaud-cancelled'), true);
        opts.signal?.addEventListener('abort', onAbort, { once: true });

        // The caps are bytes (UTF-8), counted apart from the text kept: a multi-byte transcript cannot slip past them.
        let outBytes = 0;
        let errBytes = 0;
        const take = (which: 'out' | 'err') => (chunk: string | Uint8Array): void => {
            if (settled) return;
            const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
            const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk).length : chunk.length;
            if (which === 'out') {
                stdout += text;
                outBytes += bytes;
                if (outBytes > PLAUD_STDOUT_CAP_BYTES) finish(err('plaud-output-unreadable'), true);
            } else {
                stderr += text;
                errBytes += bytes;
                if (errBytes > PLAUD_STDERR_CAP_BYTES) finish(err('plaud-output-unreadable'), true);
            }
        };
        child.stdout?.setEncoding?.('utf8');
        child.stderr?.setEncoding?.('utf8');
        child.stdout?.on('data', take('out'));
        child.stderr?.on('data', take('err'));
        child.on('error', (e) => finish(err(e.code === 'ENOENT' ? 'plaud-cli-missing' : 'plaud-cli-failed'), false));
        child.on('exit', (code) => {
            exitCode = code;
        });
        child.on('close', (code) => {
            const status = exitCode ?? code;
            // An observer of the output must never decide how the command ends.
            try { opts.onOutput?.(stdout, stderr); } catch (e) { logger.warn('PlaudImport', 'An output observer failed', e); }
            const failure = cliErrorOf(stdout, { notFoundCode: opts.notFoundCode }) ?? cliErrorOf(stderr, { notFoundCode: opts.notFoundCode });
            if (failure) return finish(err(failure.code), false);
            if (status !== 0) return finish(err('plaud-cli-failed'), false);
            finish(ok({ stdout, stderr }), false);
        });
    });
}
