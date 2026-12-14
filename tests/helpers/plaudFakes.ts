/**
 * Fakes for the Plaud importer: an in-memory vault, a record store that can fail on demand, a scripted CLI and the service environment.
 */
import * as nodeCrypto from 'node:crypto';
import { ok, err, type Result } from '../../src/core/result';
import { cloneLedger, emptyLedger, type PlaudLedger } from '../../src/services/plaudImport/plaudLedger';
import type { PlaudCliPort } from '../../src/services/plaudImport/plaudCli';
import type { PlaudEnv } from '../../src/services/plaudImport/plaudService';
import type { ParsedTranscript } from '../../src/services/plaudImport/plaudParse';
import { renderNote } from '../../src/services/plaudImport/plaudParse';
import type { PlaudAudioPort } from '../../src/services/plaudImport/plaudAudioDownload';
import type { PlaudImportAs, PlaudRecording } from '../../src/services/plaudImport/plaudTypes';
import type { PlaudNoteRef, PlaudVaultPort } from '../../src/services/plaudImport/plaudWriter';
import { readFrontmatterRecord } from '../../src/utils/frontmatterKeys';

export const sha256 = (s: string): string => nodeCrypto.createHash('sha256').update(s, 'utf8').digest('hex');
export const DAY = 86_400_000;

export const REC_A: PlaudRecording = { id: 'f_s_01a241ad9e387fa78d73057941c21841', title: '12-04 Work Coordination: 2027 Presentation and Project Setbacks', recorded: '2026-12-04', duration: '13m02s' };
export const REC_B: PlaudRecording = { id: 'f_s_bbbbbbbbbbbbbbbbbbbb', title: '12-05 Standup', recorded: '2026-12-05', duration: '5m00s' };
export const REC_C: PlaudRecording = { id: 'f_s_cccccccccccccccccccc', title: '11-28 Planning', recorded: '2026-11-28', duration: '40m10s' };

export const SEGMENTS = ['[00:01 - 00:13] Louis: Yeah, Monday.', '[00:13 - 00:16] Louis: Remind me to send the deck.'];

export class FakeVault implements PlaudVaultPort {
    files = new Map<string, string>();
    protectedPrefixes: string[] = [];
    creates: string[] = [];
    trashed: string[] = [];
    failCreate: string | null = null;
    /** What the review does with the link edit */
    review: 'apply' | 'reject' = 'apply';
    /** Runs between the review and the apply (an edit made while the window was open) */
    liveEdit: ((text: string) => string) | null = null;
    folders = new Set<string>();

    /** Binary files (audio), kept apart from the text files */
    binaries = new Map<string, Uint8Array>();
    binaryCreates: string[] = [];
    failBinary: string | null = null;
    async exists(path: string): Promise<boolean> {
        return this.files.has(path) || this.binaries.has(path);
    }
    /** Paths whose existence lookup fails, as a vault adapter that throws would */
    checkFails = new Set<string>();
    async checkExists(path: string): Promise<Result<boolean>> {
        if (this.checkFails.has(path)) return err('plaud-check-failed');
        return ok(this.files.has(path) || this.binaries.has(path));
    }
    async createAudio(path: string, bytes: Uint8Array): Promise<Result<void>> {
        if (this.isProtected(path)) return err('plaud-folder-protected');
        if (this.failBinary && path.includes(this.failBinary)) return err('plaud-import-failed');
        if (this.files.has(path) || this.binaries.has(path)) return err('exists');
        this.binaries.set(path, bytes);
        this.binaryCreates.push(path);
        return ok(undefined);
    }
    async readAudio(path: string): Promise<Result<Uint8Array | null>> {
        if (this.unreadable.has(path)) return err('plaud-note-unreadable');
        return ok(this.binaries.get(path) ?? null);
    }
    /** Paths that exist but cannot be read right now */
    unreadable = new Set<string>();
    /** Paths that cannot be trashed (a protected folder, a failing disk) */
    cannotTrash = new Set<string>();
    async readText(path: string): Promise<Result<string | null>> {
        if (this.unreadable.has(path)) return err('plaud-note-unreadable');
        return ok(this.files.get(path) ?? null);
    }
    isProtected(path: string): boolean {
        return this.protectedPrefixes.some((p) => path === p || path.startsWith(`${p}/`));
    }
    async ensureFolder(folder: string): Promise<Result<void>> {
        if (this.isProtected(folder)) return err('plaud-folder-protected');
        this.folders.add(folder);
        return ok(undefined);
    }
    async createNote(path: string, text: string): Promise<Result<void>> {
        if (this.isProtected(path)) return err('plaud-folder-protected');
        if (this.failCreate && path.includes(this.failCreate)) return err('plaud-import-failed');
        if (this.files.has(path)) return err('exists');
        this.files.set(path, text);
        this.creates.push(path);
        return ok(undefined);
    }
    async trashFile(path: string): Promise<Result<void>> {
        if (this.cannotTrash.has(path)) return err('plaud-folder-protected');
        this.files.delete(path);
        this.binaries.delete(path);
        this.trashed.push(path);
        return ok(undefined);
    }
    renames: Array<[string, string]> = [];
    failRename: string | null = null;
    async renameNote(from: string, to: string): Promise<Result<void>> {
        if (this.isProtected(from) || this.isProtected(to)) return err('plaud-note-protected');
        if (this.failRename !== null) return err(this.failRename);
        const text = this.files.get(from);
        if (text === undefined) return err('plaud-process-note-changed');
        if (this.files.has(to) || this.binaries.has(to)) return err('exists');
        this.files.delete(from);
        this.files.set(to, text);
        this.renames.push([from, to]);
        return ok(undefined);
    }
    notesWithPlaudId(): PlaudNoteRef[] {
        const out: PlaudNoteRef[] = [];
        for (const [path, text] of this.files) {
            const fm = readFrontmatterRecord(text);
            if (fm && Object.hasOwn(fm, 'plaud-id')) out.push({ path, plaudId: fm['plaud-id'] });
        }
        return out;
    }
    async applyLink(notePath: string, baseline: string, recompute: (current: string) => Result<string>): Promise<Result<void>> {
        if (this.review === 'reject') return err('rejected');
        const current = this.liveEdit ? this.liveEdit(this.files.get(notePath) ?? baseline) : (this.files.get(notePath) ?? baseline);
        const next = recompute(current);
        if (!next.ok) return err(next.error);
        this.files.set(notePath, next.value);
        return ok(undefined);
    }
}

export class FakeLedger {
    ledger: PlaudLedger = emptyLedger();
    saves = 0;
    /** The nth save from now fails (1 = the next one) */
    failOnSave: number | null = null;
    /** Called before each save (crash injection) */
    onSave: ((next: PlaudLedger, n: number) => void) | null = null;
    get(): PlaudLedger {
        return cloneLedger(this.ledger);
    }
    async save(next: PlaudLedger): Promise<Result<void>> {
        this.saves++;
        this.onSave?.(next, this.saves);
        if (this.failOnSave !== null) {
            this.failOnSave--;
            if (this.failOnSave === 0) {
                this.failOnSave = null;
                return err('plaud-ledger-unsaved');
            }
        }
        this.ledger = cloneLedger(next);
        return ok(undefined);
    }
}

/** A well-formed link (a fake signature) that expires long after the fake clock */
export const FAKE_AUDIO_URL = 'https://euc1-prod-plaud-content-storage.s3-accelerate.amazonaws.com/permanent/ws_x/mem_y/audiofiles/f_s_a/o_s_b.ogg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20261206T090000Z&X-Amz-Expires=86400&X-Amz-Signature=SECRETSIGNATURE';
export const OGG = (n = 64): Uint8Array => { const b = new Uint8Array(n); b.set([0x4f, 0x67, 0x67, 0x53]); b[n - 1] = 7; return b; };

/** Scripted audio downloads: what each recording's audio is, and what fails */
export class FakeAudio implements PlaudAudioPort {
    bytes = new Map<string, Uint8Array>();
    fail: string | null = null;
    calls: string[] = [];
    seenUrls: string[] = [];
    next: Uint8Array = OGG();
    async download(url: string, ext: string, _max: number): Promise<Result<Uint8Array>> {
        this.seenUrls.push(url);
        this.calls.push(ext);
        if (this.fail) return err(this.fail);
        return ok(this.next);
    }
}

export class FakeCli implements PlaudCliPort {
    recordings: PlaudRecording[] = [];
    transcripts = new Map<string, string[]>();
    failTranscript = new Map<string, string>();
    recentCalls: number[] = [];
    transcriptCalls: string[] = [];
    recentError: string | null = null;
    gate: Promise<void> | null = null;
    now: () => number = () => Date.now();
    async recent(days: number): Promise<Result<PlaudRecording[]>> {
        this.recentCalls.push(days);
        if (this.recentError) return err(this.recentError);
        return ok(this.recordings.filter((r) => Date.parse(r.recorded) >= this.now() - days * DAY));
    }
    /** The link `plaud audio` would print (a fake: the audio port below ignores it) */
    audioUrls = new Map<string, string>();
    failAudioUrl = new Map<string, string>();
    audioUrlCalls: string[] = [];
    async audioUrl(id: string): Promise<Result<string>> {
        this.audioUrlCalls.push(id);
        const failed = this.failAudioUrl.get(id);
        if (failed) return err(failed);
        return ok(this.audioUrls.get(id) ?? FAKE_AUDIO_URL);
    }
    async transcript(id: string): Promise<Result<ParsedTranscript>> {
        this.transcriptCalls.push(id);
        if (this.gate) await this.gate;
        const failed = this.failTranscript.get(id);
        if (failed) return err(failed);
        return ok({ title: id, lines: this.transcripts.get(id) ?? SEGMENTS });
    }
}

export interface Rig {
    vault: FakeVault;
    store: FakeLedger;
    cli: FakeCli;
    env: PlaudEnv;
    clock: { now: number };
    audio: FakeAudio;
    settings: { importAs: PlaudImportAs; audioFolder: string; captureLimit: number; importFolder: string; lookback: number; owns: boolean; captureReady: boolean; eligibility: Result<void>; sidecarFolder: string; inbox: string[] };
}

export function makeRig(): Rig {
    const vault = new FakeVault();
    const store = new FakeLedger();
    const cli = new FakeCli();
    const clock = { now: Date.parse('2026-12-06T10:00:00') };
    cli.now = () => clock.now;
    const audio = new FakeAudio();
    const settings = { importAs: 'transcript' as PlaudImportAs, audioFolder: 'AI Organiser/Recordings/Plaud', captureLimit: 10 * 1024 * 1024, importFolder: '0 Inbox', lookback: 14, owns: true, captureReady: true, eligibility: ok(undefined) as Result<void>, sidecarFolder: 'AI Organiser/Transcripts/Plaud', inbox: ['0 Inbox'] };
    const env: PlaudEnv = {
        cli,
        vault,
        ledger: store,
        importFolder: () => settings.importFolder,
        lookbackDays: () => settings.lookback,
        sidecarFolder: () => settings.sidecarFolder,
        transcriptRoots: () => [settings.sidecarFolder],
        inboxFolders: () => settings.inbox,
        configDir: () => '.obsidian',
        captureReady: () => settings.captureReady,
        ownsImport: () => settings.owns,
        linkEligibility: async () => settings.eligibility,
        linkEligibilitySync: () => settings.eligibility,
        sidecarEligibility: () => ok(undefined),
        hashText: async (t) => sha256(t),
        now: () => clock.now,
        importAs: () => settings.importAs,
        audio,
        audioFolder: () => settings.audioFolder,
        captureLimitBytes: () => settings.captureLimit,
        hashBytes: async (b) => nodeCrypto.createHash('sha256').update(b).digest('hex'),
    };
    return { vault, store, cli, audio, env, clock, settings };
}

/** The note an import writes for a recording. */
export const importedText = (rec: PlaudRecording, lines: string[] = SEGMENTS): string => renderNote(rec, lines);
