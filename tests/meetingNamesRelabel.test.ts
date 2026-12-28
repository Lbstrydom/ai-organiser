/**
 * Correcting the speakers of a finished note, through the real runtimes: which actions go to another person, which stay, and what happens
 * when one of them is sent or dismissed at the same time. All names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...(await orig<object>()), noticeWithAction: vi.fn() }));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: WHO, llm: WHO }) };
});

import { ok } from '../src/core/result';
import { moveActions, parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { ACTIONS_CHANGED, type Selection } from '../src/services/meetingPipeline/meetingActionsService';
import type { AnswerValue, NamesView } from '../src/services/meetingPipeline/people/meetingNamesService';
import { fileUnder, movesStillRight, noChoices, planActions, saidIn, type ActionChoices, type ActionPlan, type KnownActions, type SpeakerNames } from '../src/services/meetingPipeline/people/relabelActions';
import { phraseNames, phraseNamesWith } from '../src/services/meetingPipeline/processingRuntime';
import { decodeJournal } from '../src/services/meetingPipeline/processingJournal';
import type { TranscribePorts } from '../src/services/meetingPipeline/transcribeRecording';
import { diarizedLimit, planSplit } from '../src/services/azure/speechLimits';
import { newSplitRecord } from '../src/services/meetingPipeline/longRecording';
import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { computer, copy, launch, model, owner, resetModel, rest, review, seedMeeting, stubWindow, TWO_SPEAKERS, type Computer, importer, launcher } from './helpers/meetingNamesWorld';
import { idOf } from './helpers/testUtils';

vi.setConfig({ testTimeout: 30_000 });

const running: PlaudRuntime[] = [];
const go = launcher(running);
const pathOf = (c: Computer): string => [...c.files].find(([p, t]) => !p.includes('transcript') && t.includes(`aio-meeting-id: ${idOf(1)}`))![0];
const note = (c: Computer): string => c.files.get(pathOf(c))!;
const open = async (r: PlaudRuntime): Promise<NamesView> => { const v = await r.names.open(idOf(1)); if (!v.ok) throw new Error(v.error); return v.value; };
const named = (one?: string, two?: string): AnswerValue => ({ present: [], labels: [...(one ? [{ label: 'Speaker 1', person: { name: one } }] : []), ...(two ? [{ label: 'Speaker 2', person: { name: two } }] : [])] });
const speakers = (one: string, two: string): SpeakerNames => [{ label: 'Speaker 1', name: one }, { label: 'Speaker 2', name: two }];
/** The actions under a heading, by their words */
const under = (text: string, heading: string): string[] => parseMeetingActions(text, ['Owen'], false).lines.filter((l) => l.heading === heading).map((l) => l.text);
const idIn = (text: string, words: string): string => parseMeetingActions(text, ['Owen'], false).lines.find((l) => l.text === words)!.blockId!;
const lineOf = (text: string, words: string): string => text.split('\n').find((l) => l.includes(words))!;

/**
 * As the window does: the answer, then the rewrite with the actions that were shown. `ticked`: also those that are in doubt. `again`: the
 * summary is asked to be written again (a new reading), as Write again does; without it, new names alone are put into the note as it is.
 */
async function correct(r: PlaudRuntime, one: string | undefined, two: string | undefined, choices: ActionChoices = noChoices, ticked = false, again = false): Promise<{ plan: ActionPlan | null; next: string; done: Awaited<ReturnType<PlaudRuntime['names']['rewrite']>> }> {
    const v = await open(r);
    const plan = r.names.planActions(v, speakers(one ?? 'Speaker 1', two ?? 'Speaker 2'), choices);
    const a = await r.names.answer(idOf(1), 'named', named(one, two), v.basis);
    if (!a.ok) throw new Error(a.error);
    const done = await r.names.rewrite(idOf(1), plan ? { moves: plan.moves.filter((m) => ticked || !m.doubt), learned: plan.learned } : undefined, again);
    await rest(r);
    return { plan, next: a.value.next, done };
}
async function pick(r: PlaudRuntime, words: string): Promise<Selection> {
    const m = await r.actions.open();
    if (!m.ok) throw new Error(m.error);
    for (const meeting of m.value.meetings) for (const row of meeting.rows) if (row.line.text === words) return { row, meeting } as Selection;
    throw new Error(`no action "${words}"`);
}
const FOUR = (o: (clock: string) => string): Array<{ text: string; owner: string }> => [
    { text: 'Send the figures', owner: o('00:08') }, { text: 'Order the lunch', owner: o('00:08') }, { text: 'Call the hotel', owner: o('00:08') }, { text: 'Book the room', owner: o('01:30') },
];
const SEND = { featureFlags: { 'plaud-import': true, 'inbox-sweep': true, 'google-tasks-export': true }, tasksListId: 'list1' };

/** A finished note whose speakers were named this way. */
async function finished(how: 'names' | 'skip' | 'suggested' | 'auto', over: object = {}): Promise<{ c: Computer; r: PlaudRuntime }> {
    const c = importer({ ...SEND, ...over, ...(how === 'auto' ? { meetingNamesFirst: false, meetingNameSpeakers: true } : {}) });
    model.actions = FOUR;
    if (how === 'auto') model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'Thank you Anna', atMs: 90_000 }]);
    await seedMeeting(c, 1);
    const r = await go(c);
    if (how !== 'auto') {
        const value: AnswerValue = how === 'skip' ? named() : named('Bo Lund', 'Anna Berg');
        expect((await r.names.answer(idOf(1), how === 'skip' ? 'labels' : how === 'suggested' ? 'suggested' : 'named', value, (await open(r)).basis)).ok).toBe(true);
        await rest(r);
    }
    expect(note(c)).toContain('## Actions');
    c.settings.meetingNamesFirst = true;
    return { c, r };
}

beforeEach(() => { resetModel(); review.answer = 'accept'; stubWindow(); });
afterEach(() => { for (const r of running.splice(0)) r.stop(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('a finished note with other names', () => {
    for (const [how, old] of [['names', 'Anna Berg'], ['suggested', 'Anna Berg'], ['skip', 'Unassigned']] as const) {
        it(`after ${how}: only what is undecided goes to the new person, as it was written`, async () => {
            const { c, r } = await finished(how);
            expect(under(note(c), old)).toEqual(expect.arrayContaining(['Send the figures', 'Order the lunch', 'Call the hotel']));
            await r.actions.claimReviewer();
            expect(await r.actions.settle([await pick(r, 'Order the lunch')], 'dismiss')).toEqual({ ok: true, value: undefined });
            expect(await r.actions.send([await pick(r, 'Call the hotel')])).toEqual({ ok: true, value: { sent: 1 } });
            const was = note(c);
            const { plan, done } = await correct(r, 'Bo Lund', 'Anna Holm');
            expect(done.ok).toBe(true);
            expect(plan).toMatchObject({ kept: 2, headings: [], unclear: [] });
            expect(under(note(c), 'Anna Holm')).toEqual(['Send the figures']);
            expect(under(note(c), old)).toEqual(['Order the lunch', 'Call the hotel']);
            expect(under(note(c), 'Bo Lund')).toEqual(['Book the room']);
            for (const t of ['Send the figures', 'Order the lunch', 'Call the hotel']) expect(lineOf(note(c), t)).toBe(lineOf(was, t));
            expect(note(c)).toContain('Present: Bo Lund, Anna Holm');
        });
    }

    it('from the automatic path: nothing moves until the person says whose heading it is, and that is remembered', async () => {
        const { c, r } = await finished('auto');
        expect(under(note(c), 'Anna')).toHaveLength(3);
        const first = await correct(r, 'Bo Lund', 'Anna Holm');
        expect(first.plan).toMatchObject({ moves: [], headings: [{ heading: 'Anna', count: 3, label: '' }] });
        expect(under(note(c), 'Anna')).toHaveLength(3);
        const calls = model.calls.prompts.length;
        const second = await correct(r, 'Bo Lund', 'Anna Holm', { headings: new Map([['anna', 'Speaker 2']]), actions: new Map() });
        expect(second).toMatchObject({ next: 'done', done: { ok: true } });
        expect(model.calls.prompts).toHaveLength(calls);
        expect(under(note(c), 'Anna Holm')).toHaveLength(3);
        // Now it is known: the next correction needs no choice.
        const third = await correct(r, 'Bo Lund', 'Anna Dahl');
        expect(third.plan).toMatchObject({ headings: [], unclear: [] });
        expect(under(note(c), 'Anna Dahl')).toHaveLength(3);
    });

    it('an action the person filed elsewhere stays where they put it', async () => {
        const { c, r } = await finished('names');
        const path = pathOf(c);
        c.files.set(path, moveActions(note(c), new Map([[idIn(note(c), 'Order the lunch'), 'Carl Dahl']]))!);
        await correct(r, 'Bo Lund', 'Anna Holm');
        expect(under(note(c), 'Carl Dahl')).toEqual(['Order the lunch']);
        expect(under(note(c), 'Anna Holm')).toEqual(['Send the figures', 'Call the hotel']);
    });

    // Someone else names the owner, who was first taken for the speaker: the name may come from what was said.
    const spoken = async (): Promise<{ c: Computer; r: PlaudRuntime }> => {
        const c = importer(SEND);
        model.actions = FOUR;
        await seedMeeting(c, 1, TWO_SPEAKERS.map((l) => (l.at === 90 ? { ...l, text: 'Jenny makes the list of open points, as agreed.' } : l)));
        const r = await go(c);
        await r.names.answer(idOf(1), 'named', named('Bo Lund', 'Jenni Dahl'), (await open(r)).basis);
        await rest(r);
        expect(under(note(c), 'Jenni Dahl')).toHaveLength(3);
        return { c, r };
    };
    it('an owner whose name was said stays when the speaker gets another name, until the person says otherwise', async () => {
        const { c, r } = await spoken();
        const v = await open(r);
        expect(r.names.planActions(v, speakers('Bo Lund', 'Carl Holm'), noChoices)!.moves.map((m) => m.doubt)).toEqual(['said', 'said', 'said']);
        expect((await r.names.answer(idOf(1), 'named', named('Bo Lund', 'Carl Holm'), v.basis)).ok).toBe(true);
        expect(await r.processing.regenerate(pathOf(c))).toMatchObject({ ok: true, value: { stayed: 3 } });
        expect(under(note(c), 'Jenni Dahl')).toHaveLength(3);
        const again = r.names.planActions(await open(r), speakers('Bo Lund', 'Carl Holm'), noChoices)!;
        expect((await r.names.rewrite(idOf(1), { moves: again.moves.slice(0, 1), learned: [] })).ok).toBe(true);
        expect(under(note(c), 'Carl Holm')).toEqual(['Send the figures']);
        expect(under(note(c), 'Jenni Dahl')).toHaveLength(2);
    });
    it('an action the person puts back stays, also when the name was never said', async () => {
        const { c, r } = await finished('names');
        // "Anna" is said in this meeting, so it takes a tick.
        await correct(r, 'Bo Lund', 'Carl Holm', noChoices, true);
        expect(under(note(c), 'Carl Holm')).toHaveLength(3);
        c.files.set(pathOf(c), moveActions(note(c), new Map([[idIn(note(c), 'Order the lunch'), 'Anna Berg']]))!);
        expect((await r.processing.regenerate(pathOf(c))).ok).toBe(true);
        expect(under(note(c), 'Anna Berg')).toEqual(['Order the lunch']);
        await correct(r, 'Bo Lund', 'Carl Dahl');
        expect(r.names.planActions(await open(r), speakers('Bo Lund', 'Carl Dahl'), noChoices)!.moves.map((m) => m.doubt)).toEqual(['back']);
    });

    it('two speakers with one name, one corrected: only the actions of that speaker go', async () => {
        const c = importer(SEND);
        model.actions = FOUR;
        await seedMeeting(c, 1);
        const r = await go(c);
        await r.names.answer(idOf(1), 'named', named('Anna Berg', 'Anna Berg'), (await open(r)).basis);
        await rest(r);
        expect(under(note(c), 'Anna Berg')).toHaveLength(4);
        await correct(r, 'Anna Berg', 'Carl Dahl', noChoices, true);
        expect(under(note(c), 'Anna Berg')).toEqual(['Book the room']);
        expect(under(note(c), 'Carl Dahl')).toHaveLength(3);
    });

    it('answered on another computer: nothing is written until Rewrite is pressed on the one that imports', async () => {
        const { c, r } = await finished('names');
        const b = computer('bravo', { meetingNamesFirst: true, plaudImportDeviceId: c.settings.plaudImportDeviceId });
        await copy(c, b, null, () => true);
        const rb = await go(b);
        const v = await open(rb);
        expect(v.actions).toBeNull();
        expect(await rb.names.answer(idOf(1), 'named', named('Bo Lund', 'Anna Holm'), v.basis)).toEqual({ ok: true, value: { next: 'other-computer' } });
        const was = note(c);
        await copy(b, c, r);
        expect(note(c)).toBe(was);
        // The Rewrite button, without a window in between
        expect((await r.names.rewrite(idOf(1))).ok).toBe(true);
        expect(under(note(c), 'Anna Holm')).toHaveLength(3);
    });

    it('two answers to a finished note: choosing the one it was not written with rewrites it and moves its actions', async () => {
        const { c, r } = await finished('names');
        const b = computer('bravo', { meetingNamesFirst: true, plaudImportDeviceId: c.settings.plaudImportDeviceId });
        await copy(c, b, null, () => true);
        const rb = await go(b);
        // Both change it without having seen the other: here one speaker, there the other.
        const seen = (await open(rb)).basis;
        expect((await r.names.answer(idOf(1), 'named', named('Bo Lund', 'Anna Berg'), (await open(r)).basis)).ok).toBe(true);
        expect((await r.names.answer(idOf(1), 'labels', named(), (await open(r)).basis)).ok).toBe(true);
        expect((await rb.names.answer(idOf(1), 'named', named('Bo Lund', 'Anna Holm'), seen)).ok).toBe(true);
        const was = note(c);
        await copy(b, c, r);
        expect(note(c)).toBe(was);
        const v = await open(r);
        const other = v.differing.find((d) => d.labels.some((l) => l.name === 'Anna Holm'))!;
        expect(v.differing).toHaveLength(2);
        const plan = r.names.planActions(v, other.labels, noChoices)!;
        expect(await r.names.useAnswer(idOf(1), other.id, v.basis)).toEqual({ ok: true, value: { next: 'rewrite-offered' } });
        expect((await r.names.rewrite(idOf(1), { moves: plan.moves, learned: plan.learned })).ok).toBe(true);
        await rest(r);
        expect(note(c)).toContain('Present: Bo Lund, Anna Holm');
        expect(under(note(c), 'Anna Holm')).toEqual(['Send the figures', 'Order the lunch', 'Call the hotel']);
        expect(under(note(c), 'Anna Berg')).toEqual([]);
        expect(r.names.list()).toEqual([]);
    });

    it('with the review on another computer the summary changes and no heading does', async () => {
        const { c, r } = await finished('names');
        c.settings.meetingActionsDeviceId = 'someone-else';
        expect((await open(r)).actions).toEqual({ left: 'meeting-actions-other-device' });
        const { done } = await correct(r, 'Bo Lund', 'Anna Holm');
        expect(done).toMatchObject({ ok: true, value: { left: 'meeting-actions-other-device' } });
        expect(note(c)).toContain('Present: Bo Lund, Anna Holm');
        expect(under(note(c), 'Anna Berg')).toHaveLength(3);
        expect(c.settings.meetingActionsDeviceId).toBe('someone-else');
    });

    it('a choice that cannot be kept moves nothing, and a note that cannot be written makes open review windows read again', async () => {
        const { c, r } = await finished('auto');
        await correct(r, 'Bo Lund', 'Anna Holm');
        const was = note(c);
        const choice: ActionChoices = { headings: new Map([['anna', 'Speaker 2']]), actions: new Map() };
        const plan = r.names.planActions(await open(r), speakers('Bo Lund', 'Anna Holm'), choice)!;
        c.failWrites.when = (p) => p.includes('aio-people');
        expect((await r.names.rewrite(idOf(1), plan)).ok).toBe(false);
        expect(note(c)).toBe(was);
        const row = await pick(r, 'Send the figures');
        c.failWrites.when = (p) => p === pathOf(c);
        expect((await r.names.rewrite(idOf(1), plan)).ok).toBe(false);
        expect(r.actions.reviewer()).toBe('none');
        c.failWrites.when = null;
        await r.actions.claimReviewer();
        expect(await r.actions.settle([row], 'dismiss')).toEqual({ ok: false, error: ACTIONS_CHANGED });
        expect((await r.names.rewrite(idOf(1), plan)).ok).toBe(true);
        expect(under(note(c), 'Anna Holm')).toHaveLength(3);
    });

    it('a change the person declines in the review leaves the note and its actions', async () => {
        const { c, r } = await finished('names', { enableReviewedEdits: true });
        const was = note(c);
        review.answer = 'reject';
        expect((await correct(r, 'Bo Lund', 'Anna Holm')).done.ok).toBe(false);
        expect(note(c)).toBe(was);
        review.answer = 'accept';
        expect((await correct(r, 'Bo Lund', 'Anna Holm')).done.ok).toBe(true);
        expect(under(note(c), 'Anna Holm')).toHaveLength(3);
    });
});

describe('speaker names on the actions a remake keeps', () => {
    /** A finished note whose actions stand under the generic labels, one of them ticked by the person (so the list is the person's). */
    async function generic(hotel = 'Call the hotel'): Promise<{ c: Computer; r: PlaudRuntime }> {
        const c = importer({ ...SEND });
        model.actions = () => [{ text: 'Send the figures to Speaker 1 and Speaker 10', owner: 'Speaker 1' }, { text: hotel, owner: 'Speaker 2' }];
        await seedMeeting(c, 1);
        const r = await go(c);
        expect((await r.names.answer(idOf(1), 'labels', named(), (await open(r)).basis)).ok).toBe(true);
        await rest(r);
        c.settings.meetingNamesFirst = true;
        // The headings as an older remake left them: the generic labels
        c.files.set(pathOf(c), note(c).replace('### Unassigned', '### Speaker 1').replace('- [ ] Send the figures', '- [x] Send the figures').replace(/\n(- \[ \] Call the hotel)/, '\n\n### Speaker 2\n\n$1'));
        return { c, r };
    }

    it('names the open actions of a speaker, not Speaker 10, and keeps the tick and the id', async () => {
        const { c, r } = await generic();
        const was = note(c);
        expect(under(was, 'Speaker 1')).toHaveLength(1);
        const id = idIn(was, 'Send the figures to Speaker 1 and Speaker 10');
        const { done } = await correct(r, 'Bo Lund', undefined);
        expect(done.ok).toBe(true);
        const now = note(c);
        expect(under(now, 'Bo Lund')).toEqual(['Send the figures to Bo Lund and Speaker 10']);
        expect(under(now, 'Speaker 2')).toEqual(['Call the hotel']);
        expect(lineOf(now, 'Send the figures')).toMatch(/^- \[x\] .*\^aio-/);
        expect(idIn(now, 'Send the figures to Bo Lund and Speaker 10')).toBe(id);
        expect(done.ok && done.value.named).toBeGreaterThan(0);
    });

    it('a remake that changes nothing the person can see says so', async () => {
        const { c, r } = await generic();
        const was = note(c);
        const done = await r.processing.regenerate(pathOf(c));
        expect(done.ok && done.value.unchanged).toBe('kept');
        expect(note(c).replace(/ write=[\w-]+/g, '')).toBe(was.replace(/ write=[\w-]+/g, ''));
    });

    /** The record of one action, as the review keeps it */
    const recordOf = (r: PlaudRuntime, text: string, c: Computer): { state: string; exportId?: string; remoteTaskId?: string; fingerprint: string } => {
        const key = `${idOf(1)}#${idIn(note(c), text)}`;
        const rev = r.actions.store.get().entries[key].revisions.at(-1)!;
        return { state: rev.state, exportId: rev.exportId, remoteTaskId: rev.remoteTaskId, fingerprint: rev.fingerprint };
    };
    const offered = async (r: PlaudRuntime, text: string): Promise<boolean> => {
        const m = await r.actions.open();
        return m.ok && m.value.meetings.some((x) => x.rows.some((row) => row.line.text === text));
    };

    it('a sent action is renamed with its heading, and its record stays sent, linked and not offered again', async () => {
        const { c, r } = await generic();
        await r.actions.claimReviewer();
        expect(await r.actions.send([await pick(r, 'Call the hotel')])).toEqual({ ok: true, value: { sent: 1 } });
        // Google confirmed the create: the outbox says exported, and opening the review folds that into the record
        for (const t of c.settings.sweepApprovals.flatMap((a) => a.tasks)) { t.state = 'exported'; t.remoteTaskId = 'g-task-1'; }
        await r.actions.open();
        const before = recordOf(r, 'Call the hotel', c);
        expect(before).toMatchObject({ state: 'sent', remoteTaskId: 'g-task-1' });
        const { done } = await correct(r, 'Bo Lund', 'Anna Holm');
        expect(done.ok).toBe(true);
        expect(under(note(c), 'Anna Holm')).toEqual(['Call the hotel']);
        const after = recordOf(r, 'Call the hotel', c);
        expect(after).toMatchObject({ state: 'sent', exportId: before.exportId, remoteTaskId: before.remoteTaskId });
        expect(after.fingerprint).not.toBe(before.fingerprint);
        expect(await offered(r, 'Call the hotel')).toBe(false);
    });

    it('a re-key that fails after the note was written is healed at the next read, and nothing is offered again', async () => {
        const { c, r } = await generic();
        await r.actions.claimReviewer();
        expect(await r.actions.send([await pick(r, 'Call the hotel')])).toEqual({ ok: true, value: { sent: 1 } });
        for (const t of c.settings.sweepApprovals.flatMap((a) => a.tasks)) { t.state = 'exported'; t.remoteTaskId = 'g-task-2'; }
        await r.actions.open();
        const before = recordOf(r, 'Call the hotel', c);
        vi.spyOn(r.actions, 'rekeyNow').mockResolvedValueOnce({ ok: false, error: 'disk-full' } as never);
        expect((await correct(r, 'Bo Lund', 'Anna Holm')).done.ok).toBe(true);
        expect(under(note(c), 'Anna Holm')).toEqual(['Call the hotel']);
        // The record still has the old key until it is read again
        expect(recordOf(r, 'Call the hotel', c).fingerprint).toBe(before.fingerprint);
        expect(await offered(r, 'Call the hotel')).toBe(false);
        const after = recordOf(r, 'Call the hotel', c);
        expect(after.fingerprint).not.toBe(before.fingerprint);
        expect(after).toMatchObject({ state: 'sent', exportId: before.exportId, remoteTaskId: 'g-task-2' });
    });

    it('the whole label map heals together, and a heal that cannot be saved still reads as unchanged', async () => {
        const words = 'Speaker 1 will contact Speaker 2';
        const { c, r } = await generic(words);
        await r.actions.claimReviewer();
        expect(await r.actions.send([await pick(r, words)])).toEqual({ ok: true, value: { sent: 1 } });
        for (const t of c.settings.sweepApprovals.flatMap((a) => a.tasks)) { t.state = 'exported'; t.remoteTaskId = 'g-task-3'; }
        await r.actions.open();
        const before = recordOf(r, words, c);
        vi.spyOn(r.actions, 'rekeyNow').mockResolvedValueOnce({ ok: false, error: 'disk-full' } as never);
        expect((await correct(r, 'Alice', 'Bob')).done.ok).toBe(true);
        expect(under(note(c), 'Alice')).toContain('Alice will contact Bob');
        vi.spyOn(r.actions.store, 'save').mockResolvedValue({ ok: false, error: 'disk-full' } as never);
        // Not saved, yet neither offered nor shown as changed
        const m = await r.actions.open();
        expect(m.ok && m.value.meetings.flatMap((x) => x.rows).some((row) => row.line.text === 'Alice will contact Bob')).toBe(false);
        const key = `${idOf(1)}#${idIn(note(c), 'Alice will contact Bob')}`;
        expect(r.actions.store.get().entries[key].revisions.at(-1)!.fingerprint).toBe(before.fingerprint);
    });

    it('a decided action the person edited does not check against its record and keeps its label', async () => {
        const { c, r } = await generic();
        await r.actions.claimReviewer();
        expect(await r.actions.settle([await pick(r, 'Call the hotel')], 'dismiss')).toEqual({ ok: true, value: undefined });
        c.files.set(pathOf(c), note(c).replace('Call the hotel', 'Call the hotel today'));
        const { done } = await correct(r, 'Bo Lund', 'Anna Holm');
        expect(done.ok).toBe(true);
        expect(under(note(c), 'Speaker 2')).toEqual(['Call the hotel today']);
    });

    it('a note edit the person declines changes nothing: the record keeps its old key', async () => {
        const { c, r } = await generic();
        c.settings.enableReviewedEdits = true;
        await r.actions.claimReviewer();
        expect(await r.actions.settle([await pick(r, 'Call the hotel')], 'dismiss')).toEqual({ ok: true, value: undefined });
        const before = recordOf(r, 'Call the hotel', c);
        const was = note(c);
        review.answer = 'reject';
        expect((await correct(r, 'Bo Lund', 'Anna Holm')).done.ok).toBe(false);
        expect(note(c)).toBe(was);
        expect(recordOf(r, 'Call the hotel', c).fingerprint).toBe(before.fingerprint);
        expect(await offered(r, 'Call the hotel')).toBe(false);
        review.answer = 'accept';
        expect((await correct(r, 'Bo Lund', 'Anna Holm')).done.ok).toBe(true);
        expect(under(note(c), 'Anna Holm')).toEqual(['Call the hotel']);
        expect(await offered(r, 'Call the hotel')).toBe(false);
    });
});

describe('new names alone are never a new reading', () => {
    it('a speaker named again: the summary has the new name, nothing is read again, and the person\'s own text keeps its words', async () => {
        const { c, r } = await finished('names');
        // The person's own recorded correction is what makes the two one name
        c.settings.meetingTranscriptCorrections = ['Berg -> Holm'];
        const mine = '\nMy own line: Anna Berg brings the cake.\n';
        c.files.set(pathOf(c), note(c) + mine);
        const calls = model.calls.prompts.length;
        const { done } = await correct(r, 'Bo Lund', 'Anna Holm');
        expect(done.ok).toBe(true);
        expect(model.calls.prompts).toHaveLength(calls);
        expect(note(c)).toContain('Present: Bo Lund, Anna Holm');
        expect(note(c)).toContain(mine);
        expect(note(c).replace(mine, '')).not.toContain('Anna Berg');
        expect(under(note(c), 'Anna Holm')).toEqual(['Send the figures', 'Order the lunch', 'Call the hotel']);
    });

    it('a summary block taken out while the change waits: nothing is written in its place', async () => {
        const { c, r } = await finished('names');
        // The person's own recorded correction is what makes the two one name
        c.settings.meetingTranscriptCorrections = ['Berg -> Holm'];
        const real = c.plugin.app.vault.process.bind(c.plugin.app.vault);
        c.plugin.app.vault.process = (async (f: never, fn: never) => {
            const path = (f as { path: string }).path;
            if (path === pathOf(c)) c.files.set(path, note(c).replace(/<!-- aio:meeting-glance[\s\S]*?<!-- \/aio:meeting-glance -->\n?/, ''));
            return real(f, fn);
        }) as never;
        const { done } = await correct(r, 'Bo Lund', 'Anna Holm');
        expect(done.ok).toBe(false);
        expect(note(c)).not.toContain('aio:meeting-glance');
        expect(note(c)).not.toContain('Anna Holm');
    });

    it('another name for a speaker is no respelling: the meeting is read again, and the name is not swapped by text', async () => {
        const { c, r } = await finished('names');
        const calls = model.calls.prompts.length;
        const { done } = await correct(r, 'Bo Lund', 'Anna Holm');
        expect(done.ok).toBe(true);
        expect(model.calls.prompts.length).toBeGreaterThan(calls);
    });

    it('someone there whom the summary never names: the meeting is read again', async () => {
        const { c, r } = await finished('names');
        const calls = model.calls.prompts.length;
        const v = await open(r);
        const plan = r.names.planActions(v, speakers('Bo Lund', 'Anna Holm'), noChoices);
        expect((await r.names.answer(idOf(1), 'named', { ...named('Bo Lund', 'Anna Holm'), present: [{ name: 'Cy Dahl' }] }, v.basis)).ok).toBe(true);
        expect((await r.names.rewrite(idOf(1), plan ? { moves: plan.moves.filter((m) => !m.doubt), learned: plan.learned } : undefined)).ok).toBe(true);
        await rest(r);
        expect(model.calls.prompts.length).toBeGreaterThan(calls);
        expect(note(c)).toContain('Cy Dahl');
    });
});

describe('sending and correcting at the same time', () => {
    it('sent before the write: nothing is written, the list is new, and the second try asks no model', async () => {
        const { c, r } = await finished('names');
        await r.actions.claimReviewer();
        const one = await pick(r, 'Send the figures');
        const was = note(c);
        model.duringSummary = async () => { model.duringSummary = async () => undefined; expect(await r.actions.send([one])).toEqual({ ok: true, value: { sent: 1 } }); };
        const first = await correct(r, 'Bo Lund', 'Anna Holm', noChoices, false, true);
        expect(first.done).toEqual({ ok: false, error: ACTIONS_CHANGED });
        expect(note(c)).toBe(was);
        const calls = model.calls.prompts.length;
        const v = await open(r);
        const plan = r.names.planActions(v, speakers('Bo Lund', 'Anna Holm'), noChoices)!;
        expect(plan).toMatchObject({ kept: 1 });
        expect((await r.names.rewrite(idOf(1), plan, true)).ok).toBe(true);
        expect(model.calls.prompts).toHaveLength(calls);
        expect(under(note(c), 'Anna Berg')).toEqual(['Send the figures']);
        expect(under(note(c), 'Anna Holm')).toEqual(['Order the lunch', 'Call the hotel']);
        expect(c.settings.sweepApprovals.flatMap((x) => x.tasks)).toHaveLength(1);
    });

    it('sent before the write, then an input of the generation changes: the unwritten text is not reused', async () => {
        const { c, r } = await finished('names');
        await r.actions.claimReviewer();
        const one = await pick(r, 'Send the figures');
        model.duringSummary = async () => { model.duringSummary = async () => undefined; expect(await r.actions.send([one])).toEqual({ ok: true, value: { sent: 1 } }); };
        const first = await correct(r, 'Bo Lund', 'Anna Holm', noChoices, false, true);
        expect(first.done).toEqual({ ok: false, error: ACTIONS_CHANGED });
        const calls = model.calls.prompts.length;
        // A setting the generation follows changes before the second try.
        c.settings.summaryLanguage = 'fr' as never;
        const v = await open(r);
        const plan = r.names.planActions(v, speakers('Bo Lund', 'Anna Holm'), noChoices)!;
        expect((await r.names.rewrite(idOf(1), plan, true)).ok).toBe(true);
        expect(model.calls.prompts.length).toBeGreaterThan(calls);
    });

    it('asked for during the write, or from a window opened before it: refused, then sent once from a fresh one', async () => {
        const { c, r } = await finished('names');
        await r.actions.claimReviewer();
        const stale = await pick(r, 'Send the figures');
        const real = c.plugin.app.vault.process.bind(c.plugin.app.vault);
        let during: Promise<unknown> | null = null;
        c.plugin.app.vault.process = (async (f: never, fn: never) => { if ((f as { path: string }).path !== pathOf(c)) return real(f, fn); during ??= r.actions.send([stale]); await new Promise((res) => setTimeout(res, 5)); return real(f, fn); }) as never;
        const { done } = await correct(r, 'Bo Lund', 'Anna Holm');
        expect(done.ok).toBe(true);
        expect(await (during ?? r.actions.send([stale]))).toEqual({ ok: false, error: ACTIONS_CHANGED });
        expect(await r.actions.settle([stale], 'dismiss')).toEqual({ ok: false, error: ACTIONS_CHANGED });
        expect(c.settings.sweepApprovals).toEqual([]);
        expect(await r.actions.send([await pick(r, 'Send the figures')])).toEqual({ ok: true, value: { sent: 1 } });
        expect(c.settings.sweepApprovals.flatMap((x) => x.tasks)).toHaveLength(1);
    });
});

describe('the rules', () => {
    const NOTE = '# M\n\n## Actions\n\n### Owen\n\n- [ ] Mine ^aio-aaaaa1\n\n### Anna\n\n- [ ] One ^aio-aaaaa2\n    - detail\n- [ ] Two ^aio-aaaaa3\n    - [ ] Inside ^aio-aaaaa4\n\n### Unassigned\n\n- [ ] Free ^aio-aaaaa5\n- [ ] No id\n\n## Minutes\n\n### Anna\n\n- [ ] Not an action ^aio-aaaaa2\n';
    const parsed = (t = NOTE): ReturnType<typeof parseMeetingActions> => parseMeetingActions(t, ['Owen'], false);
    const known = (speakersOf: KnownActions['speakersOf'], filed: KnownActions['filed'] = [{ label: 'Speaker 2', names: ['Anna'] }]): KnownActions => ({ speakersOf, filed });
    const none = new Set<string>();

    it('moves lines with what is under them, makes and removes headings, and leaves the rest byte for byte', () => {
        const out = moveActions(NOTE, new Map([['aio-aaaaa2', 'Carl Dahl']]))!;
        expect(out).toContain('### Carl Dahl\n- [ ] One ^aio-aaaaa2\n    - detail\n');
        expect(out.indexOf('### Carl Dahl')).toBeLessThan(out.indexOf('### Unassigned'));
        expect(out.slice(out.indexOf('## Minutes'))).toBe(NOTE.slice(NOTE.indexOf('## Minutes')));
        expect([...out.split('\n')].filter((l) => l.startsWith('- ['))).toHaveLength([...NOTE.split('\n')].filter((l) => l.startsWith('- [')).length);
        const all = moveActions(NOTE, new Map([['aio-aaaaa2', 'Carl'], ['aio-aaaaa3', 'Carl'], ['aio-aaaaa4', 'Carl']]))!;
        expect(all.slice(0, all.indexOf('## Minutes'))).not.toContain('### Anna');
        expect(moveActions(NOTE, new Map())).toBe(NOTE);
        const crlf = moveActions(NOTE.replace(/\n/g, '\r\n'), new Map([['aio-aaaaa2', 'Carl Dahl']]))!;
        expect(crlf.replace(/\r\n/g, '\n')).toBe(out);
        expect(/[^\r]\n/.test(crlf)).toBe(false);
    });

    it('refuses an action that is not there, and a pair that would be torn apart', () => {
        expect(moveActions(NOTE, new Map([['aio-zzzzzz', 'Carl']]))).toBeNull();
        expect(moveActions(NOTE, new Map([['aio-aaaaa3', 'Carl']]))).toBeNull();
        const of = { 'aio-aaaaa2': ['Speaker 2'], 'aio-aaaaa3': ['Speaker 2'], 'aio-aaaaa4': ['Speaker 2'] };
        const plan = planActions(parsed(), known(of), speakers('Bo', 'Carl'), ['Owen'], new Set(['aio-aaaaa4']));
        expect(plan.moves.map((m) => m.id)).toEqual(['aio-aaaaa2']);
        expect(plan.kept).toBe(2);
    });

    it('a child after a blank line goes with its parent; a child without an id keeps the parent in place', () => {
        const blank = NOTE.replace('    - [ ] Inside', '\n    - [ ] Inside');
        expect(parsed(blank).lines.find((l) => l.text === 'Inside')?.under).toBeDefined();
        expect(moveActions(blank, new Map([['aio-aaaaa3', 'Carl']]))).toBeNull();
        expect(moveActions(blank, new Map([['aio-aaaaa3', 'Carl'], ['aio-aaaaa4', 'Carl']]))).toContain('### Carl\n- [ ] Two ^aio-aaaaa3\n\n    - [ ] Inside ^aio-aaaaa4\n');
        const bare = NOTE.replace('Inside ^aio-aaaaa4', 'Inside');
        expect(moveActions(bare, new Map([['aio-aaaaa3', 'Carl']]))).toBeNull();
        expect(planActions(parsed(bare), known({ 'aio-aaaaa3': ['Speaker 2'] }), speakers('Bo', 'Carl'), ['Owen'], none).moves.map((m) => m.id)).toEqual(['aio-aaaaa2']);
    });

    it('without a record of old headings, a named heading is asked about and Unassigned is not', () => {
        const of = { 'aio-aaaaa2': ['Speaker 2'], 'aio-aaaaa5': ['Speaker 1'] };
        const plan = planActions(parsed(), known(of, []), speakers('Bo', 'Carl'), ['Owen'], none);
        expect(plan.moves.map((m) => [m.id, m.to])).toEqual([['aio-aaaaa5', 'Bo']]);
        expect(plan.headings).toEqual([{ heading: 'Anna', count: 3, label: '' }]);
    });

    it('never asks about the person\'s own heading, and leaves Unassigned without a known speaker', () => {
        const plan = planActions(parsed(), known({}, []), speakers('Bo', 'Carl'), ['Owen'], none);
        expect(plan.headings).toEqual([{ heading: 'Anna', count: 3, label: '' }]);
        expect(plan.moves).toEqual([]);
    });

    it('an action of two speakers who now have two names waits for the person', () => {
        const k = known({ 'aio-aaaaa2': ['Speaker 1', 'Speaker 2'] }, [{ label: 'Speaker 1', names: ['Anna'] }, { label: 'Speaker 2', names: ['Anna'] }]);
        const ask = planActions(parsed(), k, speakers('Anna', 'Carl'), ['Owen'], none);
        expect(ask.unclear).toEqual([{ id: 'aio-aaaaa2', text: 'One', labels: ['Speaker 1', 'Speaker 2'], label: '' }]);
        expect(ask.moves).toEqual([]);
        const said = planActions(parsed(), k, speakers('Anna', 'Carl'), ['Owen'], none, { headings: new Map(), actions: new Map([['aio-aaaaa2', 'Speaker 2']]) });
        expect(said.moves).toEqual([{ id: 'aio-aaaaa2', label: 'Speaker 2', from: 'Anna', to: 'Carl' }]);
        expect(said.learned).toEqual([{ id: 'aio-aaaaa2', label: 'Speaker 2' }]);
    });

    it('a name counts as said when somebody else says it, and the speaker does not have it now', () => {
        const said = saidIn([{ speaker: 'Speaker 1', text: 'Jenny, and later Bo. A mark on the page.' }, { speaker: 'Speaker 2', text: 'I am Dora.' }]);
        expect(said('Jenni Dahl', 'Speaker 2', 'Carl')).toBe(true);
        expect(said('Jenni Dahl', 'Speaker 1', 'Carl')).toBe(false);
        expect(said('Jenni Dahl', 'Speaker 2', 'Jenni Holm')).toBe(false);
        expect(said('Dora', 'Speaker 2', 'Carl')).toBe(false);
        expect(said('Bo', 'Speaker 2', 'Carl')).toBe(true);
        expect(said('Mark Lund', 'Speaker 2', 'Carl')).toBe(false);
    });

    it('a guess that is in doubt is not remembered, and a doubt about an action is about the one under it too', () => {
        const k = { ...known({}), said: () => true };
        const guess = planActions(parsed(), k, speakers('Bo', 'Carl'), ['Owen'], none);
        expect(guess.moves.map((m) => m.doubt)).toEqual(['said', 'said', 'said']);
        expect(guess.learned).toEqual([]);
        const chosen = planActions(parsed(), k, speakers('Bo', 'Carl'), ['Owen'], none, { headings: new Map([['anna', 'Speaker 2']]), actions: new Map() });
        expect(chosen.moves.map((m) => m.doubt)).toEqual([undefined, undefined, undefined]);
        expect(chosen.learned).toHaveLength(3);
        const two = planActions(parsed(), { ...known({ 'aio-aaaaa3': ['Speaker 2'], 'aio-aaaaa4': ['Speaker 1'] }, [{ label: 'Speaker 1', names: ['Anna'] }, { label: 'Speaker 2', names: ['Anna'] }]), said: (_n: string, label: string) => label === 'Speaker 1' }, speakers('Carl', 'Carl'), ['Owen'], none);
        expect(two.moves.filter((m) => m.id !== 'aio-aaaaa2').map((m) => m.doubt)).toEqual(['said', 'said']);
    });

    it('checks what was shown against the note as it is', () => {
        const request = { moves: [{ id: 'aio-aaaaa2', label: 'Speaker 2', from: 'Anna', to: 'Carl' }], learned: [] };
        const still = (t: string, decided = none): unknown => movesStillRight(parsed(t), request, speakers('Bo', 'Carl'), ['Owen'], decided);
        expect(still(NOTE)).toHaveLength(1);
        expect(still(NOTE, new Set(['aio-aaaaa2']))).toBeNull();
        expect(movesStillRight(parsed(), request, [{ label: 'Speaker 1', name: 'Bo' }], ['Owen'], none)).toBeNull();
        expect(still(NOTE.replace('- [ ] One ^aio-aaaaa2\n', ''))).toBeNull();
        expect(still(moveActions(NOTE, new Map([['aio-aaaaa2', 'Dora']]))!)).toBeNull();
        expect(still(moveActions(NOTE, new Map([['aio-aaaaa2', 'Carl']]))!)).toEqual([]);
    });

    it('keeps the names a speaker had, each once, newest last', () => {
        expect(fileUnder([{ label: 'Speaker 2', names: ['Anna', 'Carl'] }], [{ label: 'Speaker 2', name: 'anna' }, { label: 'Maria Lind', name: 'Maria Lind' }])).toEqual([{ label: 'Speaker 2', names: ['Carl', 'anna'] }]);
    });
});

describe('who was there, said before the import', () => {
    it('ticks them in the window, names nobody, and gives way to the answer', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        expect((await r.names.plan(idOf(1), [{ name: 'Anna Berg' }, { name: 'Bo Lund' }, { name: 'anna berg' }], '2026-12-02')).ok).toBe(true);
        await rest(r);
        const v = await open(r);
        expect(v.current?.present.map((p) => p.name).sort()).toEqual(['Anna Berg', 'Bo Lund']);
        expect(v.current?.labels).toEqual([]);
        expect(r.names.counts().waiting).toBe(1);
        expect(c.journal().rec1.stage).toBe('kept-out');
        expect((await r.names.answer(idOf(1), 'named', named('Anna Berg'), v.basis)).ok).toBe(true);
        await rest(r);
        expect((await open(r)).current?.present.map((p) => p.name)).toEqual(['Anna Berg']);
    });

    const spelling = (r: PlaudRuntime, id: ReturnType<typeof idOf>): string[] | null => r.names.namesOf(r.names.phrasePeople(id)!);

    it('is kept by the import, and a list that cannot be saved does not stop it', async () => {
        const c = importer();
        const r = await go(c);
        const claim = { plaudId: 'rec9', kind: 'meeting' as const, kindSource: 'chosen' as const, notePath: '0 Inbox/N.md', audioPath: 'a.mp3', audioSha256: 'a'.repeat(64), planned: { present: [{ name: 'Anna Berg' }], recorded: '2026-12-02' } };
        const one = await r.processing.hooks()!.onImporting(claim);
        expect(one.ok && spelling(r, one.value.meetingId)).toEqual(['Anna Berg']);
        c.failWrites.when = (p) => p.includes('aio-people');
        expect((await r.processing.hooks()!.onImporting({ ...claim, plaudId: 'rec10' })).ok).toBe(true);
    });

    it('a split recording keeps the list it started with, also after a restart, until someone on it is removed', async () => {
        const c = importer({ azureSpeechMaxSpeakers: 4 });
        const entry = await seedMeeting(c, 1);
        const r = await go(c);
        await r.names.plan(idOf(1), [{ name: 'Mia Ström' }], '2026-12-02');
        const long = (r.processing as unknown as { transcribePorts(): TranscribePorts }).transcribePorts().long!;
        const made = await long.makeSnapshot(entry);
        expect(r.names.namesOf(made.phrasePeople!)).toEqual(['Mia Ström']);
        // The journal is in the settings file: no name of a kept person goes there.
        expect(JSON.stringify(made)).not.toContain('Mia');
        const split = newSplitRecord('op', 'x', 14400, planSplit(14400, diarizedLimit('default')), made);
        const back = decodeJournal(JSON.parse(JSON.stringify({ v: 1, entries: { rec1: { ...entry, split } } })));
        expect(back.status === 'ok' && back.journal.entries.rec1.split?.snapshot).toEqual(made);
        const bad = { ...made, phrasePeople: ['a name'] };
        expect(decodeJournal({ v: 1, entries: { rec1: { ...entry, split: { ...split, snapshot: bad } } } }).status).not.toBe('ok');
        // Someone new does not change a recording that is under way.
        await r.names.plan(idOf(2), [{ name: 'Bo Lund' }], '2026-12-02');
        expect(await long.snapshotAllowed(made)).toEqual({ ok: true, value: undefined });
        await r.names.removePerson(r.names.people(null).find((p) => p.name === 'Mia Ström')!.id);
        expect(await long.snapshotAllowed(made)).toEqual({ ok: false, error: 'plaud-process-split-settings-changed' });
        c.settings.meetingNamesFirst = false;
        // Turned off since: names of kept people are not sent any more.
        expect(await long.snapshotAllowed(made)).toEqual({ ok: false, error: 'plaud-process-split-settings-changed' });
        const off = await long.makeSnapshot(entry);
        expect('phrasePeople' in off).toBe(false);
    });

    it('spelling help: those who are there, then the kept people by name, then the older list, once each; off it is the older list', async () => {
        const c = importer({ meetingNameSpeakers: true, meetingKnownPeople: ['Zoe Ek', 'Anna Berg'] });
        await seedMeeting(c, 1);
        const r = await go(c);
        await r.names.plan(idOf(1), [{ name: 'Mia Ström' }, { name: 'Carl Dahl' }], '2026-12-02');
        await r.names.removePerson(r.names.people(null).find((p) => p.name === 'Carl Dahl')!.id);
        const list = phraseNamesWith(spelling(r, idOf(1))!, phraseNames(c.settings));
        expect(list).toEqual(['Mia Ström', 'Zoe Ek', 'Anna Berg']);
        expect(phraseNamesWith(spelling(r, idOf(2))!, phraseNames(c.settings))).toEqual(['Mia Ström', 'Zoe Ek', 'Anna Berg']);
        c.settings.meetingNamesFirst = false;
        expect(r.names.phrasePeople(idOf(1))).toBeNull();
        expect(phraseNamesWith([], Array.from({ length: 400 }, (_, i) => `Name ${i}`))).toHaveLength(250);
    });
});

describe('moving actions in a note that is kept out', () => {
    it('writes nothing', async () => {
        const { c, r } = await finished('names');
        const v = await open(r);
        const plan = r.names.planActions(v, speakers('Bo Lund', 'Anna Holm'), noChoices)!;
        expect((await r.names.answer(idOf(1), 'named', named('Bo Lund', 'Anna Holm'), v.basis)).ok).toBe(true);
        await rest(r);
        const was = note(c);
        c.settings.sweepExcludedFolders = [pathOf(c).split('/').slice(0, -1).join('/')];
        expect(await r.processing.moveActions(pathOf(c), plan)).toEqual({ ok: false, error: 'plaud-process-kept-out' });
        expect(note(c)).toBe(was);
    });
});

describe('moving actions of a meeting whose words are kept out', () => {
    it('writes nothing', async () => {
        const { c, r } = await finished('names');
        const v = await open(r);
        const plan = r.names.planActions(v, speakers('Bo Lund', 'Anna Holm'), noChoices)!;
        expect((await r.names.answer(idOf(1), 'named', named('Bo Lund', 'Anna Holm'), v.basis)).ok).toBe(true);
        await rest(r);
        const was = note(c);
        const transcript = c.files.get([...c.files.keys()].find((p) => p.includes('(transcript)'))!)!;
        c.settings.sweepExcludedTerms = [transcript.trim().split(/\s+/).at(-1)!.replace(/\W/g, '')];
        expect(await r.processing.moveActions(pathOf(c), plan)).toEqual({ ok: false, error: 'plaud-process-kept-out' });
        expect(note(c)).toBe(was);
    });
});
