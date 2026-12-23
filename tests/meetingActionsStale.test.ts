/** Two review windows: what was decided in one is not acted on from the other. */
import { describe, expect, it } from 'vitest';
import { STATUS_CHANGED, type Selection } from '../src/services/meetingPipeline/meetingActionsService';
import { decodeLedger } from '../src/services/meetingPipeline/meetingActionsLedger';
import { ChoiceWorld, MEETING_PATH, meetingText } from './helpers/choiceWorld';

async function world() {
    const w = new ChoiceWorld();
    const { service } = w.build({});
    const read = async () => { const o = await service.open(); if (!o.ok) throw new Error(o.error); return o.value.meetings[0]; };
    /** As one window has it: the rows as they were when it read them */
    const window = async () => { const meeting = await read(); return (text: string): Selection => ({ meeting, row: meeting.rows.find((r) => r.line.text.startsWith(text))! }); };
    const tasks = () => w.settings.sweepApprovals.flatMap((a) => a.tasks);
    const record = () => { const r = decodeLedger(w.data['meeting-actions']); if (r.status !== 'ok') throw new Error(r.reason); return r.ledger; };
    const states = () => Object.values(record().entries).map((e) => e.revisions.map((r) => r.state).join('>'));
    return { w, service, window, tasks, states };
}

describe('a second review window', () => {
    it.each(['dismiss', 'not-mine'] as const)('does not send what the first one settled (%s)', async (decision) => {
        const h = await world();
        const [first, second] = [await h.window(), await h.window()];
        expect((await h.service.settle([first('Run')], decision)).ok).toBe(true);
        expect(await h.service.send([second('Run')], '2027-01-05')).toEqual({ ok: false, error: STATUS_CHANGED });
        expect(h.tasks()).toEqual([]);
    });

    it.each(['dismiss', 'not-mine'] as const)('does not settle what the first one sent (%s)', async (decision) => {
        const h = await world();
        const [first, second] = [await h.window(), await h.window()];
        expect((await h.service.send([first('Run')], '2027-01-05')).ok).toBe(true);
        const before = h.states();
        expect(await h.service.settle([second('Run')], decision)).toEqual({ ok: false, error: STATUS_CHANGED });
        expect(h.states()).toEqual(before);
    });

    it('does not turn a dismissed action into "not mine", and nothing else of that press is written', async () => {
        const h = await world();
        const [first, second] = [await h.window(), await h.window()];
        expect((await h.service.settle([first('Run')], 'dismiss')).ok).toBe(true);
        expect(await h.service.settle([second('Book'), second('Run')], 'not-mine')).toEqual({ ok: false, error: STATUS_CHANGED });
        expect(h.states()).toEqual(['dismissed']);
    });

    it('cannot act twice on an action whose words changed after it was decided', async () => {
        const h = await world();
        const early = await h.window();
        await h.service.settle([early('Run')], 'dismiss');
        h.w.add(MEETING_PATH, meetingText().replace('Run', 'Run again'));
        const [first, second] = [await h.window(), await h.window()];
        expect(second('Run again').row.state).toBe('changed');
        expect((await h.service.settle([first('Run again')], 'dismiss')).ok).toBe(true);
        expect(await h.service.send([second('Run again')], '2027-01-05')).toEqual({ ok: false, error: STATUS_CHANGED });
        expect(h.tasks()).toEqual([]);
    });

    it('still acts on what nobody touched, and after its own Undo', async () => {
        const h = await world();
        const row = await h.window();
        const done = await h.service.dismissForRaise(row('Run'));
        if (!done.ok) throw new Error(done.error);
        expect((await h.service.undoRaise(row('Run'), done.value)).ok).toBe(true);
        const again = await h.window();
        expect(await h.service.send([again('Run'), again('Book')], '2027-01-05')).toMatchObject({ ok: true, value: { sent: 2 } });
    });
});
