// @vitest-environment happy-dom
/** A meeting is to review or done: the real service, window, waiting rows and counter over one small vault of made-up meetings. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async (orig) => {
    const real = await orig<typeof import('./mocks/obsidian')>();
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        titleEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(): void { /* not looked at */ }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { this.modalEl.remove(); this.onClose(); }
    }
    return { ...real, Modal: DomModal };
});
vi.mock('../src/commands/inboxSweepCommands', () => ({ runSendApproved: vi.fn(async () => undefined) }));
vi.mock('../src/ui/utils/openExistingNote', () => ({ openExistingNote: vi.fn(), openLinkedNote: vi.fn() }));

import { en } from '../src/i18n/en';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { MeetingActionsService } from '../src/services/meetingPipeline/meetingActionsService';
import { buildSnapshot, collectMeetingNotes, meetingItems } from '../src/services/process/waitingModel';
import { MeetingActionsReviewModal } from '../src/ui/modals/MeetingActionsReviewModal';
import { createTFile, MarkdownView, type TFile } from './mocks/obsidian';
import { installObsidianDomShims } from './helpers/obsidianDom';
import { flush } from './helpers/testUtils';

const t = en.meetingPipeline;
const DEVICE = 'aaaa0000-0000';
const id = (n: number): string => `11111111-2222-4333-8444-00000000000${n}`;
const note = (n: number, actions: string[], status = 'pending'): string =>
    ['---', `aio-meeting-id: ${id(n)}`, 'aio-note-type: meeting', `aio-actions: ${status}`, '---', `# Meeting ${n}`, '', '## Actions', '', ...actions, ''].join('\n');
const MINE = ['### Owen', '- [ ] Draft the plan ^aio-aaaaaa', '', '### Anna', '- [ ] Book the hall ^aio-bbbbbb'];
const THEIRS = ['### Anna', '- [ ] Order the chairs ^aio-cccccc', '', '### Ben', '- [ ] Print the signs ^aio-dddddd'];

function world(notes: Record<string, string>) {
    const texts = new Map(Object.entries(notes));
    const files = new Map<string, TFile>();
    for (const path of texts.keys()) { const f = createTFile(path); f.stat = { ctime: 1, mtime: 1, size: 1 }; files.set(path, f); }
    const front = (f: { path: string }): Record<string, string> =>
        Object.fromEntries((/^---\n([\s\S]*?)\n---/.exec(texts.get(f.path) ?? '')?.[1] ?? '').split('\n').map((l) => l.split(': ') as [string, string]));
    // Obsidian reads a written note's properties again only a moment later
    let kept: Map<string, Record<string, string>> | null = null;
    // An edit that arrives between the read for a mark and its write
    let pendingEdit: { path: string; fn: (s: string) => string } | null = null;
    const arrive = (path: string): void => {
        if (pendingEdit?.path !== path) return;
        texts.set(path, pendingEdit.fn(texts.get(path)!));
        pendingEdit = null;
    };
    const leaves: Array<{ view: MarkdownView }> = [];
    // What the file still holds while an open note's editor is ahead of it
    const behind = new Map<string, string>();
    const openNote = (path: string): void => {
        behind.set(path, texts.get(path)!);
        const editor = {
            getValue: () => texts.get(path)!, getCursor: () => 0, posToOffset: (o: number) => o, offsetToPos: (o: number) => o, getSelection: () => '', somethingSelected: () => false,
            replaceRange: (text: string, a: number, b: number) => { const now = texts.get(path)!; texts.set(path, now.slice(0, a) + text + now.slice(b)); },
        };
        leaves.push({ view: Object.assign(new MarkdownView(), { file: files.get(path)!, editor }) });
    };
    let data: Record<string, unknown> = {};
    const stored = new Map<string, string>();
    const plugin = {
        t: en,
        settings: { ...DEFAULT_SETTINGS, meetingActionsDeviceId: DEVICE, meetingMyNames: ['Owen'] },
        saveSettings: async () => undefined,
        loadData: async () => JSON.parse(JSON.stringify(data)) as unknown,
        saveData: async (d: Record<string, unknown>) => { data = JSON.parse(JSON.stringify(d)) as Record<string, unknown>; },
        manifest: { dir: 'plugin' },
        secretStorageService: { getSecret: async () => null },
        app: {
            loadLocalStorage: (key: string) => (key.includes('taken-over') ? null : DEVICE),
            saveLocalStorage: () => undefined,
            workspace: { getLeavesOfType: () => leaves },
            metadataCache: { getFileCache: (f: TFile) => ({ frontmatter: kept?.get(f.path) ?? front(f) }) },
            vault: {
                getMarkdownFiles: () => [...files.values()],
                getAbstractFileByPath: (p: string) => files.get(p) ?? null,
                read: async (f: TFile) => { const text = behind.get(f.path) ?? texts.get(f.path)!; arrive(f.path); return text; },
                cachedRead: async (f: TFile) => behind.get(f.path) ?? texts.get(f.path)!,
                modify: async (f: TFile, text: string) => { texts.set(f.path, text); },
                process: async (f: TFile, fn: (s: string) => string) => { texts.set(f.path, fn(texts.get(f.path)!)); return texts.get(f.path)!; },
                adapter: { exists: async (p: string) => stored.has(p), read: async (p: string) => stored.get(p) ?? '', append: async (p: string, s: string) => { stored.set(p, (stored.get(p) ?? '') + s); }, write: async (p: string, s: string) => { stored.set(p, s); }, mkdir: async () => undefined, list: async () => ({ files: [], folders: [] }) },
            },
        },
    };
    const service = new MeetingActionsService(plugin as never);
    const open = async (): Promise<MeetingActionsReviewModal> => {
        const modal = new MeetingActionsReviewModal(plugin.app as never, plugin as never, service);
        modal.open(); await flush(40);
        return modal;
    };
    /** What the waiting page lists as actions waiting, and what the counter at the bottom adds up to */
    const elsewhere = (): { page: number; counter: number } => {
        const meetings = collectMeetingNotes([...files.values()].map((f) => ({ path: f.path, basename: f.basename, ctime: 1, file: f })), (f) => front(f.file), () => false);
        const items = meetingItems({ notes: meetings, names: [], text: { states: {} as never, actionsWaiting: 'actions', sharedId: 'shared' } });
        return {
            page: items.filter((i) => i.actions.includes('reviewActions')).length,
            counter: buildSnapshot(1, [{ group: 'meetings', items }], { newRecordings: 0, processing: 0, reading: 0, signedOut: false }).count,
        };
    };
    // From this call on, the properties stay as they are now, whatever is written
    const holdProperties = (): void => { kept = null; kept = new Map([...files.values()].map((f) => [f.path, front(f)])); };
    const beforeMark = (path: string, fn: (s: string) => string): void => { pendingEdit = { path, fn }; };
    return { service, open, openNote, holdProperties, beforeMark, elsewhere, text: (p: string) => texts.get(p)!, edit: (p: string, fn: (s: string) => string) => texts.set(p, fn(texts.get(p)!)), decisions: () => data['meeting-actions'] as { entries: Record<string, unknown> } | undefined };
}

const toReview = (): string[] => Array.from(document.querySelectorAll('.ai-organiser-meeting-scroll > details.ai-organiser-meeting-group > summary')).map((s) => s.textContent!);
const done = (): string[] => Array.from(document.querySelectorAll('.ai-organiser-meeting-done > details > summary')).map((s) => s.textContent!);
const button = (text: string, within: ParentNode = document): HTMLButtonElement | undefined => Array.from(within.querySelectorAll('button')).find((b) => b.textContent === text);
const group = (title: string): HTMLDetailsElement => Array.from(document.querySelectorAll<HTMLDetailsElement>('details.ai-organiser-meeting-group')).find((d) => d.querySelector('summary .ai-organiser-meeting-title')!.textContent === title)!;
const clear = async (title: string): Promise<void> => { button(t.nothingToTrack, group(title))!.click(); await flush(60); };
const close = async (modal: MeetingActionsReviewModal): Promise<void> => { modal.close(); await flush(40); };

beforeEach(() => { installObsidianDomShims(); });
afterEach(() => { document.body.replaceChildren(); });

const VAULT = { 'Mine.md': note(1, MINE), 'Theirs.md': note(2, THEIRS), 'Old.md': note(3, THEIRS, 'reviewed') };

describe('a meeting is to review or done', { timeout: 30_000 }, () => {
    it('says whose the open actions are, and lists one finished earlier under Done', async () => {
        const w = world(VAULT);
        await w.open();
        expect(toReview()).toHaveLength(2);
        expect(toReview()[0]).toContain(`${t.countYou.replace('{count}', '1')} · ${t.countOthers.replace('{count}', '1')}`);
        expect(toReview()[1]).toContain(t.countOthers.replace('{count}', '2'));
        expect(done().join()).toContain('Old');
        expect(document.querySelector<HTMLDetailsElement>('.ai-organiser-meeting-done')!.open).toBe(false);
        expect(document.body.textContent).not.toContain('0 ');
        expect(w.elsewhere()).toEqual({ page: 2, counter: 2 });
    });

    it('lists the newest meeting first, under To review and under Done', async () => {
        const dated = (n: number, day: string, status = 'pending'): string => note(n, THEIRS, status).replace('aio-actions:', `recorded: ${day}\naio-actions:`);
        const w = world({ 'A.md': dated(1, '2026-12-15'), 'B.md': dated(2, '2026-12-22'), 'C.md': dated(3, '2026-12-08', 'reviewed'), 'D.md': dated(4, '2026-12-21', 'reviewed') });
        await w.open();
        const names = (list: string): string[] => Array.from(document.querySelectorAll(`${list} > summary .ai-organiser-meeting-title`)).map((e) => e.textContent!);
        expect(names('.ai-organiser-meeting-scroll > details.ai-organiser-meeting-group')).toEqual(['B', 'A']);
        expect(names('.ai-organiser-meeting-done > details')).toEqual(['D', 'C']);
    });

    it('moves to Done at once, dismisses nothing of other people, changes only the mark, and stays there', async () => {
        const w = world(VAULT);
        const modal = await w.open();
        await clear('Theirs');
        expect(toReview()).toHaveLength(1);
        expect(w.elsewhere()).toEqual({ page: 1, counter: 1 });
        expect(w.text('Theirs.md')).toBe(note(2, THEIRS, 'reviewed'));
        expect(w.decisions()?.entries ?? {}).toEqual({});
        await clear('Mine');
        expect(toReview()).toHaveLength(0);
        expect(w.elsewhere()).toEqual({ page: 0, counter: 0 });
        expect(w.text('Mine.md')).toBe(note(1, MINE, 'reviewed'));
        expect(Object.keys(w.decisions()!.entries)).toEqual([`${id(1)}#aio-aaaaaa`]);
        // Their action can still be followed from Done
        expect(button(t.trackWaiting, group('Mine'))).toBeDefined();
        await close(modal);
        await w.open();
        expect(toReview()).toHaveLength(0);
        expect(done()).toHaveLength(3);
        expect(button(t.clearedUndo)).toBeUndefined();
    });

    it('Undo brings it back, on the page and counter too', async () => {
        const w = world(VAULT);
        await w.open();
        for (const title of ['Theirs', 'Mine']) {
            await clear(title);
            button(t.clearedUndo, document.querySelector<HTMLElement>('.ai-organiser-meeting-cleared')!)!.click(); await flush(60);
            expect(toReview()).toHaveLength(2);
            expect(w.elsewhere()).toEqual({ page: 2, counter: 2 });
        }
        expect(w.text('Mine.md')).toBe(note(1, MINE));
        expect(w.text('Theirs.md')).toBe(note(2, THEIRS));
    });

    it('marks nothing away when an action of the person was added since the window read the note', async () => {
        const w = world({ 'Theirs.md': note(2, THEIRS) });
        await w.open();
        w.edit('Theirs.md', (s) => s.replace('### Anna', '### Owen\n- [ ] Call the bank ^aio-ffffff\n\n### Anna'));
        await clear('Theirs');
        expect(w.text('Theirs.md')).toContain('aio-actions: pending');
        expect(toReview()).toHaveLength(1);
    });

    it('moves at once, and back with Undo, while the properties Obsidian holds are still the old ones', async () => {
        const w = world({ 'Theirs.md': note(2, THEIRS) });
        await w.open();
        w.holdProperties();
        await clear('Theirs');
        expect(toReview()).toHaveLength(0);
        w.holdProperties();
        document.querySelector<HTMLButtonElement>('.ai-organiser-meeting-undo')!.click();
        await flush(60);
        expect(toReview()).toHaveLength(1);
        expect(w.text('Theirs.md')).toContain('aio-actions: pending');
    });

    it('writes the mark in the properties only, however it is quoted there', async () => {
        const body = 'aio-actions: pending';
        const w = world({ 'Theirs.md': note(2, THEIRS).replace('aio-actions: pending', 'aio-actions: "pending"') + `\n${body}\n` });
        await w.open();
        await clear('Theirs');
        expect(w.text('Theirs.md')).toMatch(/^---[\s\S]*?\naio-actions: reviewed\n[\s\S]*?---/);
        expect(w.text('Theirs.md')).toContain(`\n${body}\n`);
        expect(toReview()).toHaveLength(0);
    });

    it('does not mark a meeting done when a tick is taken away while the mark is being written', async () => {
        const w = world({ 'Mine.md': note(1, ['### Owen', '- [x] Draft the plan ^aio-aaaaaa']) });
        w.beforeMark('Mine.md', (s) => s.replace('- [x]', '- [ ]'));
        await w.open();
        expect(w.text('Mine.md')).toContain('aio-actions: pending');
    });

    it('returns for a new action of the person, and for a changed one', async () => {
        for (const change of [
            (s: string) => s.replace('^aio-aaaaaa\n', '^aio-aaaaaa\n- [ ] Call the bank ^aio-eeeeee\n'),
            (s: string) => s.replace('Draft the plan', 'Draft the whole plan'),
        ]) {
            document.body.replaceChildren();
            const w = world({ 'Mine.md': note(1, MINE) });
            const modal = await w.open();
            await clear('Mine');
            await close(modal);
            w.edit('Mine.md', change);
            await w.open();
            expect(toReview()).toHaveLength(1);
            expect(w.elsewhere()).toEqual({ page: 1, counter: 1 });
            expect(w.text('Mine.md')).toContain('aio-actions: pending');
        }
    });

    it('a note with no action is not counted anywhere', async () => {
        const w = world({ 'Empty.md': note(4, ['No actions.']) });
        await w.open();
        expect([toReview(), done()]).toEqual([[], []]);
        expect(w.elsewhere()).toEqual({ page: 0, counter: 0 });
    });
});

describe('what the note says of its own actions', () => {
    const path = 'Meetings/One.md';
    const marks = async (w: ReturnType<typeof world>): Promise<{ reviewed: boolean; lines: Array<[string, string]> } | null> => {
        const m = await w.service.marksFor(path, w.text(path));
        return m && { reviewed: m.reviewed, lines: [...m.lines].map(([k, v]) => [k, v.state]) };
    };
    const rows = async (w: ReturnType<typeof world>) => {
        const model = await w.service.open();
        if (!model.ok) throw new Error(model.error);
        return model.value.meetings[0].rows.map((row) => ({ meeting: model.value.meetings[0], row }));
    };

    it('says nothing while an action waits, then what was decided, and leaves the note alone', async () => {
        const w = world({ [path]: note(1, MINE) });
        expect(await marks(w)).toEqual({ reviewed: false, lines: [] });
        const changed = vi.fn();
        w.service.onChange(changed);
        const [mine] = await rows(w);
        const dismissed = await w.service.dismissAll([mine]);
        expect(dismissed.ok).toBe(true);
        expect(changed).toHaveBeenCalled();
        const before = w.text(path);
        // The other person's action has no decision and stays plain
        expect(await marks(w)).toEqual({ reviewed: true, lines: [['aio-aaaaaa', 'dismissed']] });
        expect(w.text(path)).toBe(before);
    });

    it('says nothing of a line that was edited since it was dismissed', async () => {
        const w = world({ [path]: note(1, MINE) });
        const [mine] = await rows(w);
        await w.service.dismissAll([mine]);
        w.edit(path, (s) => s.replace('Draft the plan', 'Draft the budget'));
        expect(await marks(w)).toEqual({ reviewed: false, lines: [] });
    });

    it('shows nothing for a meeting id two notes share', async () => {
        const w = world({ [path]: note(1, MINE), 'Meetings/Copy.md': note(1, MINE) });
        expect(await marks(w)).toBeNull();
    });
});

describe('nothing to track here, with the meeting note open', { timeout: 30_000 }, () => {
    const line = (): HTMLElement => document.querySelector<HTMLElement>('.ai-organiser-meeting-cleared')!;

    it('leaves To review at once, and Undo stays where it was, with the keyboard on it', async () => {
        const w = world(VAULT);
        w.openNote('Theirs.md');
        await w.open();
        document.querySelector<HTMLElement>('.ai-organiser-meeting-scroll')!.scrollTop = 40;
        await clear('Theirs');
        expect(toReview()).toHaveLength(1);
        expect(document.querySelector('.ai-organiser-meeting-heading')!.textContent).toBe(t.toReviewHeading.replace('{count}', '1'));
        expect(w.text('Theirs.md')).toContain('aio-actions: reviewed');
        expect(line().textContent).toContain('Theirs');
        expect(line().textContent).toContain(t.movedToDone);
        expect(document.activeElement).toBe(button(t.clearedUndo, line()));
        expect(document.querySelector('.ai-organiser-meeting-scroll')!.scrollTop).toBe(40);

        button(t.clearedUndo, line())!.click(); await flush(60);
        expect(toReview()).toHaveLength(2);
        expect(w.text('Theirs.md')).toContain('aio-actions: pending');
        expect(line()).toBeNull();
        expect(document.activeElement).toBe(button(t.nothingToTrack, group('Theirs')));
        expect(document.querySelector('.ai-organiser-meeting-scroll')!.scrollTop).toBe(40);
    });
});
