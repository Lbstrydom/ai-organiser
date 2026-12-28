/**
 * "Tell this note what changed": read what the person said into checked cards, and save the cards they accepted. The model proposes and
 * code decides (D2); nothing is sent to Google Tasks, and a Google task is never changed (D3).
 *
 * Saving is one prepared operation, made once from the accepted cards and never rebuilt: the meeting it is for, the record of EVERY
 * affected action as its card saw it, the whole block of every line that goes, and each new action exactly as accepted. Its steps are each
 * safe to repeat (C2): the record's decisions (dismiss, not mine), then one edit of the note, then the person's notes file. The first two run
 * inside one critical section of the actions record (the lock every send takes): every affected line's record is checked, then the whole
 * note write set is checked on the note as it is now (its meeting id, every target, every block that goes, conflicts in the batch), and
 * only then is anything written. So a note or a record that moved on refuses with nothing written. A step that fails stops the rest, and
 * Try again runs only what is still pending. Every effect is a port; a port that throws becomes an error Result at the public boundary,
 * and a save keeps the steps it finished.
 */
import { Result, err, ok } from '../../../core/result';
import { logger } from '../../../utils/logger';
import { actionsForWrite, ownerKindOf, type ActionLine } from '../meetingActions';
import { isMeetingNote } from '../meetingClaim';
import { STATUS_CHANGED, type DecisionReceipt, type LineCheck, type LineStatus, type NoteDecision } from '../meetingActionsService';
import { NOTE_CHANGED, applyActionChanges, blockIdsUnder, headingOf, patchedLine, subtreeOf, type NewAction, type Patch, type TargetPatch } from './applyActionChanges';
import { addLeftOut, itemsOf, type NoteItem } from '../leftOut';
import { sayingKey } from '../sameSaying';
import { ownerHeading } from '../meetingNoteFormat';
import { refreshFromStore, type BottomKept, type ExecBriefStoreV1 } from '../execBriefFinish';
import { cardReady, checkChanges, patchOf, type ActionCard, type Checked, type NewCard } from './checkChanges';
import { makeEntry, type MyNoteEntry } from './myNotes';
import type { MyNotesStore, NotesMeeting } from './myNotesStore';
import { SAID_MAX, boundActions, buildChangesPrompt, decodeChanges, fitFor, promptAction } from './readChanges';

export const CHANGES_TOO_LONG = 'meeting-changes-too-long';
/** What was said is more than the model in use can answer for at once */
export const CHANGES_TOO_LONG_FOR_MODEL = 'meeting-changes-too-long-for-model';
/** Saving stopped on something unexpected; the steps that finished are kept */
export const CHANGES_SAVE_FAILED = 'meeting-changes-save-failed';
export const CHANGES_NOT_MEETING = 'meeting-changes-not-meeting';
export const CHANGES_READ_FAILED = 'meeting-changes-read-failed';
export const CHANGES_UNREADABLE = 'meeting-changes-unreadable-reply';
export const CHANGES_CANCELLED = 'meeting-changes-cancelled';
export const CHANGES_NOT_READY = 'meeting-changes-not-ready';
/** The reply ran out of room before it was complete */
export const CHANGES_INCOMPLETE = 'meeting-changes-incomplete';
/** No free id could be drawn for a new action */
export const CHANGES_NO_ID = 'meeting-changes-no-id';
/** How often an id is drawn before giving up */
export const ID_ATTEMPTS = 20;
export { STATUS_CHANGED };

export interface NoteMeeting extends NotesMeeting {
    /** YYYY-MM-DD, '' when not known */
    day: string;
}

export interface NoteChangesPorts {
    readNote(path: string): Promise<Result<string | null>>;
    /** One composite edit through the write seam: `recompute` gets the note as it is at write time */
    editNote(path: string, baseline: string, recompute: (current: string) => Result<string>): Promise<Result<void>>;
    /** The keep-out rules, for a file and a text */
    allowed(path: string, text?: string): boolean;
    /** The meeting's provider and consent allow a model call */
    llmAllowed(): Promise<Result<void>>;
    ask(prompt: string, signal: AbortSignal, maxTokens: number): Promise<Result<string>>;
    /** The most the model in use may write in one reply, in tokens */
    outputLimit(): number;
    meeting(notePath: string): NoteMeeting | null;
    people(meetingId: string): { attendees: string[]; known: string[] };
    myNames(): string[];
    statuses(meetingId: string, lines: readonly ActionLine[]): Promise<Result<Map<string, LineStatus>>>;
    /**
     * Under the actions record's lock (the one every send takes): each line's record is as `checks` says, else STATUS_CHANGED and `body`
     * does not run; then `body`, with `decide` for the dismiss / not-mine decisions.
     */
    guarded<T>(meetingId: string, checks: readonly LineCheck[], body: (decide: (items: readonly NoteDecision[]) => Promise<Result<DecisionReceipt[]>>) => Promise<Result<T>>): Promise<Result<T>>;
    /** `read` only to tell whether there are notes to work into a remake */
    notes: Pick<MyNotesStore, 'append'> & Partial<Pick<MyNotesStore, 'read'>>;
    today(): string;
    /** Six base-36 characters; anything else is drawn again, at most ID_ATTEMPTS times for one id */
    newId(): string;
    /** The briefs the meeting's brief notes were written with: `ok(null)` when there is none, `err` when it cannot be read or is invalid */
    briefStore(meetingId: string): Promise<Result<ExecBriefStoreV1 | null>>;
}

/** What the cards were made from */
export interface Snapshot {
    notePath: string;
    /** The note as the cards were made from it */
    text: string;
    meeting: NoteMeeting;
    myNames: string[];
    lines: ActionLine[];
    statuses: Map<string, LineStatus>;
    /** Action lines that did not fit into the request */
    leftOut: number;
}
export interface ReadResult { snapshot: Snapshot; checked: Checked }

export type Step = 'decisions' | 'note' | 'notes';
export const STEPS: readonly Step[] = ['decisions', 'note', 'notes'];

/**
 * One save, made once from the accepted cards and never rebuilt (C2 step 1): the ids of new actions and notes are drawn before anything is
 * written, so a retry writes the same things. Frozen. It lives as long as the window that made it: a save that stopped half way is offered
 * again only while that window is open (no copy survives closing it or a restart; each step that did finish is safe as it is).
 */
export interface Prepared {
    readonly meetingId: string;
    readonly snapshot: Snapshot;
    /** The record of every affected action as its card saw it, the actions inside a block that goes included */
    readonly checks: readonly LineCheck[];
    readonly patches: readonly TargetPatch[];
    readonly news: readonly NewAction[];
    readonly decisions: readonly NoteDecision[];
    readonly entries: readonly MyNoteEntry[];
    /** Texts the person added as decisions */
    readonly decided?: readonly string[];
}

export interface SaveOutcome {
    done: Step[];
    pending: Step[];
    /** Why the first pending step did not run; absent when all is done */
    code?: string;
    /** How many entries were new in the notes file */
    added: number;
    /** The notes file written to, when the notes step wrote or found its entries */
    notesPath?: string;
    /** The decisions this save wrote, exactly: a retry accepts a line's record only when it is still that revision */
    written: DecisionReceipt[];
    /** A brief note whose Bottom line was left as it is, so "Your move" was not made again: the window says so */
    bottomKept?: BottomKept;
}

/** What a change does to the block of its action: takes it away, or files it (with everything indented under it) under another owner */
export interface BlockEffect { removes: boolean; moves: boolean }

const sameKey = (a: string, b: string): boolean => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ');

/** The effect of a prepared patch on its block */
export function patchEffect(p: Patch & { expect: { heading: string } }, myNames: readonly string[]): BlockEffect {
    if (p.end === 'cancel') return { removes: true, moves: false };
    const to = headingOf(p, myNames);
    return { removes: false, moves: to !== undefined && !sameKey(to, p.expect.heading) };
}

/** The effect a card may have before it is accepted: any end it may take, and any owner it names (chosen or not) */
export function cardEffect(c: ActionCard, myNames: readonly string[]): BlockEffect {
    const owner = c.owner?.chosen ?? c.owner?.typed;
    const moves = (owner !== undefined && !sameKey(ownerHeading(owner, myNames), c.expect.heading)) || c.ends.includes('not-mine');
    return { removes: c.ends.includes('cancel'), moves };
}

/**
 * The one derivation of the actions a change affects: its own line, and every action inside its block when the change removes the block or
 * moves it under another owner (those lines go, or change owner, with it). Used for the record checks, the sent warning and the refresh.
 */
export function affectedActions(s: Pick<Snapshot, 'text' | 'myNames'>, blockId: string, effect: BlockEffect): string[] {
    return [blockId, ...(effect.removes || effect.moves ? blockIdsUnder(s.text, blockId, s.myNames) : [])];
}

/** The lines a card may touch */
export const linesOf = (s: Pick<Snapshot, 'text' | 'myNames'>, c: ActionCard): string[] => affectedActions(s, c.blockId, cardEffect(c, s.myNames));

/** Any line a card touches is sent (or on its way, or the record cannot say): its card warns that the Google task stays. */
export function cardSent(s: Pick<Snapshot, 'text' | 'myNames' | 'statuses'>, c: ActionCard): boolean {
    return linesOf(s, c).some((id) => s.statuses.get(id)?.sent ?? true);
}

const describe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const ID = /^[a-z0-9]{6}$/;

/**
 * Something of the operation is written: a finished step that had something to write. From then on the operation is the only thing that
 * may be saved (Try again for what is pending), never a new one made from changed cards.
 */
export function committed(plan: Prepared, done: readonly Step[]): boolean {
    return (done.includes('decisions') && plan.decisions.length > 0)
        || (done.includes('note') && plan.patches.length + plan.news.length > 0)
        || (done.includes('notes') && plan.entries.length > 0);
}

export class NoteChangesService {
    constructor(private readonly p: NoteChangesPorts) {}

    async read(notePath: string, said: string, signal: AbortSignal): Promise<Result<ReadResult>> {
        try {
            return await this.readNow(notePath, said, signal);
        } catch (e) {
            logger.warn('MeetingPipeline', `What was said could not be read: ${describe(e)}`);
            return err(signal.aborted ? CHANGES_CANCELLED : CHANGES_READ_FAILED);
        }
    }

    private async readNow(notePath: string, said: string, signal: AbortSignal): Promise<Result<ReadResult>> {
        const text = said.trim();
        if (text === '') return err(CHANGES_UNREADABLE);
        if (text.length > SAID_MAX) return err(CHANGES_TOO_LONG);
        // A model that cannot write the largest reply the caps allow takes less at once (the reply stays bounded by the same caps).
        const fit = fitFor(this.p.outputLimit());
        if (fit === null || text.length > fit.saidMax) return err(CHANGES_TOO_LONG_FOR_MODEL);
        const meeting = this.p.meeting(notePath);
        if (!meeting) return err(CHANGES_NOT_MEETING);
        const note = await this.p.readNote(notePath);
        if (!note.ok || note.value === null) return err(CHANGES_NOT_MEETING);
        if (!this.p.allowed(notePath, note.value) || !this.p.allowed(notePath, text)) return err('plaud-process-kept-out');
        const allowed = await this.p.llmAllowed();
        if (!allowed.ok) return err(allowed.error);
        const myNames = this.p.myNames();
        // The changes proposed are to actions written back: none is asked for a note whose actions heading is unclear
        const read = actionsForWrite(note.value, myNames, false);
        if (!read.ok) return err(read.error);
        const lines = read.value.lines;
        const statuses = await this.p.statuses(meeting.meetingId, lines);
        if (!statuses.ok) return err(statuses.error);
        const { shown, leftOut } = boundActions(lines);
        const people = this.p.people(meeting.meetingId);
        const prompt = buildChangesPrompt({ said: text, meetingDay: meeting.day, actions: shown.map(promptAction), attendees: people.attendees, myNames, known: people.known, caps: fit.caps });
        if (signal.aborted) return err(CHANGES_CANCELLED);
        const reply = await this.p.ask(prompt, signal, fit.maxTokens);
        if (signal.aborted) return err(CHANGES_CANCELLED);
        if (!reply.ok) return err(reply.error);
        const decoded = decodeChanges(reply.value, fit.caps);
        if (!decoded) return err(CHANGES_UNREADABLE);
        // Only the lines the model saw can be named: an id it was not given is unknown.
        const checked = checkChanges(decoded, {
            lines: shown, myNames, attendees: people.attendees, known: people.known, meetingDay: meeting.day,
            // Not in the record means nothing was sent; a line the record cannot speak for is treated as sent, so its card warns.
            sent: (id) => statuses.value.get(id)?.sent ?? true,
        });
        const snapshot: Snapshot = { notePath, text: note.value, meeting, myNames, lines, statuses: statuses.value, leftOut };
        // A card that may remove a block warns for every action inside it that is sent.
        for (const c of checked.cards) if (c.kind === 'action') c.sent = cardSent(snapshot, c);
        return ok({ snapshot, checked });
    }

    /**
     * Whether the person's notes file of this meeting may have entries: then the window offers the remake. Never throws. A file that cannot
     * be read counts as maybe (true, and logged): the offer stays, and the remake says what is wrong with the file.
     */
    async hasNotes(notePath: string): Promise<boolean> {
        try {
            const meeting = this.p.meeting(notePath);
            if (!meeting || !this.p.notes.read) return false;
            const read = await this.p.notes.read({ meetingId: meeting.meetingId, transcriptPath: meeting.transcriptPath });
            if (!read.ok) { logger.warn('MeetingPipeline', `Could not tell whether a meeting has notes (${read.error})`); return true; }
            return read.value !== null && read.value.value.entries.length > 0;
        } catch (e) {
            logger.warn('MeetingPipeline', `Could not tell whether a meeting has notes: ${describe(e)}`);
            return true;
        }
    }

    /** Read the record again: which lines are sent now. For cards made before a line was sent elsewhere. */
    async refresh(s: Snapshot): Promise<Result<Snapshot>> {
        try {
            const statuses = await this.p.statuses(s.meeting.meetingId, s.lines);
            return statuses.ok ? ok({ ...s, statuses: statuses.value }) : err(statuses.error);
        } catch (e) {
            logger.warn('MeetingPipeline', `The actions record could not be read again: ${describe(e)}`);
            return err(CHANGES_READ_FAILED);
        }
    }

    /**
     * The accepted cards as one operation. Err when a card still waits for a choice, when no id can be drawn for a new action, or when the
     * batch cannot be written into the note the cards were made from (two changes in conflict, say): then nothing is prepared at all.
     */
    prepare(s: Snapshot, cards: readonly ActionCard[], news: readonly NewCard[], notes: readonly string[], decided: readonly string[] = []): Result<Prepared> {
        try {
            return this.prepareNow(s, cards, news, notes, decided);
        } catch (e) {
            logger.warn('MeetingPipeline', `The accepted changes could not be prepared: ${describe(e)}`);
            return err(CHANGES_SAVE_FAILED);
        }
    }

    private prepareNow(s: Snapshot, cards: readonly ActionCard[], news: readonly NewCard[], notes: readonly string[], decided: readonly string[] = []): Result<Prepared> {
        if ([...cards, ...news].some((c) => !cardReady(c))) return err(CHANGES_NOT_READY);
        const taken = new Set(s.lines.flatMap((l) => (l.blockId ? [l.blockId] : [])));
        const patches: TargetPatch[] = [];
        const decisions: NoteDecision[] = [];
        const checks: LineCheck[] = [];
        for (const c of cards) {
            const patch: TargetPatch = { ...patchOf(c, s.myNames), expect: c.expect };
            if (patch.end === 'cancel') {
                const block = subtreeOf(s.text, c.blockId, s.myNames);
                if (block === null) return err(NOTE_CHANGED);
                patch.subtree = block;
            }
            patches.push(patch);
            const status = s.statuses.get(c.blockId) ?? { rev: 0, state: null, final: false, sent: false };
            const decision = patch.end === 'cancel' ? 'dismiss' : patch.end === 'not-mine' ? 'not-mine' : null;
            // Only a line with no final decision and nothing on its way gets one; a cancelled line binds its last state.
            const decides = decision !== null && !status.final && status.state !== 'queued';
            // Every affected line is checked, whether or not it gets a decision: one sent meanwhile stops the save.
            checks.push({ blockId: c.blockId, expect: { rev: status.rev, state: status.state, sent: status.sent } });
            if (!decides) continue;
            const after = patchedLine(c.expect, patch, s.myNames) ?? c.expect;
            decisions.push({ blockId: c.blockId, decision, line: { ...after, ownerKind: ownerKindOf(after.heading, s.myNames, isMeetingNote(s.text)?.kind === 'voice') }, expect: { rev: status.rev, state: status.state } });
        }
        // Every action inside a block that goes or moves is affected too: one sent or decided on meanwhile stops the save. Each line once.
        const checked = new Set(checks.map((c) => c.blockId));
        for (const p of patches) {
            for (const id of affectedActions(s, p.blockId, patchEffect(p, s.myNames)).slice(1)) {
                if (checked.has(id)) continue;
                checked.add(id);
                const status = s.statuses.get(id) ?? { rev: 0, state: null, final: false, sent: true };
                checks.push({ blockId: id, expect: { rev: status.rev, state: status.state, sent: status.sent } });
            }
        }
        const added: NewAction[] = [];
        for (const n of news) {
            const id = this.drawId(taken);
            if (id === null) return err(CHANGES_NO_ID);
            added.push({ blockId: id, text: n.text, owner: n.owner?.chosen ?? 'Unassigned', ...(n.due ? { due: n.due } : {}) });
        }
        // The whole batch, written into the note the cards were made from: a conflict is found here, before anything is written.
        const fits = applyActionChanges(s.text, patches, added, s.myNames);
        if (!fits.ok) return err(fits.error);
        const today = this.p.today();
        const entries = notes.flatMap((n) => makeEntry(today, n) ?? []);
        return ok(Object.freeze({ meetingId: s.meeting.meetingId, snapshot: s, checks: Object.freeze(checks), patches: Object.freeze(patches), news: Object.freeze(added), decisions: Object.freeze(decisions), entries: Object.freeze(entries), ...(decided.length > 0 ? { decided: Object.freeze(decided.map((d) => d.replace(/\s+/g, ' ').trim()).filter((d) => d !== '')) } : {}) }));
    }

    /** A free block id, or null when the generator gives none in ID_ATTEMPTS draws. */
    private drawId(taken: Set<string>): string | null {
        for (let i = 0; i < ID_ATTEMPTS; i++) {
            const raw = this.p.newId();
            const id = `aio-${raw}`;
            if (!ID.test(raw) || taken.has(id)) continue;
            taken.add(id);
            return id;
        }
        return null;
    }

    /**
     * Run the steps that are not done yet, in order. Each is safe to repeat. `written`: the decisions an earlier try of this same operation
     * wrote. `kept`: the Bottom line notice of the earlier try's note step, carried with the steps record so a retry that no longer writes
     * the note still returns it. Never rejects: whatever stops it, the outcome keeps the steps that finished and says why it stopped.
     */
    async save(plan: Prepared, done: readonly Step[] = [], written: readonly DecisionReceipt[] = [], kept?: BottomKept): Promise<Result<SaveOutcome>> {
        const finished: Step[] = [...done];
        const receipts: DecisionReceipt[] = [...written];
        // The note step's notice: from an earlier try when that try wrote the note, else from this one's write
        let bottomKept: BottomKept | undefined = done.includes('note') ? kept : undefined;
        const notice = (): { bottomKept?: BottomKept } => (bottomKept ? { bottomKept } : {});
        const stop = (code: string): Result<SaveOutcome> => ok({ done: [...finished], pending: STEPS.filter((x) => !finished.includes(x)), code, added: 0, written: [...receipts], ...notice() });
        try {
            if (!finished.includes('note')) {
                const decided: NoteItem[] = (plan.decided ?? []).map((d) => ({ kind: 'decision', text: d, person: '', lines: [`- ${d}`] }));
                if (plan.patches.length === 0 && plan.news.length === 0 && decided.length === 0) {
                    for (const step of ['decisions', 'note'] as const) if (!finished.includes(step)) finished.push(step);
                } else {
                    // A line this save already decided must still carry exactly the revision it wrote.
                    const checks = plan.checks.map((c) => {
                        const mine = receipts.find((r) => r.blockId === c.blockId);
                        return mine ? { ...c, written: { rev: mine.rev, fingerprint: mine.fingerprint } } : c;
                    });
                    // The brief the note was written with, read before the lock: "Your move" is made again from it, never from the note's text
                    const store = await this.p.briefStore(plan.meetingId);
                    const r = await this.p.guarded(plan.meetingId, checks, async (decide) => {
                        // The whole note write set, on the note as it is now, before the first write.
                        const now = await this.noteNow(plan);
                        if (!now.ok) return err(now.error);
                        if (!finished.includes('decisions')) {
                            if (plan.decisions.length > 0) {
                                const d = await decide(plan.decisions);
                                if (!d.ok) return err(d.error);
                                receipts.push(...d.value);
                            }
                            finished.push('decisions');
                        }
                        const w = await this.p.editNote(plan.snapshot.notePath, now.value, (current) => {
                            const same = this.sameMeeting(plan, current);
                            if (!same.ok) return err(same.error);
                            let changed = plan.patches.length + plan.news.length === 0 ? ok(current) : applyActionChanges(current, plan.patches, plan.news, plan.snapshot.myNames);
                            if (changed.ok && decided.length > 0) changed = addLeftOut(changed.value, decided.filter((d) => !itemsOf(changed.ok ? changed.value : current, plan.snapshot.myNames).some((i) => i.kind === 'decision' && sayingKey(i.text) === sayingKey(d.text))), [], plan.snapshot.myNames);
                            if (!changed.ok) return changed;
                            // The action change is always written; a Bottom line the person edited is left as it is, and the window says so
                            const bottom = refreshFromStore(changed.value, store, plan.snapshot.myNames, current);
                            bottomKept = bottom.kept;
                            return ok(bottom.text);
                        });
                        if (!w.ok) return err(w.error);
                        finished.push('note');
                        return ok(undefined);
                    });
                    if (!r.ok) return stop(r.error);
                }
            }
            if (plan.entries.length === 0) return ok({ done: [...STEPS], pending: [], added: 0, written: receipts, ...notice() });
            const m = plan.snapshot.meeting;
            const r = await this.p.notes.append({ meetingId: plan.meetingId, transcriptPath: m.transcriptPath }, plan.entries);
            if (!r.ok) return stop(r.error);
            return ok({ done: [...STEPS], pending: [], added: r.value.added, notesPath: r.value.path, written: receipts, ...notice() });
        } catch (e) {
            logger.warn('MeetingPipeline', `Saving the accepted changes stopped: ${describe(e)}`);
            return stop(CHANGES_SAVE_FAILED);
        }
    }

    /** The note as it is now, when it is still this meeting's note and the whole batch can be written into it. */
    private async noteNow(plan: Prepared): Promise<Result<string>> {
        const now = await this.p.readNote(plan.snapshot.notePath);
        if (!now.ok || now.value === null) return err(NOTE_CHANGED);
        const same = this.sameMeeting(plan, now.value);
        if (!same.ok) return err(same.error);
        if (!this.p.allowed(plan.snapshot.notePath, now.value)) return err('plaud-process-kept-out');
        const fits = applyActionChanges(now.value, plan.patches, plan.news, plan.snapshot.myNames);
        return fits.ok ? ok(now.value) : err(fits.error);
    }

    /** The note's own `aio-meeting-id` is the meeting the operation was made for; a note replaced by another meeting's note is refused. */
    private sameMeeting(plan: Prepared, text: string): Result<void> {
        return isMeetingNote(text)?.meetingId === plan.meetingId.toLowerCase() ? ok(undefined) : err(NOTE_CHANGED);
    }
}
