/**
 * FFmpeg wrappers for splitting one long recording into overlapping parts (desktop only). Every function returns a `Result` and never
 * throws; a subprocess that is cancelled is killed and AWAITED before the call returns, so cleanup never deletes files a live process is
 * still writing. The parts are cut one at a time on demand: at most the parts being transcribed are on disk.
 */
import { Platform } from 'obsidian';
import { err, ok, type Result } from '../core/result';
import { desktopRequire, getFs, getOs, getPath } from '../utils/desktopRequire';
import { findFFmpegPath, findFFprobePath, getAudioDuration, isFFmpegAvailable } from './audioCompressionService';
import { SPLIT_BITRATE_KBPS } from './azure/speechLimits';

type ChildProcessModule = typeof import('child_process');

const PASS1_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const CUT_TIMEOUT_MS = 5 * 60 * 1000;

export interface SplitSource {
    dir: string;
    compressedPath: string;
    durationSec: number;
}

/** Whether a duration probe can run here: desktop, with FFprobe. */
export async function checkProbeCapability(): Promise<Result<void>> {
    if (Platform.isMobile) return err('probe-mobile');
    return (await runQuiet(findFFprobePath(), ['-version'], 5000)) ? ok(undefined) : err('probe-no-ffprobe');
}

/** Whether a recording can be split here: desktop, with FFmpeg AND FFprobe. */
export async function checkSplitCapability(): Promise<Result<void>> {
    if (Platform.isMobile) return err('split-mobile');
    if (!(await isFFmpegAvailable())) return err('split-no-ffmpeg');
    return (await runQuiet(findFFprobePath(), ['-version'], 5000)) ? ok(undefined) : err('split-no-ffmpeg');
}

function runQuiet(bin: string, args: string[], timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
        const cp = desktopRequire<ChildProcessModule>('child_process');
        if (!cp) { resolve(false); return; }
        try {
            const proc = cp.spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });
            const timer = window.setTimeout(() => { proc.kill(); resolve(false); }, timeoutMs);
            proc.on('error', () => { window.clearTimeout(timer); resolve(false); });
            proc.on('close', (code) => { window.clearTimeout(timer); resolve(code === 0); });
        } catch {
            resolve(false);
        }
    });
}

/** Run FFmpeg. On abort or timeout the child is killed and awaited before this returns. */
function runFfmpeg(args: string[], signal: AbortSignal | undefined, timeoutMs: number): Promise<Result<void>> {
    return new Promise((resolve) => {
        const cp = desktopRequire<ChildProcessModule>('child_process');
        const bin = findFFmpegPath();
        if (!cp || !bin) { resolve(err('plaud-process-split-failed')); return; }
        if (signal?.aborted) { resolve(err('plaud-cancelled')); return; }
        let cancelled = false;
        let timedOut = false;
        let failed = false;
        let proc: ReturnType<ChildProcessModule['spawn']>;
        try {
            proc = cp.spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] });
        } catch {
            resolve(err('plaud-process-split-failed'));
            return;
        }
        const onAbort = (): void => { cancelled = true; proc.kill(); };
        signal?.addEventListener('abort', onAbort, { once: true });
        const timer = window.setTimeout(() => { timedOut = true; proc.kill(); }, timeoutMs);
        const finish = (r: Result<void>): void => {
            window.clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            resolve(r);
        };
        // An `error` is either a failed spawn (no process: settle now) or a failed kill (the process may still run: kill again and
        // wait for `close`, so cleanup never races a live writer).
        proc.on('error', () => {
            if (proc.pid === undefined) { finish(err('plaud-process-split-failed')); return; }
            failed = true;
            try { proc.kill('SIGKILL'); } catch { /* close will still settle it */ }
        });
        // `close` fires only after the process has exited and its streams are closed: the settle that cleanup waits for.
        proc.on('close', (code) => {
            if (cancelled) finish(err('plaud-cancelled'));
            else if (timedOut || failed || code !== 0) finish(err('plaud-process-split-failed'));
            else finish(ok(undefined));
        });
    });
}

function tmpRoot(): Result<{ fs: typeof import('fs'); path: typeof import('path'); os: typeof import('os') }> {
    const fs = getFs(); const path = getPath(); const os = getOs();
    return fs && path && os ? ok({ fs, path, os }) : err('plaud-process-split-failed');
}

/** The duration of audio held in memory, by FFprobe over a temp file that is always deleted. */
export async function probeAudioDurationSec(bytes: Uint8Array, ext: string): Promise<Result<number>> {
    if (Platform.isMobile) return err('probe-mobile');
    const m = tmpRoot();
    if (!m.ok) return err('probe-failed');
    const { fs, path, os } = m.value;
    const file = path.join(os.tmpdir(), `obsidian-audio-split-probe-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext.replace(/[^a-z0-9]/gi, '') || 'bin'}`);
    try {
        fs.writeFileSync(file, bytes);
        const sec = await getAudioDuration(file);
        return Number.isFinite(sec) && sec > 0 ? ok(sec) : err('probe-failed');
    } catch (e) {
        const msg = e instanceof Error ? e.message : '';
        return err(/ENOENT/i.test(msg) ? 'probe-no-ffprobe' : 'probe-failed');
    } finally {
        try { fs.unlinkSync(file); } catch { /* the temp file is gone or never existed */ }
    }
}

/** Free bytes on the drive that holds `dir`, or `ok(null)` when this runtime cannot tell (the preflight is then skipped). */
export function freeBytes(): Result<number | null> {
    const m = tmpRoot();
    if (!m.ok) return err('plaud-process-split-failed');
    const { fs, os } = m.value;
    try {
        const statfs = (fs as unknown as { statfsSync?: (p: string) => { bavail: number | bigint; bsize: number | bigint } }).statfsSync;
        if (!statfs) return ok(null);
        const s = statfs(os.tmpdir());
        return ok(Number(s.bavail) * Number(s.bsize));
    } catch {
        return ok(null);
    }
}

/** Pass 1: write the input once and re-encode it to one mono 16 kHz MP3 at the split bitrate. */
export async function prepareSplit(bytes: Uint8Array, ext: string, durationSec: number, signal: AbortSignal | undefined): Promise<Result<SplitSource>> {
    const m = tmpRoot();
    if (!m.ok) return err(m.error);
    const { fs, path, os } = m.value;
    const dir = path.join(os.tmpdir(), `obsidian-audio-split-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try {
        fs.mkdirSync(dir, { recursive: true });
        const input = path.join(dir, `input.${ext.replace(/[^a-z0-9]/gi, '') || 'bin'}`);
        fs.writeFileSync(input, bytes);
        const compressedPath = path.join(dir, 'compressed.mp3');
        const r = await runFfmpeg(['-i', input, '-map', '0:a', '-ac', '1', '-ar', '16000', '-b:a', `${SPLIT_BITRATE_KBPS}k`, '-codec:a', 'libmp3lame', '-y', compressedPath], signal, PASS1_TIMEOUT_MS);
        try { fs.unlinkSync(input); } catch { /* best effort: the whole directory is removed later */ }
        if (!r.ok) { disposeSplitDir(dir); return err(r.error); }
        return ok({ dir, compressedPath, durationSec });
    } catch {
        disposeSplitDir(dir);
        return err('plaud-process-split-failed');
    }
}

/** The whole recording as one mono 16 kHz MP3 (64 kbps: about 29 MB an hour), its temp files always removed. Needs FFmpeg (`checkSplitCapability`). */
export async function recodeWhole(bytes: Uint8Array, ext: string, signal: AbortSignal | undefined): Promise<Result<Uint8Array>> {
    const src = await prepareSplit(bytes, ext, 0, signal);
    if (!src.ok) return err(src.error);
    try {
        const data = getFs()?.readFileSync(src.value.compressedPath);
        return data && data.byteLength > 0 ? ok(new Uint8Array(data)) : err('plaud-process-split-failed');
    } catch {
        return err('plaud-process-split-failed');
    } finally {
        disposeSplit(src.value);
    }
}

/** Pass 2: one part, cut without re-encoding, and returned as bytes (the file is deleted at once). */
export async function cutPart(src: SplitSource, index: number, startSec: number, lenSec: number, signal: AbortSignal | undefined): Promise<Result<Uint8Array>> {
    const m = tmpRoot();
    if (!m.ok) return err(m.error);
    const { fs, path } = m.value;
    const out = path.join(src.dir, `part_${String(index).padStart(3, '0')}.mp3`);
    const r = await runFfmpeg(['-ss', String(startSec), '-i', src.compressedPath, '-t', String(lenSec), '-c', 'copy', '-y', out], signal, CUT_TIMEOUT_MS);
    if (!r.ok) { try { fs.unlinkSync(out); } catch { /* not written */ } return err(r.error); }
    try {
        const data = new Uint8Array(fs.readFileSync(out));
        return data.byteLength > 0 ? ok(data) : err('plaud-process-split-failed');
    } catch {
        return err('plaud-process-split-failed');
    } finally {
        try { fs.unlinkSync(out); } catch { /* the sweep removes the directory */ }
    }
}

function disposeSplitDir(dir: string): void {
    try { getFs()?.rmSync(dir, { recursive: true, force: true }); } catch { /* the orphan sweep removes it later */ }
}

/** Remove a split's temp directory. Never throws. */
export function disposeSplit(src: SplitSource): void {
    disposeSplitDir(src.dir);
}
