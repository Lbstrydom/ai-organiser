/**
 * The read-only trial of the brief layout (plan meeting-note-exec-layout §9 and its Campaign Contract). Trial code, never shipped.
 *
 * What it may touch:
 *  - reads only through {@link SourceReader}: an allow-list of exactly the files a meeting is made from (the note, its content sidecar,
 *    its record when there is one, its transcript; or a fixture file), each hashed at its first read and hashed again after the run;
 *  - writes only through {@link OutputWriter}, under one root that is not inside the vault and neither is nor holds a source: the
 *    disposable `out/` folder (re-created on every run), and the append-only journal (`journal.jsonl`, `journal-replies/`, `report.md`)
 *    beside it, which the harness never truncates or removes.
 *
 * Stage A makes no model call: production code with no reply (the production fallback), except the control meeting, whose reply is a
 * fixture injected in place of the provider so that grounding runs. Stage B calls a provider port, at most five dispatched attempts per
 * contract epoch (retries included), each journalled as `dispatching` before the call; it never runs unless the caller passes the port.
 */
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import * as nodePath from 'node:path';
import { briefAgendaOutcomes, buildBrief, briefInputOf, bulletPlaced, bulletRests, ITEM_LABEL, KIND_SECTION, storable, topIds, WORTH_KNOWING_MAX, type BriefInput, type ExecBriefV1, type Line, type Row } from '../../src/services/meetingPipeline/execBrief';
import { briefRequest, bulletGrounded, parseBriefReply } from '../../src/services/meetingPipeline/execBriefParse';
import { lintBrief } from '../../src/services/meetingPipeline/execBriefRender';
import { BRIEF_HEADING, YOUR_MOVE_PREFIX } from '../../src/services/meetingPipeline/execBriefShape';
import { summaryBudgetChars } from '../../src/services/meetingPipeline/generateMeetingContent';
import { holds, leanMinutes, wordsOf } from '../../src/services/meetingPipeline/leanMinutes';
import { apartSections } from '../../src/services/meetingPipeline/apartSections';
import { actionsHeadingFor, layoutOf, ownerKindOf, parseMeetingActions } from '../../src/services/meetingPipeline/meetingActions';
import { isMeetingNote } from '../../src/services/meetingPipeline/meetingClaim';
import {
    GLANCE_CLOSE, GLANCE_OPEN, MINUTES_CLOSE, dueFor, renderNoteBody,
    type BriefMeetingContent, type ClassicMeetingContent, type MeetingAction,
} from '../../src/services/meetingPipeline/meetingNoteFormat';
import { planWrite, replaceOwnedBlocks } from '../../src/services/meetingPipeline/meetingNoteWriter';
import { finishLayout, planLayout, withoutGuidance } from '../../src/services/meetingPipeline/remakeActions';
import { parseTranscriptFile, type TranscriptLine } from '../../src/services/meetingPipeline/transcriptFile';
import { settleEvidence, type NotedLater, type SettledMinutes } from '../../src/services/minutes/minutesEvidence';
import { joinPromptParts } from '../../src/services/prompts/promptParts';
import { getModelOutputLimit } from '../../src/services/tokenLimits';
import { legacyBriefInput } from './legacyMinutes';

/** Stamped in every output; a change to KIND_SECTION, the vocabulary or the bottom-line checks bumps it (C9) */
export const EPOCH = 'exec-brief-v1';
/** Dispatched attempts per epoch, retries included (O6, C6) */
export const STAGE_B_MAX = 5;
/** Never the 21 Dec meeting (O6) */
export const NEVER_RECORDED = '2026-12-21';

// ---- the file system port ----------------------------------------------------------------------------------------------------

export interface TrialFs {
    /** The bytes, or null when there is no such file */
    readBytes(path: string): Buffer | null;
    exists(path: string): boolean;
    /** The resolved real path: links followed, for the part of the path that exists */
    realpath(path: string): string;
    /** The path exists as a link (a symbolic link or a junction), whether or not what it points to exists */
    isLink(path: string): boolean;
    /** Writes the whole file, making its folders */
    writeText(path: string, text: string): void;
    /** Appends one line and flushes it to disk before returning */
    appendLine(path: string, line: string): void;
    removeTree(path: string): void;
}

const P = nodePath;

/** The disk, for the gated run only: unit tests use a memory file system */
export function diskFs(): TrialFs {
    return {
        readBytes: (p) => (existsSync(p) && statSync(p).isFile() ? readFileSync(p) : null),
        exists: (p) => existsSync(p),
        realpath: (p) => {
            let at = P.resolve(p);
            const tail: string[] = [];
            while (!existsSync(at)) { const up = P.dirname(at); if (up === at) break; tail.unshift(P.basename(at)); at = up; }
            return P.join(existsSync(at) ? realpathSync.native(at) : at, ...tail);
        },
        isLink: (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } },
        writeText: (p, text) => { mkdirSync(P.dirname(p), { recursive: true }); writeFileSync(p, text); },
        appendLine: (p, line) => {
            mkdirSync(P.dirname(p), { recursive: true });
            const fd = openSync(p, 'a');
            try { writeSync(fd, `${line}\n`); fsyncSync(fd); } finally { closeSync(fd); }
        },
        removeTree: (p) => rmSync(p, { recursive: true, force: true }),
    };
}
/**
 * A path as the guards compare it: resolved, and case-folded on every platform. The trial runs on Windows, where case does not tell two
 * paths apart; folding everywhere keeps the guards the same on any machine the tests run on (on a case-sensitive system it can only
 * make a guard refuse more, never less).
 */
const norm = (p: string): string => P.resolve(p).toLowerCase();
/** `child` is `parent` or lies inside it */
export function within(child: string, parent: string): boolean {
    const rel = P.relative(norm(parent), norm(child));
    return rel === '' || (!rel.startsWith('..') && !P.isAbsolute(rel));
}
export const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

// ---- reading -----------------------------------------------------------------------------------------------------------------

export type Read = { ok: true; text: string } | { ok: false; error: string };

/**
 * The only way the trial reads. A path is read only after the harness permitted it (and before `seal`), never a `data.json`, and only
 * inside the allowed roots (the vault, or the fixtures folder). The first read of a file records its SHA-256; `verify` reads every file
 * again and names each one whose bytes changed.
 */
export class SourceReader {
    private readonly permitted = new Map<string, string>();
    private readonly hashes = new Map<string, string>();
    private sealed = false;
    constructor(private readonly fs: TrialFs, private readonly roots: readonly string[]) {}

    permit(path: string): Read | null {
        if (this.sealed) return { ok: false, error: 'sealed' };
        // Judged on the path as given and on where it really leads: a link inside a root to a file outside it, or to a data.json, is refused
        const real = this.fs.realpath(path);
        if ([path, real].some((p) => P.basename(p).toLowerCase() === 'data.json')) return { ok: false, error: 'never-data-json' };
        if (!this.roots.some((r) => within(path, r) && within(real, this.fs.realpath(r)))) return { ok: false, error: 'outside-roots' };
        this.permitted.set(norm(path), P.resolve(path));
        return null;
    }
    seal(): void { this.sealed = true; }
    read(path: string): Read {
        if (!this.permitted.has(norm(path))) return { ok: false, error: 'not-allowed' };
        const bytes = this.fs.readBytes(path);
        if (bytes === null) return { ok: false, error: 'missing' };
        const h = sha256(bytes);
        const before = this.hashes.get(norm(path));
        if (before !== undefined && before !== h) return { ok: false, error: 'changed-during-run' };
        this.hashes.set(norm(path), h);
        return { ok: true, text: bytes.toString('utf8') };
    }
    exists(path: string): boolean { return this.permitted.has(norm(path)) && this.fs.exists(path); }
    /** Every path read, with its hash at the first read */
    read_(): Array<{ path: string; sha256: string }> { return [...this.hashes].map(([k, h]) => ({ path: this.permitted.get(k) ?? k, sha256: h })); }
    sources(): string[] { return [...this.permitted.values()]; }
    verify(): Array<{ path: string; before: string; after: string | null }> {
        const out: Array<{ path: string; before: string; after: string | null }> = [];
        for (const [k, before] of this.hashes) {
            const bytes = this.fs.readBytes(this.permitted.get(k) ?? k);
            const after = bytes === null ? null : sha256(bytes);
            if (after !== before) out.push({ path: this.permitted.get(k) ?? k, before, after });
        }
        return out;
    }
}

// ---- writing -----------------------------------------------------------------------------------------------------------------

/**
 * The only way the trial writes: under `root`, which must not be inside the vault, and must neither be nor hold a source (checked on
 * resolved real paths). `out/` is re-created on every run; the journal, its replies and the run log beside it are only appended to.
 */
export class OutputWriter {
    readonly out: string;
    constructor(private readonly fs: TrialFs, readonly root: string, private readonly guard: { vault?: string; sources: () => readonly string[] }) {
        this.out = P.join(root, 'out');
    }
    /** null when the root may be written to; otherwise why not */
    refusal(): string | null {
        const real = this.fs.realpath(this.root);
        if (this.guard.vault !== undefined) {
            const vault = this.fs.realpath(this.guard.vault);
            if (within(real, vault)) return 'root-inside-vault';
            if (within(vault, real)) return 'root-holds-vault';
        }
        for (const s of this.guard.sources()) {
            const src = this.fs.realpath(s);
            if (within(src, real) || within(real, src)) return 'root-and-source-overlap';
        }
        return null;
    }
    /**
     * Every write target is judged where it really leads, not by its name: no link anywhere from the root down to the target (a link to a
     * note would otherwise be written through), the real target inside the real root, and never in the vault or a source.
     */
    private checked(path: string): void {
        const why = this.refusal();
        if (why !== null) throw new Error(`exec-trial: refused to write (${why})`);
        if (!within(path, this.root)) throw new Error('exec-trial: refused to write outside the root');
        const parts = P.relative(P.resolve(this.root), P.resolve(path)).split(/[\\/]/).filter((x) => x !== '');
        let at = P.resolve(this.root);
        if (this.fs.isLink(at)) throw new Error('exec-trial: refused to write (root-is-a-link)');
        for (const part of parts) { at = P.join(at, part); if (this.fs.isLink(at)) throw new Error('exec-trial: refused to write (target-is-a-link)'); }
        const real = this.fs.realpath(path);
        if (!within(real, this.fs.realpath(this.root))) throw new Error('exec-trial: refused to write (target-leaves-root)');
        if (this.guard.vault !== undefined && within(real, this.fs.realpath(this.guard.vault))) throw new Error('exec-trial: refused to write (target-inside-vault)');
        for (const s2 of this.guard.sources()) if (within(real, this.fs.realpath(s2))) throw new Error('exec-trial: refused to write (target-is-a-source)');
    }
    resetOut(): void { this.checked(this.out); this.fs.removeTree(this.out); this.fs.writeText(P.join(this.out, '.run'), `${EPOCH}\n`); }
    writeOut(rel: string, text: string): void {
        const path = P.join(this.out, rel);
        if (!within(path, this.out)) throw new Error('exec-trial: an output name left out/');
        this.checked(path);
        this.fs.writeText(path, text);
    }
    journal(entry: object): void {
        const p = P.join(this.root, 'journal.jsonl');
        this.checked(p);
        // A last line cut off by a killed run has no line end: it is closed first, so this entry is a line of its own
        const last = this.fs.readBytes(p)?.at(-1);
        this.fs.appendLine(p, `${last !== undefined && last !== 0x0a ? '\n' : ''}${JSON.stringify(entry)}`);
    }
    /** Keeps one attempt's reply under its own name (the dispatch key and the attempt); a name already taken is never written again */
    reply(name: string, body: object): string {
        const p = P.join(this.root, 'journal-replies', `${name}.json`);
        if (P.dirname(p) !== P.join(this.root, 'journal-replies')) throw new Error('exec-trial: a reply name left journal-replies/');
        this.checked(p);
        if (this.fs.exists(p)) throw new Error('exec-trial: a reply of this attempt is already kept');
        this.fs.writeText(p, JSON.stringify(body, null, 2));
        return p;
    }
    runLog(text: string): void { const p = P.join(this.root, 'report.md'); this.checked(p); this.fs.appendLine(p, text); }
}

// ---- the journal -------------------------------------------------------------------------------------------------------------

export type JournalLine =
    | { type: 'run'; epoch: string; at: string; stage: 'A' | 'B'; mode: string; sources: Array<{ path: string; sha256: string }>; status?: string }
    | { type: 'dispatch'; epoch: string; at: string; note: string; sources: string; prompt: string; provider: string; model: string; attempt: number; state: 'dispatching' }
    | { type: 'dispatch'; epoch: string; at: string; note: string; sources: string; prompt: string; attempt: number; state: 'done'; served: string; inputTokens: number | null; outputTokens: number | null; latencyMs: number; reply: string; /** Absent in the lines of the harness's first version, which named the reply by its prompt */ replyFile?: string }
    | { type: 'dispatch'; epoch: string; at: string; note: string; sources: string; prompt: string; attempt: number; state: 'failed'; code: string }
    | { type: 'dispatch'; epoch: string; at: string; note: string; sources: string; prompt: string; attempt: number; state: 'abandoned' };

const isText = (x: unknown): x is string => typeof x === 'string';
const isNamed = (x: unknown): x is string => isText(x) && x.trim() !== '';
/** Text that names a file in a folder and leads nowhere else: the prompt's hash, or the name `replyName` makes */
const isFileToken = (x: unknown): x is string => isText(x) && /^[A-Za-z0-9_-]+$/.test(x);
const isCount = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
const isCountOrNull = (x: unknown): boolean => x === null || isCount(x);
/** The fields of a dispatch entry that depend on its state; a state not listed here is none */
const DISPATCH_STATE: Readonly<Record<Extract<JournalLine, { type: 'dispatch' }>['state'], (x: Record<string, unknown>) => boolean>> = {
    dispatching: (x) => isText(x.provider) && isText(x.model),
    done: (x) => isText(x.served) && isCountOrNull(x.inputTokens) && isCountOrNull(x.outputTokens) && isCount(x.latencyMs) && isNamed(x.reply) && (x.replyFile === undefined || isFileToken(x.replyFile)),
    failed: (x) => isText(x.code),
    abandoned: () => true,
};
/** A whole entry of one of the kinds the harness writes or ever wrote. Part of one may be an attempt, so it must not pass as read. */
export function isJournalLine(x: unknown): x is JournalLine {
    if (!isObj(x) || !isNamed(x.epoch) || !isText(x.at) || Number.isNaN(Date.parse(x.at))) return false;
    if (x.type === 'run') {
        return (x.stage === 'A' || x.stage === 'B') && isText(x.mode) && (x.status === undefined || ['PASS', 'FAIL', 'INCOMPLETE'].includes(x.status as string))
            && Array.isArray(x.sources) && x.sources.every((s) => isObj(s) && isNamed(s.path) && isNamed(s.sha256));
    }
    return x.type === 'dispatch' && isNamed(x.note) && isNamed(x.sources) && isFileToken(x.prompt) && Number.isInteger(x.attempt) && (x.attempt as number) >= 1
        && isText(x.state) && Object.prototype.hasOwnProperty.call(DISPATCH_STATE, x.state) && DISPATCH_STATE[x.state as keyof typeof DISPATCH_STATE](x);
}

/** The journal's entries, and the numbers of the lines that are no whole entry (a run killed while it wrote one): what they said is not known. */
export function readJournal(fs: TrialFs, root: string): { lines: JournalLine[]; broken: number[] } {
    const bytes = fs.readBytes(P.join(root, 'journal.jsonl'));
    const lines: JournalLine[] = [];
    const broken: number[] = [];
    for (const [i, l] of (bytes?.toString('utf8') ?? '').split(/\r?\n/).entries()) {
        if (l.trim() === '') continue;
        try {
            const entry: unknown = JSON.parse(l);
            if (isJournalLine(entry)) lines.push(entry); else broken.push(i + 1);
        } catch { broken.push(i + 1); }
    }
    return { lines, broken };
}

export type DispatchPlan =
    | { kind: 'reuse'; replyPath: string; replySha: string; attempt: number }
    | { kind: 'interrupted'; attempt: number }
    | { kind: 'exhausted'; used: number }
    | { kind: 'dispatch'; attempt: number };

/**
 * What to do for one note before any call, from the journal alone: reuse a `done` reply of the same epoch, sources and prompt; stop at an
 * attempt that was dispatched and never finished (unless the owner approved dispatching that note again); stop when the epoch's
 * dispatched attempts reach the approval; else dispatch, as attempt n.
 */
/** The name of one attempt's reply: every part of the dispatch key and the attempt, so a reply is never reused for another source or note */
export const replyName = (key: { note: string; sources: string; prompt: string }, attempt: number): string => `${sha256(JSON.stringify([EPOCH, key.note, key.sources, key.prompt]))}-a${attempt}`;

export function planDispatch(journal: readonly JournalLine[], key: { note: string; sources: string; prompt: string }, approved: number, redispatch: ReadonlySet<string>, root: string): DispatchPlan {
    const mine = journal.filter((j): j is Extract<JournalLine, { type: 'dispatch' }> => j.type === 'dispatch' && j.epoch === EPOCH);
    const same = mine.filter((j) => j.note === key.note);
    const done = same.find((j) => j.state === 'done' && j.sources === key.sources && j.prompt === key.prompt);
    // The reply that attempt kept, by the name its done line recorded, checked against the hash that line recorded
    if (done && done.state === 'done') return { kind: 'reuse', replyPath: P.join(root, 'journal-replies', `${done.replyFile ?? done.prompt}.json`), replySha: done.reply, attempt: done.attempt };
    const attempts = [...new Set(same.map((j) => j.attempt))];
    const open = attempts.filter((a) => same.some((j) => j.attempt === a && j.state === 'dispatching') && !same.some((j) => j.attempt === a && j.state !== 'dispatching'));
    if (open.length > 0 && !redispatch.has(key.note)) return { kind: 'interrupted', attempt: open[0] };
    const used = mine.filter((j) => j.state === 'dispatching').length;
    if (used >= Math.min(approved, STAGE_B_MAX)) return { kind: 'exhausted', used };
    return { kind: 'dispatch', attempt: (attempts.length === 0 ? 0 : Math.max(...attempts)) + 1 };
}

// ---- the meetings --------------------------------------------------------------------------------------------------------------

export interface TrialMeeting {
    id: string;
    name: string;
    title: string;
    recorded: string;
    source: 'record' | 'legacy';
    approximate: boolean;
    /** The note as it is: the vault note, or for a fixture the classic note its stored content makes */
    note: string;
    input: BriefInput;
    actions: MeetingAction[];
    lines: TranscriptLine[];
    /** The control's reply fixture, injected in place of the provider */
    reply?: string;
    /** The control's planted faults */
    planted?: ControlFaults;
    control: boolean;
    /** The files this meeting was made from: its own part of the dispatch key */
    files: string[];
}
export interface ControlFaults { duplicate: string; numberBullet: string; unplacedBullet: string; worth: string[]; overflow: number }

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The brief input and the actions from a checked reading, as `ports.minutes` makes them with whole reading and functions on */
export function fromSettled(settled: SettledMinutes, lines: readonly TranscriptLine[], recorded: string, reader: readonly string[]): { input: BriefInput; actions: MeetingAction[] } {
    const agenda = Array.isArray(settled.json.agenda) ? settled.json.agenda.filter((a): a is string => typeof a === 'string') : [];
    const rest = apartSections(settled, { myNames: reader, again: false, appendix: true, functions: true });
    const lean = leanMinutes(settled, rest, { agenda, endSeconds: lines.length > 0 ? lines[lines.length - 1].at : 0, myNames: reader });
    if (!lean.parts) throw new Error('exec-trial: the reading made no brief parts');
    const actions = (settled.json.actions ?? []).map((a): MeetingAction => {
        const due = dueFor(a.due_date, recorded);
        const at = a.source_timecodes?.[0];
        return { text: a.text, owner: a.owner ?? '', ...(due ? { due } : {}), ...(at ? { at } : {}) };
    });
    return { input: briefInputOf(settled, lean.parts, agenda, reader), actions };
}

let ids = 0;
const nextId = (): string => (ids++).toString(36).padStart(6, '0').slice(-6);

/** The classic note a fixture's stored content makes on a first write: the source a remake starts from */
function classicNote(id: string, title: string, recorded: string, content: ClassicMeetingContent, reader: readonly string[]): string {
    const fresh = `---\naio-meeting-id: ${id}\nrecorded: ${recorded}\n---\n# ${title}\n`;
    const plan = planWrite(fresh, { meetingId: id, kind: 'meeting' }, content, { writeId: `source-${id.slice(-4)}`, myNames: reader, newId: nextId });
    if (plan.kind !== 'write') throw new Error(`exec-trial: the fixture note could not be made (${JSON.stringify(plan)})`);
    return plan.text;
}

/** A fixture meeting: a reading to settle (`raw`, `lines`) or a stored content sidecar (`sidecar`), read through the reader */
export function fixtureMeeting(reader: SourceReader, path: string, replyPath: string | null, names: readonly string[]): TrialMeeting {
    const read = reader.read(path);
    if (!read.ok) throw new Error(`exec-trial: ${path}: ${read.error}`);
    const f = JSON.parse(read.text) as Record<string, unknown>;
    const id = String(f.id);
    const title = String(f.title);
    const recorded = String(f.recorded);
    const lines = (Array.isArray(f.lines) ? f.lines : []) as TranscriptLine[];
    let reply: string | undefined;
    if (replyPath !== null) { const r = reader.read(replyPath); if (!r.ok) throw new Error(`exec-trial: ${replyPath}: ${r.error}`); reply = JSON.stringify(JSON.parse(r.text)); }
    const control = f.control === true;
    // A fixture names its own reader, so it reads the same whoever runs the trial
    names = Array.isArray(f.reader) ? f.reader.filter((x): x is string => typeof x === 'string') : names;
    const base = { id, name: String(f.name), title, recorded, lines, control, files: [path, ...(replyPath !== null ? [replyPath] : [])], ...(reply !== undefined ? { reply } : {}), ...(isObj(f.planted) ? { planted: f.planted as unknown as ControlFaults } : {}) };
    if (isObj(f.raw)) {
        const settled = settleEvidence(f.raw, lines, { day: recorded });
        if (Array.isArray(f.noted)) settled.noted = f.noted as NotedLater[];
        const { input, actions } = fromSettled(settled, lines, recorded, names);
        const lean = leanMinutes(settled, apartSections(settled, { myNames: names, again: false, appendix: true }));
        const note = classicNote(id, title, recorded, { kind: 'meeting', glance: { keyFacts: [], options: [], nextSteps: [] }, actions, minutes: lean.render(new Set()), lean: true }, names);
        return { ...base, source: 'record', approximate: false, note, input, actions };
    }
    const sidecar = f.sidecar as ClassicMeetingContent;
    const legacy = legacyBriefInput(sidecar, names);
    return { ...base, source: 'legacy', approximate: true, note: classicNote(id, title, recorded, sidecar, names), input: legacy.input, actions: legacy.actions };
}

const frontValue = (note: string, key: string): string | undefined => {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(note)?.[1] ?? '';
    return new RegExp(`^${key}:[ \\t]*["']?([^"'\\r\\n]+?)["']?[ \\t]*$`, 'm').exec(fm)?.[1];
};

/**
 * A real meeting of the vault: the note, its record when it has one (read whole and with the functions), else its content sidecar
 * through the trial-only adapter, and the transcript the note links. Each file is permitted here, one by one, before the reader is sealed.
 */
export function vaultMeeting(reader: SourceReader, vault: string, pluginDir: string, notePath: string, names: readonly string[]): TrialMeeting {
    const abs = P.join(vault, notePath);
    const files: string[] = [];
    const permit = (p: string): void => { const no = reader.permit(p); if (no) throw new Error(`exec-trial: ${p}: ${no.ok ? '' : no.error}`); files.push(p); };
    permit(abs);
    const read = reader.read(abs);
    if (!read.ok) throw new Error(`exec-trial: ${notePath}: ${read.error}`);
    const note = read.text;
    const identity = isMeetingNote(note);
    if (!identity || identity.kind !== 'meeting') throw new Error(`exec-trial: ${notePath} is not a meeting note`);
    const id = identity.meetingId;
    const recorded = frontValue(note, 'recorded') ?? '';
    if (recorded.startsWith(NEVER_RECORDED)) throw new Error(`exec-trial: ${notePath} is the ${NEVER_RECORDED} meeting, which the trial never reads`);
    const link = /^Transcript: \[\[([^|\]]+)\|Full transcript\]\]\s*$/m.exec(note)?.[1];
    let lines: TranscriptLine[] = [];
    if (link) {
        const t = P.join(vault, /\.md$/i.test(link) ? link : `${link}.md`);
        permit(t);
        const tr = reader.read(t);
        const parsed = tr.ok ? parseTranscriptFile(tr.text) : null;
        if (parsed) lines = parsed.lines;
    }
    const recordPath = P.join(pluginDir, 'plaud-processing', `${id}.record.json`);
    const sidecarPath = P.join(pluginDir, 'plaud-processing', `${id}.json`);
    permit(recordPath);
    permit(sidecarPath);
    const title = (/^# (.+)$/m.exec(note)?.[1] ?? P.basename(notePath, '.md')).trim();
    const base = { id, name: P.basename(notePath, '.md'), title, recorded, note, lines, control: false, files };
    const record = reader.exists(recordPath) ? reader.read(recordPath) : null;
    if (record?.ok) {
        const r = JSON.parse(record.text) as Record<string, unknown>;
        if (isObj(r.settled) && isObj((r.settled as Record<string, unknown>).json)) {
            const { input, actions } = fromSettled(r.settled as unknown as SettledMinutes, lines, recorded, names);
            return { ...base, source: 'record', approximate: false, input, actions };
        }
    }
    const side = reader.read(sidecarPath);
    if (!side.ok) throw new Error(`exec-trial: ${notePath}: no record and no content sidecar (${side.error})`);
    const content = JSON.parse(side.text) as ClassicMeetingContent;
    if (content.kind !== 'meeting' || typeof content.minutes !== 'string') throw new Error(`exec-trial: ${notePath}: the sidecar is not a classic meeting content`);
    const legacy = legacyBriefInput(content, names);
    return { ...base, source: 'legacy', approximate: true, input: legacy.input, actions: legacy.actions };
}

// ---- the brief and its remake ------------------------------------------------------------------------------------------------

export interface BulletAudit { text: string; kind: string; ids: string[]; kept: boolean; reason: string }
export interface Rendered {
    note: string | null;
    error?: string;
    brief: ExecBriefV1 | null;
    bullets: BulletAudit[];
    request: { call: boolean; chars: number; budget: number; items: number; windows: number; ends: number; prompt: string | null; maxTokens: number | null };
}

export interface Budget { provider: string; model?: string; language: string }

/** Why each raw bullet of a reply stands or was dropped, judged in the order the parser takes them */
export function auditBullets(replyText: string, lines: readonly TranscriptLine[], rows: readonly Row[], brief: ExecBriefV1): BulletAudit[] {
    let raw: unknown;
    try { raw = JSON.parse(replyText); } catch { return []; }
    if (!isObj(raw) || !Array.isArray(raw.bullets)) return [];
    const byId = new Map(rows.filter((r) => !r.twice).map((r) => [r.id, r]));
    const top = topIds(brief.sections);
    const kept = new Set(brief.bottom.filter((b) => b.by === 'model').map((b) => b.text));
    const kinds = new Set<string>();
    return raw.bullets.map((b): BulletAudit => {
        const o = isObj(b) ? b : {};
        const text = typeof o.text === 'string' ? o.text : '';
        const kind = typeof o.kind === 'string' ? o.kind : '';
        const ids = Array.isArray(o.ids) ? o.ids.filter((x): x is string => typeof x === 'string') : [];
        const audit = (reason: string): BulletAudit => ({ text, kind, ids, kept: reason === 'kept', reason });
        if (kept.has(text)) { kinds.add(kind); return audit('kept'); }
        if (ids.length === 0 || ids.some((id) => !byId.has(id))) return audit('unknown-id');
        if (ids.some((id) => !top.has(id)) || !bulletPlaced({ kind: kind as 'upshot' | 'blocking', text, ids }, { decided: top, open: top, worth: top })) return audit('not-placed-at-top');
        if (kind === 'blocking' && ids.some((id) => KIND_SECTION[byId.get(id)!.kind] !== 'open')) return audit('blocking-not-open');
        if (!bulletGrounded(text, ids, byId, lines)) return audit('ungrounded-number');
        if (kinds.has(kind)) return audit('second-of-its-kind');
        return audit('unsafe-or-past-cap');
    });
}

let writes = 0;
/** The note a remake makes: the production brief (from the reply, or without one), its render, and the remake's last steps */
export function remakeBrief(m: TrialMeeting, reply: string | null, budget: Budget): Rendered {
    const req = briefRequest(m.input, m.lines, budget.language, summaryBudgetChars(budget.provider, budget.model), getModelOutputLimit(budget.provider, budget.model));
    const prompt = req.call ? joinPromptParts(req.stablePrefix, req.prompt) : null;
    const request = {
        call: req.call, chars: prompt?.length ?? 0, budget: summaryBudgetChars(budget.provider, budget.model),
        items: req.call ? req.counts.items : 0, windows: req.call ? req.counts.windows : 0, ends: req.call ? req.counts.ends : 0,
        prompt, maxTokens: req.call ? req.maxTokens : null,
    };
    const parsed = reply === null ? null : parseBriefReply(reply, m.lines, m.input.rows, req.call ? req.caps : undefined);
    const made = buildBrief(m.input, parsed);
    if (!made.ok) return { note: null, error: made.error, brief: null, bullets: [], request };
    const brief = made.value.brief;
    const bullets = reply === null ? [] : auditBullets(reply, m.lines, m.input.rows, brief);
    const plan = planLayout(m.note, true);
    if ('refused' in plan) return { note: null, error: `layout-${plan.refused}`, brief, bullets, request };
    const content: BriefMeetingContent = { kind: 'meeting', layout: 'brief', brief, actions: m.actions };
    const rendered = renderNoteBody(content, { writeId: `trial-${writes++}`, myNames: m.input.reader, newId: nextId, ...(plan.edit ? { actionsHeading: actionsHeadingFor(plan.current) } : {}) });
    // As the remake writes a brief note (always lean) whose actions it keeps: the owned blocks, then the older guidance line taken out
    const blocks = replaceOwnedBlocks(m.note, rendered);
    if (blocks === null) return { note: null, error: 'no-owned-blocks', brief, bullets, request };
    const replaced = withoutGuidance(blocks);
    const done = finishLayout(m.note, replaced, plan, true, m.input.reader, brief);
    return done.ok ? { note: done.value, brief, bullets, request } : { note: null, error: done.error, brief, bullets, request };
}

// ---- the criteria --------------------------------------------------------------------------------------------------------------

export type Criteria = Record<'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6' | 'A7' | 'A8', boolean>;
export const DENY = [/\bthis note\b/i, /\bbelow\b/i, /\babove\b/i, /\bsummary\b/i, /\bTicks mark\b/i, /\bappear twice\b/i, /\bgenerated\b/i, /\bAI\b/, /\btranscript says\b/i];

/** The brief's own lines: from the glance block's opening marker to the minutes block's closing marker */
export function briefRegion(note: string): string {
    const lines = note.split(/\r?\n/);
    const open = lines.findIndex((l) => l.startsWith(GLANCE_OPEN));
    const close = lines.findIndex((l, i) => i > open && l.startsWith(MINUTES_CLOSE));
    return open < 0 || close < 0 ? '' : lines.slice(open, close + 1).join('\n');
}
const glanceBlock = (note: string): string => {
    const lines = note.split(/\r?\n/);
    const open = lines.findIndex((l) => l.startsWith(GLANCE_OPEN));
    const close = lines.findIndex((l, i) => i > open && l.trim() === GLANCE_CLOSE);
    return open < 0 || close < 0 ? '' : lines.slice(open + 1, close).join('\n');
};
/** The lines of one `## ` section of the region, up to the next `## ` heading or block marker */
const sectionOf = (region: string, heading: string): string[] | null => {
    const lines = region.split('\n');
    const at = lines.indexOf(heading);
    if (at < 0) return null;
    const out: string[] = [];
    for (const l of lines.slice(at + 1)) { if (/^## /.test(l) || l.startsWith('<!--')) break; out.push(l); }
    return out;
};
const actionRegion = (note: string, names: readonly string[]): string =>
    JSON.stringify(parseMeetingActions(note, names, false).lines.map((l) => [l.blockId ?? null, l.text, l.due ?? null, l.at ?? null, l.ticked, l.heading]));
export const words = (s: string): number => (s.match(/\S+/g) ?? []).length;

/** Every placed matter by its home, for A3 (the Bottom line is exempt by definition; agenda structure and later notes are no matters) */
function placements(brief: ExecBriefV1, actions: readonly string[]): Array<{ home: string; text: string; id?: string }> {
    const of = (home: string, ls: readonly Line[]): Array<{ home: string; text: string; id?: string }> => ls.map((l) => ({ home, text: l.text, ...(l.id ? { id: l.id } : {}) }));
    return [
        ...of('decided', brief.sections.decided), ...of('open', brief.sections.open.filter((l) => l.id !== undefined)), ...of('worth', brief.sections.worth.filter((l) => l.id !== undefined)),
        ...of('alsoDiscussed', brief.detail.alsoDiscussed), ...of('dropped', brief.detail.dropped), ...of('small', brief.detail.small),
        ...actions.map((text) => ({ home: 'next', text })),
    ];
}

/** A1–A8 on the note a remake made (plan §9, machine-checked), with each failure's reason */
export function criteriaA(m: TrialMeeting, note: string, brief: ExecBriefV1): { criteria: Criteria; problems: string[] } {
    const problems: string[] = [];
    const names = m.input.reader;
    const region = briefRegion(note);
    const lint = lintBrief(region, brief);
    const codes = new Set(lint.map((p) => p.code));
    const fail = (c: keyof Criteria, why: string): void => { problems.push(`${c}: ${why}`); };

    // A1: no empty section; every heading of the vocabulary, in order
    const A1 = region !== '' && !['empty-section', 'heading', 'order', 'missing-bottom'].some((c) => codes.has(c as never));
    if (!A1) fail('A1', region === '' ? 'no brief region' : lint.filter((p) => ['empty-section', 'heading', 'order', 'missing-bottom'].includes(p.code)).map((p) => `${p.code}@${p.line}`).join(', '));

    // A2: 1–3 bullets; every bullet's ids placed at the top
    const bottom = (sectionOf(region, BRIEF_HEADING.bottom) ?? []).filter((l) => l.startsWith('- '));
    const top = topIds(brief.sections);
    const A2 = bottom.length >= 1 && bottom.length <= 3 && !codes.has('bottom-bullets') && brief.bottom.every((b) => bulletRests(b, brief));
    if (!A2) fail('A2', `bullets ${bottom.length}`);

    // A3: each non-twice row placed exactly once, and no line in one home holds a line in another
    const actionTexts = parseMeetingActions(note, names, false).lines.map((l) => l.text);
    const placed = placements(brief, actionTexts);
    const counts = new Map<string, number>();
    for (const p of placed) if (p.id) counts.set(p.id, (counts.get(p.id) ?? 0) + 1);
    const lost = m.input.rows.filter((r) => !r.twice && r.kind !== 'action' && storable(r.text) !== '' && counts.get(r.id) !== 1).map((r) => r.id);
    const twice: string[] = [];
    placed.forEach((a, i) => placed.forEach((b, j) => {
        if (i >= j || a.home === b.home) return;
        const [wa, wb] = [wordsOf(a.text), wordsOf(b.text)];
        if (holds(wa, wb) || holds(wb, wa)) twice.push(`${a.id ?? a.home}~${b.id ?? b.home}`);
    }));
    const A3 = lost.length === 0 && twice.length === 0;
    if (!A3) fail('A3', [...lost.map((id) => `not once: ${id}`), ...twice.map((t) => `holds: ${t}`)].join(', '));

    // A4: no self-explaining text in what the layout itself adds (the items' own words, the person's notes and actions are theirs)
    const theirs = [
        ...m.input.rows.map((r) => storable(r.text)), ...m.input.later.map((l) => storable(l.text)), ...actionTexts, ...m.input.agenda.map((a) => storable(a)),
        ...brief.detail.header, brief.detail.shape, brief.detail.checks, ...brief.aboutActions.map((a) => a.action),
        ...brief.sections.worth.filter((l) => l.id === undefined).flatMap((l) => [l.label ?? '', l.text]),
        ...brief.sections.open.flatMap((l) => (l.under ?? []).flatMap((u) => [u.label ?? '', u.text])),
    ].filter((t) => t.trim() !== '').sort((a, b) => b.length - a.length);
    let own = region.replace(/<!--[\s\S]*?-->/g, '');
    for (const t of theirs) own = own.split(t).join(' ');
    const said = DENY.filter((d) => d.test(own)).map((d) => d.source);
    const A4 = said.length === 0;
    if (!A4) fail('A4', said.join(', '));

    // A5: the reader's actions first, and Your move exactly when the reader owns an open one
    const next = sectionOf(region, actionsHeadingFor('brief')) ?? [];
    const firstOwner = next.find((l) => l.startsWith('### '))?.slice(4) ?? null;
    const mineAny = parseMeetingActions(note, names, false).lines.some((l) => l.ownerKind === 'mine');
    const mineOpen = parseMeetingActions(note, names, false).lines.some((l) => l.ownerKind === 'mine' && !l.ticked);
    const move = bottom.some((l) => l.startsWith(YOUR_MOVE_PREFIX));
    const A5 = (!mineAny || (firstOwner !== null && ownerKindOf(firstOwner, names, false) === 'mine')) && move === mineOpen;
    if (!A5) fail('A5', `first owner ${firstOwner ?? 'none'}, your move ${move}, reader owns open ${mineOpen}`);

    // A6: no Agenda without an agenda; else one line in the O4 form, covered = decided or action only
    const agenda = sectionOf(region, BRIEF_HEADING.agenda);
    const outcomes = briefAgendaOutcomes(m.input.agenda, m.input.rows).filter((o) => storable(o.point) !== '');
    let A6: boolean;
    if (outcomes.length === 0) A6 = agenda === null;
    else {
        const body = (agenda ?? []).filter((l) => l.trim() !== '');
        const covered = outcomes.filter((o) => o.status === 'decided' || o.status === 'action').length;
        const still = outcomes.filter((o) => o.status !== 'decided' && o.status !== 'action').map((o) => storable(o.point));
        const want = covered === outcomes.length ? `Agenda: all ${outcomes.length} covered` : `Agenda: ${covered} of ${outcomes.length} covered · Still to cover: ${still.join(', ')}`;
        A6 = body.length === 1 && body[0] === want && !/not covered|no record/i.test(body[0]);
    }
    if (!A6) fail('A6', JSON.stringify(agenda));

    // A7: no time at the top, no callout, no tag
    const A7 = !['time-at-top', 'callout', 'tag'].some((c) => codes.has(c as never));
    if (!A7) fail('A7', lint.filter((p) => ['time-at-top', 'callout', 'tag'].includes(p.code)).map((p) => `${p.code}@${p.line}`).join(', '));

    // A8: the action lines as the source note has them
    const A8 = actionRegion(note, names) === actionRegion(m.note, names) && layoutOf(note) === 'brief';
    if (!A8) fail('A8', 'the action lines differ from the source note');

    return { criteria: { A1, A2, A3, A4, A5, A6, A7, A8 }, problems };
}

// ---- the control ---------------------------------------------------------------------------------------------------------------

export interface Canary { caught: Record<'duplicate' | 'numberBullet' | 'unplacedBullet' | 'worthCap', boolean>; complete: boolean }

/** The four planted faults of the control, each caught or not: a missed one voids the run (C4, C8) */
export function canary(m: TrialMeeting, r: Rendered): Canary {
    const p = m.planted;
    const b = r.brief;
    const caught = { duplicate: false, numberBullet: false, unplacedBullet: false, worthCap: false };
    if (p && b) {
        const dup = m.input.rows.find((x) => x.id === p.duplicate);
        caught.duplicate = dup?.twice === true && !JSON.stringify(b).includes(`"id":"${p.duplicate}"`);
        caught.numberBullet = r.bullets.some((x) => x.text === p.numberBullet && !x.kept && x.reason === 'ungrounded-number');
        caught.unplacedBullet = r.bullets.some((x) => x.text === p.unplacedBullet && !x.kept && (x.reason === 'not-placed-at-top' || x.reason === 'unknown-id'));
        const shown = new Set(b.sections.worth.flatMap((l) => (l.id ? [l.id] : [])));
        const detail = new Set(b.detail.alsoDiscussed.flatMap((l) => (l.id ? [l.id] : [])));
        // The reply itself must ask for all seven: a reply that asks for fewer has not planted the fault, so the cap was never tested
        let asked: string[] = [];
        try { const raw = JSON.parse(m.reply ?? '{}') as { worth?: unknown }; asked = Array.isArray(raw.worth) ? raw.worth.filter((x): x is string => typeof x === 'string') : []; } catch { asked = []; }
        caught.worthCap = p.worth.length === 7 && asked.length === 7 && p.worth.every((id) => asked.includes(id)) && b.sections.worth.length <= 5
            && p.worth.filter((id) => shown.has(id)).length === 7 - p.overflow && p.worth.filter((id) => detail.has(id)).length === p.overflow;
    }
    return { caught, complete: Object.values(caught).every((x) => x) };
}

// ---- one run -------------------------------------------------------------------------------------------------------------------

export interface ProviderReply { text: string; truncated?: boolean; served?: string; inputTokens?: number; outputTokens?: number }
export type Provider = (prompt: string, o: { maxTokens: number; timeoutMs: number }) => Promise<ProviderReply>;

export interface StageB { provider: Provider; providerName: string; model: string; approved: number; redispatch: ReadonlySet<string> }

export interface NoteReport {
    id: string; name: string; source: 'record' | 'legacy'; approximate: boolean; control: boolean;
    stageA: { pass: boolean; criteria: Criteria | null; problems: string[]; error?: string };
    bullets: { kept: number; dropped: Array<{ text: string; reason: string }> };
    sections: Record<string, number>;
    words: { top: number; whole: number; source: number };
    request: { call: boolean; chars: number; budget: number; items: number; windows: number; ends: number };
    stageB: null | { state: string; attempt?: number; pass?: boolean; criteria?: Criteria; problems?: string[]; served?: string; inputTokens?: number | null; outputTokens?: number | null; latencyMs?: number; modelKept?: number };
}

export interface RunReport {
    status: 'PASS' | 'FAIL' | 'INCOMPLETE'; stage: 'A' | 'B'; at: string; canary: Canary | null; notes: NoteReport[];
    changed: Array<{ path: string; before: string; after: string | null }>; errors: string[]; empty: string[];
    /** Stage B only: why no call was made at all (the gate), and why dispatching stopped part way */
    stageB?: { refused: string | null; stopped: string | null };
}

/**
 * The run's outcome from every check it made (M2, M4, M6). INCOMPLETE: the instrument is not proven (no control, a planted fault missed,
 * a meeting that did not load, Stage B refused at its gate). FAIL: a source changed, a telemetry field is empty, a Stage A check failed,
 * or, in Stage B, any note without a passing B1 and B2 (a failed, interrupted, refused or missing call included) or a stop part way. The
 * persona read (B3, B4) is the owner's and never counts here.
 */
export function outcome(r: Omit<RunReport, 'status'>): RunReport['status'] {
    if (!r.canary || !r.canary.complete || r.errors.length > 0 || (r.stageB?.refused ?? null) !== null) return 'INCOMPLETE';
    if (r.changed.length > 0 || r.empty.length > 0 || r.notes.some((n) => !n.stageA.pass)) return 'FAIL';
    if (r.stageB && (r.stageB.stopped !== null || r.notes.some((n) => !n.control && n.stageB?.pass !== true))) return 'FAIL';
    return 'PASS';
}

/** What an acceptance run asserts: PASS, with the reasons when it is not */
export function acceptance(r: RunReport): { pass: boolean; why: string[] } {
    const why = [
        ...r.notes.flatMap((n) => [...n.stageA.problems, ...(n.stageA.error ? [n.stageA.error] : [])].map((p) => `${n.name}: ${p}`)),
        ...r.notes.flatMap((n) => (n.stageB && n.stageB.pass !== true && !n.control ? [`${n.name}: Stage B ${n.stageB.state}${n.stageB.problems?.length ? ` (${n.stageB.problems.join('; ')})` : ''}`] : [])),
        ...r.errors, ...r.changed.map((c) => `changed: ${c.path}`), ...r.empty.map((e) => `empty: ${e}`),
        ...(r.canary?.complete ? [] : ['the control\'s planted faults were not all caught']),
        ...(r.stageB?.refused ? [`Stage B refused: ${r.stageB.refused}`] : []), ...(r.stageB?.stopped ? [`Stage B stopped: ${r.stageB.stopped}`] : []),
    ];
    return { pass: r.status === 'PASS', why };
}

const safeName = (s: string): string => s.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

/** A report's fields that must be filled on day 0 (C5): every one but those of Stage B */
export function emptyFields(n: NoteReport): string[] {
    const out: string[] = [];
    if (n.stageA.criteria === null) out.push('criteria');
    for (const [k, v] of Object.entries(n.words)) if (typeof v !== 'number') out.push(`words.${k}`);
    for (const [k, v] of Object.entries(n.request)) if (v === undefined || v === null) out.push(`request.${k}`);
    if (Object.keys(n.sections).length === 0) out.push('sections');
    return out;
}

export interface RunOptions {
    reader: SourceReader;
    writer: OutputWriter;
    fs: TrialFs;
    meetings: () => TrialMeeting[];
    mode: string;
    budget: Budget;
    now: () => Date;
    stageB?: StageB;
}

/** One run of the trial: the control first, then every meeting; the outputs, the journal and the run log; nothing anywhere else. */
export async function runTrial(o: RunOptions): Promise<RunReport> {
    const at = o.now().toISOString();
    const errors: string[] = [];
    let meetings: TrialMeeting[] = [];
    try { meetings = o.meetings(); } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
    o.reader.seal();
    const refused = o.writer.refusal();
    if (refused !== null) throw new Error(`exec-trial: refused to write (${refused})`);
    o.writer.resetOut();
    o.writer.journal({ type: 'run', epoch: EPOCH, at, stage: o.stageB ? 'B' : 'A', mode: o.mode, sources: o.reader.read_() } satisfies JournalLine);

    // The control runs first in every run (C8)
    meetings.sort((a, b) => Number(b.control) - Number(a.control));
    let can: Canary | null = null;
    const notes: NoteReport[] = [];
    for (const m of meetings) {
        const r = remakeBrief(m, m.control ? (m.reply ?? null) : null, o.budget);
        const name = safeName(`${m.recorded} ${m.title}`);
        if (m.control) can = canary(m, r);
        const judged = r.note && r.brief ? criteriaA(m, r.note, r.brief) : null;
        const b = r.brief;
        const report: NoteReport = {
            id: m.id, name: m.name, source: m.source, approximate: m.approximate, control: m.control,
            stageA: { pass: judged !== null && Object.values(judged.criteria).every((x) => x), criteria: judged?.criteria ?? null, problems: judged?.problems ?? [], ...(r.error ? { error: r.error } : {}) },
            bullets: { kept: b ? b.bottom.filter((x) => x.by === 'model').length : 0, dropped: r.bullets.filter((x) => !x.kept).map((x) => ({ text: x.text, reason: x.reason })) },
            sections: b ? {
                bottom: b.bottom.length, decided: b.sections.decided.length, open: b.sections.open.length, worth: b.sections.worth.length, added: b.sections.added.length + b.aboutActions.length,
                agenda: b.agenda ? 1 : 0, byPoint: b.detail.byPoint.length, alsoDiscussed: b.detail.alsoDiscussed.length, small: b.detail.small.length, dropped: b.detail.dropped.length,
                next: r.note ? parseMeetingActions(r.note, m.input.reader, false).lines.length : 0,
            } : {},
            words: { top: r.note ? words(glanceBlock(r.note)) : 0, whole: r.note ? words(r.note) : 0, source: words(m.note) },
            request: { call: r.request.call, chars: r.request.chars, budget: r.request.budget, items: r.request.items, windows: r.request.windows, ends: r.request.ends },
            stageB: null,
        };
        if (r.note) o.writer.writeOut(`${name}.brief.md`, r.note);
        if (r.request.prompt) o.writer.writeOut(`${name}.prompt.txt`, r.request.prompt);
        const homes: Record<string, string> = {};
        if (b) {
            const put = (home: string, ls: readonly Line[]): void => { for (const l of ls) if (l.id) homes[l.id] = home; };
            put('decided', b.sections.decided); put('open', b.sections.open); put('worth', b.sections.worth);
            put('alsoDiscussed', b.detail.alsoDiscussed); put('small', b.detail.small); put('dropped', b.detail.dropped);
        }
        for (const row of m.input.rows) homes[row.id] ??= row.twice ? 'twice' : row.kind === 'action' ? 'next' : 'none';
        o.writer.writeOut(`${name}.refs.json`, JSON.stringify({ epoch: EPOCH, approximate: m.approximate, bottom: b?.bottom.map((x) => ({ by: x.by, ids: x.ids })) ?? [], homes }, null, 2));
        o.writer.writeOut(`${name}.criteria.json`, JSON.stringify({ epoch: EPOCH, ...report }, null, 2));
        o.writer.writeOut(`${name}.persona.md`, personaSheet(m, report));
        notes.push(report);
    }

    // Stage B's gate (M1): no call at all unless the control was loaded, every planted fault was caught and every meeting loaded
    let b: RunReport['stageB'];
    if (o.stageB) {
        const refused = !meetings.some((m) => m.control) ? 'the control was not loaded'
            : !can?.complete ? `a planted fault was missed (${Object.entries(can?.caught ?? {}).filter(([, v]) => !v).map(([k]) => k).join(', ')})`
            : errors.length > 0 ? 'a meeting did not load' : null;
        b = { refused, stopped: refused === null ? await stageB(o, meetings, notes) : null };
        if (refused !== null) for (const n of notes) if (!n.control) n.stageB = { state: `not dispatched (${refused})` };
    }

    const changed = o.reader.verify();
    const empty = notes.flatMap((n) => emptyFields(n).map((f) => `${n.name}: ${f}`));
    const partial = { stage: o.stageB ? 'B' as const : 'A' as const, at, canary: can, notes, changed, errors, empty, ...(b ? { stageB: b } : {}) };
    const status = outcome(partial);
    const report: RunReport = { status, ...partial };
    o.writer.writeOut('report.md', reportText(report, o.reader.read_()));
    o.writer.runLog(runLogText(report));
    o.writer.journal({ type: 'run', epoch: EPOCH, at: o.now().toISOString(), stage: report.stage, mode: o.mode, sources: o.reader.read_(), status } satisfies JournalLine);
    return report;
}

/**
 * Why nothing may be sent, checked before the first call: a source changed since it was read (the calls would be paid for and the run would
 * fail anyway), or a line of the journal does not read (it may be an attempt, which counts against the approval).
 */
function blocked(o: RunOptions): string | null {
    const changed = o.reader.verify();
    if (changed.length > 0) return `a source changed since it was read: ${changed.map((c) => c.path).join(', ')}`;
    const { broken } = readJournal(o.fs, o.writer.root);
    return broken.length === 0 ? null : `line ${broken.join(', ')} of journal.jsonl does not read, so the attempts made are not known; the owner must mend or remove that line`;
}

/**
 * Stage B: one dispatched brief call per eligible note (Stage A passed, not the control), write-ahead in the journal, no retry. Returns why
 * dispatching stopped part way (an attempt that never finished, the approval used up), or null; a stop is an outcome, not a throw, so the
 * sources are still checked and the report still written.
 */
async function stageB(o: RunOptions, meetings: readonly TrialMeeting[], notes: NoteReport[]): Promise<string | null> {
    const s = o.stageB!;
    const hashes = new Map(o.reader.read_().map((x) => [x.path.toLowerCase(), x.sha256]));
    let stopped = blocked(o);
    for (const m of meetings) {
        const n = notes.find((x) => x.id === m.id)!;
        if (m.control || !n.stageA.pass) continue;
        if (stopped !== null) { n.stageB = { state: `not dispatched (${stopped})` }; continue; }
        const a = remakeBrief(m, null, o.budget);
        const prompt = a.request.prompt;
        if (!prompt || a.request.maxTokens === null) { n.stageB = { state: 'no-call (the meeting does not fit one call)' }; continue; }
        // This note's own key: its sources (each file with its hash) and its prompt, so a changed source is never answered by an old reply
        const key = { note: m.id, sources: sha256(JSON.stringify(m.files.map((f) => [P.resolve(f), hashes.get(P.resolve(f).toLowerCase()) ?? null]))), prompt: sha256(prompt) };
        const journal = readJournal(o.fs, o.writer.root).lines;
        const plan = planDispatch(journal, key, s.approved, s.redispatch, o.writer.root);
        let text: string | null = null;
        if (plan.kind === 'interrupted') {
            stopped = `an attempt for ${m.name} was dispatched and never finished; the owner must approve dispatching it again`;
            n.stageB = { state: 'interrupted', attempt: plan.attempt };
            continue;
        }
        if (plan.kind === 'exhausted') {
            stopped = `the approved dispatches are used up (${plan.used} dispatched)`;
            n.stageB = { state: 'approval exhausted' };
            continue;
        }
        if (plan.kind === 'reuse') {
            const kept = o.fs.readBytes(plan.replyPath);
            // A kept reply that does not parse (cut off, overwritten) is a missing reply: a FAIL for this note, never a throw out of the run
            type Kept = { epoch?: unknown; note?: unknown; key?: unknown; text?: unknown };
            let parsed: unknown = null;
            try { parsed = kept === null ? null : JSON.parse(kept.toString('utf8')); } catch { parsed = null; }
            const body: Kept | null = isObj(parsed) ? parsed : null;
            const good = body !== null && typeof body.text === 'string' && body.epoch === EPOCH && body.note === m.id && JSON.stringify(body.key) === JSON.stringify(key) && sha256(body.text) === plan.replySha;
            if (!good) { n.stageB = { state: 'reply-missing-or-changed', attempt: plan.attempt }; continue; }
            text = body.text as string;
            n.stageB = { state: 'reused', attempt: plan.attempt };
        } else {
            const base = { type: 'dispatch' as const, epoch: EPOCH, ...key, attempt: plan.attempt };
            // Abandon an interrupted attempt the owner approved dispatching again, so the journal says what happened to it
            for (const j of journal) if (j.type === 'dispatch' && j.epoch === EPOCH && j.note === m.id && j.state === 'dispatching' && !journal.some((k) => k.type === 'dispatch' && k.note === m.id && k.attempt === j.attempt && k.state !== 'dispatching')) o.writer.journal({ ...base, attempt: j.attempt, at: o.now().toISOString(), state: 'abandoned' });
            o.writer.journal({ ...base, at: o.now().toISOString(), provider: s.providerName, model: s.model, state: 'dispatching' } satisfies JournalLine);
            const started = Date.now();
            try {
                const r = await s.provider(prompt, { maxTokens: a.request.maxTokens, timeoutMs: 120_000 });
                if (r.truncated) throw Object.assign(new Error('truncated'), { code: 'truncated' });
                const latencyMs = Date.now() - started;
                const replyFile = replyName(key, plan.attempt);
                o.writer.reply(replyFile, { epoch: EPOCH, note: m.id, key, attempt: plan.attempt, text: r.text });
                o.writer.journal({ ...base, at: o.now().toISOString(), state: 'done', served: r.served ?? 'not reported', inputTokens: r.inputTokens ?? null, outputTokens: r.outputTokens ?? null, latencyMs, reply: sha256(r.text), replyFile } satisfies JournalLine);
                text = r.text;
                n.stageB = { state: 'done', attempt: plan.attempt, served: r.served ?? 'not reported', inputTokens: r.inputTokens ?? null, outputTokens: r.outputTokens ?? null, latencyMs };
            } catch (e) {
                const code = isObj(e) && typeof e.code === 'string' ? e.code : 'failed';
                o.writer.journal({ ...base, at: o.now().toISOString(), state: 'failed', code } satisfies JournalLine);
                n.stageB = { state: `failed (${code})`, attempt: plan.attempt };
            }
        }
        if (text === null) continue;
        const r = remakeBrief(m, text, o.budget);
        const judged = r.note && r.brief ? criteriaA(m, r.note, r.brief) : null;
        const modelKept = r.brief ? r.brief.bottom.filter((x) => x.by === 'model').length : 0;
        // B1: A1–A8 still hold; B2: every model bullet kept or its drop recorded, and at least one kept. B3/B4 are the persona read.
        const B1 = judged !== null && Object.values(judged.criteria).every((x) => x);
        const B2 = modelKept >= 1 && r.bullets.every((x) => x.kept || x.reason !== '');
        n.stageB = { ...n.stageB!, pass: B1 && B2, ...(judged ? { criteria: judged.criteria, problems: [...judged.problems, ...(B2 ? [] : ['B2: no model bullet kept'])] } : { problems: [r.error ?? 'no note'] }), modelKept };
        n.bullets = { kept: modelKept, dropped: r.bullets.filter((x) => !x.kept).map((x) => ({ text: x.text, reason: x.reason })) };
        const name = safeName(`${m.recorded} ${m.title}`);
        if (r.note) o.writer.writeOut(`${name}.stage-b.brief.md`, r.note);
        o.writer.writeOut(`${name}.criteria.json`, JSON.stringify({ epoch: EPOCH, ...n }, null, 2));
    }
    return stopped;
}

// ---- the texts -----------------------------------------------------------------------------------------------------------------

/** The questions name the rules by the product's own headings, labels and limits, so they cannot say something else than the note does */
const head = (id: keyof typeof BRIEF_HEADING): string => BRIEF_HEADING[id].replace(/^#+ /, '');
export const LENS: Record<string, string> = {
    'town hall': `Can a person who missed it state the three announcements that matter? Announced decisions stand in ${head('decided')}, after those made in the meeting, with no label.`,
    partner: 'Are the interim-supply options and the blocker clear? Are the partner\'s actions under their names, not Unassigned?',
    legal: `Is the one decision unmistakable, and does ${head('next')} read as a to-do list?`,
    handover: `Is the agenda one line? Does ${head('worth')} hold at most ${WORTH_KNOWING_MAX} lines, figures included, and are the later notes in the right places?`,
    epp: `Do the "${ITEM_LABEL.proposed}" proposals read as still open, and does the announced one stand in ${head('decided')} after those made in the meeting?`,
};

function personaSheet(m: TrialMeeting, n: NoteReport): string {
    const lens = Object.entries(LENS).find(([k]) => m.title.toLowerCase().includes(k) || m.name.toLowerCase().includes(k))?.[1] ?? 'No type lens: judge against the three Bottom-line questions only.';
    return [
        `# Persona read: ${m.title}`, '',
        `Epoch ${EPOCH}. ${m.approximate ? 'APPROXIMATE: made by the trial adapter from stored minutes, not from a checked reading.' : 'From the checked reading on file.'}`, '',
        'Reader: the owner, 2 minutes before the next meeting on this subject.', '',
        `Stage A: ${n.stageA.pass ? 'passed' : 'failed'}. B3 and B4 are judged only on a Stage B note (with model bullets); Stage A never claims B3.`, '',
        '## B3: from the Bottom line alone', '', '- What happened?', '- What blocks it?', '- What is mine?', '',
        '## B4: no paraphrase duplicate, every line earns its place', '', `Lens: ${lens}`, '',
        '## Verdict', '', '- B3: (to fill)', '- B4: (to fill)', '',
    ].join('\n');
}

function reportText(r: RunReport, sources: ReadonlyArray<{ path: string; sha256: string }>): string {
    const yes = (b: boolean | undefined): string => (b === undefined ? '-' : b ? 'yes' : 'NO');
    const rows = r.notes.map((n) => `| ${n.name}${n.approximate ? ' (approximate)' : ''}${n.control ? ' (control)' : ''} | ${(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8'] as const).map((k) => yes(n.stageA.criteria?.[k])).join(' | ')} | ${yes(n.stageA.pass)} | ${n.stageB ? `${n.stageB.state}${n.stageB.pass !== undefined ? `, ${yes(n.stageB.pass)}` : ''}` : '-'} |`);
    return [
        `# Exec layout trial: ${r.status}`, '',
        `Run ${r.at}, stage ${r.stage}, epoch ${EPOCH}. Five notes cannot certify a rate: "0 of 5 failed" bounds the failure rate only at about 45 % (one-sided 95 %). This is a design check of the shape, not a rate claim.`, '',
        `Canary (control): ${r.canary ? `${r.canary.complete ? 'all four planted faults caught' : 'A PLANTED FAULT WAS MISSED: the run is INCOMPLETE'} (${Object.entries(r.canary.caught).map(([k, v]) => `${k} ${v ? 'caught' : 'MISSED'}`).join(', ')})` : 'NOT RUN: the run is INCOMPLETE'}`, '',
        ...(r.stageB ? [`Stage B: ${r.stageB.refused ? `REFUSED at the gate, no call made (${r.stageB.refused})` : r.stageB.stopped ? `STOPPED (${r.stageB.stopped})` : 'every eligible note dispatched or reused'}. B3 and B4 are the owner's persona read and are not part of this status.`, ''] : []),
        '| Note | A1 | A2 | A3 | A4 | A5 | A6 | A7 | A8 | Stage A | Stage B |', '|---|---|---|---|---|---|---|---|---|---|---|', ...rows, '',
        '## Telemetry', '', ...r.notes.map((n) => `- ${n.name}: sections ${JSON.stringify(n.sections)}; bullets kept ${n.bullets.kept}, dropped ${n.bullets.dropped.map((d) => `"${d.text}" (${d.reason})`).join('; ') || 'none'}; words top ${n.words.top}, whole ${n.words.whole}, source ${n.words.source}; request ${n.request.call ? `${n.request.chars} of ${n.request.budget} characters, ${n.request.items} items, ${n.request.windows} window and ${n.request.ends} end lines` : 'no call (does not fit)'}${n.stageB?.latencyMs !== undefined ? `; Stage B served ${n.stageB.served}, tokens ${n.stageB.inputTokens ?? '?'} / ${n.stageB.outputTokens ?? '?'}, ${n.stageB.latencyMs} ms, attempt ${n.stageB.attempt}` : ''}`), '',
        '## Problems', '', ...r.notes.flatMap((n) => [...n.stageA.problems, ...(n.stageA.error ? [`error: ${n.stageA.error}`] : [])].map((p) => `- ${n.name}: ${p}`)), ...r.errors.map((e) => `- run: ${e}`), ...r.empty.map((e) => `- empty telemetry: ${e}`), '',
        '## Sources (SHA-256 at first read; re-checked after the run)', '', ...sources.map((s) => `- ${s.sha256}  ${s.path}`), '',
        r.changed.length === 0 ? 'Every source is unchanged after the run.' : `CHANGED DURING THE RUN: ${r.changed.map((c) => c.path).join(', ')}`, '',
    ].join('\n');
}

function runLogText(r: RunReport): string {
    return `- ${r.at} stage ${r.stage} ${r.status}: ${r.notes.length} notes, canary ${r.canary?.complete ? 'complete' : 'INCOMPLETE'}, ${r.notes.filter((n) => n.stageA.pass).length} passed Stage A, sources ${r.changed.length === 0 ? 'unchanged' : 'CHANGED'}`;
}
