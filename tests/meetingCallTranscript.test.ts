// @vitest-environment happy-dom
/**
 * Adding the Teams, Zoom or Meet transcript of a call to the note of its recording, through the real windows, services and runtimes: what
 * is shown, what is stored, what the summary is made from, and that no second note appears. All words and names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(t: string): void { this.modalEl.setAttribute('data-title', t); }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { if (!this.modalEl.isConnected) return; this.modalEl.remove(); this.onClose(); }
    }
    class ButtonComponent {
        buttonEl = document.createElement('button');
        constructor(parent: HTMLElement) { parent.append(this.buttonEl); }
        setButtonText(t: string): this { this.buttonEl.textContent = t; return this; }
        onClick(fn: () => void): this { this.buttonEl.addEventListener('click', fn); return this; }
        setCta(): this { return this; }
        setDisabled(d: boolean): this { this.buttonEl.disabled = d; return this; }
    }
    return { ...real, ButtonComponent, requestUrl: vi.fn(), Modal: DomModal, setIcon: vi.fn(), setTooltip: vi.fn() };
});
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

import type { PlaudRuntime } from '../src/services/plaudImport/plaudRuntime';
import type { TranscriptLine } from '../src/services/meetingPipeline/transcriptFile';
import { registerPlaudImportCommands } from '../src/commands/plaudImportCommands';
import { en } from '../src/i18n/en';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { PEOPLE, call, hear, named, ours, random } from './helpers/inventedCalls';
import { computer, copy, launch, model, owner, resetModel, rest, seedMeeting, type Computer } from './helpers/meetingNamesWorld';

installObsidianDomShims();
vi.setConfig({ testTimeout: 60_000 });

const t = en.callTranscript;
const running: PlaudRuntime[] = [];
const MEETING = '00000001-1111-4111-8111-111111111111';
const HELD = { stage: 'kept-out', code: 'meeting-names-waiting' } as const;
const SAID = call(random(11), 20, 4);
/** The recording does not hear David, and starts two minutes late. */
const OURS = hear(random(12), SAID, { wrong: 0.12, name: (w) => (w === 3 ? null : ours(w)), from: 120, shift: -120 });
const clock = (s: number): string => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s) % 60).padStart(2, '0')}.000`;
const vtt = (lines: readonly TranscriptLine[]): string => `WEBVTT\n\n${lines.map((l) => `${clock(l.at)} --> ${clock(l.at + 4)}\n<v ${l.speaker}>${l.text}</v>\n`).join('\n')}`;
const TEAMS = vtt(hear(random(13), SAID, { wrong: 0.08, name: named }));
const OTHER = vtt(hear(random(14), call(random(15), 20, 4), { wrong: 0.08, name: named }));
const sentence = /^\[\d\d:\d\d(?::\d\d)?\] David Holm: /m;

type Command = { id: string; callback?: () => void; checkCallback?: (checking: boolean) => boolean };
interface World { c: Computer; r: PlaudRuntime; commands: Map<string, Command>; opened: string[]; active: { path: string | null } }
async function start(c: Computer): Promise<World> {
    const commands = new Map<string, Command>();
    const opened: string[] = [];
    const active = { path: null as string | null };
    const r = await launch(c);
    running.push(r);
    Object.assign(c.plugin, { plaudImport: r, addCommand: (x: Command) => { commands.set(x.id, x); } });
    const { app } = c.plugin;
    Object.assign(app.workspace, { openLinkText: async (p: string) => { opened.push(p); }, getActiveFile: () => (active.path === null ? null : app.vault.getFileByPath(active.path)) });
    registerPlaudImportCommands(c.plugin);
    return { c, r, commands, opened, active };
}
const importer = (over: object = {}): Computer => owner(computer('alpha', { meetingNameSpeakers: false, meetingAddTranscript: true, ...over }));
/** Until nothing changes any more: no work is announced, and the windows, files and journal stay the same for some turns. */
const settle = async (w: World): Promise<void> => {
    let last = '';
    let same = 0;
    for (let i = 0; i < 400 && same < 4; i++) {
        await new Promise((res) => setTimeout(res, 10));
        await rest(w.r);
        const shown = document.body.textContent ?? '';
        const now = JSON.stringify([shown, w.c.writes.length, w.c.files.size, w.c.journal(), w.opened.length]);
        const busy = [t.comparing, w.c.plugin.t.meetingNames.opening].some((x) => shown.includes(x));
        same = now === last && !busy ? same + 1 : 0;
        last = now;
    }
    if (same < 4) throw new Error('the window never came to rest');
};
const entry = (w: World): { notePath: string; transcriptPath?: string; stage: string } => w.c.journal().rec1;
const note = (w: World): string => w.c.files.get(entry(w).notePath)!;
const addedFile = (w: World): string | undefined => [...w.c.files.keys()].find((p) => p.endsWith('(added).md'));
const meetings = (w: World): string[] => [...w.c.files].filter(([p, text]) => p.startsWith('0 Inbox/') && text.includes('aio-meeting-id')).map(([p]) => p);

const windows = (): HTMLElement[] => Array.from(document.body.children) as HTMLElement[];
const top = (): HTMLElement => { const all = windows(); if (all.length === 0) throw new Error('no window is open'); return all[all.length - 1]; };
const all = (): HTMLButtonElement[] => Array.from(top().querySelectorAll('button'));
const press = async (w: World, what: string | RegExp): Promise<void> => {
    const b = all().find((x) => (typeof what === 'string' ? x.textContent === what || x.dataset.control === what : what.test(x.textContent ?? '')));
    if (!b) throw new Error(`no button ${String(what)} in: ${all().map((x) => x.textContent).join(' | ')}`);
    b.click();
    await settle(w);
};
const tick = async (w: World, control: string): Promise<void> => { const b = top().querySelector<HTMLInputElement>(`input[data-control="${control}"]`)!; b.checked = !b.checked; b.dispatchEvent(new Event('change')); await settle(w); };
const ticks = (): HTMLInputElement[] => Array.from(top().querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-control^="call-"]'));
const text = (): string => top().textContent ?? '';
const run = async (w: World, id: string, path?: string): Promise<boolean> => {
    if (path !== undefined) w.active.path = path;
    const cmd = w.commands.get(id)!;
    if (cmd.checkCallback?.(true) === false) return false;
    if (cmd.checkCallback) cmd.checkCallback(false); else cmd.callback?.();
    await settle(w);
    return true;
};
const paste = async (w: World, what: string): Promise<void> => { const box = top().querySelector('textarea')!; box.value = what; box.dispatchEvent(new Event('input')); await press(w, t.usePaste); };
const confirm = (w: World): Promise<void> => press(w, /^(?:Confirm|Save)/);

beforeEach(() => { resetModel(); });
afterEach(() => { for (const el of windows()) el.remove(); for (const r of running.splice(0)) r.stop(); vi.restoreAllMocks(); });

describe('a meeting that waits for names', () => {
    it('gets the names, the missing lines and one summary; the recording keeps its transcript', async () => {
        const c = importer({ meetingNamesFirst: true });
        await seedMeeting(c, 1, OURS, HELD);
        const w = await start(c);
        const raw = c.files.get(entry(w).transcriptPath!)!;
        expect(await run(w, 'add-call-transcript', entry(w).notePath)).toBe(true);
        expect(windows()).toHaveLength(2);
        await paste(w, TEAMS);
        expect(windows()).toHaveLength(1);
        expect(text()).toContain(t.sameCall);
        // Nothing is filled in or ticked, and nothing is stored, before the person says so.
        expect(ticks().length).toBeGreaterThan(0);
        expect(ticks().filter((b) => b.checked)).toEqual([]);
        expect(addedFile(w)).toBeUndefined();
        await press(w, t.useAll);
        for (const who of [0, 1, 2]) expect(top().querySelector(`[data-slot="${ours(who)}"]`)?.textContent).toContain(PEOPLE[who]);
        await tick(w, 'call-missing-during');
        await confirm(w);
        expect(model.calls.minutes).toHaveLength(1);
        const sent = model.calls.minutes[0].transcript;
        expect(sent).toContain('Anna Berg');
        expect(sent).toMatch(sentence);
        // What was not ticked is not sent: the words before the recording started.
        const early = /<v [^>]+>(.{30,})<\/v>/.exec(TEAMS)![1];
        expect(addedFile(w) && c.files.get(addedFile(w)!)).toContain(early);
        expect(sent).not.toContain(early);
        expect(entry(w).stage).toBe('written');
        expect(c.files.get(entry(w).transcriptPath!)).toBe(raw);
        expect(addedFile(w)).toBeDefined();
        expect(meetings(w)).toHaveLength(1);
    });
    it('stays as it was when the chooser is closed, or the transcript is of another call', async () => {
        const c = importer({ meetingNamesFirst: true });
        await seedMeeting(c, 1, OURS, HELD);
        const w = await start(c);
        const before = [...c.files];
        await run(w, 'add-call-transcript', entry(w).notePath);
        await paste(w, OTHER);
        expect(windows()).toHaveLength(2);
        expect(text()).toContain('These do not look like the same call.');
        expect(top().querySelector('textarea')!.value).toBe(OTHER);
        await paste(w, 'just some words');
        expect(windows()).toHaveLength(2);
        expect(top().querySelector('[role="alert"]')!.textContent).not.toBe('');
        expect([...c.files]).toEqual(before);
        expect(model.calls.minutes).toHaveLength(0);
    });
});

describe('a finished meeting', () => {
    it('is written again with what was ticked, in the same note; what the person wrote stays', async () => {
        const c = importer();
        await seedMeeting(c, 1, OURS);
        const w = await start(c);
        expect(entry(w).stage).toBe('written');
        c.files.set(entry(w).notePath, `${note(w)}\n## My own notes\nKeep this.\n`);
        await run(w, 'add-call-transcript', entry(w).notePath);
        await paste(w, TEAMS);
        await press(w, t.useAll);
        await tick(w, 'call-missing-during');
        expect(text()).toContain(t.replaces);
        await confirm(w);
        expect(model.calls.minutes).toHaveLength(2);
        expect(model.calls.minutes[1].transcript).toMatch(sentence);
        expect(model.calls.minutes[1].transcript).toContain('Mia Lund');
        expect(note(w)).toContain('Keep this.');
        expect(meetings(w)).toHaveLength(1);
    });
    it('replaces names that stood at other speakers, in one step and only when asked', async () => {
        const c = importer();
        await seedMeeting(c, 1, OURS);
        const w = await start(c);
        const slots = (): string[] => Array.from(top().querySelectorAll<HTMLElement>('[data-slot]')).map((x) => x.textContent ?? '');
        await run(w, 'name-meeting-speakers', entry(w).notePath);
        const labels = Array.from(top().querySelectorAll<HTMLElement>('[data-slot]')).map((x) => x.dataset.slot!);
        const right = labels.map((l) => PEOPLE[[0, 1, 2].find((who) => ours(who) === l)!]);
        // The first two the wrong way round, one of them by the first name only.
        const first = right[0].split(' ')[0];
        const wrong = [right[1], first, right[2]];
        for (const [i, name] of wrong.entries()) {
            top().querySelector(`[data-control="speaker-${labels[i]}"]`)!.dispatchEvent(new Event('change'));
            const field = top().querySelector<HTMLInputElement>('input[type="text"], input[type="search"]')!;
            field.value = name;
            field.dispatchEvent(new Event('input'));
            await press(w, new RegExp(`Add.*${name}`));
        }
        expect(slots()).toEqual(wrong);
        await confirm(w);
        for (const el of windows()) el.remove();
        await run(w, 'add-call-transcript', entry(w).notePath);
        await paste(w, TEAMS);
        expect(slots()).toEqual(wrong);
        expect(text()).toContain(`${labels[0]}: ${first}, not ${right[1]}`);
        expect(all().map((x) => x.dataset.control)).not.toContain('use-suggested');
        await press(w, 'call-replace-all');
        // The person who was named by a first name stays that person.
        expect(slots()).toEqual([first, right[1], right[2]]);
        expect(all().map((x) => x.dataset.control)).not.toContain('call-replace-all');
    });
    it('opens with what was ticked; adding the same text again changes nothing; Remove takes it all away', async () => {
        const c = importer();
        await seedMeeting(c, 1, OURS);
        const w = await start(c);
        await run(w, 'add-call-transcript', entry(w).notePath);
        await paste(w, TEAMS);
        await press(w, t.useAll);
        await tick(w, 'call-missing-during');
        await confirm(w);
        for (const el of windows()) el.remove();
        const stored = c.files.get(addedFile(w)!)!;
        await run(w, 'add-call-transcript', entry(w).notePath);
        expect(windows()).toHaveLength(1);
        expect(ticks().filter((b) => b.checked).map((b) => b.dataset.control)).toEqual(['call-missing-during']);
        await press(w, 'call-transcript');
        await paste(w, TEAMS);
        expect(top().querySelectorAll('[data-control^="call-remove-"]')).toHaveLength(1);
        expect(c.files.get(addedFile(w)!)).toBe(stored);
        await press(w, 'call-remove-0');
        expect(text()).toContain(t.takenAway);
        expect(addedFile(w)).toBeDefined();
        await confirm(w);
        expect(addedFile(w)).toBeUndefined();
        expect(model.calls.minutes).toHaveLength(3);
        expect(model.calls.minutes[2].transcript).not.toMatch(sentence);
    });
    it('shows why a file that was changed by hand cannot be used, and offers no Add beside it', async () => {
        const c = importer();
        await seedMeeting(c, 1, OURS);
        const w = await start(c);
        c.files.set(entry(w).transcriptPath!.replace(/\.md$/, ' (added).md'), `---\naio-added-transcript-of: ${MEETING}\n---\nnot ours\n`);
        await run(w, 'add-call-transcript', entry(w).notePath);
        expect(windows()).toHaveLength(1);
        expect(text()).toContain('was changed or is there twice');
        expect(top().querySelector('[data-control="call-transcript"]')).toBeNull();
    });
});

describe('where it is not offered', () => {
    it('off: no command, no question, and nothing is read', async () => {
        const c = importer({ meetingAddTranscript: false, meetingNamesFirst: true });
        await seedMeeting(c, 1, OURS, HELD);
        const w = await start(c);
        expect(await run(w, 'add-call-transcript', entry(w).notePath)).toBe(false);
        const open = vi.spyOn(w.r.calls, 'open');
        expect(await run(w, 'name-meeting-speakers')).toBe(true);
        expect(top().querySelector('.ai-organiser-names-added')).toBeNull();
        expect(text()).not.toContain(t.ask);
        expect(open).not.toHaveBeenCalled();
    });
    it('a computer that does not import gets the names, but no spellings or lines, and writes no file', async () => {
        const c = importer();
        await seedMeeting(c, 1, OURS);
        const a = await start(c);
        const other = computer('beta', { meetingNameSpeakers: false, meetingAddTranscript: true, plaudImportDeviceId: c.settings.plaudImportDeviceId });
        await copy(c, other, null, () => true);
        const w = await start(other);
        const path = entry(a).notePath;
        await run(w, 'add-call-transcript', path);
        await paste(w, TEAMS);
        expect(text()).toContain(t.otherComputer);
        expect(ticks()).toEqual([]);
        await press(w, t.useAll);
        await confirm(w);
        expect(addedFile(w)).toBeUndefined();
        expect([...other.files.keys()].some((p) => p.includes('aio-people-'))).toBe(true);
    });
    it('a note that was made from such a transcript', async () => {
        const c = importer({ meetingTranscriptImport: true });
        c.files.set('Exports/planning.vtt', TEAMS);
        const w = await start(c);
        const made = await w.r.processing.importTranscript({ path: 'Exports/planning.vtt', basename: 'planning', extension: 'vtt', mtime: Date.parse('2026-12-02T12:00:00Z') });
        await settle(w);
        if (!made.ok) throw new Error(made.error);
        expect(await run(w, 'add-call-transcript', made.value.notePath)).toBe(false);
    });
});

describe('no second note by accident', () => {
    const both = { meetingTranscriptImport: true };
    it('asks, and adds the transcript to the note that is there', async () => {
        const c = importer(both);
        await seedMeeting(c, 1, OURS);
        const w = await start(c);
        await run(w, 'import-meeting-transcript');
        const box = top().querySelector('textarea')!;
        box.value = TEAMS;
        box.dispatchEvent(new Event('input'));
        top().querySelector<HTMLInputElement>('input[type="date"]')!.value = '2026-12-02';
        await press(w, t.make);
        expect(text()).toContain('This looks like the same call');
        expect(meetings(w)).toHaveLength(1);
        await press(w, t.addToNote);
        expect(text()).toContain(t.sameCall);
        await press(w, t.useAll);
        await confirm(w);
        expect(meetings(w)).toHaveLength(1);
        for (const el of windows()) el.remove();
        // The same text once more: it is known.
        await run(w, 'import-meeting-transcript');
        const again = top().querySelector('textarea')!;
        again.value = TEAMS;
        again.dispatchEvent(new Event('input'));
        await press(w, t.make);
        expect(text()).toContain('was already added');
        await press(w, t.openNote);
        expect(w.opened).toContain(entry(w).notePath);
        expect(meetings(w)).toHaveLength(1);
    });
    it('makes a separate note when the person wants one, with the title and date given', async () => {
        const c = importer(both);
        await seedMeeting(c, 1, OURS);
        const w = await start(c);
        await run(w, 'import-meeting-transcript');
        const box = top().querySelector('textarea')!;
        box.value = TEAMS;
        box.dispatchEvent(new Event('input'));
        top().querySelector<HTMLInputElement>('input[type="date"]')!.value = '2026-12-02';
        top().querySelector<HTMLInputElement>('input[type="text"]')!.value = 'Weekly planning';
        await press(w, t.make);
        await press(w, t.separate);
        expect(meetings(w)).toHaveLength(2);
        expect(w.opened[0]).toBe('0 Inbox/2026-12-02 Weekly planning.md');
        // Both are there: the recording's note can still take the other one, and says so.
        const own = Object.values(c.journal()).find((e) => e.source)!;
        for (const el of windows()) el.remove();
        await run(w, 'add-call-transcript', entry(w).notePath);
        await press(w, new RegExp(`\\(${t.meetingNote}\\)$`));
        expect(text()).toContain(t.twoNotes);
        await press(w, t.openOther);
        expect(w.opened.at(-1)).toBe(own.notePath);
    });
    it('leaves a file in the meeting inbox where it is and says which note it belongs to', async () => {
        const c = importer({ meetingInboxEnabled: true, meetingInboxFolder: 'Meeting inbox' });
        await seedMeeting(c, 1, OURS);
        const path = 'Meeting inbox/2026-12-02 call.vtt';
        c.files.set(path, TEAMS);
        const w = await start(c);
        const told: unknown[] = [];
        (w.r.processing as unknown as { deps: { inboxRefused: (r: unknown[]) => void } }).deps.inboxRefused = (r) => told.push(...r);
        const real = Date.now();
        const at = vi.spyOn(Date, 'now');
        for (const minute of [1, 2, 3]) { at.mockReturnValue(real + minute * 60_000); await w.r.processing.lookInInbox(); await rest(w.r); }
        at.mockRestore();
        expect(told).toEqual([{ path, code: 'meeting-transcript-same-call', note: entry(w).notePath.replace(/^.*\/|\.md$/g, '') }]);
        expect(c.files.get(path)).toBe(TEAMS);
        expect(meetings(w)).toHaveLength(1);
    });
    it('imports as always while the setting is off, or when the call was another one', async () => {
        for (const [setting, lines] of [[false, TEAMS], [true, OTHER]] as const) {
            const c = importer({ ...both, meetingAddTranscript: setting });
            await seedMeeting(c, 1, OURS);
            c.files.set('Exports/2026-12-02 planning.vtt', lines);
            const w = await start(c);
            const made = await w.r.processing.importTranscript({ path: 'Exports/2026-12-02 planning.vtt', basename: '2026-12-02 planning', extension: 'vtt', mtime: 0 });
            await settle(w);
            expect(made.ok).toBe(true);
            expect(meetings(w)).toHaveLength(2);
        }
    });
});
