// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { ok } from '../src/core/result';
import { parseAgendaAnswer } from '../src/services/meetingPipeline/meetingDocs/agenda';
import { NOTE, signal, world } from './helpers/meetingDocWorld';

const DOC = { kind: 'pdf' as const, places: [{ n: 1, title: '', parts: [{ kind: 'text' as const, text: '1. Release scope\n• Confirm who signs off\n  the release.\n• Decide who may start the nightly job.' }] }], pictures: [], counts: { total: 1, empty: 0, hidden: 0, shortened: 0, charts: 0, diagrams: 0, unread: 0 }, hasNotes: false };
const TALK = [{ id: 'T1', at: 65, text: 'Maren will sign off the release, agreed.' }];
const answer = (points: unknown[]): string => JSON.stringify({ points });

describe('an agenda against the talk', () => {
    it('keeps only words the agenda has, and states nothing without a place in the talk', () => {
        const r = parseAgendaAnswer(answer([
            { words: 'Confirm who signs off the release', state: 'settled', t: 'T1' },
            { words: 'Decide who may start the nightly job', state: 'open', t: 'T9' },
            { words: 'Buy new laptops for everyone', state: 'settled', t: 'T1' },
            { words: 'who signs off the release', state: 'taken on', t: 'T1' },
            { words: 'may start the nightly job', state: 'taken on', t: '' },
            { words: 'Release scope', state: 'not discussed', t: '' },
            { words: 'release scope', state: 'settled', t: 'T1' },
        ]), TALK, DOC);
        expect(r).toEqual(ok({ leftOut: 1, points: [
            { words: 'Confirm who signs off the release', state: 'settled', said: { at: 65, text: TALK[0].text } },
            { words: 'Decide who may start the nightly job', state: 'unsure' },
            { words: 'who signs off the release', state: 'taken-on', said: { at: 65, text: TALK[0].text } },
            { words: 'may start the nightly job', state: 'unsure' },
            { words: 'Release scope', state: 'not-discussed' },
        ] }));
        expect(parseAgendaAnswer('no json', TALK, DOC)).toEqual({ ok: false, error: 'meeting-docs-find-failed' });
    });

    it('asks once with the whole talk, copies no extracts, and writes the points by state', async () => {
        const w = await world();
        expect((await w.service.open(NOTE)).ok).toBe(true);
        const picked = await w.service.read({ vaultPath: 'Docs/agenda.pptx' }, { notes: false, hidden: false });
        if (!picked.ok) throw new Error(picked.error);
        const run = w.service.confirm([{ picked: picked.value, pictures: true, agenda: true }]);
        if (!run.ok) throw new Error(run.error);
        expect(run.value.preview).toMatchObject({ requests: 1, transcriptSends: 1, files: [{ agenda: true, pictures: 0 }] });
        w.state.reply = answer([{ words: 'Phased rollout option', state: 'settled', t: 'T1' }, { words: 'Start in 2027', state: 'not discussed', t: '' }]);
        const found = await w.service.find(run.value, signal(), () => {});
        expect(found.ok && [found.value.links, found.value.agendas?.[0].points.map((p) => p.state)]).toEqual([[], ['settled', 'not-discussed']]);
        expect([w.state.texts.length, w.state.pictures]).toEqual([1, 0]);
        expect(await w.service.add(run.value, [], {}, [], [0])).toEqual(ok({ added: 0 }));
        const note = w.state.files.get(NOTE) ?? '';
        expect(note).toContain('[!aio-document] Settled (1)');
        expect(note).toContain('> - Phased rollout option (at ');
        expect(note).toContain('[!aio-document] Not discussed (1)\n> - Start in 2027');
        const opened = await w.service.open(NOTE);
        expect(opened.ok && opened.value.sources).toMatchObject([{ name: 'agenda.pptx', changed: false }]);
    });
});
