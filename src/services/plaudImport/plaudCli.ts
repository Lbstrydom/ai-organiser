/**
 * The Plaud CONNECTOR: the one interface (`PlaudCliPort`) through which the import, the picker, the scheduled check and the meeting
 * pipeline reach Plaud (list, transcript, audio link). Today the CLI implements it; a future official Plaud API replaces `createPlaudCli`
 * without touching a caller. Nothing that changes an account is reachable from here (no install, login or logout: the setup window has
 * those, in `plaudSetup.ts`). Every id is checked before it can reach a command line.
 */
import { Result, ok, err } from '../../core/result';
import { logger } from '../../utils/logger';
import { ChildSupervisor, resolveEntry, resolveNode, runPlaud, type CliDeps } from './cliRunner';
import { parseAudioUrl, parseRecent, parseTranscript, type ParsedTranscript } from './plaudParse';
import { isPlaudId, PLAUD_MAX_DAYS, PLAUD_MIN_DAYS, type PlaudRecording } from './plaudTypes';

/** What the service needs from the CLI. Tests fake it. */
export interface PlaudCliPort {
    recent(days: number, signal?: AbortSignal): Promise<Result<PlaudRecording[]>>;
    transcript(id: string, signal?: AbortSignal): Promise<Result<ParsedTranscript>>;
    /** The short-lived signed download link of a recording's audio. A secret: the caller holds it in a local and never stores or logs it. */
    audioUrl(id: string, signal?: AbortSignal): Promise<Result<string>>;
}

export interface CliLocation {
    /** The settings, read at call time so a change applies at once */
    nodePath(): string;
    cliEntry(): string;
}

/** Whole days, 1..365 */
export const clampDays = (days: number): number => {
    const n = Number.isFinite(days) ? Math.floor(days) : PLAUD_MIN_DAYS;
    return Math.min(PLAUD_MAX_DAYS, Math.max(PLAUD_MIN_DAYS, n));
};

/** The production port: `node <cli entry> recent -d N` and `node <cli entry> transcript <id> --block transaction`. */
export function createPlaudCli(getDeps: () => CliDeps | null, supervisor: ChildSupervisor, where: CliLocation): PlaudCliPort {
    async function run(args: string[], signal?: AbortSignal, notFoundCode?: string): Promise<Result<{ stdout: string; stderr: string }>> {
        try {
            return await runChecked(args, signal, notFoundCode);
        } catch (e) {
            logger.warn('PlaudImport', 'The Plaud command failed unexpectedly', e);
            return err('plaud-cli-failed');
        }
    }
    async function runChecked(args: string[], signal?: AbortSignal, notFoundCode?: string) {
        const deps = getDeps();
        if (!deps) return err<{ stdout: string; stderr: string }>('plaud-desktop-only');
        const node = resolveNode(deps, where.nodePath());
        if (!node.ok) return err<{ stdout: string; stderr: string }>(node.error);
        const entry = resolveEntry(deps, where.cliEntry());
        if (!entry.ok) return err<{ stdout: string; stderr: string }>(entry.error);
        return runPlaud(deps, supervisor, args, { node: node.value, entry: entry.value, signal, ...(notFoundCode ? { notFoundCode } : {}) });
    }
    return {
        async recent(days, signal) {
            const out = await run(['recent', '-d', String(clampDays(days))], signal);
            if (!out.ok) return err(out.error);
            return parseRecent(out.value.stdout);
        },
        async transcript(id, signal) {
            if (!isPlaudId(id)) return err('plaud-id-invalid');
            const out = await run(['transcript', id, '--block', 'transaction'], signal);
            if (!out.ok) return err(out.error);
            return parseTranscript(out.value.stdout);
        },
        async audioUrl(id, signal) {
            if (!isPlaudId(id)) return err('plaud-id-invalid');
            const out = await run(['audio', id], signal, 'plaud-audio-missing');
            if (!out.ok) return err(out.error);
            return parseAudioUrl(out.value.stdout);
        },
    };
}

/** A cheap read-only check used by the settings: signed in, and how many recordings the last day holds. */
export async function checkPlaudCli(port: PlaudCliPort, signal?: AbortSignal): Promise<Result<number>> {
    try {
        const r = await port.recent(1, signal);
        return r.ok ? ok(r.value.length) : err(r.error);
    } catch (e) {
        logger.warn('PlaudImport', 'The Plaud check failed unexpectedly', e);
        return err('plaud-cli-failed');
    }
}
