/**
 * The only code that writes anything on behalf of the capture feature. Four actions, each its own
 * explicit consequence:
 *
 *   1. `acceptCapture`        - on Accept: the plugin block + two frontmatter keys in the capture note
 *                               (one `applyNoteEdit` composite, `review:false` because the review modal
 *                               IS the gate), or, for a bare media capture, the companion note.
 *   2. `createOrganisedNote`  - a NEW note in an allowed folder with a back-link. The original is never
 *                               moved, renamed or edited by this action.
 *   3. `skipCapture`          - no write at all; the journal remembers the decision.
 *   4. `setCaptureProcessed`  - the user's explicit Mark as processed (and Undo): the value of the plugin's own
 *                               `capture-status` line, and nothing else.
 *
 * This file touches the original by insertion only, and only after the user accepted (the block, two keys and, for a
 * spoken capture, its task lines below the block); the one later change it makes is the value of the status line the
 * plugin itself inserted, and only when the user chooses it. Nothing here moves a file.
 */
import { TFile } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { Result, ok, err } from '../../core/result';
import { assertWritable } from '../../core/protectedPaths';
import { logger } from '../../utils/logger';
import { applyNoteEdit } from '../noteEdit/applyNoteEdit';
import { sha256Hex } from '../attachmentDuplicateService';
import { exclusionReason, type SweepPolicy } from '../inboxSweep/sweepGuard';
import { addAlias, bump, bumpBucket, finish, getEntry, hasMachineText, isPlainCapture, pruneFinished, rekey, suggestionOf, upsertEntry } from './captureJournal';
import { rowTitle } from './captureQueueModel';
import {
    applyAccept,
    computeFingerprint,
    findCaptureBlock,
    normaliseForFingerprint,
    ownsTaskRegion,
    readTaskRegion,
    stripCaptureInsertions,
    type BlockContent,
} from './enrichmentBlock';
import { checkDestination, machineTextExclusion, pathExclusion } from './capturePolicy';
import { sanitiseTitle, uniquePath } from './titleSanitiser';
import { readCaptureId, readCaptureStatus, setCaptureStatus } from './frontmatterKey';
import { userText } from './textFirst';
import { usesPlaudTranscript } from './transcriptAttachment';
import { LIST_BOX, spokenTasks, taskTexts } from './spokenTasks';
import { CAPTURE_STATUS_ACCEPTED, CAPTURE_STATUS_PROCESSED, type CaptureConfig, type CaptureEntry, type CaptureJournal, type CaptureProposal, type InsertedSpans } from './captureTypes';

export const ORGANISED_FROM_KEY = 'capture-from';

/** The vault operations the writer needs. The production port wraps Obsidian; tests fake it. */
export interface WriterPort {
    readNote(path: string): Promise<string | null>;
    /** Compare-and-commit edit of an existing note (the note-edit seam). */
    editNote(path: string, baseline: string, recompute: (current: string) => Result<{ content: string }>): Promise<Result<void>>;
    /** Create a new note; refuses to overwrite and refuses a protected folder. Returns the created path. */
    createNote(path: string, content: string): Promise<Result<string>>;
    pathExists(path: string): boolean;
    folderExists(path: string): boolean;
    /** The size of a file now, or null when it is gone. */
    fileSize(path: string): Promise<number | null>;
    /** sha256 of a file's bytes now, or null when it cannot be read (an unreadable file never matches a recorded digest). */
    fileDigest(path: string): Promise<string | null>;
    /** A note whose frontmatter `key` equals `value` (crash recovery), or null. */
    findNoteByFrontmatter(key: string, value: string): string | null;
}

export interface JournalAccess {
    get(): CaptureJournal;
    /** `durable`: an error when the journal could not be saved (used for write-ahead markers a recovery depends on). */
    mutate(fn: (journal: CaptureJournal) => CaptureJournal, opts?: { durable?: boolean }): Promise<Result<CaptureJournal>>;
}

export interface WriterDeps {
    port: WriterPort;
    journal: JournalAccess;
    config(): CaptureConfig;
    /** The BASE sweep policy */
    policy(): SweepPolicy;
    isSwept(path: string, text: string): Promise<boolean>;
    protectedFolders(): readonly string[];
    outputRoots(): readonly string[];
    /** Import Plaud meetings is on (omitted: off) */
    plaudActive?(): boolean;
    now(): number;
}

export interface AcceptEdits {
    machineText?: string;
    proposal?: CaptureProposal;
    /** The spoken tasks as the user left them in the review */
    tasks?: string[];
}

/** The id written into the note: stable across renames (the journal id is a path). */
const uidOf = (entry: CaptureEntry): string => entry.uid ?? entry.id;

/** One action at a time per capture: a double click or an overlapping recovery must not race the write. */
const inFlight = new Set<string>();

async function exclusive<T>(id: string, busy: T, work: () => Promise<T>, failed: T = busy): Promise<T> {
    if (inFlight.has(id)) return busy;
    inFlight.add(id);
    try {
        return await work();
    } catch (e) {
        // A service-boundary action never rejects past its contract.
        logger.error('CaptureInbox', `Action failed for ${id}`, e);
        return failed;
    } finally {
        inFlight.delete(id);
    }
}

const comparable = (text: string): string => normaliseForFingerprint(stripCaptureInsertions(text, { frontmatterCreated: false }));

function companionName(mediaPath: string): { dir: string; base: string } {
    const slash = mediaPath.lastIndexOf('/');
    const name = mediaPath.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    return { dir: slash === -1 ? '' : mediaPath.slice(0, slash), base: dot > 0 ? name.slice(0, dot) : name };
}

/** Put an entry back where the user can see it, with the reason it did not write. */
async function backToReview(deps: WriterDeps, id: string, code: string): Promise<Result<void>> {
    await deps.journal.mutate((j) => {
        const e = getEntry(j, id);
        // Only a write that was still pending goes back; an entry that moved on keeps its state.
        return e && e.state === 'accept_pending_write' ? upsertEntry(j, { ...e, state: 'awaiting_review', updatedAt: deps.now() }) : j;
    });
    return err(code);
}

/**
 * Accept: the one write to the user's note. Order of checks (any failure writes nothing):
 * the entry must await review; the note's fingerprint must equal the journal's; the inbox sweep must
 * not have read it meanwhile; the guard must still allow it; then the atomic edit re-checks that the
 * text is unchanged inside the commit.
 */
export async function acceptCapture(deps: WriterDeps, id: string, edits: AcceptEdits = {}, opts: { recovering?: boolean } = {}): Promise<Result<void>> {
    return exclusive(id, err<void>('capture-busy'), () => acceptLocked(deps, id, edits, opts), err<void>('capture-write-failed'));
}

async function acceptLocked(deps: WriterDeps, id: string, edits: AcceptEdits, opts: { recovering?: boolean }): Promise<Result<void>> {
    const entry = getEntry(deps.journal.get(), id);
    if (!entry) return err('capture-changed');
    // `accept_pending_write` is only ever resumed by startup recovery, never by a second click.
    if (entry.state !== 'awaiting_review' && !(opts.recovering && entry.state === 'accept_pending_write')) return err('capture-changed');
    // A capture read from a linked Plaud transcript is accepted only while Import Plaud meetings is on: turned off, it is read again without the transcript.
    if (!opts.recovering && usesPlaudTranscript(entry) && deps.plaudActive?.() !== true) return err('capture-plaud-off');
    const machineText = (edits.machineText ?? entry.text ?? '').slice(0, 60_000);
    const offered = suggestionOf(entry) ?? { title: '', tags: [], folder: null };
    const proposal = edits.proposal ?? offered;
    const heard = hasMachineText(entry) ? spokenTasks(machineText, entry.segmented && (opts.recovering || deps.plaudActive?.() === true) ? { segmentPrefix: true } : {}).map((t) => t.text) : undefined;
    const tasks = heard === undefined ? undefined : taskTexts(edits.tasks ?? entry.tasks ?? heard);
    const content: BlockContent = { machineText, proposal, source: entry.source ?? 'note-text', tasks };
    const edited = !!entry.edited || machineText !== (entry.text ?? '') || JSON.stringify(proposal) !== JSON.stringify(offered)
        || (edits.tasks !== undefined && JSON.stringify(tasks) !== JSON.stringify(heard));

    // Write-ahead: from here a crash can be recovered from `accept_pending_write` alone.
    const marked = await deps.journal.mutate((j) => upsertEntry(j, { ...entry, uid: uidOf(entry), state: 'accept_pending_write', text: machineText, proposal, tasks, edited, updatedAt: deps.now() }), { durable: true });
    if (!marked.ok) {
        // The intent could not be saved: writing now would leave nothing to recover from.
        logger.error('CaptureInbox', `Could not save the write-ahead marker (${marked.error})`);
        await deps.journal.mutate((j) => upsertEntry(j, { ...entry, updatedAt: deps.now() }));
        return err('capture-write-failed');
    }

    const policy = deps.policy();
    return entry.hasNote === false
        ? acceptBareMedia(deps, entry, content, policy, edited)
        : acceptNote(deps, entry, content, policy, edited);
}

async function currentAttachments(deps: WriterDeps, entry: CaptureEntry): Promise<{ path: string; size: number; digest?: string }[] | null> {
    const out: { path: string; size: number; digest?: string }[] = [];
    for (const a of [...(entry.attachments ?? []), ...(entry.unsupported ?? []).map((u) => ({ ...u, digest: undefined }))]) {
        const size = await deps.port.fileSize(a.path);
        if (size === null) return null;
        // Judged by content, not just length: a file swapped for another of the same size is a different capture.
        const digest = a.digest !== undefined ? (await deps.port.fileDigest(a.path)) ?? 'unreadable' : undefined;
        out.push({ path: a.path, size, digest });
    }
    return out;
}

/** Everything machine-made that Accept writes, judged by the keep-out rules: each on its own, so the tasks do not count against the transcript's size cap. */
const writtenExclusion = (id: string, content: BlockContent, policy: SweepPolicy) =>
    machineTextExclusion(id, content.machineText, policy) ?? machineTextExclusion(id, (content.tasks ?? []).join('\n'), policy);

/** A refusal under the keep-out rules; when tasks were about to be written it also says where they stay. */
const refusedCode = (content: BlockContent): string => (content.tasks?.length ? 'capture-excluded-tasks' : 'capture-changed');

async function acceptNote(deps: WriterDeps, entry: CaptureEntry, content: BlockContent, policy: SweepPolicy, edited: boolean): Promise<Result<void>> {
    const id = entry.id;
    const current = await deps.port.readNote(id);
    if (current === null) return backToReview(deps, id, 'capture-changed');
    const attachments = await currentAttachments(deps, entry);
    if (!attachments || (await computeFingerprint(current, attachments, entry.inserted)) !== entry.fingerprint) {
        return backToReview(deps, id, 'capture-changed');
    }
    if (await deps.isSwept(id, current)) return backToReview(deps, id, 'capture-swept');
    const excluded = exclusionReason(id, current, policy) ?? writtenExclusion(id, content, policy);
    if (excluded) {
        await deps.journal.mutate((j) => finish(bumpBucket(j, 'skipped', 'excluded'), id, 'skipped', deps.now(), undefined, 'excluded'));
        return err(refusedCode(content));
    }
    // Predict the insertion now so a crash between the write and the journal update can still strip it.
    const uid = uidOf(entry);
    const predicted = applyAccept(current, uid, content);
    if (!predicted.ok) return backToReview(deps, id, predicted.error);
    // `null` = this capture's block is already in the note (a recovered write): nothing to insert.
    if (predicted.value.inserted) {
        const spans = predicted.value.inserted;
        const recorded = await deps.journal.mutate((j) => upsertEntry(j, { ...getEntry(j, id)!, inserted: spans }));
        // Without the recorded span a crash could not strip the insertion: nothing is written.
        if (!recorded.ok) return backToReview(deps, id, 'capture-write-failed');
    }

    let actual: InsertedSpans | null = predicted.value.inserted;
    const written = predicted.value.inserted === null ? ok<void>(undefined) : await deps.port.editNote(id, current, (live) => {
        if (comparable(live) !== comparable(current)) return err('capture-changed');
        const w = applyAccept(live, uid, content);
        if (!w.ok) return w;
        actual = w.value.inserted;
        return ok({ content: w.value.text });
    });
    if (!written.ok) {
        logger.warn('CaptureInbox', `Accept write refused for ${id}: ${written.error}`);
        return backToReview(deps, id, written.error === 'capture-changed' ? 'capture-changed' : written.error === 'protected-path' ? 'capture-write-failed' : written.error);
    }
    await deps.journal.mutate((j) => {
        const e = getEntry(j, id);
        const next = e ? upsertEntry(j, { ...e, state: 'accepted', inserted: actual ?? e.inserted, updatedAt: deps.now() }) : j;
        return pruneFinished(bump(next, edited ? 'acceptedEdited' : 'acceptedUnchanged'), deps.now());
    });
    return ok(undefined);
}

async function acceptBareMedia(deps: WriterDeps, entry: CaptureEntry, content: BlockContent, policy: SweepPolicy, edited: boolean): Promise<Result<void>> {
    const id = entry.id;
    const attachments = await currentAttachments(deps, entry);
    if (!attachments || (await computeFingerprint('', attachments, undefined)) !== entry.fingerprint) {
        return backToReview(deps, id, 'capture-changed');
    }
    const excluded = writtenExclusion(id, content, policy);
    if (excluded) {
        await deps.journal.mutate((j) => finish(bumpBucket(j, 'skipped', 'excluded'), id, 'skipped', deps.now(), undefined, 'excluded'));
        return err(refusedCode(content));
    }
    // Crash recovery: a companion for this capture may already exist. A file that merely sits at the
    // journalled path is adopted only when it carries THIS capture's id.
    const uid = uidOf(entry);
    let companion: string | null = null;
    if (entry.companionPath && deps.port.pathExists(entry.companionPath)) {
        const there = await deps.port.readNote(entry.companionPath);
        if (there !== null && readCaptureId(there) === uid) companion = entry.companionPath;
    }
    companion ??= deps.port.findNoteByFrontmatter('capture-id', uid);
    if (!companion) {
        const { dir, base } = companionName(id);
        const target = uniquePath(dir, `${base} (capture)`, 'md', (p) => deps.port.pathExists(p));
        const body = applyAccept(`![[${id}]]\n`, uid, content);
        if (!body.ok) return backToReview(deps, id, body.error);
        // Recorded before the create, so a crash leaves behind what this write really adds (a task section only if there is one).
        await deps.journal.mutate((j) => upsertEntry(j, { ...getEntry(j, id)!, companionPath: target, inserted: body.value.inserted ?? undefined }));
        const created = await deps.port.createNote(target, body.value.text);
        if (!created.ok) {
            logger.warn('CaptureInbox', `Companion create refused for ${id}: ${created.error}`);
            return backToReview(deps, id, created.error === 'protected-path' ? 'capture-write-failed' : created.error);
        }
        companion = created.value;
    }
    await finishBareAccept(deps, id, companion, edited ? 'edited' : 'unchanged');
    return ok(undefined);
}

/**
 * The journal half of a bare-media Accept: the entry becomes the companion note's entry (so the scanner
 * settles the companion instead of offering it as a new capture). Shared by the normal path and by crash
 * recovery. `count: 'none'` is for recovery, where the outcome was already counted or cannot be known.
 */
export async function finishBareAccept(deps: WriterDeps, id: string, companionPath: string, count: 'edited' | 'unchanged' | 'none'): Promise<void> {
    await deps.journal.mutate((j) => {
        const e = getEntry(j, id);
        if (!e) return j;
        let next = upsertEntry(j, { ...e, state: 'accepted', companionPath, inserted: { separatorAdded: false, frontmatterCreated: true, ...(e.inserted?.tasksCreated ? { tasksCreated: true } : {}) }, updatedAt: deps.now() });
        next = rekey(next, id, companionPath);
        next = addAlias(next, id, companionPath);
        if (count !== 'none') next = bump(next, count === 'edited' ? 'acceptedEdited' : 'acceptedUnchanged');
        return pruneFinished(next, deps.now());
    });
}

export interface OrganiseEdits {
    title?: string;
    tags?: string[];
    folder?: string | null;
}

function yamlList(items: readonly string[]): string {
    return `[${items.map((t) => JSON.stringify(t)).join(', ')}]`;
}

const basenameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * The text of the organised note: what the user wrote, the accepted machine text, then the tasks as PLAIN bullets with
 * a link to the note that tracks them. No machine-made open box is ever in it, so it can never offer a task twice.
 */
export function organisedBody(entry: CaptureEntry, liveNote?: string, tasks?: { lines: readonly string[]; trackedIn: string }): string {
    // The user's text is copied from the note itself as it is NOW (the held copy is only the review preview: it is cut at the held limit and an older build stored it stripped).
    const mine = liveNote !== undefined ? userText(liveNote, basenameOf(entry.id), entry.inserted) : entry.noteText;
    // The user's text is joined as it is; only the machine text is tidied.
    const machine = entry.text?.trim().split('\n').map((l) => l.replace(LIST_BOX, (_box, lead: string, mark: string) => (mark === ' ' ? `${lead}\\[ ]` : `${lead}[${mark}]`))).join('\n');
    const bullets = (tasks?.lines ?? []).map((l) => l.replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[[^\]]?\]\s*/, '$1'));
    const tracked = tasks && bullets.length > 0 ? [...bullets, `Tasks tracked in [[${tasks.trackedIn}]]`].join('\n') : '';
    return [mine, machine, tracked].filter((p): p is string => !!p).join('\n\n');
}

/**
 * Create the organised note. Idempotent: the intent is journalled first, a crash or a double click
 * finds the note by `capture-from`, and an existing file is never overwritten.
 */
export async function createOrganisedNote(deps: WriterDeps, id: string, edits: OrganiseEdits = {}): Promise<Result<string>> {
    return exclusive(id, err<string>('capture-busy'), () => organiseLocked(deps, id, edits), err<string>('capture-write-failed'));
}

async function organiseLocked(deps: WriterDeps, id: string, edits: OrganiseEdits): Promise<Result<string>> {
    const entry = getEntry(deps.journal.get(), id);
    // A plain note goes straight from review to organised: it has nothing to Accept, and nothing is written to it.
    const unaccepted = !!entry && entry.state === 'awaiting_review' && isPlainCapture(entry);
    if (!entry || (!unaccepted && entry.state !== 'accepted' && entry.state !== 'organised')) return err('capture-changed');
    // A repeat after a failed save: success only once the journal that says "organised" is on disk.
    if (entry.organise?.createdPath && deps.port.pathExists(entry.organise.createdPath)) return saved(await deps.journal.mutate((j) => j, { durable: true }), entry.organise.createdPath);
    const unwritten = unaccepted ? { unwritten: true } : {};
    const existing = deps.port.findNoteByFrontmatter(ORGANISED_FROM_KEY, uidOf(entry));
    if (existing) {
        const adopted = await deps.journal.mutate((j) => upsertEntry(j, { ...getEntry(j, entry.id)!, ...unwritten, state: 'organised', organise: { targetPath: existing, createdPath: existing }, updatedAt: deps.now() }), { durable: true });
        return saved(adopted, existing);
    }

    // The note may have been tagged, moved or reworded since Accept: judge it as it is now before its text is copied anywhere.
    const sourcePath = entry.companionPath ?? entry.id;
    const sourceText = await deps.port.readNote(sourcePath);
    const policy = deps.policy();
    if (sourceText === null || machineTextExclusion(sourcePath, sourceText, policy) !== null || machineTextExclusion(sourcePath, entry.text ?? '', policy) !== null || machineTextExclusion(sourcePath, entry.noteText ?? '', policy) !== null) {
        return err('capture-source-excluded');
    }
    // Without an Accept to check it, the note must still be the one that was reviewed.
    if (unaccepted && (await computeFingerprint(sourceText, [], entry.inserted)) !== entry.fingerprint) return err('capture-changed');

    const folder = edits.folder !== undefined ? edits.folder : entry.proposal?.folder ?? null;
    if (!folder) return err('capture-destination-refused');
    const decision = checkDestination(folder, deps.config().destinationRoot, {
        protectedFolders: deps.protectedFolders(),
        outputRoots: deps.outputRoots(),
        inboxFolders: deps.config().inboxFolders,
        exists: (f) => deps.port.folderExists(f),
        keptOut: (f) => pathExclusion(f, deps.policy()) !== null,
    });
    if (!decision.ok) return err('capture-destination-refused');

    // No title (the tagging step failed and none was typed): the file's own name, not a made-up one.
    const title = sanitiseTitle(edits.title ?? entry.proposal?.title, rowTitle(entry));
    const tags = edits.tags ?? entry.proposal?.tags ?? [];
    const target = uniquePath(decision.folder, title, 'md', (p) => deps.port.pathExists(p));
    const guard = assertWritable({ protectedFolders: deps.protectedFolders() }, 'create', target);
    if (!guard.ok) return err('capture-destination-refused');

    // The tasks of the section Accept wrote, as the capture note holds them now; markers that cannot be read refuse, so none
    // is silently lost. A section the user left is their text, and is copied as such.
    const taskLines = ownsTaskRegion(sourceText, entry.inserted) ? readTaskRegion(sourceText) : ok<string[]>([]);
    if (!taskLines.ok) return err(taskLines.error);

    const source = entry.hasNote === false ? entry.companionPath ?? entry.id : entry.id;
    const note = [
        '---',
        `${ORGANISED_FROM_KEY}: ${JSON.stringify(uidOf(entry))}`,
        ...(tags.length > 0 ? [`tags: ${yamlList(tags)}`] : []),
        '---',
        '',
        organisedBody(entry, entry.hasNote === false ? undefined : sourceText, { lines: taskLines.value, trackedIn: source }),
        '',
        `Source: [[${source}]]`,
        '',
    ].join('\n');

    // Intent first: a crash after the create but before the journal update is recovered by `capture-from`.
    const intent = await deps.journal.mutate((j) => upsertEntry(j, { ...getEntry(j, entry.id)!, organise: { targetPath: target }, updatedAt: deps.now() }), { durable: true });
    if (!intent.ok) return err('capture-write-failed');
    const created = await deps.port.createNote(target, note);
    if (!created.ok) return err('capture-write-failed');
    const recorded = await deps.journal.mutate((j) => {
        const e = getEntry(j, entry.id);
        if (!e) return j;
        const next = upsertEntry(j, { ...e, ...unwritten, state: 'organised', organise: { targetPath: target, createdPath: created.value }, updatedAt: deps.now() });
        // For a plain note creating it is the acceptance: counted once, as Accept would count it.
        const changed = edits.title !== undefined || edits.tags !== undefined || edits.folder !== undefined;
        return pruneFinished(unaccepted ? bump(next, changed ? 'acceptedEdited' : 'acceptedUnchanged') : next, deps.now());
    }, { durable: true });
    return saved(recorded, created.value);
}

/** The new note's path, or an error when the journal could not record it (choosing Create note again adopts the note). */
const saved = (result: Result<unknown>, path: string): Result<string> => (result.ok ? ok(path) : err('capture-write-failed'));

/** The user rejects or skips a capture: nothing is written; the decision is remembered. */
export async function skipCapture(deps: WriterDeps, id: string): Promise<Result<void>> {
    return exclusive(id, err<void>('capture-busy'), () => skipLocked(deps, id), err<void>('capture-write-failed'));
}

async function skipLocked(deps: WriterDeps, id: string): Promise<Result<void>> {
    const entry = getEntry(deps.journal.get(), id);
    if (!entry) return err('capture-changed');
    const waitingForConfirm = entry.state === 'waiting_for_stable' && !!entry.needsConfirm;
    if (entry.state !== 'awaiting_review' && entry.state !== 'failed' && !waitingForConfirm) return err('capture-changed');
    await deps.journal.mutate((j) => finish(bump(j, 'rejected'), entry.id, 'skipped_by_user', deps.now()));
    return ok(undefined);
}

/** The note that carries this capture's `capture-status`: the original, or the companion note of a bare media capture. */
export function processedTarget(entry: CaptureEntry): string {
    // After Accept the entry's id IS the note that carries the status (a bare media capture is re-keyed to its companion note, which follows renames).
    return entry.id;
}

/**
 * The user's explicit "Mark as processed" (and its Undo). The one change is the value of the plugin's own
 * `capture-status` line on the note that already carries it; no text is touched and nothing is moved, renamed or
 * deleted. Undo writes back the value Accept wrote, so the round trip is exact. Idempotent.
 */
export async function setCaptureProcessed(deps: WriterDeps, id: string, processed: boolean): Promise<Result<void>> {
    return exclusive(id, err<void>('capture-busy'), () => processedLocked(deps, id, processed), err<void>('capture-write-failed'));
}

async function processedLocked(deps: WriterDeps, id: string, processed: boolean): Promise<Result<void>> {
    const entry = getEntry(deps.journal.get(), id);
    if (!entry || (entry.state !== 'accepted' && entry.state !== 'organised')) return err('capture-changed');
    // A note nothing was ever written to has no property to change: only the queue remembers the choice.
    if (entry.unwritten) return recordProcessed(deps, id, entry, processed);
    const path = processedTarget(entry);
    const uid = uidOf(entry);
    const current = await deps.port.readNote(path);
    if (current === null || readCaptureId(current) !== uid) return err('capture-changed');
    // The note may have been kept out since Accept: a kept-out note is not edited, even to change one property.
    // Judged like the organised note's source: Accept may have added up to the machine-text cap to a note that was inside the plain cap.
    if (machineTextExclusion(path, current, deps.policy())) return err('capture-source-excluded');
    const status = processed ? CAPTURE_STATUS_PROCESSED : CAPTURE_STATUS_ACCEPTED;
    if (readCaptureStatus(current) !== status) {
        const written = await deps.port.editNote(path, current, (live) => {
            if (readCaptureId(live) !== uid) return err('capture-changed');
            const next = setCaptureStatus(live, status);
            return next.ok ? ok({ content: next.value }) : err('capture-changed');
        });
        if (!written.ok) {
            logger.warn('CaptureInbox', `Status change refused for ${path}: ${written.error}`);
            return err(written.error === 'protected-path' ? 'capture-write-failed' : written.error);
        }
    }
    return recordProcessed(deps, id, entry, processed);
}

async function recordProcessed(deps: WriterDeps, id: string, entry: CaptureEntry, processed: boolean): Promise<Result<void>> {
    // Repeating the same choice changes nothing durable.
    if ((entry.processedAt !== undefined) === processed) return ok(undefined);
    const recorded = await deps.journal.mutate((j) => {
        const e = getEntry(j, id);
        return e ? upsertEntry(j, { ...e, processedAt: processed ? deps.now() : undefined, updatedAt: deps.now() }) : j;
    });
    // A saved journal is not proof the entry was updated: it may have been pruned meanwhile.
    const after = getEntry(deps.journal.get(), id);
    if (!recorded.ok || !after || (after.processedAt !== undefined) !== processed) return err('capture-write-failed');
    return ok(undefined);
}

/** Startup recovery: re-run only the writes that were in flight at the crash (reconcile decided which). */
export async function retryPendingWrites(deps: WriterDeps, ids: readonly string[]): Promise<void> {
    for (const id of ids) {
        const result = await acceptCapture(deps, id, {}, { recovering: true });
        if (!result.ok) logger.warn('CaptureInbox', `Recovery write for ${id} not applied: ${result.error}`);
    }
}

/** True when the capture note already carries a plugin block for this capture (reconcile's probe). */
export function noteHasBlockFor(text: string, id: string): boolean {
    const block = findCaptureBlock(text);
    return block.ok && block.value !== null && readCaptureId(text) === id;
}

// ── Production port ──────────────────────────────────────────────────────────────────────────

/** The Obsidian-backed port. Every create asserts writability first; the edit goes through the seam. */
export function createWriterPort(plugin: AIOrganiserPlugin): WriterPort {
    const { app } = plugin;
    return {
        async readNote(path) {
            const file = app.vault.getAbstractFileByPath(path);
            return file instanceof TFile ? app.vault.read(file) : null;
        },
        async editNote(path, baseline, recompute) {
            return applyNoteEdit(plugin, { kind: 'composite', filePath: path, baseline, recompute: (c) => recompute(c) }, { review: false });
        },
        async createNote(path, content) {
            const allowed = assertWritable(plugin.settings, 'create', path);
            if (!allowed.ok) return err('protected-path');
            if (app.vault.getAbstractFileByPath(path)) return err('capture-write-failed');
            try {
                const file = await app.vault.create(path, content);
                return ok(file.path);
            } catch (e) {
                logger.warn('CaptureInbox', `vault.create failed for ${path}`, e);
                return err('capture-write-failed');
            }
        },
        pathExists: (path) => app.vault.getAbstractFileByPath(path) !== null,
        folderExists: (path) => {
            const f = app.vault.getAbstractFileByPath(path);
            return f !== null && !(f instanceof TFile);
        },
        async fileDigest(path) {
            const file = app.vault.getAbstractFileByPath(path);
            if (!(file instanceof TFile)) return null;
            try {
                return await sha256Hex(await app.vault.readBinary(file));
            } catch {
                return null;
            }
        },
        async fileSize(path) {
            const stat = await app.vault.adapter.stat(path);
            return stat ? stat.size : null;
        },
        findNoteByFrontmatter(key, value) {
            for (const file of app.vault.getMarkdownFiles()) {
                const fm = app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
                if (fm && fm[key] === value) return file.path;
            }
            return null;
        },
    };
}
