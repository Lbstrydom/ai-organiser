/**
 * "Tell this note what changed": read what the person said into checked cards, and save the cards they accepted. The model proposes and
 * code decides (D2); nothing is sent to Google Tasks, and a Google task is never changed (D3). Saving is a sequence of steps that are each
 * safe to repeat (C2): the record's decisions (dismiss, not mine), then one edit of the note, then the person's notes file. A step that
 * fails stops the rest, and Try again runs only what is still pending. Every effect is a port.
 */
import { Result, err, ok } from '../../../core/result';
import { ownerKindOf, parseMeetingActions, type ActionLine } from '../meetingActions';
import { STATUS_CHANGED, type LineStatus, type NoteDecision } from '../meetingActionsService';
import { applyActionChanges, patchedLine, type NewAction, type TargetPatch } from './applyActionChanges';
import { cardReady, checkChanges, patchOf, type ActionCard, type Checked, type NewCard } from './checkChanges';
import { makeEntry, type MyNoteEntry } from './myNotes';
import type { MyNotesStore, NotesMeeting } from './myNotesStore';
import { SAID_MAX, boundActions, buildChangesPrompt, decodeChanges, promptAction } from './readChanges';

export const CHANGES_TOO_LONG = 'meeting-changes-too-long';
export const CHANGES_NOT_MEETING = 'meeting-changes-not-meeting';
export const CHANGES_READ_FAILED = 'meeting-changes-read-failed';
export const CHANGES_UNREADABLE = 'meeting-changes-unreadable-reply';
export const CHANGES_CANCELLED = 'meeting-changes-cancelled';
export const CHANGES_NOT_READY = 'meeting-changes-not-ready';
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
    ask(prompt: string, signal: AbortSignal): Promise<Result<string>>;
    meeting(notePath: string): NoteMeeting | null;
    people(meetingId: string): { attendees: string[]; known: string[] };
    myNames(): string[];
    statuses(meetingId: string, lines: readonly ActionLine[]): Promise<Result<Map<string, LineStatus>>>;
    decide(meetingId: string, items: readonly NoteDecision[]): Promise<Result<void>>;
    notes: Pick<MyNotesStore, 'append'>;
    today(): string;
    /** Six base-36 characters */
    newId(): string;
}

/** What the cards were made from */
export interface Snapshot {
    notePath: string;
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

/** The accepted cards, normalised once, with the ids of new actions and notes drawn before anything is written (C2 step 1). */
export interface Prepared {
    snapshot: Snapshot;
    patches: TargetPatch[];
    news: NewAction[];
    decisions: NoteDecision[];
    entries: MyNoteEntry[];
}

export interface SaveOutcome {
    done: Step[];
    pending: Step[];
    /** Why the first pending step did not run; absent when all is done */
    code?: string;
    /** How many entries were new in the notes file */
    added: number;
}

const ID = /^[a-z0-9]{6}$/;

export class NoteChangesService {
    constructor(private readonly p: NoteChangesPorts) {}

    async read(notePath: string, said: string, signal: AbortSignal): Promise<Result<ReadResult>> {
        const text = said.trim();
        if (text === '') return err(CHANGES_UNREADABLE);
        if (text.length > SAID_MAX) return err(CHANGES_TOO_LONG);
        const meeting = this.p.meeting(notePath);
        if (!meeting) return err(CHANGES_NOT_MEETING);
        const note = await this.p.readNote(notePath);
        if (!note.ok || note.value === null) return err(CHANGES_NOT_MEETING);
        if (!this.p.allowed(notePath, note.value) || !this.p.allowed(notePath, text)) return err('plaud-process-kept-out');
        const allowed = await this.p.llmAllowed();
        if (!allowed.ok) return err(allowed.error);
        const myNames = this.p.myNames();
        const lines = parseMeetingActions(note.value, myNames, false).lines;
        const statuses = await this.p.statuses(meeting.meetingId, lines);
        if (!statuses.ok) return err(statuses.error);
        const { shown, leftOut } = boundActions(lines);
        const people = this.p.people(meeting.meetingId);
        const prompt = buildChangesPrompt({ said: text, meetingDay: meeting.day, actions: shown.map(promptAction), attendees: people.attendees, myNames, known: people.known });
        if (signal.aborted) return err(CHANGES_CANCELLED);
        const reply = await this.p.ask(prompt, signal);
        if (signal.aborted) return err(CHANGES_CANCELLED);
        if (!reply.ok) return err(reply.error);
        const decoded = decodeChanges(reply.value);
        if (!decoded) return err(CHANGES_UNREADABLE);
        // Only the lines the model saw can be named: an id it was not given is unknown.
        const checked = checkChanges(decoded, {
            lines: shown, myNames, attendees: people.attendees, known: people.known, meetingDay: meeting.day,
            // Not in the record means nothing was sent; a line the record cannot speak for is treated as sent, so its card warns.
            sent: (id) => statuses.value.get(id)?.sent ?? true,
        });
        return ok({ snapshot: { notePath, meeting, myNames, lines, statuses: statuses.value, leftOut }, checked });
    }

    /** Read the record again: which lines are sent now. For cards made before a line was sent elsewhere. */
    async refresh(s: Snapshot): Promise<Result<Snapshot>> {
        const statuses = await this.p.statuses(s.meeting.meetingId, s.lines);
        return statuses.ok ? ok({ ...s, statuses: statuses.value }) : err(statuses.error);
    }

    /** The accepted cards as one plan. Err when a card still waits for a choice. */
    prepare(s: Snapshot, cards: readonly ActionCard[], news: readonly NewCard[], notes: readonly string[]): Result<Prepared> {
        if ([...cards, ...news].some((c) => !cardReady(c))) return err(CHANGES_NOT_READY);
        const taken = new Set(s.lines.flatMap((l) => (l.blockId ? [l.blockId] : [])));
        const patches: TargetPatch[] = [];
        const decisions: NoteDecision[] = [];
        for (const c of cards) {
            const patch = { ...patchOf(c, s.myNames), expect: c.expect };
            patches.push(patch);
            const decision = patch.end === 'cancel' ? 'dismiss' : patch.end === 'not-mine' ? 'not-mine' : null;
            const status = s.statuses.get(c.blockId);
            // Only a line with no final decision and nothing on its way gets one; a cancelled line binds its last state.
            if (decision === null || !status || status.final || status.state === 'queued') continue;
            const after = patchedLine(c.expect, patch, s.myNames) ?? c.expect;
            decisions.push({ blockId: c.blockId, decision, line: { ...after, ownerKind: ownerKindOf(after.heading, s.myNames, false) }, expect: { rev: status.rev, state: status.state } });
        }
        const added: NewAction[] = news.map((n) => {
            let id = this.p.newId();
            while (!ID.test(id) || taken.has(`aio-${id}`)) id = this.p.newId();
            taken.add(`aio-${id}`);
            return { blockId: `aio-${id}`, text: n.text, owner: n.owner?.chosen ?? 'Unassigned', ...(n.due ? { due: n.due } : {}) };
        });
        const today = this.p.today();
        const entries = notes.flatMap((n) => makeEntry(today, n) ?? []);
        return ok({ snapshot: s, patches, news: added, decisions, entries });
    }

    /** Run the steps that are not done yet, in order. Each is safe to repeat. */
    async save(plan: Prepared, done: readonly Step[] = []): Promise<Result<SaveOutcome>> {
        const finished: Step[] = [...done];
        let added = 0;
        for (const step of STEPS) {
            if (finished.includes(step)) continue;
            const r = await this.run(step, plan);
            if (!r.ok) return ok({ done: finished, pending: STEPS.filter((x) => !finished.includes(x)), code: r.error, added });
            added += r.value;
            finished.push(step);
        }
        return ok({ done: finished, pending: [], added });
    }

    private async run(step: Step, plan: Prepared): Promise<Result<number>> {
        const s = plan.snapshot;
        if (step === 'decisions') {
            if (plan.decisions.length === 0) return ok(0);
            const r = await this.p.decide(s.meeting.meetingId, plan.decisions);
            return r.ok ? ok(0) : err(r.error);
        }
        if (step === 'note') {
            if (plan.patches.length === 0 && plan.news.length === 0) return ok(0);
            const now = await this.p.readNote(s.notePath);
            if (!now.ok || now.value === null) return err('meeting-changes-note-changed');
            const r = await this.p.editNote(s.notePath, now.value, (current) => applyActionChanges(current, plan.patches, plan.news, s.myNames));
            return r.ok ? ok(0) : err(r.error);
        }
        if (plan.entries.length === 0) return ok(0);
        const r = await this.p.notes.append({ meetingId: s.meeting.meetingId, transcriptPath: s.meeting.transcriptPath }, plan.entries);
        return r.ok ? ok(r.value.added) : err(r.error);
    }
}
