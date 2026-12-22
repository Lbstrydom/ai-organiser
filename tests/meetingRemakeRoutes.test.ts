// @vitest-environment happy-dom
/**
 * Two remake defects through the pipeline, with an invented garden meeting: the agenda named with the meeting goes into the Agenda check
 * (one place, no section of its own), and a remake whose reading passes over an earlier risk keeps it when the transcript holds its words
 * and drops one it does not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ai = vi.hoisted(() => ({ calls: [] as Array<{ prompt: string; options: any }>, answer: (_p: string, _o: any): any => ({ success: false }) }));
vi.mock('../src/services/llmFacade', () => ({
    pluginContext: () => ({}),
    summarizeText: async (_c: unknown, prompt: string, options: any) => { ai.calls.push({ prompt, options }); return ai.answer(prompt, options); },
}));
vi.mock('../src/services/speakerNames/speakerNameSuggester', async () => (await import('./helpers/meetingNamesWorld')).suggesterMock);
vi.mock('../src/ui/modals/ReviewEditsModal', async () => (await import('./helpers/meetingNamesWorld')).reviewMock);
vi.mock('../src/services/meetingPipeline/meetingEgress', async (orig) => {
    const { WHO } = await import('./helpers/meetingNamesWorld');
    return { ...(await orig<object>()), resolveMeetingEgress: async () => ({ transcription: WHO, diarization: null, llm: WHO }) };
});

import { err, ok, type Result } from '../src/core/result';
import type { AIOrganiserSettings } from '../src/core/settings';
import { withAgendaPath } from '../src/services/meetingPipeline/agendaLink';
import { ProcessingRuntime, type NamesPort, type ProcessingDeps } from '../src/services/meetingPipeline/processingRuntime';
import type { AgendaForCheck } from '../src/services/meetingPipeline/meetingDocs/agendaCheck';
import { ACTIONS_CHANGED } from '../src/services/meetingPipeline/meetingActionsService';
import type { NamedLines } from '../src/services/meetingPipeline/people/namesForMeeting';
import { MinutesService } from '../src/services/minutesService';
import { MEETING_BRIEF_HEAD } from '../src/services/prompts/meetingBriefPrompts';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { freeze, model, resetModel, seedMeeting } from './helpers/meetingNamesWorld';
import { rest, modelReply as reply, isWhole, firstNote as note, annasComputer as make, agendaPorts } from './helpers/wholeMeetingWorld';

const LINES: TranscriptLine[] = [
    { at: 0, speaker: 'Speaker 1', text: 'Shall we plan the hedge and the garden party today?' },
    { at: 20, speaker: 'Speaker 2', text: "I'll order the hedge plants from the nursery this week." },
    { at: 40, speaker: 'Speaker 1', text: 'Good, then the party is in the garden and not in the hall.' },
    { at: 200, speaker: 'Speaker 2', text: 'The rental marquee might arrive damaged after the storm last night.' },
];
const REST = { metadata: { title: 'Garden' }, participants: [], agenda: [], notable_points: [], open_questions: [], deferred_items: [] };
const ACTION = { text: 'Order the hedge plants', owner: 'Anna', due_date: '2026-12-18', quote: "I'll order the hedge plants from the nursery", source_timecodes: ['00:20'], state: 'agreed', serves: 'S1', result: 'Plants are ordered', weight: 'main', agenda_item_ref: 1 };
const DECISION = { text: 'The party is in the garden', quote: 'then the party is in the garden', source_timecodes: ['00:40'], state: 'agreed', made: 'here', agenda_item_ref: 2 };
const MARQUEE = 'The rental marquee might arrive damaged after the storm';
const CATERER = 'The caterer cancelled the booking yesterday evening';
const FIRST = { understanding: { purpose: 'Plan the garden party', subjects: [{ id: 'S1', title: 'Hedge' }] }, ...REST, decisions: [DECISION], actions: [ACTION], risks: [{ text: MARQUEE }, { text: CATERER }] };
const SECOND = { ...FIRST, risks: [] };
const BRIEF = { title: 'Garden party plan', bullets: [], worth: [] };
const ON = { meetingSummaryStyle: 'sections', meetingNoteFunctions: true, meetingExecLayout: true, meetingDocuments: true } as Partial<AIOrganiserSettings>;
const ANSWER: NamedLines = { answers: ['a1'], labels: [{ label: 'Speaker 2', name: 'Anna' }], speakersSha256: 's', lines: LINES.map((l) => (l.speaker === 'Speaker 2' ? { ...l, speaker: 'Anna' } : l)), present: [] };
const unused = (): never => { throw new Error('not used here'); };
/** The names service as the pipeline sees it: `waitFirst` holds the meeting once before the answer counts */
const names = (o: { waitFirst?: boolean } = {}): NamesPort => {
    let wait = o.waitFirst === true;
    return {
        on: () => true, helpsSpelling: () => false, refresh: async () => undefined, answerCounts: () => null, namesStale: () => false, notePathOf: () => null,
        decide: async () => { if (wait) { wait = false; return { do: 'wait' }; } return { do: 'go', named: ANSWER }; },
        decideAgain: async () => ok({ do: 'go', named: ANSWER }), holdStarted: () => undefined,
        keepReceipt: async () => ok([]), keepReceiptAgain: async () => ok([]), writeEnded: async () => undefined,
        knownActions: () => ({ speakersOf: {}, filed: [], said: () => false }), keepActionNames: async () => ok(undefined),
        plan: unused, phrasePeople: unused, namesOf: unused,
    } as unknown as NamesPort;
};
const NAMES_GO = names();
/** The agenda file as the read that made the points found it */
const SOURCE = { path: 'Agendas/garden.md', sha256: 'a'.repeat(64), name: 'garden.md', pages: 1 };
const STATES = [{ words: 'Hedge', state: 'taken-on' }, { words: 'Party place', state: 'settled' }, { words: 'Parking', state: 'unsure' }];

type Asked = Array<{ notePath: string; check: AgendaForCheck }>;
/** The ports with an agenda read from its file, and an Agenda check writer that records what it was asked and answers `answer` */
const portsWith = (asked: Asked, answer: () => Result<void> = () => ok(undefined)): ProcessingDeps => ({
    ...agendaPorts(),
    agendaPoints: async () => ok({ points: ['Hedge', 'Party place', 'Parking'], source: SOURCE }),
    agendaCheck: async (notePath, check) => { asked.push({ notePath, check }); return answer(); },
});

let found: object = FIRST;
beforeEach(() => {
    resetModel(); freeze(); vi.useFakeTimers({ now: Date.parse('2026-12-15T10:00:00Z'), toFake: ['Date'] });
    ai.calls = [];
    found = FIRST;
    ai.answer = (p, o) => (isWhole(o) ? reply(found) : p.startsWith(MEETING_BRIEF_HEAD) ? reply(BRIEF) : reply({ title: 'Garden party', subtitle: 'The party is in the garden.', sections: [] }));
    model.suggest = async () => ok([{ label: 'Speaker 2', name: 'Anna', basis: 'addressed', quote: 'q', atMs: 0 }]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function written(ports: ProcessingDeps = agendaPorts(), over: Partial<AIOrganiserSettings> = {}) {
    const c = make({ ...ON, ...over });
    await seedMeeting(c, 1, LINES);
    const path = c.journal().rec1.notePath;
    c.files.set(path, withAgendaPath(c.files.get(path)!, 'Agendas/garden.md')!);
    const r = new ProcessingRuntime(c.plugin, ports);
    await r.start(); await rest(r);
    return { c, r, path: c.journal().rec1.notePath };
}
const body = (text: string): string => text.split('\n---\n')[1];
/** The note carries the agenda only in the Agenda check: no section, line or link of its own */
const noAgendaOfItsOwn = (text: string): void => {
    expect(text).not.toMatch(/^## Agenda$/m);
    expect(text).not.toContain('Agenda by point');
    expect(text).not.toContain('**Agenda:**');
    expect(body(text)).not.toContain('Agendas/garden.md');
};

describe('an agenda named with the meeting, with Add documents to this meeting on', () => {
    it('goes into the Agenda check at the first write and at the remake, and nowhere else in the note', async () => {
        const asked: Asked = [];
        const { c, r, path } = await written(portsWith(asked));
        expect(c.journal().rec1.stage).toBe('written');
        expect(asked).toEqual([{ notePath: path, check: { source: SOURCE, points: STATES } }]);
        noAgendaOfItsOwn(note(c));
        expect(await r.regenerate(path)).toMatchObject({ ok: true });
        r.stop();
        expect(asked).toHaveLength(2);
        expect(asked[1]).toEqual({ notePath: path, check: { source: SOURCE, points: STATES } });
        noAgendaOfItsOwn(note(c));
        expect(r.agendaProblemOf(path)).toBeNull();
        // The reading still got the points, so it could tie its items to them
        expect(ai.calls.filter((x) => isWhole(x.options)).at(-1)?.prompt).toContain('Party place');
    });
    it('goes into the Agenda check in a minutes style other than the standard one', async () => {
        // The reading as minutes of another style: the pipeline then keeps the style's own text and draws nothing from the reading
        const made = MinutesService.prototype.generateMinutesContent;
        vi.spyOn(MinutesService.prototype, 'generateMinutesContent').mockImplementation(async function (this: MinutesService, ...a: Parameters<typeof made>) {
            const out = await made.apply(this, a);
            if (out.json.metadata) out.json.metadata.style = 'detailed';
            return out;
        });
        const asked: Asked = [];
        const { c, r } = await written(portsWith(asked), { meetingExecLayout: false });
        r.stop();
        expect([c.journal().rec1.stage, c.journal().rec1.code]).toEqual(['written', undefined]);
        expect(note(c)).not.toContain('<!-- aio:meeting-glance layout=brief');
        expect(asked).toEqual([{ notePath: c.journal().rec1.notePath, check: { source: SOURCE, points: STATES } }]);
        noAgendaOfItsOwn(note(c));
    });
    it('reads the note once for a remake: the making and the check of its inputs get that same text', async () => {
        const asked: Asked = [];
        let refuse = 1;
        const ports: ProcessingDeps = {
            ...portsWith(asked),
            actions: () => ({
                decided: async () => ok(new Set<string>()), rekeyCandidates: () => [], rekeyVerified: async () => [],
                relabel: async (_: string, edit: (d: unknown) => Promise<{ result: unknown }>) => (refuse-- > 0 ? err(ACTIONS_CHANGED) : (await edit({ ok: true, value: () => new Set<string>() })).result),
            }) as never,
        };
        const { c, r, path } = await written(ports);
        ports.names = () => NAMES_GO;
        const seen = { reads: 0, generate: [] as unknown[], digest: [] as unknown[] };
        // Every read of the note, the editor's text or the file's
        const vault = (r as unknown as { vault: { readText(p: string): Promise<unknown>; readLive(p: string): Promise<unknown> } }).vault;
        for (const how of ['readText', 'readLive'] as const) {
            const read = vault[how].bind(vault);
            vault[how] = (p: string) => { if (p === path) seen.reads++; return read(p); };
        }
        const inner = r as unknown as Record<string, (...a: unknown[]) => unknown>;
        const generate = inner.generate.bind(r);
        const digest = inner.inputsDigest.bind(r);
        inner.generate = (...a: unknown[]) => { seen.generate.push(a[9]); return generate(...a); };
        inner.inputsDigest = (...a: unknown[]) => { seen.digest.push(a[2]); return digest(...a); };
        const request = { moves: [], learned: [] };
        const before = note(c);
        expect(await r.regenerate(path, request)).toEqual({ ok: false, error: ACTIONS_CHANGED });
        expect(seen).toEqual({ reads: 1, generate: [before], digest: [] });
        expect((await r.regenerate(path, request)).ok).toBe(true);
        r.stop();
        expect(seen).toEqual({ reads: 2, generate: [before], digest: [before] });
    });
    it('the first write hands the Agenda check the run\'s own signal: stopping the run stops it', async () => {
        const seen: AbortSignal[] = [];
        const holder: { r?: ProcessingRuntime } = {};
        const ports: ProcessingDeps = { ...portsWith([]), agendaCheck: async (_n, _c, signal) => { holder.r?.stop(); seen.push(signal); return ok(undefined); } };
        const c = make(ON);
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1.notePath;
        c.files.set(path, withAgendaPath(c.files.get(path)!, 'Agendas/garden.md')!);
        holder.r = new ProcessingRuntime(c.plugin, ports);
        await holder.r.start(); await rest(holder.r);
        expect(seen).toHaveLength(1);
        expect(seen[0].aborted).toBe(true);
    });
    it('documents turned off while the note was made: the queue makes it again, with the agenda in the note the old way', async () => {
        const asked: Asked = [];
        const c = make(ON);
        // Turned off after the reading began, so the content was made for the Agenda check
        const was = ai.answer;
        let turned = false;
        ai.answer = (p, o) => { if (isWhole(o) && !turned) { turned = true; c.plugin.settings.meetingDocuments = false; } return was(p, o); };
        await seedMeeting(c, 1, LINES);
        const path = c.journal().rec1.notePath;
        c.files.set(path, withAgendaPath(c.files.get(path)!, 'Agendas/garden.md')!);
        const r = new ProcessingRuntime(c.plugin, portsWith(asked));
        await r.start(); await rest(r);
        r.stop();
        expect(c.journal().rec1.stage).toBe('written');
        expect(asked).toEqual([]);
        expect(note(c)).toMatch(/^## Agenda$/m);
        expect(ai.calls.filter((x) => isWhole(x.options)).length).toBeGreaterThan(1);
    });
    it('documents turned off while a remake was made: the note is written and the person is told the agenda is not shown', async () => {
        const asked: Asked = [];
        const { c, r, path } = await written(portsWith(asked));
        expect(asked).toHaveLength(1);
        const was = ai.answer;
        ai.answer = (p, o) => { if (isWhole(o)) c.plugin.settings.meetingDocuments = false; return was(p, o); };
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        expect(asked).toHaveLength(1);
        expect(r.agendaProblemOf(path)).toBe('meeting-agenda-not-shown');
    });
    for (const code of ['meeting-docs-block-changed', 'meeting-agenda-changed'] as const) {
        it(`tells the person when the Agenda check could not take it (${code}), and the note stays written`, async () => {
            const { c, r, path } = await written(portsWith([], () => err(code)));
            expect(c.journal().rec1.stage).toBe('written');
            expect((await r.regenerate(path)).ok).toBe(true);
            r.stop();
            expect(r.agendaProblemOf(path)).toBe(code);
        });
    }
    it('keeps the agenda section as before while the documents are off', async () => {
        const asked: Asked = [];
        const { c, r, path } = await written(portsWith(asked), { meetingDocuments: false });
        expect(note(c)).toMatch(/^## Agenda$/m);
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        expect(asked).toEqual([]);
        expect(note(c)).toMatch(/^## Agenda$/m);
        expect(body(note(c))).toContain('Agendas/garden.md');
    });
    it('keeps the agenda section when the points come without the read they were made from', async () => {
        const asked: Asked = [];
        const { c, r } = await written({ ...agendaPorts(), agendaCheck: async (notePath, check) => { asked.push({ notePath, check }); return ok(undefined); } });
        r.stop();
        expect(asked).toEqual([]);
        expect(note(c)).toMatch(/^## Agenda$/m);
    });
});

describe('the names of the speakers and the Agenda check', () => {

    it('a meeting that waited for names: its first write, once they are given, puts the agenda in the Agenda check', async () => {
        const asked: Asked = [];
        const ports: ProcessingDeps = { ...portsWith(asked), names: () => port };
        const port = names({ waitFirst: true });
        const { c, r } = await written(ports);
        expect(c.journal().rec1.stage).toBe('kept-out');
        expect(asked).toEqual([]);
        expect((await r.release('rec1')).ok).toBe(true);
        await rest(r);
        r.stop();
        expect(c.journal().rec1.stage).toBe('written');
        expect(asked).toEqual([{ notePath: c.journal().rec1.notePath, check: { source: SOURCE, points: STATES } }]);
        noAgendaOfItsOwn(note(c));
    });

    it('a remake refused because an action was decided meanwhile: the try that reuses its text still writes the Agenda check', async () => {
        const asked: Asked = [];
        let refuse = 1;
        const ports: ProcessingDeps = {
            ...portsWith(asked),
            actions: () => ({
                decided: async () => ok(new Set<string>()), rekeyCandidates: () => [], rekeyVerified: async () => [],
                relabel: async (_: string, edit: (d: unknown) => Promise<{ result: unknown }>) => (refuse-- > 0 ? err(ACTIONS_CHANGED) : (await edit({ ok: true, value: () => new Set<string>() })).result),
            }) as never,
        };
        const { c, r, path } = await written(ports);
        expect(c.journal().rec1.stage).toBe('written');
        expect(asked).toHaveLength(1);
        ports.names = () => names();
        const request = { moves: [], learned: [] };
        expect(await r.regenerate(path, request)).toEqual({ ok: false, error: ACTIONS_CHANGED });
        expect(asked).toHaveLength(1);
        const readings = ai.calls.filter((x) => isWhole(x.options)).length;
        expect((await r.regenerate(path, request)).ok).toBe(true);
        r.stop();
        // The text made for the refused try was used again: no new reading, and its Agenda check was written with it
        expect(ai.calls.filter((x) => isWhole(x.options))).toHaveLength(readings);
        expect(asked).toHaveLength(2);
        expect(asked[1].check).toEqual({ source: SOURCE, points: STATES });
    });
});

describe('a remake whose reading passes over an earlier risk', () => {
    it('keeps both risks while the talk is unchanged, each once, whether the talk holds its words or not', async () => {
        const { c, r, path } = await written();
        expect(note(c)).toContain(`Risk: ${MARQUEE}`);
        expect(note(c)).toContain(`Risk: ${CATERER}`);
        found = SECOND;
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        const text = note(c);
        expect(text.split(`Risk: ${MARQUEE}`)).toHaveLength(2);
        expect(text.split(`Risk: ${CATERER}`)).toHaveLength(2);
    });
    it('after the talk changed (a spelling correction), keeps the risk the transcript holds and drops the one it does not', async () => {
        const { c, r, path } = await written();
        c.plugin.settings.meetingTranscriptCorrections = ['hall -> village hall'];
        found = SECOND;
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        const text = note(c);
        expect(text).toContain(`Risk: ${MARQUEE}`);
        expect(text).not.toContain('caterer');
        expect(text.split(MARQUEE)).toHaveLength(2);
    });
    it('with no stored brief at all (another computer, or the store was lost), keeps every line the note shows', async () => {
        const { c, r, path } = await written();
        for (const k of [...c.hidden.keys()].filter((k) => k.endsWith('.briefs.json'))) c.hidden.delete(k);
        found = SECOND;
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        const text = note(c);
        expect(text.split(`Risk: ${MARQUEE}`)).toHaveLength(2);
        expect(text.split(`Risk: ${CATERER}`)).toHaveLength(2);
    });
    it('a refused remake is not reused after the person takes a carried line out of Still open: the earlier matters are part of its inputs', async () => {
        let refuse = 1;
        const ports: ProcessingDeps = {
            ...agendaPorts(),
            actions: () => ({
                decided: async () => ok(new Set<string>()), rekeyCandidates: () => [], rekeyVerified: async () => [],
                relabel: async (_: string, edit: (d: unknown) => Promise<{ result: unknown }>) => (refuse-- > 0 ? err(ACTIONS_CHANGED) : (await edit({ ok: true, value: () => new Set<string>() })).result),
            }) as never,
        };
        const { c, r, path } = await written(ports);
        ports.names = () => names();
        found = SECOND;
        const request = { moves: [], learned: [] };
        expect(await r.regenerate(path, request)).toEqual({ ok: false, error: ACTIONS_CHANGED });
        const readings = ai.calls.filter((x) => isWhole(x.options)).length;
        c.files.set(path, note(c).replace(`- Risk: ${MARQUEE}\n`, ''));
        expect((await r.regenerate(path, request)).ok).toBe(true);
        r.stop();
        // Read anew, not the text made for the refused try, which carried the risk the person has since taken out
        expect(ai.calls.filter((x) => isWhole(x.options)).length).toBe(readings + 1);
        expect(note(c)).not.toContain(`Risk: ${MARQUEE}`);
    });
    it('does not bring back a line the person took out of Still open, though its words stand elsewhere in the note', async () => {
        const { c, r, path } = await written();
        c.files.set(path, note(c).replace(`- Risk: ${MARQUEE}\n`, '').replace('## Next steps', `> ${MARQUEE}, as I wrote to the rental firm.\n\n## Next steps`));
        expect(note(c)).toContain(MARQUEE);
        found = SECOND;
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        expect(note(c)).not.toContain(`Risk: ${MARQUEE}`);
    });
});

describe('a remake of the same talk, and Start fresh', () => {
    it('keeps an earlier risk as the note wrote it when the new reading tells it in other words, once', async () => {
        const { c, r, path } = await written();
        found = { ...FIRST, risks: [{ text: 'Storm damage to the rented marquee is possible on arrival' }, { text: CATERER }] };
        expect((await r.regenerate(path)).ok).toBe(true);
        r.stop();
        const text = note(c);
        expect(text.split(`Risk: ${MARQUEE}`)).toHaveLength(2);
        expect(text).not.toContain('Storm damage');
    });
    it('Start fresh reads anew and carries nothing over, after keeping the note as it was in the plugin folder', async () => {
        const { c, r, path } = await written();
        const before = note(c);
        found = SECOND;
        expect((await r.regenerate(path, undefined, { fresh: true })).ok).toBe(true);
        r.stop();
        const text = note(c);
        expect(text).not.toContain(MARQUEE);
        expect(text).not.toContain(CATERER);
        const kept = [...c.hidden.entries()].find(([k]) => k.endsWith('.before-fresh.md'));
        expect(kept?.[1]).toBe(before);
    });
});

describe('a new recording claimed while the names planner fails', () => {
    it('a planner that rejects is logged, and the claim still returns its meeting id', async () => {
        const c = make(ON);
        const r = new ProcessingRuntime(c.plugin, { ...agendaPorts(), names: () => ({ ...NAMES_GO, plan: () => Promise.reject(new Error('planner down')) }) as unknown as NamesPort });
        await r.start(); await rest(r);
        const claim = { plaudId: 'e'.repeat(32), kind: 'meeting' as const, kindSource: 'guessed' as const, notePath: '0 Inbox/New.md', audioPath: 'Audio/New.mp3', audioSha256: 'b'.repeat(64), planned: { present: [{ name: 'Anna' }], recorded: '2026-12-15' } };
        const claimed = await r.hooks()!.onImporting(claim);
        r.stop();
        expect(claimed.ok).toBe(true);
        expect(claimed.ok && typeof claimed.value.meetingId).toBe('string');
        expect(c.journal()[claim.plaudId]).toMatchObject({ stage: 'importing' });
    });
});

describe('a line the person takes out of Still open while the remake runs', () => {
    /** The agenda read during the making: the moment the person's edit lands, after the remake took its snapshot */
    const during: { edit: (() => void) | null } = { edit: null };
    const ports = (): ProcessingDeps => ({
        ...agendaPorts(),
        actions: () => ({
            decided: async () => ok(new Set<string>()), rekeyCandidates: () => [], rekeyVerified: async () => [],
            relabel: async (_: string, edit: (d: unknown) => Promise<{ result: unknown }>) => (await edit({ ok: true, value: () => new Set<string>() })).result,
        }) as never,
        agendaPoints: async () => { during.edit?.(); during.edit = null; return ok(['Hedge', 'Party place', 'Parking']); },
    });
    for (const [how, named] of [['without a names answer', false], ['with a names answer', true]] as const) {
        it(`is never written back (${how})`, async () => {
            const p = ports();
            const { c, r, path } = await written(p);
            if (named) p.names = () => names();
            found = SECOND;
            during.edit = () => c.files.set(path, note(c).replace(`- Risk: ${CATERER}\n`, ''));
            expect((await r.regenerate(path, named ? { moves: [], learned: [] } : undefined)).ok).toBe(true);
            r.stop();
            const text = note(c);
            expect(during.edit).toBeNull();
            expect(text).not.toContain(CATERER);
            expect(text.split(`Risk: ${MARQUEE}`)).toHaveLength(2);
        });
    }
});

describe('the inputs check counts the earlier matters only where the making reads them', () => {
    it('for a remake to a classic note the Decided and Still open lines are not part of it; to a brief note they are', async () => {
        const { c, r, path } = await written();
        const entry = c.journal().rec1;
        const signal = new AbortController().signal;
        const digest = (snapshot: string, target: 'brief' | 'classic'): Promise<string> => (r as unknown as { inputsDigest(e: unknown, s: AbortSignal, t: string, l: string): Promise<string> }).inputsDigest(entry, signal, snapshot, target);
        const before = note(c);
        const without = before.replace(`- Risk: ${CATERER}\n`, '');
        expect(await digest(before, 'classic')).toBe(await digest(without, 'classic'));
        expect(await digest(before, 'brief')).not.toBe(await digest(without, 'brief'));
        r.stop();
        expect(path).toBeTruthy();
    });
});
