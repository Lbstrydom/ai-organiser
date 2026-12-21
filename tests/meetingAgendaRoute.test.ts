// @vitest-environment happy-dom
/**
 * One route for the agenda: an agenda named with the meeting (`aio-agenda`) gives the same Agenda check lines as one compared in the
 * documents window. The points' states come from the meeting's own reading (`meetingAgendaPoints`), and the part is written by
 * `agendaFromMeeting` under the rules of every other part (own file first, checksum, a hand-edited part is never replaced). Invented content.
 */
import { describe, expect, it } from 'vitest';
import { ok } from '../src/core/result';
import { meetingAgendaPoints, ALL_COVERED, type AgendaForCheck } from '../src/services/meetingPipeline/meetingDocs/agendaCheck';
import type { AgendaPoint } from '../src/services/meetingPipeline/meetingDocs/agenda';
import { NOTE, signal, world } from './helpers/meetingDocWorld';

describe('what became of each point, from the reading', () => {
    it('takes the strongest item tied to a point, and calls a point nothing names not clear', () => {
        const points = meetingAgendaPoints(['Hedge order', 'Party place', 'Lantern budget', 'Neighbour news', 'Parking'], [
            { kind: 'action', agenda: 1 },
            { kind: 'question', agenda: 2 }, { kind: 'decision', agenda: 2 },
            { kind: 'later', agenda: 3 }, { kind: 'inform-point', agenda: 3 },
            { kind: 'inform-point', agenda: 4 },
            { kind: 'risk' }, { kind: 'decision', agenda: 9 },
        ]);
        expect(points).toEqual([
            { words: 'Hedge order', state: 'taken-on' },
            { words: 'Party place', state: 'settled' },
            { words: 'Lantern budget', state: 'open' },
            { words: 'Neighbour news', state: 'settled' },
            { words: 'Parking', state: 'unsure' },
        ]);
    });
    it('calls a point with a risk tied to it not agreed: it was discussed and the risk is not resolved', () => {
        const points = meetingAgendaPoints(['Marquee', 'Hedge order', 'Pond'], [
            { kind: 'risk', agenda: 1 }, { kind: 'inform-point', agenda: 1 },
            { kind: 'risk', agenda: 2 }, { kind: 'decision', agenda: 2 },
            { kind: 'inform-point', agenda: 3 },
        ]);
        expect(points).toEqual([
            { words: 'Marquee', state: 'open' }, { words: 'Hedge order', state: 'settled' }, { words: 'Pond', state: 'settled' },
        ]);
    });
});

describe('an agenda named with the meeting, written into the Agenda check', () => {
    const POINTS: AgendaPoint[] = [
        { words: 'Hedge order', state: 'taken-on' },
        { words: 'Lantern budget', state: 'open' },
        { words: 'Parking', state: 'unsure' },
        { words: 'Pond repair', state: 'not-discussed' },
    ];
    /** What a reading made of the agenda: the points, with the read of the file they came from */
    const checkOf = async (w: Awaited<ReturnType<typeof world>>, points: AgendaPoint[]): Promise<AgendaForCheck> => {
        const read = await w.service.readAgenda('Docs/plan.pptx', signal());
        if (!read.ok) throw new Error(read.error);
        expect(read.value.source).toMatchObject({ path: 'Docs/plan.pptx', name: 'plan.pptx', pages: 1 });
        return { source: read.value.source, points };
    };

    it('gets one line per point not covered and a link to its own file, once, in the Agenda check', async () => {
        const w = await world({ functions: () => true });
        expect(await w.service.agendaFromMeeting(NOTE, await checkOf(w, POINTS), signal())).toEqual(ok(undefined));
        const note = w.state.files.get(NOTE) ?? '';
        expect(note.match(/^## Agenda check$/gm)).toHaveLength(1);
        expect(note).not.toMatch(/^## Agenda$/m);
        expect(note).toContain('- Lantern budget: not agreed\n- Parking: not clear\n- Pond repair: not discussed\n');
        expect(note).not.toContain('Hedge order');
        const file = /\[\[(Transcripts\/plan \([0-9a-f]{6}\)\.md)\|plan \(1 slide\)\]\]/.exec(note)?.[1] ?? '';
        expect(file).not.toBe('');
        const own = w.state.files.get(file) ?? '';
        expect(own).toContain('Source: [[Docs/plan.pptx]]');
        expect(own).toContain('**Someone will do it**\n\n- Hedge order');
        // A second remake replaces the part, never adds one
        expect(await w.service.agendaFromMeeting(NOTE, await checkOf(w, POINTS.slice(0, 2)), signal())).toEqual(ok(undefined));
        const again = w.state.files.get(NOTE) ?? '';
        expect(again.match(/aio:meeting-doc v=1/g)).toHaveLength(1);
        expect(again).not.toContain('Parking');
    });

    it('leaves out a point that Still open says in the same words, and says all were covered when every point was', async () => {
        const w = await world({ functions: () => true });
        w.state.files.set(NOTE, `${w.state.files.get(NOTE) ?? ''}\n## Still open\n\n- Lantern budget\n`);
        expect((await w.service.agendaFromMeeting(NOTE, await checkOf(w, POINTS.slice(0, 2)), signal())).ok).toBe(true);
        expect(w.state.files.get(NOTE)).not.toContain('Lantern budget: not agreed');
        expect((await w.service.agendaFromMeeting(NOTE, await checkOf(w, [{ words: 'Hedge order', state: 'settled' }]), signal())).ok).toBe(true);
        expect(w.state.files.get(NOTE)).toContain(`\n${ALL_COVERED}\n`);
    });

    it('never says all points were covered while a risk on one is not resolved', async () => {
        const w = await world({ functions: () => true });
        const points = meetingAgendaPoints(['Hedge order', 'Marquee'], [{ kind: 'decision', agenda: 1 }, { kind: 'risk', agenda: 2 }]);
        expect((await w.service.agendaFromMeeting(NOTE, await checkOf(w, points), signal())).ok).toBe(true);
        const note = w.state.files.get(NOTE) ?? '';
        expect(note).toContain('- Marquee: not agreed\n');
        expect(note).not.toContain(ALL_COVERED);
    });

    it('never replaces a part the person changed, and writes nothing while the documents are off', async () => {
        const w = await world({ functions: () => true });
        expect((await w.service.agendaFromMeeting(NOTE, await checkOf(w, POINTS), signal())).ok).toBe(true);
        const edited = (w.state.files.get(NOTE) ?? '').replace('- Parking: not clear', '- Parking: settled by email');
        w.state.files.set(NOTE, edited);
        expect(await w.service.agendaFromMeeting(NOTE, await checkOf(w, POINTS), signal())).toMatchObject({ ok: false, error: 'meeting-docs-block-changed' });
        expect(w.state.files.get(NOTE)).toBe(edited);
        const off = await world({ functions: () => true, enabled: () => false });
        const before = off.state.files.get(NOTE);
        expect(await off.service.agendaFromMeeting(NOTE, await checkOf(w, POINTS), signal())).toEqual(ok(undefined));
        expect(off.state.files.get(NOTE)).toBe(before);
    });

    it('is kept out like every file named with the meeting', async () => {
        const w = await world({ functions: () => true });
        const before = w.state.files.get(NOTE);
        const check = await checkOf(w, POINTS);
        w.state.protectedFolders = ['Docs'];
        expect(await w.service.agendaFromMeeting(NOTE, check, signal())).toMatchObject({ ok: false });
        expect(w.state.files.get(NOTE)).toBe(before);
    });

    it('writes nothing when the agenda is no longer the file the points were made from', async () => {
        const w = await world({ functions: () => true });
        const before = w.state.files.get(NOTE);
        const check = await checkOf(w, POINTS);
        const changed = { ...check, source: { ...check.source, sha256: '0'.repeat(64) } };
        expect(await w.service.agendaFromMeeting(NOTE, changed, signal())).toEqual({ ok: false, error: 'meeting-agenda-changed' });
        expect(w.state.files.get(NOTE)).toBe(before);
        expect([...w.state.files.keys()].filter((p) => p.includes('plan ('))).toEqual([]);
    });
});
