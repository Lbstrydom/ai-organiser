import { describe, it, expect } from 'vitest';
import { SeriesWorld, uuid } from './helpers/seriesWorld';
import { canTakeOff, openFromLastTime, putBack, takeOff } from '../src/services/rhythm/lastTime';
import { openCount, type OpenList } from '../src/services/rhythm/openPoints';
import { actionFingerprint } from '../src/services/meetingPipeline/meetingActions';
import { MeetingActionsService } from '../src/services/meetingPipeline/meetingActionsService';

const NOW = new Date('2026-12-16T12:00:00').getTime();
const SAME = `aio-same-meeting: ${uuid(1)}`;
const NINA = ['### Nina', '', '- [ ] Order plants ^aio-aaaaaa', '- [ ] Call the shop ^aio-bbbbbb'];
function world(over: Record<string, unknown> = {}) {
    const w = new SeriesWorld();
    w.note('Old.md', { id: 1, day: '2026-12-09', open: ['Risk: The permit may slip'] });
    w.note('New.md', { id: 2, day: '2026-12-16', props: SAME, open: ['Who pays for the water'], actions: NINA });
    const p = w.make(over);
    return { w, p, plugin: p as never };
}
const get = async (plugin: never, path = 'New.md'): Promise<OpenList> => { const r = await openFromLastTime(plugin, path, NOW); if (!r.ok || !r.value) throw new Error(JSON.stringify(r)); return r.value; };
const rev = async (text: string, state: string, over: object = {}) => ({ rev: 1, text, at: 'x', kind: 'next_action', decision: state === 'dismissed' ? 'dismiss' : 'send', state, fingerprint: await actionFingerprint({ text, heading: 'Nina', ownerKind: 'other' }, 'next_action', false), ...over });
const ledger = (entries: Record<string, unknown>) => ({ v: 1, lastSeq: 1, quarantine: [], entries: Object.fromEntries(Object.entries(entries).map(([k, r]) => [`${uuid(2)}#${k}`, { revisions: [r] }])) });

describe('the list of a series', () => {
    it('is the same from every note of the series, reads and never writes', async () => {
        const { w, plugin } = world();
        w.note('Next.md', { id: 3, day: '2026-12-23', props: SAME, open: ['Not said yet'] });
        const before = new Map(w.disk);
        const l = await get(plugin);
        expect(l.last.path).toBe('New.md');
        expect([l.rows.length, l.earlier.length]).toEqual([3, 1]);
        for (const p of ['Old.md', 'Next.md']) expect(await get(plugin, p)).toEqual(l);
        expect(w.disk).toEqual(before);
    });
    it('off, or alone, or all still to come: no list, and off reads nothing', async () => {
        const { w, plugin } = world({ weeklyRhythm: false });
        expect(await openFromLastTime(plugin, 'New.md', NOW)).toEqual({ ok: true, value: null });
        expect(w.metaReads).toBe(0);
        const one = new SeriesWorld(); one.note('A.md', { id: 1, day: '2026-12-09' });
        expect(await openFromLastTime(one.make() as never, 'A.md', NOW)).toEqual({ ok: true, value: null });
        expect(await openFromLastTime(world().plugin, 'New.md', new Date('2026-12-01').getTime())).toEqual({ ok: true, value: null });
    });
    it('ten notes before the last are read, and the list says from which day', async () => {
        const w = new SeriesWorld();
        for (let i = 1; i <= 13; i++) w.note(`N${i}.md`, { id: i, day: `2026-11-${String(i + 10)}`, ...(i > 1 ? { props: SAME } : {}), open: [`matter${i} thing${i}`] });
        const l = await get(w.make() as never, 'N1.md');
        expect([l.rows.length, l.earlier.length, l.since]).toEqual([1, 10, '2026-11-13']);
    });
    it('an earlier note that cannot be read is named; without the last one there is no list', async () => {
        const { p, plugin } = world();
        const read = p.app.vault.read;
        p.app.vault.read = async (f) => { if (f.path === 'Old.md') throw new Error('gone'); return read(f); };
        expect(await get(plugin)).toMatchObject({ unread: ['Old'], earlier: [] });
        p.app.vault.read = async () => { throw new Error('gone'); };
        expect(await openFromLastTime(plugin, 'New.md', NOW)).toEqual({ ok: false, error: 'last-meeting-unreadable' });
    });
});

describe('what the record and the report say of an action', () => {
    const withService = (over: Record<string, unknown> = {}) => { const all = world({ meetingActionsDeviceId: '', meetingMyNames: [], sweepReportPath: 'Report.md', ...over }); Object.assign(all.p, { manifest: { dir: 'x' }, plaudImport: { actions: new MeetingActionsService(all.plugin) } }); return all; };
    const texts = async (plugin: never) => (await get(plugin)).rows.filter((r) => r.kind === 'action').map((r) => [r.text, r.sent]);
    it('dismissed for exactly this line is gone; an edited line is open again', async () => {
        const { w, plugin } = withService();
        w.ledger = ledger({ 'aio-aaaaaa': await rev('Order plants', 'dismissed'), 'aio-bbbbbb': await rev('Call the old shop', 'dismissed') });
        expect(await texts(plugin)).toEqual([['Call the shop', false]]);
    });
    it('sent and open in Google stays and says so; done there, or ticked in the report, is gone; deleted there is open', async () => {
        const task = (id: string, remoteStatus?: string) => ({ id, ...(remoteStatus ? { remoteStatus } : {}) });
        const { w, p, plugin } = withService();
        w.ledger = ledger({ 'aio-aaaaaa': await rev('Order plants', 'sent', { exportId: 't1' }), 'aio-bbbbbb': await rev('Call the shop', 'sent', { exportId: 't2' }) });
        expect(await texts(plugin)).toEqual([['Order plants', true], ['Call the shop', true]]);
        (p.settings as Record<string, unknown>).sweepApprovals = [{ tasks: [task('t1', 'completed'), task('t2', 'deleted')] }];
        expect(await texts(plugin)).toEqual([['Call the shop', false]]);
    });
    it('on its way to Google Tasks counts for exactly this line: an edited one is open and says nothing of it', async () => {
        const { w, plugin } = withService();
        w.ledger = ledger({ 'aio-aaaaaa': await rev('Order plants', 'queued', { exportId: 't1' }), 'aio-bbbbbb': await rev('Call the old shop', 'queued', { exportId: 't2' }) });
        expect(await texts(plugin)).toEqual([['Order plants', true], ['Call the shop', false]]);
    });
    it('a record that cannot be read leaves everything on the list, and says so', async () => {
        const { w, plugin } = withService();
        w.ledger = { v: 99 };
        expect(await texts(plugin)).toHaveLength(2);
        expect((await get(plugin)).decisionsUnknown).toBe(true);
    });
    it('a block id on two lines says of neither which one was decided on', async () => {
        const { w, plugin } = withService();
        w.note('New.md', { id: 2, day: '2026-12-16', props: SAME, actions: ['### Nina', '', '- [ ] Order plants ^aio-aaaaaa', '- [ ] Order seeds ^aio-aaaaaa'] });
        w.ledger = ledger({ 'aio-aaaaaa': await rev('Order plants', 'dismissed') });
        expect(await texts(plugin)).toHaveLength(2);
    });
});

describe('taking off and putting back', () => {
    it('one property of the one note, and back to the very same text', async () => {
        const { w, plugin } = world();
        const before = new Map(w.disk);
        const l = await get(plugin);
        expect((await takeOff(plugin, l.rows[0])).ok).toBe(true);
        expect(w.disk.get('New.md')).toBe(before.get('New.md')!.replace('\n---\n\n', `\naio-taken-off:\n  - ${l.rows[0].key}\n---\n\n`));
        expect(w.disk.get('Old.md')).toBe(before.get('Old.md'));
        const after = await get(plugin);
        expect([openCount(after), after.takenOff.length]).toEqual([3, 1]);
        expect((await putBack(plugin, after.takenOff[0])).ok).toBe(true);
        expect(w.disk).toEqual(before);
    });
    it('the older rows drawn under it go with it, and both places at once keep both', async () => {
        const { w, plugin } = world();
        w.note('Old.md', { id: 1, day: '2026-12-09', open: ['Risk: Who pays for the water'] });
        const l = await get(plugin);
        expect(l.rows[0].older).toHaveLength(1);
        await Promise.all([takeOff(plugin, l.rows[0]), takeOff(plugin, l.rows[1])]);
        const after = await get(plugin);
        expect([openCount(after), after.earlier.length]).toEqual([1, 0]);
    });
    it('a note in a protected folder has no button and is not written', async () => {
        const { w, plugin } = world({ protectedFolders: ['Safe'] });
        const text = w.note('Safe/S.md', { id: 5, day: '2026-12-10', props: SAME, open: ['The fence leans over'] });
        const row = (await get(plugin)).earlier.find((r) => r.from.path === 'Safe/S.md')!;
        expect(canTakeOff(plugin, row)).toBe(false);
        expect(await takeOff(plugin, row)).toEqual({ ok: false, error: 'protected-path' });
        expect(w.disk.get('Safe/S.md')).toBe(text);
    });
    it('putting back writes nothing while a note of the series cannot be read: it may hold the row too', async () => {
        const { w, p, plugin } = world();
        await takeOff(plugin, (await get(plugin)).rows[0]);
        const row = (await get(plugin)).takenOff[0];
        const before = new Map(w.disk);
        const read = p.app.vault.read;
        p.app.vault.read = async (f) => { if (f.path === 'Old.md') throw new Error('gone'); return read(f); };
        expect(await putBack(plugin, row)).toEqual({ ok: false, error: 'series-note-unreadable' });
        expect(w.disk).toEqual(before);
    });
    it('a failed write says so and changes nothing', async () => {
        const { w, plugin } = world();
        const l = await get(plugin);
        w.failProcess = true;
        expect((await takeOff(plugin, l.rows[0])).ok).toBe(false);
        w.failProcess = false;
        expect(openCount(await get(plugin))).toBe(4);
    });
});
