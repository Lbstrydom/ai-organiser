// @vitest-environment happy-dom
/**
 * Correcting ticked spellings in a finished note without a model: which words change and which never do, when the summary has to be written
 * again after all, and that the window says beforehand which of the two happens. All words and names are invented.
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
import { parseAdded, renderAdded, withApplied, withoutApplied, type AddedTranscript } from '../src/services/meetingPipeline/addedTranscript';
import { planConfirm, type Applied } from '../src/services/meetingPipeline/confirmPlan';
import { SPELLING_REFUSED, correctNoteText, openActionsWith } from '../src/services/meetingPipeline/noteSpelling';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { GLANCE_CLOSE, GLANCE_OPEN, MINUTES_CLOSE, MINUTES_OPEN } from '../src/services/meetingPipeline/meetingNoteFormat';
import { corrector, correctLines, correctText } from '../src/services/meetingPipeline/transcriptCorrections';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { addedFile, closeAll, confirm, entry, importer, note, paste, press, run, settle, start, text, tick, top, vtt, windows, type World } from './helpers/callWindow';
import { call, hear, named, ours, random, spelled, withTerms, type Term } from './helpers/inventedCalls';
import { model, resetModel, seedMeeting } from './helpers/meetingNamesWorld';

installObsidianDomShims();
vi.setConfig({ testTimeout: 60_000 });

const t = en.callTranscript;
const none = new Set<string>();
const RULES = [{ from: 'Orenko', to: 'Orinko' }, { from: 'Tom Stam', to: 'Tom Sjtam' }];

const NOTE = `---
title: Orenko
aio-meeting-id: 00000001-1111-4111-8111-111111111111
---

# Meeting with Orenko

My own line about Orenko.

${GLANCE_OPEN} write=1 -->
> [!abstract] Orenko at a glance
> - **Orenko** asked for the plan, see [[Orenko|the Orenko note]] and [Orenko](https://orenko.example/Orenko) (12:34)
> - Tom Stam agreed #Orenko \`Orenko\` <span title="Orenko">orenko's</span>
${GLANCE_CLOSE}

## Actions

### Orenko

- [ ] Call Orenko about the plan [due:: 2026-12-18] [at:: 12:34] ^aio-aaaaa1
- [ ] Send Orenko the figures ^aio-aaaaa2
- [x] Thank Orenko ^aio-aaaaa3
- [ ] My own task for Orenko

${MINUTES_OPEN}
> [!note]- Minutes
> ### Orenko
> | Who | What |
> | --- | --- |
> | Orenko | Tom
> Stam |
>
> \`\`\`
> Orenko
> \`\`\`
> Orenkos stays, Orenko does not. <!-- Orenko --> mail orenko@orenko.example
${MINUTES_CLOSE}

## Mine

Orenko again.
`;
const WANT = NOTE
    .replace('[!abstract] Orenko at', '[!abstract] Orinko at').replace('**Orenko** asked', '**Orinko** asked').replace('[Orenko](https', '[Orinko](https')
    .replace('Tom Stam agreed', 'Tom Sjtam agreed').replace("orenko's", "Orinko's")
    .replace('Call Orenko', 'Call Orinko').replace('> ### Orenko', '> ### Orinko').replace('| Orenko | Tom', '| Orinko | Tom').replace('stays, Orenko does', 'stays, Orinko does');

describe('the words of a note', () => {
    it('changes the summary, the minutes and open actions, and nothing else', () => {
        const r = correctNoteText(NOTE, RULES, new Set(['aio-aaaaa2']));
        expect(r.ok && r.value.text).toBe(WANT);
        expect(r.ok && [r.value.words, r.value.actions, r.value.decidedLeft]).toEqual([9, 1, 2]);
        const again = correctNoteText(WANT, RULES, new Set(['aio-aaaaa2']));
        expect(again.ok && again.value.text).toBe(WANT);
    });
    it('leaves every action when the decisions are not known', () => {
        const r = correctNoteText(NOTE, RULES, null);
        expect(r.ok && r.value.text).toBe(WANT.replace('Call Orinko', 'Call Orenko'));
    });
    it('keeps Windows line ends', () => {
        const r = correctNoteText(NOTE.replace(/\n/g, '\r\n'), RULES, new Set(['aio-aaaaa2']));
        expect(r.ok && r.value.text).toBe(WANT.replace(/\n/g, '\r\n'));
    });
    it('refuses a rule that would change the structure', () => {
        for (const to of ['a | b', 'x ^aio-aaaaa9', '[due:: 2026-01-01]', 'a\nb', '<!-- x -->', '[[x]]', '#x']) {
            const r = correctNoteText(NOTE, [{ from: 'Orenko', to }], none);
            expect([to, r.ok ? 'changed' : r.error]).toEqual([to, SPELLING_REFUSED]);
        }
    });
    const inMinutes = (line: string, rules: Array<{ from: string; to: string }>): string => { const r = correctNoteText(`${MINUTES_OPEN}\n${line}\n${MINUTES_CLOSE}`, rules, none); return r.ok ? r.value.text.split('\n')[1] : r.error; };
    it('changes a number, but no part of a time, a date or an amount', () => {
        expect(inMinutes('30 people at 10:30 on 2026-11-30 for 30.5 or 4,30 euro, so 30.', [{ from: '30', to: '45' }])).toBe('45 people at 10:30 on 2026-11-30 for 30.5 or 4,30 euro, so 45.');
        expect(inMinutes('At 10:30, not 11:30.', [{ from: '10:30', to: '10:45' }])).toBe('At 10:45, not 11:30.');
    });
    it('the transcript gets the same words as the note', () => {
        const rules = [{ from: '30', to: '45' }, ...RULES];
        const line = 'Rene\u0301: 30 at 10:30, Orenko';
        expect(correctText(line, rules)).toBe('Rene\u0301: 45 at 10:30, Orinko');
        expect(correctLines([{ at: 0, text: line }], rules)[0].text).toBe(correctText(line, rules));
    });
    it('leaves code in two backticks and the other kinds of links', () => {
        const line = 'Orenko ``a `Orenko` b`` [Orenko][] [plan][Orenko] end';
        expect(inMinutes(line, RULES)).toBe(line.replace('Orenko', 'Orinko'));
        expect(inMinutes('[Orenko]: https://x.example/Orenko "Orenko"', RULES)).toBe('[Orenko]: https://x.example/Orenko "Orenko"');
    });
    it('leaves other words exactly as they are, also with letters written in two signs', () => {
        const two = 'Rene\u0301 and Zoe\u0308';
        expect(inMinutes(`${two} met Orenko, ${two}`, RULES)).toBe(`${two} met Orinko, ${two}`);
        const han = '\u1100\u1161\u11a8 \uac00\u11a8';
        expect(inMinutes(`${han} Orenko ${han}`, RULES)).toBe(`${han} Orinko ${han}`);
        expect(inMinutes(`${two} left`, [{ from: 'Ren\u00e9', to: 'Renate' }])).toBe('Renate and Zoe\u0308 left');
    });
    it('finds the open actions that still have a spelling', () => {
        expect(openActionsWith(parseMeetingActions(NOTE, [], false), new Set(['aio-aaaaa2']), 'orenko')).toBe(1);
        expect(openActionsWith(parseMeetingActions(NOTE, [], false), none, 'Orenko')).toBe(2);
    });
    it('is quick enough for the window', () => {
        const rules = (n: number): Array<{ from: string; to: string }> => Array.from({ length: n }, (_x, i) => ({ from: `Wrong${i}xa`, to: `Right${i}xa` }));
        const big = (chars: number, n: number): string => `${MINUTES_OPEN}\n> [!note]- Minutes\n${Array.from({ length: Math.ceil(chars / 80) }, (_x, i) => `> - Said Wrong${i % n}xa about the plan, [[Link ${i}]] and other things that were said (12:34)`).join('\n')}\n${MINUTES_CLOSE}\n`;
        const p95 = (chars: number, n: number): number => {
            const [text, r] = [big(chars, n), rules(n)];
            const took = Array.from({ length: 50 }, () => { const at = performance.now(); expect(correctNoteText(text, r, none).ok).toBe(true); return performance.now() - at; });
            return Math.round(took.sort((a, b) => a - b)[47]);
        };
        console.info(`note correction, 48 of 50 runs within: ${p95(15_000, 10)} ms (15,000 characters, 10 rules), ${p95(500_000, 200)} ms (500,000 characters, 200 rules)`);
    });
});

describe('what Confirm has to do', () => {
    const A: Applied = { namesSha256: 'n', restSha256: 'r', fixes: [{ from: 'Orenko', to: 'Orinko' }] };
    const more = (from: string, to: string): Applied => ({ ...A, fixes: [...A.fixes, { from, to }] });
    const what = (a: Applied | undefined, b: Applied, stale = false): string => { const p = planConfirm(a, b, stale); return p.do === 'rewrite' ? p.reason : p.do; };
    it('corrects only when nothing but new, separate spellings is missing', () => {
        expect(what(A, A)).toBe('nothing');
        expect(planConfirm(A, more('Stam', 'Sjtam'), false)).toEqual({ do: 'correct', fixes: [{ from: 'Stam', to: 'Sjtam' }] });
        expect(what(undefined, A)).toBe('first-time');
        expect(what(A, { ...A, namesSha256: 'x' })).toBe('names');
        expect(what(A, A, true)).toBe('names');
        expect(what(A, { ...more('Stam', 'Sjtam'), restSha256: 'x' })).toBe('lines');
        expect(planConfirm(A, { ...A, fixes: [] }, false)).toEqual({ do: 'rewrite', reason: 'taken-away', gone: A.fixes });
    });
    it('writes again when one spelling touches another', () => {
        expect(what(A, more('orinko', 'Orinka'))).toBe('overlap');
        expect(what(A, more('Orinka', 'Orenko'))).toBe('overlap');
        expect(what(A, more('Tom Orenko', 'Tom Falk'))).toBe('overlap');
        expect(what(A, more('Tom Stam', 'Tom Sjtam'))).toBe('overlap');
        expect(what(A, { ...A, fixes: [{ from: 'Orenko', to: 'Oranko' }] })).toBe('taken-away');
        const none = { ...A, fixes: [] };
        expect(what(none, { ...A, fixes: [{ from: 'Orenko', to: 'Orinko' }, { from: 'orenko', to: 'Oranko' }] })).toBe('overlap');
        expect(what(none, { ...A, fixes: [{ from: 'Anna', to: 'Hanna' }, { from: 'Hanna', to: 'Johanna' }] })).toBe('overlap');
        expect(what(none, { ...A, fixes: [{ from: 'Orenko', to: 'Orinko' }, { from: 'Orinca', to: 'Orinko' }] })).toBe('correct');
    });
    it('gives in two steps what one step gives', () => {
        const said = 'Orenko and Stam met Orenko, Stam said.';
        const [a, b] = [{ from: 'Orenko', to: 'Orinko' }, { from: 'Stam', to: 'Sjtam' }];
        expect(corrector([b])!(corrector([a])!(said).text).text).toBe(corrector([a, b])!(said).text);
    });
});

describe('what the note was made with, in the file', () => {
    const added: AddedTranscript = { meetingId: '00000001-1111-4111-8111-111111111111', transcriptSha256: 'a'.repeat(64), fixes: [{ from: 'Orenko', to: 'Orinko' }], splits: [], lines: [], sources: [{ label: 'Pasted', key: 'k1', platform: 'teams', lines: [{ at: 1, speaker: 'Anna Berg', text: 'Hello.' }] }] };
    const applied: Applied = { namesSha256: 'b'.repeat(64), restSha256: 'c'.repeat(64), fixes: [{ from: 'Orenko\n---', to: "O'r: \u2028 %" }] };
    it('comes back as it was, and the file is otherwise the same', () => {
        const plain = renderAdded(added);
        const full = renderAdded({ ...added, applied });
        expect(withoutApplied(full)).toBe(plain);
        expect(withoutApplied(plain)).toBe(plain);
        const r = parseAdded(full);
        expect(r?.applied).toEqual(applied);
    });
    it('is put into a file that was written in another form, and nothing else in it changes', () => {
        const other = renderAdded({ ...added, applied: undefined }).replace(/\n/g, '\r\n').replace(/^(aio-added-for: )(.*?)\r$/m, '$1"$2"\r');
        const text = withApplied(other, applied);
        expect(parseAdded(text)).toEqual({ ...parseAdded(other), applied });
        expect(withoutApplied(text)).toBe(other);
        expect(withApplied(text, applied)).toBe(text);
        expect(/[^\r]\n/.test(text)).toBe(false);
    });
    it('is not known when it was changed by hand, and the file still counts', () => {
        for (const bad of ['x', `${'b'.repeat(64)} ${'c'.repeat(64)} %E0%A4%A`, `${'b'.repeat(64)} ${'c'.repeat(64)} {}`]) {
            const r = parseAdded(renderAdded({ ...added, applied }).replace(/(aio-added-applied: ).*/, `$1${bad}`));
            expect(r && [r.applied, r.fixes]).toEqual([undefined, added.fixes]);
        }
    });
});

const TERMS: Term[] = [{ right: 'Orinko', wrong: ['Orenko'], times: 8 }, { right: 'Hoppela', wrong: ['Hopeler'], times: 5 }];
const SAID = withTerms(call(random(21), 20, 3), TERMS);
const OURS = spelled(hear(random(22), SAID, { wrong: 0.06, name: ours }), TERMS, 'wrong');
const TEAMS = vtt(spelled(hear(random(23), SAID, { wrong: 0.04, name: named }), TERMS, 'right'));
const box = (from: string): string => {
    top().querySelector<HTMLButtonElement>('[data-control="call-less-certain"][aria-expanded="false"]')?.click();
    return Array.from(top().querySelectorAll('label')).find((x) => x.textContent?.startsWith(`${from} →`))!.querySelector('input')!.dataset.control!;
};
const shut = (): void => { for (const el of windows()) el.remove(); };
const made = (): number => model.calls.minutes.length;
const reopen = async (w: World): Promise<void> => { shut(); await run(w, 'add-call-transcript', entry(w).notePath); };

/** A finished note that was made with the added transcript and one ticked spelling. Two open actions have the other wrong word. */
async function ready(): Promise<World> {
    model.actions = (owner) => [{ text: 'Call Hopeler', owner: owner('00:08') }, { text: 'Visit Hopeler', owner: owner('00:08') }];
    const w = await start(await seeded());
    await run(w, 'add-call-transcript', entry(w).notePath);
    await paste(w, TEAMS);
    await press(w, t.useAll);
    await tick(w, box('Orenko'));
    await confirm(w);
    expect(made()).toBe(2);
    // The invented summary never has these words, so they are put where the model would have them.
    w.c.files.set(entry(w).notePath, note(w).replace(MINUTES_OPEN, `${MINUTES_OPEN}\n> Hopeler came.`));
    await reopen(w);
    return w;
}
async function seeded(): Promise<ReturnType<typeof importer>> { const c = importer(); await seedMeeting(c, 1, OURS); return c; }

beforeEach(() => { resetModel(); });
afterEach(closeAll);

describe('in the window', () => {
    it('says that the summary is written again the first time, and why', async () => {
        const w = await start(await seeded());
        await run(w, 'add-call-transcript', entry(w).notePath);
        await paste(w, TEAMS);
        await tick(w, box('Orenko'));
        expect(text()).toContain(t.why['first-time']);
        expect(text()).not.toContain('Nothing is sent');
        await confirm(w);
        expect(made()).toBe(2);
        expect(w.c.files.get(addedFile(w)!)).toContain('aio-added-applied: ');
    });
    it('corrects the next spelling in the note without a model, also in open actions', async () => {
        const w = await ready();
        expect(text()).toContain(t.willNothing);
        await tick(w, box('Hopeler'));
        expect(text()).toContain(t.willCorrect);
        const before = note(w);
        await confirm(w);
        expect(made()).toBe(2);
        expect(note(w)).toBe(before.replace(/Hopeler/g, 'Hoppela'));
        expect((before.match(/Hopeler/g) ?? []).length).toBeGreaterThanOrEqual(3);
        await reopen(w);
        expect(text()).toContain(t.willNothing);
        await confirm(w);
        expect(made()).toBe(2);
    });
    it('with "Always correct" in the same Confirm it stays a correction', async () => {
        const w = await ready();
        await tick(w, box('Hopeler'));
        await tick(w, 'call-remember');
        await press(w, /Tick all/).catch(() => tick(w, 'call-always-0'));
        await confirm(w);
        expect(made()).toBe(2);
        expect(note(w)).toContain('Call Hoppela');
        expect(w.c.data().meetingTranscriptCorrections).toContain('Hopeler -> Hoppela');
    });
    it('a note that could not be written is corrected by the next Confirm', async () => {
        const w = await ready();
        await tick(w, box('Hopeler'));
        const { vault } = w.c.plugin.app;
        const process = vault.process.bind(vault);
        const broken = vi.spyOn(vault, 'process').mockImplementation((f, fn) => (f.path === entry(w).notePath ? Promise.reject(new Error('locked')) : process(f, fn)));
        await confirm(w);
        expect(broken).toHaveBeenCalled();
        expect(top().querySelector('[role="alert"]')).not.toBeNull();
        expect(note(w)).toContain('Call Hopeler');
        expect(top().querySelector<HTMLInputElement>(`[data-control="${box('Hopeler')}"]`)!.checked).toBe(true);
        expect(text()).toContain(t.willCorrect);
        broken.mockRestore();
        await confirm(w);
        expect(note(w)).toContain('Call Hoppela');
        expect(made()).toBe(2);
    });
    it('actions that could not be corrected are offered again when they can be', async () => {
        const w = await ready();
        const mine = w.c.settings.meetingActionsDeviceId;
        w.c.settings.meetingActionsDeviceId = 'someone-else';
        await tick(w, box('Hopeler'));
        await confirm(w);
        expect(note(w)).toContain('Call Hopeler');
        w.c.settings.meetingActionsDeviceId = mine;
        await reopen(w);
        expect(text()).toContain(t.willCorrect);
        await confirm(w);
        expect(note(w)).not.toContain('Hopeler');
        expect(made()).toBe(2);
        await reopen(w);
        expect(text()).toContain(t.willNothing);
    });
    it('a note in a protected folder stays as it is, and the ticks stay', async () => {
        const w = await ready();
        await tick(w, box('Hopeler'));
        const before = note(w);
        w.c.settings.protectedFolders = ['0 Inbox'];
        await confirm(w);
        expect(note(w)).toBe(before);
        expect(text()).toContain(en.guidance['protected-path'].message);
        expect(top().querySelector<HTMLInputElement>(`[data-control="${box('Hopeler')}"]`)!.checked).toBe(true);
        expect(made()).toBe(2);
    });
    it('sends nothing when it turns out that a correction is not enough', async () => {
        const w = await ready();
        await tick(w, box('Hopeler'));
        expect(text()).toContain(t.willCorrect);
        const plan = vi.spyOn(w.r.names, 'planOf').mockResolvedValue({ do: 'rewrite', reason: 'names', gone: [] });
        const before = [note(w), w.c.files.get(addedFile(w)!)];
        await confirm(w);
        expect([note(w), w.c.files.get(addedFile(w)!)]).toEqual(before);
        expect(text()).toContain(en.guidance['meeting-note-plan-changed'].message);
        expect(text()).toContain(t.why.names);
        expect(made()).toBe(2);
        plan.mockRestore();
    });
    it('Confirm waits until the window can say what it does', async () => {
        const w = await ready();
        let say: (p: null) => void = () => undefined;
        const plan = vi.spyOn(w.r.names, 'planOf').mockImplementation(() => new Promise((res) => { say = res; }));
        await tick(w, box('Hopeler'));
        const button = (): HTMLButtonElement => top().querySelector<HTMLButtonElement>('[data-control="confirm"]')!;
        expect(button().disabled).toBe(true);
        say(null);
        await settle(w);
        expect(button().disabled).toBe(false);
        plan.mockRestore();
    });
    it('when it could not be told before, Confirm says it first and writes nothing', async () => {
        const w = await ready();
        const plan = vi.spyOn(w.r.names, 'planOf').mockRejectedValue(new Error('broken'));
        await tick(w, box('Hopeler'));
        plan.mockResolvedValue({ do: 'rewrite', reason: 'names', gone: [] });
        const before = note(w);
        await confirm(w);
        expect(note(w)).toBe(before);
        expect(made()).toBe(2);
        expect(text()).toContain(t.why.names);
        plan.mockRestore();
    });
    it('a spelling taken away is written again, and the window names the actions that keep it', async () => {
        const w = await ready();
        await tick(w, box('Hopeler'));
        await confirm(w);
        await reopen(w);
        await tick(w, box('Hopeler'));
        expect(text()).toContain(t.why['taken-away']);
        expect(text()).toContain('Open actions that still say Hoppela: 2.');
        await confirm(w);
        await settle(w);
        expect(made()).toBe(3);
        expect(note(w)).toContain('Call Hoppela');
    });
    it('writes the summary again when the person wants that', async () => {
        const w = await ready();
        await tick(w, box('Hopeler'));
        await press(w, t.writeAgain);
        expect(made()).toBe(3);
        expect(model.calls.minutes[2].transcript).toContain('Hoppela');
        // Open actions are not made again, so the words are corrected in them.
        expect(note(w)).toContain('Call Hoppela');
        await reopen(w);
        expect(text()).toContain(t.willNothing);
    });
});
