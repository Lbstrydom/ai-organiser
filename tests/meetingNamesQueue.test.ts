/**
 * "Ask who was there" through the real runtimes on one or two simulated computers: what waits, what lets it go on, what reaches the prompts
 * and the note, and what a stop at any step leaves behind. All names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...(await orig<object>()), noticeWithAction: vi.fn() }));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { ok } from '../src/core/result';
import type { AnswerValue, NamesView } from '../src/services/meetingPipeline/people/meetingNamesService';
import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { renderTranscriptFile, type TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { noticeWithAction } from '../src/utils/noticeUtils';
import { parseMeetingDocument } from '../src/services/meetingPipeline/meetingDocument';
import { TWO_SPEAKERS, computer, copy, isPeople, launch, model, owner, peopleOf, resetModel, rest, review, seedMeeting, stubWindow, type Computer, importer, launcher } from './helpers/meetingNamesWorld';
import { idOf } from './helpers/testUtils';

const TEAMS: TranscriptLine[] = [{ at: 0, speaker: 'Maria Lind', text: 'We start with the budget.' }, { at: 8, speaker: 'Peter Holm', text: 'I send the figures.' }];
// The first test also loads the whole pipeline
vi.setConfig({ testTimeout: 30_000 });

const running: PlaudRuntime[] = [];
const go = launcher(running);
const note = (c: Computer, n: number): string => [...c.files].find(([p, t]) => !p.includes('transcript') && t.includes(`aio-meeting-id: ${idOf(n)}`))![1];
const open = async (r: PlaudRuntime, n: number): Promise<NamesView> => { const v = await r.names.open(idOf(n)); if (!v.ok) throw new Error(v.error); return v.value; };
const named = (one: string, two?: string, extra: string[] = []): AnswerValue => ({
    labels: [{ label: 'Speaker 1', person: { name: one } }, ...(two ? [{ label: 'Speaker 2', person: { name: two } }] : [])], present: extra.map((name) => ({ name })),
});
const NOBODY: AnswerValue = { present: [], labels: [] };
type Given = Awaited<ReturnType<PlaudRuntime['names']['answer']>>;
const confirm = async (r: PlaudRuntime, n: number, v: AnswerValue): Promise<Given> => { const res = await r.names.answer(idOf(n), 'named', v, (await open(r, n)).basis); await rest(r); return res; };
const skip = async (r: PlaudRuntime, n: number): Promise<Given> => { const res = await r.names.answer(idOf(n), 'labels', NOBODY, (await open(r, n)).basis); await rest(r); return res; };
const stage = (c: Computer, n: number): string => { const e = c.journal()[`rec${n}`]; return `${e.stage}${e.code ? `:${e.code}` : ''}`; };
const HELD = 'kept-out:meeting-names-waiting';
const WAITING = { stage: 'kept-out', code: 'meeting-names-waiting' } as const;
const heading = (text: string, name: string): string => new RegExp(`### ${name}\\n([\\s\\S]*?)(?=\\n#|$)`).exec(text)?.[1] ?? '';
const receipts = async (c: Computer): Promise<string[]> => (await c.plugin.app.vault.adapter.list('.obsidian/plugins/x/plaud-processing')).files.filter((f) => f.endsWith('.receipt.json'));

let win: { focus(): void };
beforeEach(() => { resetModel(); review.answer = 'accept'; win = stubWindow(); vi.mocked(noticeWithAction).mockClear(); });
afterEach(() => { for (const r of running.splice(0)) r.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the wait', () => {
    it('holds a meeting with nameless speakers without a provider call, and nothing but an answer moves it', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        let r = await go(c);
        expect(stage(c, 1)).toBe(HELD);
        for (let i = 0; i < 5; i++) { r.stop(); r = await go(c); }
        vi.useFakeTimers({ now: Date.parse('2028-01-20T10:00:00Z'), toFake: ['Date'] });
        for (let i = 0; i < 50; i++) r.processing.pump();
        c.settings.meetingNamesFirst = false;
        r.afterSave();
        await rest(r);
        expect(stage(c, 1)).toBe(HELD);
        expect(c.journal().rec1.attempts).toBe(0);
        expect((await r.processing.retry('rec1')).ok).toBe(false);
        expect(model.calls).toEqual({ prompts: [], suggestHints: [], minutes: [] });
        expect(r.names.counts()).toEqual({ waiting: 1, toCheck: 0 });
        // The menu of that note starts with it, and of no other note
        const [row] = r.names.list();
        expect([row.notePath !== '', r.names.namesWaitFor(row.notePath ?? ''), r.names.namesWaitFor('Other.md')]).toEqual([true, true, false]);
        expect(note(c, 1)).not.toContain('At a glance');
    });

    it('is not made by Regenerate either, and nothing is sent', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        expect(stage(c, 1)).toBe(HELD);
        expect(await r.processing.regenerate(c.journal().rec1.notePath)).toEqual({ ok: false, error: 'meeting-names-waiting' });
        await rest(r);
        expect(stage(c, 1)).toBe(HELD);
        expect(model.calls).toEqual({ prompts: [], suggestHints: [], minutes: [] });
    });
    it('blocks none of the others: named platforms, voice notes and later recordings go on', async () => {
        const c = importer();
        for (let n = 1; n <= 5; n++) await seedMeeting(c, n, n === 5 ? [...TWO_SPEAKERS, { at: 12_000, speaker: 'Speaker 1', text: 'Still here.' }] : TWO_SPEAKERS);
        await seedMeeting(c, 6, TEAMS);
        await seedMeeting(c, 7, [{ at: 0, speaker: 'Speaker 1', text: 'A memo to myself.' }], { kind: 'voice', kindSource: 'chosen' });
        await go(c);
        expect([1, 2, 3, 4, 5].map((n) => stage(c, n))).toEqual(Array(5).fill(HELD));
        expect([6, 7].map((n) => stage(c, n))).toEqual(['written', 'written']);
    });

    it('waits too when a recording has no speaker labels, and then asks only who was there', async () => {
        const c = importer();
        await seedMeeting(c, 1, [{ at: 0, text: 'We start with the budget.' }, { at: 8, text: 'I send the figures.' }]);
        const r = await go(c);
        expect(stage(c, 1)).toBe(HELD);
        expect((await open(r, 1)).speakers).toEqual([]);
        expect(await confirm(r, 1, { labels: [], present: [{ name: 'Anna Berg' }] })).toEqual({ ok: true, value: { next: 'queued' } });
        expect(stage(c, 1)).toBe('written');
        expect(model.calls.minutes[0].participants).toContain('Anna Berg');
    });

    it('is published after a crash between holding and publishing; with the setting off only new ones go on', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        c.failWrites.when = isPeople;
        let r = await go(c);
        expect(stage(c, 1)).toBe(HELD);
        expect(peopleOf(c)).toEqual([]);
        // Still counted here: the journal decides.
        expect(r.names.counts().waiting).toBe(1);
        c.failWrites.when = null;
        r.stop();
        c.settings.meetingNamesFirst = false;
        await seedMeeting(c, 2);
        r = await go(c);
        expect(peopleOf(c)).toHaveLength(1);
        expect([stage(c, 1), stage(c, 2)]).toEqual([HELD, 'written']);
    });

    it('tells once at start, with the number', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        expect(noticeWithAction).not.toHaveBeenCalled();
        r.stop();
        await go(c);
        expect(noticeWithAction).toHaveBeenCalledTimes(1);
        expect(vi.mocked(noticeWithAction).mock.calls[0][0]).toBe('1 meeting waiting for names');
    });
});

describe('the answer', () => {
    it('reaches the prompts, the participants and the headings; an empty label keeps its number', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        expect(await confirm(r, 1, named('Anna Berg', undefined, ['Carl Dahl']))).toEqual({ ok: true, value: { next: 'queued' } });
        expect(stage(c, 1)).toBe('written');
        expect(model.calls.prompts.join('\n')).toContain('Anna Berg (Speaker 1): Good morning');
        expect(model.calls.prompts.join('\n')).toContain('Speaker 2: Yes, I will send');
        expect(model.calls.minutes[0].participants).toContain('Carl Dahl');
        expect(model.calls.suggestHints).toEqual([]);
        expect(heading(note(c, 1), 'Anna Berg')).toContain('Book the workshop room');
        expect(note(c, 1)).not.toContain('### Speaker 2');
        expect(r.names.people(null).map((p) => p.name).sort()).toEqual(['Anna Berg', 'Carl Dahl']);
        // Closed, with the speaker of each action, and no receipt left
        const people = r.names.store.get();
        expect(people.waiting.get(idOf(1))).toMatchObject({ closed: true });
        const from = people.written.get(idOf(1))!.speakersOf;
        expect(Object.values(from).map((s) => s.join()).sort()).toEqual(['Speaker 1', 'Speaker 2']);
        for (const id of Object.keys(from)) expect(note(c, 1)).toContain(`^${id}`);
        expect(await receipts(c)).toEqual([]);
        expect(r.names.list()).toEqual([]);
    });

    it('is not undone by a guess, also on Regenerate', async () => {
        const c = importer({ meetingNameSpeakers: true });
        model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Marek Wrong', basis: 'addressed', quote: 'Thank you Anna', atMs: 90_000 }]);
        await seedMeeting(c, 1);
        const r = await go(c);
        await r.names.whenAsked();
        expect((await open(r, 1)).speakers[1].suggested).toMatchObject({ name: 'Marek Wrong' });
        await confirm(r, 1, named('Anna Berg', 'Bo Lund'));
        const path = c.journal().rec1.notePath;
        for (let i = 0; i < 2; i++) expect((await r.processing.regenerate(path)).ok).toBe(true);
        expect(model.calls.suggestHints).toHaveLength(1);
        expect(model.calls.prompts.slice(-1)[0]).toContain('Bo Lund (Speaker 2)');
        expect(JSON.stringify(model.calls)).not.toContain('Marek');
        expect(note(c, 1)).not.toContain('Marek');
        expect(c.settings.meetingKnownPeople).toEqual([]);
    });

    it('Skip keeps the numbers and keeps nobody; Use suggested names uses exactly those and keeps nobody', async () => {
        const c = importer({ meetingNameSpeakers: true });
        model.suggest = async () => ok([{ label: 'Speaker 1', name: 'Anna', basis: 'addressed', quote: 'Thank you Anna', atMs: 90_000 }]);
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        const r = await go(c);
        await r.names.whenAsked();
        await skip(r, 1);
        expect(stage(c, 1)).toBe('written');
        expect(model.calls.prompts.join('\n')).not.toContain('Anna (Speaker');
        expect(note(c, 1)).not.toContain('### Anna');
        const v = await open(r, 2);
        await r.names.answer(idOf(2), 'suggested', { present: [], labels: [{ label: 'Speaker 1', person: { name: v.speakers[0].suggested!.name } }] }, v.basis);
        await rest(r);
        expect(heading(note(c, 2), 'Anna')).toContain('Book the workshop room');
        expect(r.names.people(null)).toEqual([]);
        expect(c.settings.meetingKnownPeople).toEqual([]);
        expect(r.names.list()).toEqual([]);
    });

    it('pressed twice changes nothing the second time', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const { basis } = await open(r, 1);
        const both = await Promise.all([r.names.answer(idOf(1), 'named', named('Anna Berg'), basis), r.names.answer(idOf(1), 'named', named('Anna Berg'), basis)]);
        expect(both.map((b) => b.ok)).toEqual([true, true]);
        await rest(r);
        expect(r.names.store.get().live.get(idOf(1))).toHaveLength(1);
        expect(model.calls.minutes).toHaveLength(1);
    });

    it('from a window that has not seen the newest answer is refused, and nothing of it is kept', async () => {
        const c = importer({ plaudAutoProcess: false });
        await seedMeeting(c, 1, TWO_SPEAKERS, WAITING);
        const r = await go(c);
        const old = (await open(r, 1)).basis;
        expect(await confirm(r, 1, named('Anna Berg'))).toEqual({ ok: true, value: { next: 'processing-off' } });
        expect(r.names.list()[0].state).toBe('processing-off');
        expect(await r.names.answer(idOf(1), 'named', named('Bo Lund'), old)).toEqual({ ok: false, error: 'meeting-names-answer-changed' });
        expect(r.names.people(null).map((p) => p.name)).toEqual(['Anna Berg']);
        expect(stage(c, 1)).toBe(HELD);
        c.settings.plaudAutoProcess = true;
        r.afterSave();
        await rest(r);
        expect(stage(c, 1)).toBe('written');
    });

    it('that cannot be saved is reported, and the meeting keeps waiting', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const { basis } = await open(r, 1);
        c.failWrites.when = isPeople;
        expect(await r.names.answer(idOf(1), 'named', named('Anna Berg'), basis)).toEqual({ ok: false, error: 'meeting-people-not-saved' });
        c.failWrites.when = null;
        await rest(r);
        expect(stage(c, 1)).toBe(HELD);
    });
});

describe('suggestions', () => {
    it('a call that never answers delays nobody, and a stop ends it', async () => {
        const c = importer({ meetingNameSpeakers: true });
        let aborted = false;
        model.suggest = (_h, signal) => new Promise(() => { signal?.addEventListener('abort', () => { aborted = true; }); });
        await seedMeeting(c, 1);
        await seedMeeting(c, 2);
        for (const n of [3, 4, 5]) await seedMeeting(c, n, TEAMS);
        const r = await go(c);
        expect([3, 4, 5].map((n) => stage(c, n))).toEqual(['written', 'written', 'written']);
        expect(model.calls.suggestHints).toHaveLength(1);
        r.stop();
        expect(aborted).toBe(true);
    });

    it('are not asked for again by themselves after a stop, only when the person asks', async () => {
        const c = importer({ meetingNameSpeakers: true });
        model.suggest = () => new Promise(() => undefined);
        await seedMeeting(c, 1);
        const r = await go(c);
        expect(model.calls.suggestHints).toHaveLength(1);
        r.stop();
        model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'Thank you Anna', atMs: 90_000 }]);
        const again = await go(c);
        await again.names.whenAsked();
        expect(model.calls.suggestHints).toHaveLength(1);
        expect(await again.names.suggest(idOf(1))).toEqual({ ok: true, value: undefined });
        expect((await open(again, 1)).speakers[1].suggested?.name).toBe('Anna');
    });

    it('that arrive after the answer are dropped', async () => {
        const c = importer({ meetingNameSpeakers: true });
        let answer: (v: never) => void = () => undefined;
        model.suggest = () => new Promise((r) => { answer = r as never; });
        await seedMeeting(c, 1);
        const r = await go(c);
        await confirm(r, 1, named('Anna Berg'));
        answer(ok([{ label: 'Speaker 2', name: 'Marek', basis: 'addressed', quote: 'x', atMs: 0 }]) as never);
        await r.names.whenAsked();
        await rest(r);
        expect(JSON.stringify([...r.names.store.get().waiting.values()])).not.toContain('Marek');
        expect(note(c, 1)).not.toContain('Marek');
    });

    it('send known names sorted by name, never those of a removed person, and nothing without consent', async () => {
        const c = importer({ meetingNameSpeakers: true, meetingKnownPeople: ['Zed Old', 'Dora Gone'] });
        await seedMeeting(c, 1);
        const r = await go(c);
        await confirm(r, 1, named('Maja Lind', 'Bo Lund', ['Dora Gone']));
        const dora = r.names.people(null).find((p) => p.name === 'Dora Gone')!;
        expect(await r.names.removePerson(dora.id)).toEqual({ ok: true, value: undefined });
        expect(c.settings.meetingKnownPeople).toEqual(['Zed Old']);
        model.calls.suggestHints = [];
        r.stop();
        await seedMeeting(c, 2);
        const r2 = await go(c);
        await r2.names.whenAsked();
        expect(model.calls.suggestHints).toEqual([['Bo Lund', 'Maja Lind', 'Owen', 'Zed Old']]);
        c.settings.plaudAutoProcessConsent = null;
        expect((await r2.names.suggest(idOf(2))).ok).toBe(false);
        expect(model.calls.suggestHints).toHaveLength(1);
    });
});

describe('two computers', () => {
    const vaultFile = (p: string): boolean => !p.includes('.mp3');
    async function pair(): Promise<{ a: Computer; b: Computer; ra: PlaudRuntime; rb: PlaudRuntime }> {
        const a = importer();
        await seedMeeting(a, 1);
        const ra = await go(a);
        const b = computer('bravo', { meetingNamesFirst: true, plaudImportDeviceId: a.settings.plaudImportDeviceId });
        await copy(a, b, null, vaultFile);
        const rb = await go(b);
        return { a, b, ra, rb };
    }

    it('answered on the other one: it says where the summary is written, and the importer writes it once', async () => {
        const { a, b, ra, rb } = await pair();
        expect(rb.names.counts().waiting).toBe(1);
        expect((await open(rb, 1)).here).toBe(false);
        expect(await confirm(rb, 1, named('Anna Berg', 'Bo Lund'))).toEqual({ ok: true, value: { next: 'other-computer' } });
        expect(rb.names.list().map((x) => x.state)).toEqual(['other-computer']);
        expect(rb.names.counts().waiting).toBe(0);
        expect(b.writes.filter((p) => !isPeople(p))).toEqual([]);
        await copy(b, a, ra);
        expect(stage(a, 1)).toBe('written');
        expect(heading(note(a, 1), 'Anna Berg')).toContain('Book the workshop room');
        expect(model.calls.minutes).toHaveLength(1);
        await copy(a, b, rb, vaultFile);
        expect(rb.names.list()).toEqual([]);
        expect(b.writes.filter((p) => !isPeople(p))).toEqual([]);
        expect(rb.names.people(null).map((p) => p.name).sort()).toEqual(['Anna Berg', 'Bo Lund']);
    });

    it('a row without its transcript is not counted, and is as soon as it arrives', async () => {
        const a = importer();
        await seedMeeting(a, 1);
        await go(a);
        const b = computer('bravo', { meetingNamesFirst: true, plaudImportDeviceId: a.settings.plaudImportDeviceId });
        await copy(a, b, null, (p) => !p.includes('transcript'));
        const rb = await go(b);
        expect(rb.names.list().map((x) => x.state)).toEqual(['no-transcript']);
        expect(rb.names.counts()).toEqual({ waiting: 0, toCheck: 0 });
        expect(await rb.names.open(idOf(1))).toEqual({ ok: false, error: 'meeting-names-no-transcript' });
        await copy(a, b, rb, (p) => p.includes('transcript'));
        b.fire('changed' as never, [...b.files.keys()].find((p) => p.includes('transcript'))!);
        expect(rb.names.counts().waiting).toBe(1);
    });

    it('two different answers hold the meeting, both are shown, and choosing one settles it everywhere', async () => {
        const { a, b, ra, rb } = await pair();
        a.settings.plaudAutoProcess = false;
        await confirm(ra, 1, named('Anna Berg'));
        await confirm(rb, 1, named('Anna Holm'));
        a.settings.plaudAutoProcess = true;
        await copy(b, a, ra);
        await copy(a, b, rb);
        expect(stage(a, 1)).toBe(HELD);
        expect(ra.names.counts()).toEqual({ waiting: 0, toCheck: 1 });
        const v = await open(rb, 1);
        expect(v.differing.map((d) => d.labels[0].name).sort()).toEqual(['Anna Berg', 'Anna Holm']);
        const holm = v.differing.find((d) => d.labels[0].name === 'Anna Holm')!;
        expect(await rb.names.useAnswer(idOf(1), holm.id, v.basis)).toEqual({ ok: true, value: { next: 'other-computer' } });
        await copy(b, a, ra);
        expect(stage(a, 1)).toBe('written');
        expect(heading(note(a, 1), 'Anna Holm')).not.toBe('');
    });

    it('a known answer that cannot be read any more holds the meeting until it can, also after a restart', async () => {
        const { a, b, ra, rb } = await pair();
        a.settings.plaudAutoProcess = false;
        await confirm(rb, 1, named('Anna Berg'));
        await copy(b, a, ra);
        ra.stop();
        const own = (a.local.get('ai-organiser-people') as { id: string }).id;
        const other = peopleOf(a).find((p) => !p.includes(own))!;
        a.unreadable.add(other);
        a.tick(other);
        a.settings.plaudAutoProcess = true;
        const again = await go(a);
        expect(stage(a, 1)).toBe(HELD);
        expect(again.names.list().map((x) => x.state)).toEqual(['answer-missing']);
        expect(again.names.counts().waiting).toBe(1);
        expect(again.names.health().unreadable).toBe(1);
        a.unreadable.delete(other);
        win.focus();
        await again.names.refresh();
        await rest(again);
        expect(stage(a, 1)).toBe('written');
    });

    it('a newer answer during the summary: the old content is dropped and the note has only the new names', async () => {
        const { a, b, ra, rb } = await pair();
        let once = true;
        model.duringSummary = async () => {
            if (!once) return;
            once = false;
            // The other computer has received the first answer and replaces it.
            await copy(a, b, rb);
            await rb.names.answer(idOf(1), 'named', named('Carl Dahl'), (await open(rb, 1)).basis);
            await copy(b, a, null);
        };
        await confirm(ra, 1, named('Anna Holm'));
        expect(stage(a, 1)).toBe('written');
        expect(model.calls.minutes).toHaveLength(2);
        expect(note(a, 1)).toContain('### Carl Dahl');
        expect(note(a, 1)).not.toContain('Anna Holm');
    });

    it('a differing answer during the summary holds the meeting again and nothing is written', async () => {
        const { a, b, ra, rb } = await pair();
        const seen = (await open(rb, 1)).basis;
        model.duringSummary = async () => { await rb.names.answer(idOf(1), 'named', named('Carl Dahl'), seen); await copy(b, a, null); };
        const was = note(a, 1);
        await confirm(ra, 1, named('Anna Berg'));
        expect(stage(a, 1)).toBe(HELD);
        expect(note(a, 1)).toBe(was);
        expect(ra.names.list().map((x) => x.state)).toEqual(['two-answers']);
    });

    it('a finished note with new names from elsewhere offers Rewrite, and only Rewrite changes it', async () => {
        const { a, b, ra, rb } = await pair();
        a.settings.meetingTranscriptCorrections = ['Berg -> Holm'];
        await confirm(ra, 1, named('Anna Berg', 'Bo Lund'));
        await copy(a, b, rb, vaultFile);
        expect(rb.names.list()).toEqual([]);
        expect(await confirm(rb, 1, named('Anna Holm', 'Bo Lund'))).toEqual({ ok: true, value: { next: 'other-computer' } });
        const was = note(a, 1);
        await copy(b, a, ra);
        expect(ra.names.list().map((x) => x.state)).toEqual(['rewrite']);
        expect(ra.names.counts()).toEqual({ waiting: 0, toCheck: 1 });
        expect(note(a, 1)).toBe(was);
        const calls = model.calls.prompts.length;
        expect((await ra.names.rewrite(idOf(1))).ok).toBe(true);
        await rest(ra);
        // Only the names changed: they are put into the note as it is, and the meeting is not read again
        expect(model.calls.prompts).toHaveLength(calls);
        expect(note(a, 1)).toContain('Anna Holm');
        expect(note(a, 1)).not.toContain('Anna Berg');
        expect(ra.names.list()).toEqual([]);
        expect(await rb.names.rewrite(idOf(1))).toEqual({ ok: false, error: 'plaud-other-device' });
        // The actions were left alone, so who said them is still known.
        expect(Object.keys(ra.names.store.get().written.get(idOf(1))!.speakersOf)).toHaveLength(2);
    });
});

describe('speakers that change', () => {
    const THREE: TranscriptLine[] = [...TWO_SPEAKERS, { at: 200, speaker: 'Speaker 3', text: 'I have one more question about the workshop.' }];
    const rewrite = (c: Computer, lines: TranscriptLine[]): void => { const e = c.journal().rec1; c.files.set(e.transcriptPath!, renderTranscriptFile(e.meetingId, 'op-1', lines)); c.tick(e.transcriptPath!); };

    it('an answer for other speakers is refused, and who was present stays', async () => {
        const c = importer({ plaudAutoProcess: false });
        await seedMeeting(c, 1, TWO_SPEAKERS, WAITING);
        const r = await go(c);
        const { basis } = await open(r, 1);
        rewrite(c, THREE);
        expect(await r.names.answer(idOf(1), 'named', named('Anna Berg'), basis)).toEqual({ ok: false, error: 'meeting-names-transcript-changed' });
        rewrite(c, TWO_SPEAKERS);
        await confirm(r, 1, named('Anna Berg'));
        rewrite(c, THREE);
        const v = await open(r, 1);
        expect(v.current?.labels).toEqual([]);
        expect(v.current?.present.map((p) => p.name)).toEqual(['Anna Berg']);
    });

    it('a corrected word changes nothing; other speakers make Regenerate ask again', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        await confirm(r, 1, named('Anna Berg'));
        const path = c.journal().rec1.notePath;
        rewrite(c, TWO_SPEAKERS.map((l) => ({ ...l, text: l.text.replace('budget', 'budgets') })));
        expect((await r.processing.regenerate(path)).ok).toBe(true);
        const calls = model.calls.minutes.length;
        rewrite(c, THREE);
        expect(await r.processing.regenerate(path)).toEqual({ ok: false, error: 'meeting-names-transcript-changed' });
        expect(model.calls.minutes).toHaveLength(calls);
    });
});

describe('a stop at any step of the write', () => {
    const steps: Array<[string, (c: Computer) => (p: string) => boolean]> = [
        ['the receipt', () => (p) => p.endsWith('.receipt.json')],
        ['the note', (c) => (p) => p === c.journal().rec1.notePath],
        ['the people file', () => isPeople],
    ];
    it.each(steps)('%s cannot be written: after a restart there is one note, a complete record and no second summary', async (_n, fails) => {
        const c = importer();
        await seedMeeting(c, 1);
        let r = await go(c);
        const v = await open(r, 1);
        let armed = false;
        model.duringSummary = async () => { armed = true; };
        const when = fails(c);
        c.failWrites.when = (p) => armed && when(p);
        await r.names.answer(idOf(1), 'named', named('Anna Berg', 'Bo Lund'), v.basis);
        await rest(r);
        c.failWrites.when = null;
        r.stop();
        r = await go(c);
        if (stage(c, 1) !== 'written') { await r.processing.retry('rec1'); await rest(r); }
        expect(stage(c, 1)).toBe('written');
        expect(model.calls.minutes).toHaveLength(1);
        expect(note(c, 1).match(/## Actions/g)).toHaveLength(1);
        const w = r.names.store.get().written.get(idOf(1))!;
        expect(Object.keys(w.speakersOf)).toHaveLength(2);
        for (const id of Object.keys(w.speakersOf)) expect(note(c, 1)).toContain(`^${id}`);
        expect(await receipts(c)).toEqual([]);
        expect(r.names.list()).toEqual([]);
    });
});

describe('many, and gone', () => {
    it('Skip all goes in groups of 25; a failure halfway leaves the rest waiting and a second press does only them', async () => {
        const c = importer({ plaudAutoProcess: false });
        for (let n = 1; n <= 60; n++) await seedMeeting(c, n, TWO_SPEAKERS, WAITING);
        const r = await go(c);
        expect(r.names.counts().waiting).toBe(60);
        c.failWrites.when = (p) => isPeople(p) && r.names.store.get().live.size >= 50;
        const items = r.names.list().map(({ meetingId, basis }) => ({ meetingId, basis }));
        expect(await r.names.skipAll(items)).toEqual({ ok: true, value: { skipped: 50, changed: 10, stopped: 'meeting-people-not-saved' } });
        c.failWrites.when = null;
        const left = r.names.list().filter((x) => x.state === 'waiting');
        expect(left).toHaveLength(10);
        expect(await r.names.skipAll(left)).toEqual({ ok: true, value: { skipped: 10, changed: 0 } });
        expect(r.names.counts().waiting).toBe(0);
    });

    it('a held meeting whose note is gone is to check, and Remove ends the wait', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const path = c.journal().rec1.notePath;
        c.files.delete(path);
        c.fire('delete', path);
        expect(r.names.list().map((x) => x.state)).toEqual(['note-missing']);
        expect(await r.names.discard(idOf(1))).toEqual({ ok: true, value: undefined });
        expect(stage(c, 1)).toBe('released');
        expect(r.names.list()).toEqual([]);
        expect(r.names.store.get().waiting.get(idOf(1))).toMatchObject({ closed: true });
    });

    it('a summary that an older version made while the meeting waited is shown as made without names', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        r.stop();
        const d = c.data() as { 'plaud-processing': { entries: Record<string, { stage: string; code?: string }> } };
        d['plaud-processing'].entries.rec1.stage = 'written';
        delete d['plaud-processing'].entries.rec1.code;
        c.setData(d as never);
        const path = c.journal().rec1.notePath;
        c.files.set(path, c.files.get(path)!.replace('aio-note-type: meeting', 'aio-note-type: meeting\naio-actions: pending'));
        const again = await go(c);
        expect(again.names.list().map((x) => x.state)).toEqual(['without-names']);
        expect(again.names.counts()).toEqual({ waiting: 0, toCheck: 1 });
    });

    it('a protected plugin folder: read only, nothing written, still held', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        const { basis } = await open(r, 1);
        c.settings.protectedFolders = ['AI-Organiser/Config'];
        expect((await open(r, 1)).readOnly).toBe(true);
        const before = c.writes.length;
        expect(await r.names.answer(idOf(1), 'named', named('Anna Berg'), basis)).toEqual({ ok: false, error: 'meeting-people-protected' });
        await rest(r);
        expect(c.writes).toHaveLength(before);
        expect(stage(c, 1)).toBe(HELD);
    });
});

describe('found by the code audit', () => {
    const transcriptOf = (c: Computer, n: number): string => c.journal()[`rec${n}`].transcriptPath!;
    const relabel = (c: Computer, n: number): void => {
        const p = transcriptOf(c, n);
        c.files.set(p, `${c.files.get(p)!.trimEnd()}\n[01:50] **Speaker 3:** I have one more question about the budget.\n`);
        c.tick(p);
        c.fire('modify', p);
    };

    it('a transcript changed while the meeting waits: the answer for the new speakers lets it go on', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        relabel(c, 1);
        const v = await open(r, 1);
        expect(v.speakers.map((s) => s.label)).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 3']);
        expect(await r.names.answer(idOf(1), 'named', named('Anna Berg', 'Bo Lund'), v.basis)).toEqual({ ok: true, value: { next: 'queued' } });
        await rest(r);
        expect(note(c, 1)).toContain('### Anna Berg');
        expect(r.names.counts().waiting).toBe(0);
    });

    it('a transcript moved to a protected folder is not sent for suggestions', async () => {
        const c = importer({ meetingNameSpeakers: true, protectedFolders: ['Private'] });
        await seedMeeting(c, 1, TWO_SPEAKERS, WAITING);
        const from = transcriptOf(c, 1);
        c.files.set('Private/moved (transcript).md', c.files.get(from)!);
        c.files.delete(from);
        const r = await go(c);
        await r.names.whenAsked();
        expect(await r.names.suggest(idOf(1))).toEqual({ ok: false, error: 'plaud-process-kept-out' });
        expect(model.calls.suggestHints).toEqual([]);
    });

    it('a note that cannot be read after a restart keeps its receipt, and is noted once it can', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        let r = await go(c);
        const v = await open(r, 1);
        // The note is written, and then the people file cannot be
        let answered = false;
        c.failWrites.when = (p) => isPeople(p) && answered;
        const unsub = r.names.store.subscribe(() => { if (r.names.store.get().live.size > 0) answered = true; });
        await r.names.answer(idOf(1), 'named', named('Anna Berg'), v.basis);
        await rest(r);
        unsub();
        expect(stage(c, 1)).toBe('written');
        expect(await receipts(c)).toHaveLength(1);
        r.stop();
        c.failWrites.when = null;
        const path = c.journal().rec1.notePath;
        c.unreadable.add(path);
        r = await go(c);
        expect(await receipts(c)).toHaveLength(1);
        c.unreadable.delete(path);
        await r.names.sync();
        await rest(r);
        expect(await receipts(c)).toEqual([]);
        expect(Object.keys(r.names.store.get().written.get(idOf(1))!.speakersOf)).not.toHaveLength(0);
    });

    const move = (c: Computer, from: string, to: string): void => {
        c.files.set(to, c.files.get(from)!);
        c.files.delete(from);
        c.tick(to);
        c.fire('rename', to, from);
    };

    it('a note filed after its people file could not be saved: the next start finds it and notes it', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        let r = await go(c);
        const v = await open(r, 1);
        let answered = false;
        c.failWrites.when = (p) => isPeople(p) && answered;
        const unsub = r.names.store.subscribe(() => { if (r.names.store.get().live.size > 0) answered = true; });
        await r.names.answer(idOf(1), 'named', named('Anna Berg'), v.basis);
        await rest(r);
        unsub();
        expect(await receipts(c)).toHaveLength(1);
        r.stop();
        c.failWrites.when = null;
        move(c, c.journal().rec1.notePath, '1 Projects/Budget/Filed.md');
        r = await go(c);
        expect(await receipts(c)).toEqual([]);
        expect(Object.keys(r.names.store.get().written.get(idOf(1))!.speakersOf)).not.toHaveLength(0);
    });

    it('a note that is nowhere to be found keeps its receipt', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        let r = await go(c);
        const v = await open(r, 1);
        let answered = false;
        c.failWrites.when = (p) => isPeople(p) && answered;
        const unsub = r.names.store.subscribe(() => { if (r.names.store.get().live.size > 0) answered = true; });
        await r.names.answer(idOf(1), 'named', named('Anna Berg'), v.basis);
        await rest(r);
        unsub();
        r.stop();
        c.failWrites.when = null;
        c.files.delete(c.journal().rec1.notePath);
        r = await go(c);
        expect(await receipts(c)).toHaveLength(1);
    });

    it('a waiting note moved to a protected folder: nothing is sent for suggestions', async () => {
        const c = importer({ meetingNameSpeakers: true, protectedFolders: ['Private'] });
        await seedMeeting(c, 1, TWO_SPEAKERS, WAITING);
        move(c, c.journal().rec1.notePath, 'Private/Moved.md');
        const r = await go(c);
        await r.names.whenAsked();
        expect(await r.names.suggest(idOf(1))).toEqual({ ok: false, error: 'plaud-process-kept-out' });
        expect(model.calls.suggestHints).toEqual([]);
    });
});

describe('together with the Word export and the meeting inbox', () => {
    it('a note made with names exports whole: every section, the actions under their people, nothing left out', async () => {
        const c = importer();
        await seedMeeting(c, 1);
        const r = await go(c);
        await confirm(r, 1, named('Anna Berg', 'Bo Lund'));
        const path = c.journal().rec1.notePath;
        const doc = parseMeetingDocument(c.files.get(path)!, { kind: 'meeting', basename: 'x', myNames: [] });
        if (!doc.ok) throw new Error(doc.error);
        expect(doc.value.sections.map((s) => s.id)).toEqual(['glance', 'actions', 'minutes']);
        const actions = doc.value.sections.find((s) => s.id === 'actions') as { actions: Array<{ owner: string }> };
        expect(actions.actions.map((a) => a.owner)).toContain('Anna Berg');
        expect(doc.value.leftOut).toEqual([]);
    });

    it('a recording from the meeting inbox that waits for names still counts as imported', async () => {
        const c = importer();
        await seedMeeting(c, 1, TWO_SPEAKERS, { ...WAITING, inbox: { title: 'Same', recorded: '2026-12-02', size: 1, mtime: 1 } });
        const r = await go(c);
        expect(r.names.counts().waiting).toBe(1);
        const claim = { plaudId: 'f'.repeat(32), kind: 'meeting' as const, kindSource: 'guessed' as const, notePath: '0 Inbox/Same.md', audioPath: 'Audio/Same.mp3', audioSha256: 'a'.repeat(64) };
        expect(await r.processing.hooks()!.onImporting(claim)).toEqual({ ok: false, error: 'plaud-in-meeting-inbox' });
        expect(stage(c, 1)).toBe(HELD);
    });
});
