/** What Google Tasks said is done stays in the actions record: safe for older plugin versions and older records, and nothing with the switch off. */
import { describe, it, expect } from 'vitest';
import { uuid } from './helpers/seriesWorld';
import { decodeLedger, rememberRemote } from '../src/services/meetingPipeline/meetingActionsLedger';
import { MeetingActionsService } from '../src/services/meetingPipeline/meetingActionsService';

const KEY = `${uuid(2)}#aio-aaaaaa`;
const rev = (over: object = {}) => ({ rev: 1, fingerprint: 'f'.repeat(64), text: 'Order plants', decision: 'send', state: 'sent', kind: 'next_action', exportId: 't1', at: 'x', ...over });
const record = (over: object = {}) => ({ v: 1, lastSeq: 1, quarantine: [], entries: { [KEY]: { revisions: [rev(over)] } } });
const decoded = (raw: unknown) => { const r = decodeLedger(raw); if (r.status !== 'ok') throw new Error(r.reason); return r.ledger; };
const doneOf = (l: { entries: Record<string, { revisions: Array<{ done?: true }> }> }) => l.entries[KEY].revisions[0].done;
const status = (s?: string) => new Map([['t1', s]]);

describe('the field', () => {
    it('is read back; a record without it, or with something else in it, reads as before', () => {
        expect(doneOf(decoded(record({ done: true })))).toBe(true);
        for (const over of [{}, { done: 'yes' }, { done: 1 }, { done: null }]) expect(JSON.stringify(decoded(record(over)))).toBe(JSON.stringify(decoded(record())));
    });
    it('the fields an older version knows are the same with and without it, and the version number stays', () => {
        const l = decoded(record({ done: true }));
        delete l.entries[KEY].revisions[0].done;
        expect(JSON.stringify(l)).toBe(JSON.stringify(decoded(record())));
        expect(l.v).toBe(1);
    });
    it('completed sets it, open again clears it, deleted or unknown changes nothing', () => {
        const set = rememberRemote(decoded(record()), status('completed'));
        expect(doneOf(set)).toBe(true);
        for (const s of ['deleted', undefined]) { expect(doneOf(rememberRemote(set, status(s)))).toBe(true); expect(doneOf(rememberRemote(decoded(record()), status(s)))).toBeUndefined(); }
        expect(doneOf(rememberRemote(set, new Map()))).toBe(true);
        expect(doneOf(rememberRemote(set, status('needsAction')))).toBeUndefined();
        expect(doneOf(rememberRemote(decoded(record({ state: 'queued' })), status('completed')))).toBeUndefined();
    });
});

describe('when it is kept', () => {
    function world(over: Record<string, unknown> = {}) {
        let data: Record<string, unknown> = { 'meeting-actions': record() };
        let reads = 0; let saves = 0;
        const approvals = [{ runId: 'r', tasks: [{ id: 't1', source: 'meeting-action', meetingId: uuid(2), blockId: 'aio-aaaaaa', state: 'exported', remoteStatus: 'completed' }] }];
        const settings = { meetingActionsDeviceId: 'aaaa0000-0000', weeklyRhythm: true, featureFlags: { 'inbox-sweep': true }, sweepApprovals: approvals, ...over };
        const plugin = {
            settings, manifest: { dir: 'plugin' },
            loadData: async () => { reads++; return JSON.parse(JSON.stringify(data)) as unknown; },
            saveData: async (d: Record<string, unknown>) => { saves++; data = JSON.parse(JSON.stringify(d)) as Record<string, unknown>; },
            app: { loadLocalStorage: () => 'aaaa0000-0000', saveLocalStorage: () => undefined, vault: { adapter: { exists: async () => false } } },
        };
        return { service: new MeetingActionsService(plugin as never), approvals, stored: () => decoded(data['meeting-actions']), put: (r: unknown) => { data['meeting-actions'] = r; }, counts: () => [reads, saves] };
    }
    it('saved once, and it stays when the approval is gone', async () => {
        const { service, approvals, stored, counts } = world();
        expect((await service.rememberDone()).ok).toBe(true);
        expect(doneOf(stored())).toBe(true);
        const [, saves] = counts();
        approvals.length = 0;
        expect((await service.rememberDone()).ok).toBe(true);
        expect([doneOf(stored()), counts()[1]]).toEqual([true, saves]);
    });
    it('off, or not the reviewing computer: the record is neither read nor written', async () => {
        for (const over of [{ weeklyRhythm: false }, { meetingActionsDeviceId: 'bbbb0000-0000' }]) {
            const { service, counts } = world(over);
            expect((await service.rememberDone()).ok).toBe(true);
            expect(counts()).toEqual([0, 0]);
        }
    });
    it('an older version saved the record without the field: nothing breaks, and it is learned again', async () => {
        const { service, stored, put } = world();
        await service.rememberDone();
        put(record());
        // The next change sees the other version's record and takes it; the one after that keeps the mark again
        const l = service.store.get(); l.lastSeq++;
        expect((await service.store.save(l, null)).ok).toBe(false);
        expect((await service.rememberDone()).ok).toBe(true);
        expect(doneOf(stored())).toBe(true);
    });
});
