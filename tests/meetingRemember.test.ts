// @vitest-environment happy-dom
/**
 * Spellings that were ticked for one meeting, kept for the next ones: what goes into the corrections list, that nothing is kept or
 * corrected by itself, and the question about a person who is kept under two spellings. All words and names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => (await import('./helpers/domObsidian')).domObsidian(await orig()));
vi.mock('../src/ui/modals/ConfirmationModal', () => ({ confirmWithModal: vi.fn(async () => true) }));
vi.mock('../src/services/llmFacade', async () => (await import('./helpers/meetingNamesWorld')).llmFacadeMock);
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/services/minutesService', async () => (await import('./helpers/meetingNamesWorld')).minutesMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/utils/noticeUtils', async (orig) => ({ ...(await orig<object>()), noticeWithAction: vi.fn() }));
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { en } from '../src/i18n/en';
import { nearlySame } from '../src/services/meetingPipeline/addedEvidence';
import { rememberedLines } from '../src/services/meetingPipeline/transcriptCorrections';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { addedFile, closeAll, confirm, entry, importer, paste, press, run, start, text, tick, top, vtt, type World } from './helpers/callWindow';
import { call, hear, named, ours, random, spelled, withTerms, type Term } from './helpers/inventedCalls';
import { model, resetModel, seedMeeting } from './helpers/meetingNamesWorld';

installObsidianDomShims();
vi.setConfig({ testTimeout: 60_000 });

const t = en.callTranscript;
const none = new Set<string>();

describe('what the list gets', () => {
    const talinko = { from: 'Talenko', to: 'Talinko' };
    it('only the right spellings, until a line is ticked', () => {
        const fixes = [talinko, { from: 'Stam', to: 'Sjtam' }, { from: 'Hopeler', to: 'Hoppela' }];
        expect(rememberedLines(fixes, none, [], []).lines).toEqual(['Talinko', 'Sjtam', 'Hoppela']);
        expect(rememberedLines(fixes, new Set(['talenko']), [], []).lines).toEqual(['Talenko -> Talinko', 'Sjtam', 'Hoppela']);
    });
    it('never a correction of somebody\'s own name', () => {
        const r = rememberedLines([{ from: 'Marko', to: 'Marco' }], new Set(['Marko']), ['Marko Lind'], []);
        expect(r).toEqual({ rows: [{ from: 'Marko', to: 'Marco', state: 'name' }], lines: ['Marco'] });
    });
    it('nothing twice, and what the person wrote stays', () => {
        expect(rememberedLines([talinko], new Set(['Talenko']), [], ['Talenko -> Talinko']).lines).toEqual([]);
        expect(rememberedLines([talinko], none, [], ['talinko']).lines).toEqual([]);
        expect(rememberedLines([talinko], new Set(['Talenko']), [], ['talinko']).lines).toEqual(['Talenko -> Talinko']);
        const other = rememberedLines([talinko], new Set(['Talenko']), [], ['talenko => Talanko']);
        expect(other).toEqual({ rows: [{ ...talinko, state: 'other', also: 'Talanko' }], lines: ['Talinko'] });
        expect(rememberedLines([talinko, { from: 'Talinco', to: 'Talinko' }], none, [], []).lines).toEqual(['Talinko']);
    });
    it('nothing that held for one place, or that the list could not carry', () => {
        expect(rememberedLines([{ ...talinko, in: { at: 12 } }, { from: 'a -> b', to: 'c' }, { from: 'd', to: 'e → f' }], none, [], []).rows).toEqual([]);
    });
    it('asks about two people only when one name can be the other', () => {
        for (const [a, b] of [['Marike', 'Marieke Vos'], ['Marieke Voss', 'Marieke Vos'], ['Vos, Marieke', 'Marieke Vos']]) expect(nearlySame(a, b)).toBe(true);
        for (const [a, b] of [['Anna Berg', 'Anna Holm'], ['Jon', 'Jan Ek'], ['Marieke Marieke', 'Marieke Vos'], ['', 'Jan']]) expect(nearlySame(a, b)).toBe(false);
    });
});

const TERMS: Term[] = [{ right: 'Talinko', wrong: ['Talenko'], times: 8 }, { right: 'Hoppela', wrong: ['Hopeler'], times: 5 }];
const SAID = withTerms(call(random(21), 20, 3), TERMS);
const OURS = spelled(hear(random(22), SAID, { wrong: 0.06, name: ours }), TERMS, 'wrong');
const TEAMS = vtt(spelled(hear(random(23), SAID, { wrong: 0.04, name: named }), TERMS, 'right'));
/** The check box of a spelling, by its words */
const box = (from: string): string => { const less = top().querySelector<HTMLButtonElement>('[data-control="call-less-certain"][aria-expanded="false"]'); less?.click(); const l = Array.from(top().querySelectorAll('label')).find((x) => x.textContent?.startsWith(`${from} →`)); return l!.querySelector('input')!.dataset.control!; };
async function opened(over: object = {}): Promise<World> {
    const c = importer(over);
    await seedMeeting(c, 1, OURS);
    const w = await start(c);
    await run(w, 'add-call-transcript', entry(w).notePath);
    await paste(w, TEAMS);
    return w;
}
const list = (w: World): unknown => w.c.data().meetingTranscriptCorrections;

beforeEach(() => { resetModel(); });
afterEach(closeAll);

describe('in the window', () => {
    it('offers it under the ticked spellings, unticked, and keeps only what was ticked', async () => {
        const w = await opened();
        expect(text()).not.toContain(t.remember);
        await tick(w, box('Talenko'));
        await tick(w, box('Hopeler'));
        const all = top().querySelector<HTMLInputElement>('[data-control="call-remember"]')!;
        expect(all.checked).toBe(false);
        expect(text()).not.toContain('Always correct');
        await tick(w, 'call-remember');
        expect(text()).toContain('Always correct Talenko to Talinko');
        expect(text()).toContain(t.alwaysSays);
        expect(text()).toContain(t.wordsNotSent);
        expect(top().querySelectorAll('[data-control^="call-always-"]:checked')).toHaveLength(0);
        const line = Array.from(top().querySelectorAll('label')).find((x) => x.textContent?.includes('Always correct Talenko'))!;
        await tick(w, line.querySelector('input')!.dataset.control!);
        await confirm(w);
        expect(list(w)).toEqual(['Talenko -> Talinko', 'Hoppela']);
        expect(model.calls.minutes.at(-1)!.transcript).toContain('Talinko');
    });
    it('changes nothing for later meetings when it was not ticked', async () => {
        const w = await opened();
        await tick(w, box('Talenko'));
        await confirm(w);
        expect(list(w) ?? []).toEqual([]);
        expect(addedFile(w)).toBeDefined();
    });
    it('ticks all lines with one button, and offers the next time only what is missing', async () => {
        const w = await opened();
        await tick(w, box('Talenko'));
        await tick(w, box('Hopeler'));
        await tick(w, 'call-remember');
        await press(w, t.tickAll);
        await confirm(w);
        expect(new Set(list(w) as string[])).toEqual(new Set(['Talenko -> Talinko', 'Hopeler -> Hoppela']));
        await run(w, 'add-call-transcript', entry(w).notePath);
        expect(text()).toContain('Talenko → Talinko');
        expect(top().querySelector('[data-control="call-remember"]')).toBeNull();
    });
    it('two at a time: one that cannot be saved takes nothing from the other', async () => {
        const w = await opened();
        const save = w.c.plugin.saveData.bind(w.c.plugin);
        let first = true;
        w.c.plugin.saveData = (d: Record<string, unknown>) => { if (first) { first = false; return new Promise((_r, no) => setTimeout(() => no(new Error('disk full')), 20)); } return save(d); };
        const [a, b] = await Promise.all([w.r.names.remember([{ from: 'Talenko', to: 'Talinko' }], none, []), w.r.names.remember([{ from: 'Stam', to: 'Sjtam' }], none, [])]);
        expect([a.ok, b.ok]).toEqual([false, true]);
        expect(w.c.settings.meetingTranscriptCorrections).toEqual(['Sjtam']);
        expect(list(w)).toEqual(['Sjtam']);
    });
    it('keeps the answer and writes the note when the list cannot be saved', async () => {
        const w = await opened();
        await tick(w, box('Talenko'));
        await tick(w, 'call-remember');
        const save = w.c.plugin.saveData.bind(w.c.plugin);
        w.c.plugin.saveData = (d: Record<string, unknown>) => (JSON.stringify(d.meetingTranscriptCorrections ?? []).includes('Talinko') ? Promise.reject(new Error('disk full')) : save(d));
        await confirm(w);
        expect(w.c.settings.meetingTranscriptCorrections).toEqual([]);
        expect(w.c.files.get(addedFile(w)!)).toContain('Talenko -> Talinko');
        expect(model.calls.minutes).toHaveLength(2);
    });
});

describe('one person under two spellings', () => {
    async function withDouble(): Promise<{ w: World; names: () => string[] }> {
        const w = await opened();
        await w.r.names.start();
        const done = await w.r.names.store.update((c) => ({ people: { 'aaaaaaaa-1111-4111-8111-111111111111': { name: 'Ana Berg', aliases: [], n: c.maxN + 1 }, 'bbbbbbbb-1111-4111-8111-111111111111': { name: 'Otto Falk', aliases: [], n: c.maxN + 1 } } }));
        expect(done.ok).toBe(true);
        await press(w, t.useAll);
        await confirm(w);
        return { w, names: () => [...w.r.names.store.get().people.values()].map((p) => p.name).sort() };
    }
    it('is asked after Confirm, and becomes one with Yes', async () => {
        const { w, names } = await withDouble();
        expect(text()).toContain('Is Ana Berg the same person as Anna Berg?');
        expect(names()).toContain('Ana Berg');
        await press(w, t.onePerson);
        expect(names()).toEqual(['Anna Berg', 'Carl Ek', 'Mia Lund', 'Otto Falk']);
        expect(document.body.textContent).toBe('');
    });
    it('stays two with No', async () => {
        const { w, names } = await withDouble();
        await press(w, t.twoPeople);
        expect(names()).toContain('Ana Berg');
        expect(document.body.textContent).toBe('');
    });
});
