// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { ok } from '../src/core/result';
import { parseAgendaAnswer } from '../src/services/meetingPipeline/meetingDocs/agenda';
import { listItems } from '../src/services/meetingPipeline/meetingDocs/listItems';
import { NOTE, signal, world } from './helpers/meetingDocWorld';

const DOC = { kind: 'pdf' as const, places: [{ n: 1, title: '', parts: [{ kind: 'text' as const, text: '1. Release scope\n• Confirm who signs off\n  the release.\n• Decide who may start the nightly job.' }] }], pictures: [], counts: { total: 1, empty: 0, hidden: 0, shortened: 0, charts: 0, diagrams: 0, unread: 0 }, hasNotes: false };
const TALK = [{ id: 'T1', at: 65, text: 'Maren will sign off the release, agreed.' }];
const answer = (points: unknown[]): string => JSON.stringify({ points });

describe('an agenda against the talk', () => {
    it('keeps only words the agenda has, in its own order, and states nothing without a place in the talk', () => {
        const r = parseAgendaAnswer(answer([
            { words: 'Decide who may start the nightly job', state: 'taken on', t: 'T9' },
            { words: 'confirm who signs off the release', state: 'taken on', t: 'T1' },
            { words: 'who signs off the release', state: 'settled', t: 'T1' },
            { words: 'Buy new laptops for everyone', state: 'settled', t: 'T1' },
            { words: 'Release scope', state: 'not discussed', t: '' },
        ]), TALK, DOC);
        expect(r).toEqual(ok({ leftOut: 1, points: [
            { words: 'Release scope', state: 'not-discussed' },
            { words: 'Confirm who signs off the release.', state: 'taken-on', said: { at: 65, text: TALK[0].text } },
            { words: 'Decide who may start the nightly job.', state: 'unsure' },
        ] }));
        expect(parseAgendaAnswer('no json', TALK, DOC)).toEqual({ ok: false, error: 'meeting-docs-find-failed' });
    });

    it('an item of the list that the answer passed over is shown as not clear; a heading is not', () => {
        const r = parseAgendaAnswer(answer([{ words: 'Confirm who signs off', state: 'settled', t: 'T1' }]), TALK, DOC);
        expect(r.ok && r.value.points.map((p) => [p.words, p.state])).toEqual([['Confirm who signs off', 'settled'], ['Decide who may start the nightly job.', 'unsure']]);
    });

    it('an answer without a usable point shows every item as not clear', () => {
        for (const points of [[], [{ words: 'Buy new laptops', state: 'settled', t: 'T1' }]]) {
            const r = parseAgendaAnswer(answer(points), TALK, DOC);
            expect(r.ok && r.value.points.map((p) => p.state)).toEqual(['unsure', 'unsure']);
        }
    });

    it('points of one word are points, but one word out of a longer line is not', () => {
        const doc = { ...DOC, places: [{ n: 1, title: '', parts: [{ kind: 'text' as const, text: '• Budget\n• Hiring\n• Sign the release' }] }] };
        const r = parseAgendaAnswer(answer([{ words: 'Budget', state: 'settled', t: 'T1' }, { words: 'release', state: 'settled', t: 'T1' }]), TALK, doc);
        expect(r).toMatchObject(ok({ leftOut: 1, points: [{ words: 'Budget', state: 'settled' }, { words: 'Hiring', state: 'unsure' }, { words: 'Sign the release', state: 'unsure' }] }));
    });

    it('only the line above an inner list is a heading, not its last item', () => {
        const doc = { ...DOC, places: [{ n: 1, title: '', parts: [{ kind: 'text' as const, text: '1. Finance\n• Approve budget\n2. Staffing\n• Confirm hiring' }] }] };
        const r = parseAgendaAnswer(answer([]), TALK, doc);
        expect(r.ok && r.value.points.map((p) => p.words)).toEqual(['Approve budget', 'Confirm hiring']);
    });

    it('the same words twice in the agenda stay two points, each with its own state', () => {
        const doc = { ...DOC, places: [{ n: 1, title: '', parts: [{ kind: 'text' as const, text: '• Confirm the date.\n• Confirm the date.' }] }] };
        const r = parseAgendaAnswer(answer([{ words: 'Confirm the date', state: 'settled', t: 'T1' }, { words: 'Confirm the date', state: 'not discussed' }]), TALK, doc);
        expect(r.ok && r.value.points.map((p) => p.state)).toEqual(['settled', 'not-discussed']);
    });

    it('never joins two points, and shows the signs as the agenda has them', () => {
        const doc = { ...DOC, kind: 'docx' as const, places: [{ n: 1, title: 'Agenda', parts: [{ kind: 'text' as const, text: 'Approve budget\nReview hiring\nMove the margin from -5 to +5' }] }] };
        const r = parseAgendaAnswer(answer([
            { words: 'budget review', state: 'settled', t: 'T1' },
            { words: 'Move the margin from +5 to -5', state: 'constructor', t: 'T1' },
        ]), TALK, doc);
        expect(r).toEqual(ok({ leftOut: 1, points: [{ words: 'Move the margin from -5 to +5', state: 'unsure' }] }));
    });

    it('joins a sentence that the page of a PDF broke, not a heading after a short line', () => {
        const text = '• Name the people who will check the criteria and those who will\nAPPROVE them, per area.\n• Pick a date\nPlatform team\n• Plan the move';
        const doc = { ...DOC, places: [{ n: 1, title: '', parts: [{ kind: 'text' as const, text }] }] };
        const r = parseAgendaAnswer(answer([{ words: 'those who will APPROVE them', state: 'settled', t: 'T1' }]), TALK, doc);
        expect(r.ok && r.value.points.map((p) => p.words)).toEqual(['those who will APPROVE them', 'Pick a date', 'Plan the move']);
        expect(listItems('• Pick a date\nPlatform team\n• Plan the move', true).map((i) => i.text)).toEqual(['Pick a date', 'Platform team', 'Plan the move']);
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
        // The note keeps the point that was not covered and one link; the states with their times are in the agenda's own file
        expect(note).toMatch(/\n- Start in 2027: not discussed\n\[\[Transcripts\/agenda \([0-9a-f]{6}\)\.md\|agenda \(1 slide\)\]\]\n/);
        expect(note).not.toMatch(/Phased rollout|Settled|Compared|compared|Read by AI|Not read/);
        const own = [...w.state.files.entries()].find(([path]) => path.startsWith('Transcripts/agenda ('))?.[1] ?? '';
        expect(own).toMatch(/\*\*Settled\*\*\n\n- Phased rollout option \(\d\d:\d\d\)\n\n\*\*Not discussed\*\*\n\n- Start in 2027\n/);
        expect(own).toContain('Not read: 1 picture or chart.');
        const opened = await w.service.open(NOTE);
        expect(opened.ok && opened.value.sources).toMatchObject([{ name: 'agenda (1 slide)', changed: false }]);
    });
});
