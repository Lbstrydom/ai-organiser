/**
 * One comparison of shared task lists with a meeting: pictures, find, check, verdict. It sends only through the function it is given,
 * never more than was approved, keeps finished answers for "Try again", and gives a result only when every request was answered.
 */
import { err, ok, type Result } from '../../../core/result';
import type { ContentPart } from '../../adapters/types';
import { buildListPicturePrompt } from '../../prompts/meetingTaskPrompts';
import { answerJson, PICTURE_ANSWER_TOKENS, type PictureImage, type PreparedPicture } from './documentPictures';
import { MAX_REQUESTS_PER_RUN } from './documentLinks';
import {
    answerTokens, checksExpected, CUT_OFF, halves, joinFinds, MAX_REQUESTS_EVER, parseCheck, parseFind, planChecks, planFinds, promptOf, unsettledAnswer,
    type ActionCheck, type CheckAnswer, type FindAnswer, type Finds, type Limits, type ListInput, type NoteAction, type Spoken, type TaskCheck, type TaskRequest,
} from './taskCompare';
import { eligible, rowsFromPicture, type Eligible, type ListChoice, type TaskList, type TaskRow } from './taskList';
import { settleAcrossLists, settleList, type ListResult } from './taskVerdict';

const PICTURE_ID = 'P1';
export const MAX_PICTURE_ROWS = 60;
const FAILED = 'meeting-tasks-failed';

/** A list as it enters a run: its rows, or the screenshot they are read from. */
export interface ListSource {
    choice: ListChoice;
    list?: TaskList;
    picture?: () => Promise<PreparedPicture | null>;
    /** A row in which a keep-out word stands. */
    keptOut: (row: TaskRow) => boolean;
}
export interface ListRequest { parts?: ContentPart[]; prompt?: string; maxTokens: number }
export interface RunInput {
    lists: readonly ListSource[];
    actions: readonly NoteAction[];
    talk: readonly Spoken[];
    meetingDay: string | null;
    limits: Limits;
    /** The answer's text; `CUT_OFF` when it was not whole, `meeting-tasks-failed` when it can be tried again, anything else ends the run. */
    send(request: ListRequest, signal: AbortSignal): Promise<Result<string>>;
}
export type ListState =
    /** More requests are needed than were approved: nothing is sent until {@link TaskListRun.approve}. */
    | { at: 'approve'; found: number; extra: number }
    | { at: 'ready'; results: ListResult[] };
export interface ListPlan { /** Known before anything is sent. */ first: number; /** At most this many more, for checking. */ checks: number; talkSends: number; /** In how many parts the talk is compared; above 1 the meeting is a long one. */ talkParts: number }
/** One step of the run with its own requests: reading pictures of lists, finding what was spoken about, checking it. */
export interface ListStep { kind: 'picture' | 'find' | 'check'; done: number; total: number }
type ListProgress = { done: number; total: number; step: ListStep };

/** A stand-in for what a picture may hold, for counting requests before it is read. */
const guessed = (): TaskRow[] => Array.from({ length: MAX_PICTURE_ROWS }, (_, i): TaskRow => ({
    key: `K${i + 1}`, name: 'x'.repeat(60), owners: { form: 'value', value: ['x'], text: 'x'.repeat(20) }, due: { form: 'not-shown' }, state: { form: 'not-shown' }, bucket: 'x'.repeat(20), labels: '', notes: '', from: 'picture',
}));

/** What a press would send, or why it cannot be. `used`: requests of the same press for documents. */
export function planLists(input: Pick<RunInput, 'lists' | 'actions' | 'talk' | 'limits'>, used: number): Result<ListPlan> {
    const inputs = input.lists.map((l): ListInput => {
        const rows = l.list ? eligible(l.list.rows, l.choice, l.keptOut) : { open: guessed(), all: guessed() };
        return { open: rows.open, all: rows.all, actions: input.actions };
    });
    if (inputs.some((l) => l.open.length === 0 && (l.actions.length === 0 || l.all.length === 0))) return err('meeting-tasks-nothing-open');
    const finds = planFinds(inputs, input.talk, input.limits);
    if (!finds.ok) return finds;
    const first = finds.value.length + input.lists.filter((l) => !l.list).length;
    if (used + first > MAX_REQUESTS_PER_RUN) return err('meeting-tasks-too-many');
    // One find per group of tasks and part of the talk: the most parts any group needs.
    const parts = new Map<readonly TaskRow[], number>();
    for (const r of finds.value) if (r.kind === 'find') parts.set(r.rows, (parts.get(r.rows) ?? 0) + 1);
    return ok({ first, checks: Math.min(checksExpected(inputs, input.talk, input.limits), MAX_REQUESTS_PER_RUN - used - first), talkSends: finds.value.filter((r) => r.kind === 'find').length, talkParts: Math.max(0, ...parts.values()) });
}

interface Step<A> { request: TaskRequest; answer?: A }

export class TaskListRun {
    /** Per list, once it is read. */
    readonly rows: Array<{ list: TaskList; eligible: Eligible } | null>;
    private readonly images: Array<PreparedPicture | null>;
    private finds: Array<Step<FindAnswer>> | null = null;
    private checks: Array<Step<CheckAnswer>> | null = null;
    private joined: Finds[] = [];
    private tooMany: Array<Set<string>> = [];
    private sent = 0;
    /** The person approved one round of several: what it covers may be sent although more is open. */
    private inRounds = false;

    constructor(private readonly d: RunInput, private approved: number, private readonly used: number) {
        this.rows = d.lists.map((l) => (l.list ? { list: l.list, eligible: eligible(l.list.rows, l.choice, l.keptOut) } : null));
        this.images = d.lists.map(() => null);
    }

    /** The screenshot of a list, for the window. */
    pictureOf(list: number): PictureImage[] {
        const p = this.images[list];
        return p ? [p, ...(p.more ?? [])] : [];
    }

    private open(): number {
        const left = (steps: Array<Step<unknown>> | null): number => (steps ?? []).filter((s) => s.answer === undefined).length;
        return this.rows.filter((r) => r === null).length + left(this.finds) + left(this.checks);
    }

    get progress(): ListProgress { return { done: this.sent, total: this.sent + this.open(), step: this.step() }; }

    /** The first step with something still to ask; else the last one there was. */
    private step(): ListStep {
        const of = (kind: ListStep['kind'], total: number, left: number): ListStep => ({ kind, done: total - left, total });
        const left = (steps: Array<Step<unknown>>): number => steps.filter((s) => s.answer === undefined).length;
        const pictures = this.d.lists.filter((l) => !l.list).length;
        const unread = this.rows.filter((r) => r === null).length;
        if (unread > 0 || !this.finds) return of('picture', pictures, unread);
        if (left(this.finds) > 0 || !this.checks?.length) return of('find', this.finds.length, left(this.finds));
        return of('check', this.checks.length, left(this.checks));
    }
    /** Requests the next press would send. */
    get remaining(): number { return this.open(); }

    /** Another press: at most one more round, and never beyond the ceiling of a run. */
    approve(): Result<void> {
        const room = MAX_REQUESTS_EVER - this.used - this.sent;
        const next = Math.min(this.open(), MAX_REQUESTS_PER_RUN);
        if (next > room) return err('meeting-tasks-too-many');
        this.approved = this.sent + next;
        this.inRounds = true;
        return ok(undefined);
    }

    async advance(signal: AbortSignal, onProgress: (p: ListProgress) => void): Promise<Result<ListState>> {
        const pictures = await this.readPictures(signal, onProgress);
        if (!pictures.ok) return pictures;
        if (!this.finds) {
            const planned = planFinds(this.inputs(), this.d.talk, this.d.limits);
            if (!planned.ok) return planned;
            this.finds = planned.value.map((request) => ({ request }));
        }
        const found = await this.work(this.finds, () => null, parseFindOf, signal, onProgress);
        if (!found.ok) return found;
        if (found.value !== null) return ok(found.value);
        if (!this.checks) {
            const all: TaskRequest[] = [];
            const inputs = this.inputs();
            this.joined = inputs.map((_, list) => joinFinds((this.finds ?? []).flatMap((s) => (s.request.list === list && s.answer ? [s.answer] : []))));
            this.tooMany = [];
            for (const [list, input] of inputs.entries()) {
                const plan = planChecks(list, input, this.joined[list], this.d.talk, this.d.limits);
                if (!plan.ok) return plan;
                this.tooMany.push(plan.value.tooMany);
                all.push(...plan.value.requests);
            }
            this.checks = all.map((request) => ({ request }));
        }
        const checked = await this.work(this.checks, unsettledAnswer, parseCheckOf, signal, onProgress);
        if (!checked.ok) return checked;
        return ok(checked.value ?? { at: 'ready', results: this.settle() });
    }

    private inputs(): ListInput[] {
        return this.rows.map((r) => ({ open: r?.eligible.open ?? [], all: r?.eligible.all ?? [], actions: this.d.actions }));
    }

    private async readPictures(signal: AbortSignal, onProgress: (p: ListProgress) => void): Promise<Result<void>> {
        for (const [i, source] of this.d.lists.entries()) {
            if (this.rows[i] !== null) continue;
            const picture = this.images[i] ?? await source.picture?.() ?? null;
            if (!picture) return err('meeting-docs-picture-unreadable');
            this.images[i] = picture;
            const images = this.pictureOf(i);
            onProgress(this.progress);
            const answer = await this.request({
                parts: [{ type: 'text', text: buildListPicturePrompt(PICTURE_ID, images.length, MAX_PICTURE_ROWS) }, ...images.map((p): ContentPart => ({ type: 'image', data: p.base64, mediaType: p.mediaType }))],
                maxTokens: Math.min(PICTURE_ANSWER_TOKENS, this.d.limits.outputLimit),
            }, signal);
            if (!answer.ok && answer.error !== CUT_OFF) return answer;
            const read = rowsFromPicture(answer.ok ? answerJson(answer.value) : null, PICTURE_ID, !answer.ok);
            // An answer that cannot be read at all is asked for again; a picture with more tasks than were read is not.
            if (!read.ok) return read.error === 'meeting-docs-pictures-failed' ? err(FAILED) : read;
            this.rows[i] = { list: read.value, eligible: eligible(read.value.rows, source.choice, source.keptOut) };
            onProgress(this.progress);
        }
        return ok(undefined);
    }

    /** Answers the open requests in order. Gives a state when the person has to approve more first, null when all are answered. */
    private async work<A>(steps: Array<Step<A>>, unsettled: (r: TaskRequest) => A | null, parse: (content: string, r: TaskRequest) => Result<A>, signal: AbortSignal, onProgress: (p: ListProgress) => void): Promise<Result<Extract<ListState, { at: 'approve' }> | null>> {
        const open = (): number => steps.filter((s) => s.answer === undefined).length;
        const ask = (): Result<Extract<ListState, { at: 'approve' }>> => (this.used + this.sent + open() > MAX_REQUESTS_EVER ? err('meeting-tasks-too-many')
            : ok({ at: 'approve', found: this.joined.reduce((n, f) => n + f.tasks.size, 0), extra: open() }));
        // Nothing of a step goes out before all of it is approved, or the person agreed to rounds.
        if (this.sent + open() > this.approved && !this.inRounds) return ask();
        for (let i = 0; i < steps.length; i++) {
            const step = steps[i];
            if (step.answer !== undefined) continue;
            if (this.sent >= this.approved) return ask();
            onProgress(this.progress);
            const answer = await this.request({ prompt: promptOf(step.request), maxTokens: Math.min(answerTokens(step.request), this.d.limits.outputLimit) }, signal);
            const parsed = answer.ok ? parse(answer.value, step.request) : answer;
            if (!parsed.ok) {
                if (parsed.error !== CUT_OFF) return parsed;
                // Asked for too much at once: two smaller requests take its place, and the person sees the new number first.
                const two = halves(step.request);
                if (two) {
                    steps.splice(i, 1, ...two.map((request) => ({ request })));
                    return err(FAILED);
                }
                // Asking the same once more would end the same way.
                const none = unsettled(step.request);
                if (none === null) return err('meeting-tasks-too-much');
                step.answer = none;
                onProgress(this.progress);
                continue;
            }
            step.answer = parsed.value;
            onProgress(this.progress);
        }
        return ok(null);
    }

    private async request(request: ListRequest, signal: AbortSignal): Promise<Result<string>> {
        if (signal.aborted) return err('meeting-docs-cancelled');
        if (this.sent >= this.approved) return err(FAILED);
        const answer = await this.d.send(request, signal);
        this.sent++;
        return answer;
    }

    private settle(): ListResult[] {
        const answers = (this.checks ?? []).map((s) => ({ list: s.request.list, answer: s.answer }));
        return settleAcrossLists(this.inputs().map((input, list) => {
            const own = answers.filter((a) => a.list === list).map((a) => a.answer);
            const tasks = own.flatMap((a): TaskCheck[] => (a && 'tasks' in a ? a.tasks : []));
            const actions = own.flatMap((a): ActionCheck[] => (a && 'actions' in a ? a.actions : []));
            return settleList(input, this.joined[list], this.tooMany[list], tasks, actions, { talk: this.d.talk, meetingDay: this.d.meetingDay });
        }));
    }
}

const parseFindOf = (content: string, r: TaskRequest): Result<FindAnswer> => (r.kind === 'find' || r.kind === 'pairs' ? parseFind(content, r) : err(FAILED));
const parseCheckOf = (content: string, r: TaskRequest): Result<CheckAnswer> => (r.kind === 'check' || r.kind === 'check-actions' ? parseCheck(content, r) : err(FAILED));
