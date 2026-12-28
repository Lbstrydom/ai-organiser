/** meetingNamesEverywhere: made-up meetings through the real runtimes. */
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

import { err, ok } from '../src/core/result';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { namedTalkCopy, nameKeptActions, relabelText } from '../src/services/meetingPipeline/keptActionNames';
import { earlierNames, renameText } from '../src/services/meetingPipeline/people/renameInNote';
import type { AnswerValue, NamesView } from '../src/services/meetingPipeline/people/meetingNamesService';
import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import { importer, launcher, model, resetModel, rest, review, seedMeeting, stubWindow, type Computer } from './helpers/meetingNamesWorld';
import { idOf } from './helpers/testUtils';

vi.setConfig({ testTimeout: 30_000 });

const running: PlaudRuntime[] = [];
const go = launcher(running);
const pathOf = (c: Computer): string => [...c.files].find(([p, t]) => !p.includes('transcript') && t.includes(`aio-meeting-id: ${idOf(1)}`))![0];
const note = (c: Computer): string => c.files.get(pathOf(c))!;
const open = async (r: PlaudRuntime): Promise<NamesView> => { const v = await r.names.open(idOf(1)); if (!v.ok) throw new Error(v.error); return v.value; };
const value = (one?: string, two?: string): AnswerValue => ({ present: [], labels: [...(one ? [{ label: 'Speaker 1', person: { name: one } }] : []), ...(two ? [{ label: 'Speaker 2', person: { name: two } }] : [])] });
const SEND = { featureFlags: { 'plaud-import': true, 'inbox-sweep': true, 'google-tasks-export': true }, tasksListId: 'list1' };
const WORDS = 'Tell the team (with Speaker 1) and keep Speaker 1 updated, not Speaker 10';
const COPY = '\n## Transcript\n\n[00:00] **Speaker 1:** Good morning.\n**Speaker 2** [00:08]: I spoke to Speaker 1 yesterday.\nSpeaker 10: Hello.\n';

async function save(r: PlaudRuntime, one: string, two: string): Promise<void> {
    const v = await open(r);
    const plan = r.names.planActions(v, [{ label: 'Speaker 1', name: one }, { label: 'Speaker 2', name: two }], { headings: new Map(), actions: new Map() });
    expect((await r.names.answer(idOf(1), 'named', value(one, two), v.basis)).ok).toBe(true);
    const done = await r.names.rewrite(idOf(1), plan ? { moves: plan.moves, learned: plan.learned } : undefined);
    expect(done).toMatchObject({ ok: true });
    await rest(r);
}

/** A finished note whose speakers have no names, with one action sent to Google and an older copy of the talk in it. */
async function unnamed(): Promise<{ c: Computer; r: PlaudRuntime }> {
    const c = importer({ ...SEND });
    model.actions = () => [{ text: WORDS, owner: 'Speaker 2' }, { text: 'Send Speaker 1 the figures', owner: 'Speaker 2' }];
    await seedMeeting(c, 1);
    const r = await go(c);
    expect((await r.names.answer(idOf(1), 'labels', value(), (await open(r)).basis)).ok).toBe(true);
    await rest(r);
    c.settings.meetingNamesFirst = true;
    c.files.set(pathOf(c), note(c) + COPY);
    await r.actions.claimReviewer();
    const m = await r.actions.open();
    if (!m.ok) throw new Error(m.error);
    const row = m.value.meetings[0].rows.find((x) => x.line.text === WORDS)!;
    expect(await r.actions.send([{ row, meeting: m.value.meetings[0] }])).toEqual({ ok: true, value: { sent: 1 } });
    return { c, r };
}

const offered = async (r: PlaudRuntime): Promise<string[]> => { const m = await r.actions.open(); if (!m.ok) throw new Error(m.error); return m.value.meetings.flatMap((x) => x.rows.filter((row) => row.state === 'open' || row.state === 'other-person').map((row) => row.line.text)); };
const sent = (r: PlaudRuntime): unknown[] => Object.values(r.actions.store.get().entries).map((e) => [e.revisions.at(-1)!.state, e.revisions.at(-1)!.exportId]);

beforeEach(() => { resetModel(); review.answer = 'accept'; stubWindow(); model.suggest = async () => ok([]); });
afterEach(() => { for (const r of running.splice(0)) r.stop(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('a saved name replaces Speaker N in the whole note', () => {
    it('in the words of every action, the sent one too, and in the copy of the talk; Speaker 10 and the spoken words stay', async () => {
        const { c, r } = await unnamed();
        const before = sent(r);
        await save(r, 'Bo Lund', 'Anna Berg');
        const now = note(c);
        expect(now).toContain('Tell the team (with Bo Lund) and keep Bo Lund updated, not Speaker 10');
        expect(now).toContain('Send Bo Lund the figures');
        expect(now).toContain('[00:00] **Bo Lund:** Good morning.');
        expect(now).toContain('**Anna Berg** [00:08]: I spoke to Speaker 1 yesterday.');
        expect(now).toContain('Speaker 10: Hello.');
        expect(sent(r)).toEqual(before);
        expect(await offered(r)).toEqual(['Send Bo Lund the figures']);
    });

    it('a different name on the same label leaves the words that say the old one', async () => {
        const { c, r } = await unnamed();
        const before = sent(r);
        await save(r, 'Bo Lund', 'Anna Berg');
        await save(r, 'Carl Dahl', 'Anna Berg');
        const now = note(c);
        expect(now).toContain('Send Bo Lund the figures');
        expect(now).toContain('keep Bo Lund updated');
        expect(sent(r).map((x) => (x as unknown[])[1])).toEqual(before.map((x) => (x as unknown[])[1]));
    });

    it('a note named before this fix catches up with one call, without names typed again or a model asked', async () => {
        const { c, r } = await unnamed();
        await save(r, 'Bo Lund', 'Anna Berg');
        c.files.set(pathOf(c), note(c).replace('[00:00] **Bo Lund:**', '[00:00] **Speaker 1:**').replace('Send Bo Lund', 'Send Speaker 1'));
        const calls = model.calls.prompts.length + model.calls.minutes.length;
        expect(await r.processing.labelsLeft(pathOf(c))).toBe(true);
        expect(await r.processing.putNames(pathOf(c))).toMatchObject({ ok: true });
        expect(note(c)).toContain('[00:00] **Bo Lund:**');
        expect(note(c)).toContain('Send Bo Lund the figures');
        expect(await r.processing.labelsLeft(pathOf(c))).toBe(false);
        expect(model.calls.prompts.length + model.calls.minutes.length).toBe(calls);
    });

    it.each(['dismiss', 'not-mine'] as const)('a %s action recorded in these words gets the name and stays decided, and one that got a date since is left and said to be changed', async (decision) => {
        const { c, r } = await unnamed();
        const m = await r.actions.open();
        if (!m.ok) throw new Error(m.error);
        const row = m.value.meetings[0].rows.find((x) => x.line.text === 'Send Speaker 1 the figures')!;
        expect((await r.actions.settle([{ row, meeting: m.value.meetings[0] }], decision)).ok).toBe(true);
        const before = sent(r);
        await save(r, 'Bo Lund', 'Anna Berg');
        expect(note(c)).toContain('Send Bo Lund the figures');
        expect(sent(r)).toEqual(before);
        expect(await offered(r)).toEqual([]);
        // A date put on it afterwards is a change of the person's: said so, and nothing was ever sent for it
        c.files.set(pathOf(c), note(c).replace('Send Bo Lund the figures', 'Send Bo Lund the figures [due:: 2027-01-05]'));
        const after = await r.actions.open();
        if (!after.ok) throw new Error(after.error);
        expect(after.value.meetings[0].rows.find((x) => x.line.text === 'Send Bo Lund the figures')).toMatchObject({ state: 'changed', unsent: true });
    });

    it('an earlier name that is also a word changes who speaks, not the words of an action', () => {
        const note = '## Actions\n\n### Ann\n- [ ] Book the room in May ^aio-abc123\n';
        expect(nameKeptActions(note, [], [], new Set(), new Set(), new Map([['May', 'Maja Lind']])).text).toBe(note);
        expect(namedTalkCopy('## Transcript\n\nMay: Hello in May.\n', new Map([['May', 'Maja Lind']]))).toContain('Maja Lind: Hello in May.');
    });

    it('a name that already stands in full is not doubled', () => {
        const renames = [{ from: 'Anna', to: 'Anna Berg' }, { from: 'Lund', to: 'Bo Lund' }];
        expect(renameText('Anna Berg and Anna; Bo Lund and Lund', renames)).toBe('Anna Berg and Anna Berg; Bo Lund and Bo Lund');
        expect(renameText('Anna Bergman', renames)).toBe('Anna Berg Bergman');
        expect(renameText('JoAnna Berg', renames)).toBe('JoAnna Berg');
        expect(renameText('JoAnn Lee', [{ from: 'Lee', to: 'Ann Lee' }])).toBe('JoAnn Ann Lee');
        expect(relabelText('Anna Berg asks Anna', new Map([['Anna', 'Anna Berg']]))).toBe('Anna Berg asks Anna Berg');
    });

    it('says why when the action record cannot be read, instead of reporting success', async () => {
        const { c, r } = await unnamed();
        await save(r, 'Bo Lund', 'Anna Berg');
        const before = note(c);
        vi.spyOn(r.actions, 'decided').mockResolvedValue(err('meeting-actions-other-device'));
        expect(await r.processing.putNames(pathOf(c))).toEqual(err('meeting-actions-other-device'));
        expect(note(c)).toBe(before);
    });

    it.each([
        ['a first name inside a full name', 'Anna', 'Anna Berg'],
        ['a surname inside a full name', 'Berg', 'Anna Berg'],
        ['half of a hyphenated name', 'Marie', 'Anne-Marie Berg'],
        ['a hyphenated name', 'Anne-Marie', 'Anne-Marie Berg'],
        ["a name after an apostrophe", 'Neil', "Sean O'Neil"],
    ])('%s: saving names and putting them in a second time change nothing', async (_what, short, full) => {
        const { c, r } = await unnamed();
        const body = (): string => note(c).replace(/ write=[\w-]+/g, '');
        await save(r, short, 'Cleo Dahl');
        await save(r, full, 'Cleo Dahl');
        const once = body();
        expect(once).toContain(`Send ${short} the figures`);
        expect(once).not.toContain(`${short} ${short}`);
        expect(await r.processing.labelsLeft(pathOf(c))).toBe(false);
        await save(r, full, 'Cleo Dahl');
        expect(body()).toBe(once);
        for (let i = 0; i < 2; i++) expect((await r.processing.putNames(pathOf(c))).ok).toBe(true);
        expect(body()).toBe(once);
    });

    it.each([['Anna', 'Anna Berg'], ['Berg', 'Anna Berg'], ['Marie', 'Anne-Marie Berg'], ['Neil', "Sean O'Neil"]])('%s to %s is no earlier name to replace, and each way of replacing runs twice to the same text', (short, full) => {
        const earlier = earlierNames([{ label: 'Speaker 1', name: full }], [{ label: 'Speaker 1', names: [short, full] }], [], []);
        expect([...earlier]).toEqual([]);
        const text = `## Actions\n\n### ${short}\n- [ ] Ask ${short} and ${full} ^aio-abc123\n\n## Transcript\n\n${short}: Hello ${full}.\n`;
        const labels = [{ label: 'Speaker 1', name: full }];
        expect(nameKeptActions(text, labels, [], new Set(), new Set(), earlier).text).toBe(text);
        // The remake's own way, over the plugin's blocks and the brief: the longer name once, never again
        const renames = [{ from: short, to: full }];
        const once = renameText(text, renames);
        expect(renameText(once, renames)).toBe(once);
        const talk = namedTalkCopy(text, new Map(renames.map((x) => [x.from, x.to])));
        expect(namedTalkCopy(talk, new Map(renames.map((x) => [x.from, x.to])))).toBe(talk);
    });

    it.each([['Jenna', 'Marco Rossi'], ['Lena', 'Roland'], ['Pia', 'Jan'], ['Jan', 'Jen']])('a label that stood for %s and now for %s: that is no earlier name, and no line about them changes', async (other, now) => {
        const { c, r } = await unnamed();
        await save(r, other, 'Cleo Dahl');
        c.files.set(pathOf(c), note(c).replace('Send ' + other + ' the figures', 'Send Tom and ' + other + ' an example'));
        await save(r, now, 'Cleo Dahl');
        expect(note(c)).toContain('Send Tom and ' + other + ' an example');
        expect(await r.processing.labelsLeft(pathOf(c))).toBe(false);
        const before = note(c);
        expect(await r.processing.putNames(pathOf(c))).toEqual(ok({ unchanged: true }));
        expect(note(c)).toBe(before);
    });

    it('a spelling the person corrected is replaced, and not while somebody of that name is there', () => {
        const labels = [{ label: 'Speaker 1', name: 'Jon Berg' }];
        const filed = [{ label: 'Speaker 1', names: ['John Berg', 'Jon Berg'] }];
        const rules = [{ from: 'John', to: 'Jon' }];
        expect(earlierNames(labels, filed, [], []).size).toBe(0);
        expect(earlierNames(labels, filed, [], rules).get('John Berg')).toBe('Jon Berg');
        expect(earlierNames(labels, filed, ['John Ash'], rules).get('John')).toBeUndefined();
        expect(earlierNames([{ label: 'Speaker 1', name: 'Zoë Mäkinen' }], [{ label: 'Speaker 1', names: ['Zoe Makinen'] }], [], []).get('Zoe Makinen')).toBe('Zoë Mäkinen');
    });

    it('replaces no older name while the added transcript cannot be read', async () => {
        const { c, r } = await unnamed();
        c.settings.meetingTranscriptCorrections = ['John -> Jon'];
        await save(r, 'John Berg', 'Cleo Dahl');
        await save(r, 'Jon Berg', 'Cleo Dahl');
        c.files.set(pathOf(c), note(c).replace(/Send [^\n]*? the figures/, 'Send John Berg the figures'));
        vi.spyOn(r.processing.added, 'read').mockResolvedValue(err('unreadable'));
        expect(await r.processing.labelsLeft(pathOf(c))).toBe(false);
        vi.mocked(r.processing.added.read).mockRestore();
        expect(await r.processing.labelsLeft(pathOf(c))).toBe(true);
    });

    it('unnamed steps get no owner from their words', async () => {
        const { c, r } = await unnamed();
        await save(r, 'Bo Lund', 'Anna Berg');
        expect(parseMeetingActions(note(c), ['Owen'], false).lines).toHaveLength(2);
    });
});
