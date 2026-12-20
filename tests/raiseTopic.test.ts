/**
 * Raising a topic through the real write path (`applyNoteEdit`, `writeNote`) over a fake vault: the line is added once, Undo takes back only what
 * this session added, a line two raises share goes with the last Undo, and a closed window's raise is final.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTFile, createTFolder } from './mocks/obsidian';
import { getTranslations } from '../src/i18n';
import { raiseTopic, removeTopic, lookTopic, closeRaiseWindow, newRaiseWindowId, validatePersonName, raiseRecordCount, type RaiseInput } from '../src/services/rhythm/raiseTopic';
import { openTopics } from '../src/services/rhythm/agendaSection';

class World {
    disk = new Map<string, string>();
    files = new Map<string, unknown>();
    created: string[] = [];
    failProcess = false;
    gate: Promise<void> | null = null;
    add(path: string, text: string) { const f = createTFile(path); f.parent = this.files.get(path.slice(0, path.lastIndexOf('/'))) as never; this.files.set(path, f); this.disk.set(path, text); return f; }
    plugin(over: Record<string, unknown> = {}) {
        const w = this;
        return {
            t: getTranslations('en'),
            settings: { protectedFolders: [], paraRoots: [], sweepInboxFolders: ['0 Inbox'], outputRoot: 'AI-Organiser', pluginFolder: 'AI-Organiser', sweepApprovals: [], peopleNotesFolder: '5 People', weeklyRhythm: true, featureFlags: { 'inbox-sweep': true }, ...over },
            saveSettings: async () => undefined,
            app: {
                vault: {
                    getAbstractFileByPath: (p: string) => w.files.get(p) ?? null,
                    getMarkdownFiles: () => [...w.files.values()].filter((f) => f instanceof Object && 'basename' in (f as object)),
                    read: async (f: { path: string }) => w.disk.get(f.path) ?? '',
                    cachedRead: async (f: { path: string }) => w.disk.get(f.path) ?? '',
                    process: async (f: { path: string }, fn: (d: string) => string) => {
                        if (w.gate) await w.gate;
                        if (w.failProcess) throw new Error('disk full');
                        const next = fn(w.disk.get(f.path) ?? ''); w.disk.set(f.path, next); return next;
                    },
                    create: async (path: string, content: string) => { w.created.push(path); w.add(path, content); },
                    getName: () => 'V',
                },
                workspace: { getLeavesOfType: () => [] },
                fileManager: { generateMarkdownLink: (f: { path: string }) => `[[${f.path.replace(/\.md$/, '')}]]` },
                metadataCache: { getFileCache: () => null },
            },
        };
    }
}

let w: World;
let p: ReturnType<World['plugin']>;
beforeEach(() => {
    w = new World();
    w.files.set('5 People', createTFolder('5 People'));
    w.files.set('0 Inbox', createTFolder('0 Inbox'));
    w.add('0 Inbox/Meeting.md', 'meeting');
    p = w.plugin();
});

const ANNA = '---\ntitle: Anna\n---\n# Anna\n\n## Agenda\n\n- [ ] Old\n';
let n = 0;
const input = (over: Partial<RaiseInput> = {}): RaiseInput => ({ person: { path: '5 People/Anna.md' }, text: 'Budget for May', source: { path: '0 Inbox/Meeting.md' }, raiseId: `row-${++n}`, windowId: 'w1', ...over });
const topics = (path = '5 People/Anna.md'): string[] => openTopics(w.disk.get(path) ?? '').map((t) => t.raw);
const LINE = '- [ ] Budget for May [[0 Inbox/Meeting]]';

describe('raiseTopic', () => {
    beforeEach(() => { w.add('5 People/Anna.md', ANNA); });

    it('adds one line after the last topic, with a link to the source, and nothing else changes', async () => {
        const r = await raiseTopic(p as never, input());
        expect(r).toEqual({ ok: true, value: { path: '5 People/Anna.md', added: true, line: LINE } });
        expect(w.disk.get('5 People/Anna.md')).toBe(`${ANNA}${LINE}\n`);
    });

    it('pressed twice and at the same time: one line', async () => {
        const row = input();
        const [a, b] = await Promise.all([raiseTopic(p as never, row), raiseTopic(p as never, row)]);
        expect(a.ok && b.ok).toBe(true);
        expect(topics().filter((t) => t === LINE)).toHaveLength(1);
        expect(b.ok && b.value.added).toBe(true); // the same row stays the adder
    });

    it('the same words from another row: not added again, and it says so', async () => {
        await raiseTopic(p as never, input());
        const r = await raiseTopic(p as never, input());
        expect(r.ok && r.value.added).toBe(false);
        expect(topics().filter((t) => t === LINE)).toHaveLength(1);
    });

    it('the same words ticked before: added as a new open topic', async () => {
        w.disk.set('5 People/Anna.md', `${ANNA}${LINE.replace('[ ]', '[x]')}\n`);
        const r = await raiseTopic(p as never, input());
        expect(r.ok && r.value.added).toBe(true);
        expect(topics()).toContain(LINE);
    });

    it('open before: not added', async () => {
        w.disk.set('5 People/Anna.md', `${ANNA}${LINE}\n`);
        const r = await raiseTopic(p as never, input());
        expect(r.ok && r.value.added).toBe(false);
    });

    it('a false Agenda heading in a code block: a real heading is added at the end', async () => {
        w.disk.set('5 People/Anna.md', '```\n## Agenda\n```\n');
        await raiseTopic(p as never, input());
        expect(w.disk.get('5 People/Anna.md')).toBe(`\`\`\`\n## Agenda\n\`\`\`\n\n## Agenda\n\n${LINE}\n`);
    });

    it('a CRLF note keeps its line ends', async () => {
        w.disk.set('5 People/Anna.md', '## Agenda\r\n\r\n- [ ] Old\r\n');
        await raiseTopic(p as never, input());
        expect(w.disk.get('5 People/Anna.md')).toBe(`## Agenda\r\n\r\n- [ ] Old\r\n${LINE}\r\n`);
    });

    it('the alias goes in the same write, only when asked', async () => {
        await raiseTopic(p as never, input({ person: { path: '5 People/Anna.md', alias: 'Anna B' } }));
        const t = w.disk.get('5 People/Anna.md')!;
        expect(t).toContain('aliases:\n  - Anna B\n');
        expect(topics()).toContain(LINE);
        w.disk.set('5 People/Anna.md', ANNA);
        await raiseTopic(p as never, input());
        expect(w.disk.get('5 People/Anna.md')).not.toContain('aliases');
    });

    it('an alias that cannot be written safely: nothing is written, the reason is given', async () => {
        w.disk.set('5 People/Anna.md', `---\naliases:\n  first: x\n---\n${ANNA}`);
        const before = w.disk.get('5 People/Anna.md');
        const r = await raiseTopic(p as never, input({ person: { path: '5 People/Anna.md', alias: 'Anna B' } }));
        expect(r).toEqual({ ok: false, error: 'person-alias-unwritable' });
        expect(w.disk.get('5 People/Anna.md')).toBe(before);
    });

    it('a protected note or folder is refused whole', async () => {
        const protectedPlugin = w.plugin({ protectedFolders: ['5 People/Anna.md'] });
        expect(await raiseTopic(protectedPlugin as never, input())).toEqual({ ok: false, error: 'protected-path' });
        const folderProtected = w.plugin({ protectedFolders: ['5 People'] });
        const r = await raiseTopic(folderProtected as never, input());
        expect(r.ok).toBe(false);
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
    });

    it('the note is gone, or outside the people folder, or no folder is set', async () => {
        expect(await raiseTopic(p as never, input({ person: { path: '5 People/Nobody.md' } }))).toEqual({ ok: false, error: 'person-note-gone' });
        w.add('Elsewhere/Anna.md', ANNA);
        expect(await raiseTopic(p as never, input({ person: { path: 'Elsewhere/Anna.md' } }))).toEqual({ ok: false, error: 'person-note-gone' });
        expect(await raiseTopic(w.plugin({ peopleNotesFolder: '' }) as never, input())).toEqual({ ok: false, error: 'people-folder-missing' });
    });

    it('a failed write is an error and the note is as it was', async () => {
        w.failProcess = true;
        const r = await raiseTopic(p as never, input());
        expect(r.ok).toBe(false);
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
        expect(raiseRecordCount(p as never)).toBe(0);
    });
});

describe('making a person note', () => {
    it('creates it in the folder with the heading and the topic only, once', async () => {
        const r = await raiseTopic(p as never, input({ person: { newName: 'Ben Olsen' } }));
        expect(r).toEqual({ ok: true, value: { path: '5 People/Ben Olsen.md', added: true, line: '- [ ] Budget for May [[0 Inbox/Meeting]]' } });
        expect(w.disk.get('5 People/Ben Olsen.md')).toBe('## Agenda\n\n- [ ] Budget for May [[0 Inbox/Meeting]]\n');
        const again = await raiseTopic(p as never, input({ person: { newName: 'Ben Olsen' } }));
        expect(again).toEqual({ ok: false, error: 'person-note-exists' });
        expect(w.created).toEqual(['5 People/Ben Olsen.md']);
    });

    it('the same row again after its line was removed is not reported as raised', async () => {
        const row = input({ person: { newName: 'Ben' } });
        expect((await raiseTopic(p as never, row)).ok).toBe(true);
        w.disk.set('5 People/Ben.md', '## Agenda\n\n');
        const again = await raiseTopic(p as never, row);
        expect(again.ok).toBe(false);
    });

    it('writes nothing while the switch is off', async () => {
        w.add('5 People/Anna.md', ANNA);
        const off = w.plugin({ weeklyRhythm: false });
        expect((await raiseTopic(off as never, input())).ok).toBe(false);
        expect((await raiseTopic(off as never, input({ person: { newName: 'Ben' } }))).ok).toBe(false);
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
        expect(w.created).toEqual([]);
    });

    it('two presses at once make one note', async () => {
        const results = await Promise.all([raiseTopic(p as never, input({ person: { newName: 'Ben' } })), raiseTopic(p as never, input({ person: { newName: 'Ben' } }))]);
        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expect(w.created).toHaveLength(1);
    });

    it('a note that differs only in capitals is never written from here', async () => {
        w.add('5 People/ben.md', 'mine');
        expect(await raiseTopic(p as never, input({ person: { newName: 'Ben' } }))).toEqual({ ok: false, error: 'person-note-exists' });
        expect(w.disk.get('5 People/ben.md')).toBe('mine');
    });

    it('bad names are refused and never changed silently', () => {
        for (const bad of ['', '   ', 'a'.repeat(101), '.hidden', 'A/B', 'A:B', 'A#B', 'A^B', 'A[B', 'A]B', 'A|B', 'A?B']) expect(validatePersonName(bad)).toEqual({ ok: false, error: 'person-name-invalid' });
        expect(validatePersonName('  Anja Berg ')).toEqual({ ok: true, value: 'Anja Berg' });
    });

    it('the folder protected between choice and write: nothing is made', async () => {
        const r = await raiseTopic(w.plugin({ protectedFolders: ['5 People'] }) as never, input({ person: { newName: 'Ben' } }));
        expect(r.ok).toBe(false);
        expect(w.created).toEqual([]);
    });

    it('the folder setting changed to one that is not there: nothing is made', async () => {
        const r = await raiseTopic(w.plugin({ peopleNotesFolder: 'Gone' }) as never, input({ person: { newName: 'Ben' } }));
        expect(r).toEqual({ ok: false, error: 'people-folder-missing' });
    });
});

describe('Undo', () => {
    beforeEach(() => { w.add('5 People/Anna.md', ANNA); });

    it('takes back the line it added, and only that line', async () => {
        const row = input();
        const r = await raiseTopic(p as never, row);
        expect(r.ok && (await lookTopic(p as never, r.value.path, r.value.line)).ok).toBe(true);
        const u = await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: row.raiseId });
        expect(u).toEqual({ ok: true, value: { removed: true } });
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
    });

    it('a line that was there before is kept', async () => {
        w.disk.set('5 People/Anna.md', `${ANNA}${LINE}\n`);
        const row = input();
        await raiseTopic(p as never, row);
        expect(await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: row.raiseId })).toEqual({ ok: true, value: { removed: false } });
        expect(topics()).toContain(LINE);
    });

    it('a line edited, ticked, doubled or gone: nothing changes and the reason is given', async () => {
        const cases: Array<(t: string) => string> = [(t) => t.replace('Budget for May', 'Budget for June'), (t) => t.replace('- [ ] Budget', '- [x] Budget'), (t) => `${t}${LINE}\n`, (t) => t.replace(`${LINE}\n`, '')];
        for (const edit of cases) {
            p = w.plugin();
            w.disk.set('5 People/Anna.md', ANNA);
            const row = input();
            await raiseTopic(p as never, row);
            w.disk.set('5 People/Anna.md', edit(w.disk.get('5 People/Anna.md')!));
            const before = w.disk.get('5 People/Anna.md');
            expect((await lookTopic(p as never, '5 People/Anna.md', LINE))).toEqual({ ok: false, error: 'topic-changed' });
            const u = await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: row.raiseId });
            expect(u).toEqual({ ok: false, error: 'topic-changed' });
            expect(w.disk.get('5 People/Anna.md')).toBe(before);
        }
    });

    it('a failed removal keeps the raise, so Undo can be tried again', async () => {
        const row = input();
        await raiseTopic(p as never, row);
        w.failProcess = true;
        expect((await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: row.raiseId })).ok).toBe(false);
        w.failProcess = false;
        expect(await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: row.raiseId })).toEqual({ ok: true, value: { removed: true } });
    });

    it('two raises of one line: it stays until the last Undo, in both orders', async () => {
        for (const order of [[0, 1], [1, 0]]) {
            w.disk.set('5 People/Anna.md', ANNA);
            const rows = [input(), input()];
            for (const row of rows) await raiseTopic(p as never, row);
            const [first, second] = order;
            expect(await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: rows[first].raiseId })).toEqual({ ok: true, value: { removed: false } });
            expect(topics()).toContain(LINE);
            expect(await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: rows[second].raiseId })).toEqual({ ok: true, value: { removed: true } });
            expect(topics()).not.toContain(LINE);
        }
    });

    it('a row pressed again after a failed second step counts once and the line still goes with its Undo', async () => {
        const row = input();
        await raiseTopic(p as never, row);
        await raiseTopic(p as never, row);
        expect(await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: row.raiseId })).toEqual({ ok: true, value: { removed: true } });
    });
});

describe('closing a window makes its raises final', () => {
    beforeEach(() => { w.add('5 People/Anna.md', ANNA); });

    it('a line a final raise rests on survives a later Undo in a window that was already open (close first)', async () => {
        const a = input({ windowId: 'w1' });
        const b = input({ windowId: 'w2' });
        await raiseTopic(p as never, a);
        await raiseTopic(p as never, b);
        await closeRaiseWindow(p as never, 'w1');
        expect(await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: b.raiseId })).toEqual({ ok: true, value: { removed: false } });
        expect(topics()).toContain(LINE);
        // Undo of the final raise can no longer happen.
        expect(await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: a.raiseId })).toEqual({ ok: true, value: { removed: false } });
        expect(topics()).toContain(LINE);
    });

    it('Undo first, then close: the line goes with the last Undo and nothing is kept in memory', async () => {
        const a = input({ windowId: 'w1' });
        const b = input({ windowId: 'w2' });
        await raiseTopic(p as never, a);
        await raiseTopic(p as never, b);
        await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: b.raiseId });
        expect(topics()).toContain(LINE);
        await closeRaiseWindow(p as never, 'w2');
        expect(topics()).toContain(LINE);
        await closeRaiseWindow(p as never, 'w1');
        expect(raiseRecordCount(p as never)).toBe(0);
    });

    it('a close during a write waits for it, then the raise is final', async () => {
        let release!: () => void;
        w.gate = new Promise<void>((resolve) => { release = resolve; });
        const a = input({ windowId: 'w1' });
        const b = input({ windowId: 'w2' });
        const raising = raiseTopic(p as never, a);
        const closing = closeRaiseWindow(p as never, 'w1');
        w.gate = null;
        release();
        await Promise.all([raising, closing]);
        await raiseTopic(p as never, b);
        expect(await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: b.raiseId })).toEqual({ ok: true, value: { removed: false } });
        expect(topics()).toContain(LINE);
    });

    it('a raise from a closed window is refused', async () => {
        await closeRaiseWindow(p as never, 'w9');
        expect(await raiseTopic(p as never, input({ windowId: 'w9' }))).toEqual({ ok: false, error: 'write-failed' });
    });

    it('window ids are distinct', () => {
        expect(newRaiseWindowId()).not.toBe(newRaiseWindowId());
    });
});

vi.setConfig({ testTimeout: 10000 });

describe('audit findings', () => {
    it('the same row pressed again after its new person note was made finds the raise, and writes nothing more', async () => {
        const row = input({ person: { newName: 'Ben' } });
        expect((await raiseTopic(p as never, row)).ok).toBe(true);
        const again = await raiseTopic(p as never, row);
        expect(again).toEqual({ ok: true, value: { path: '5 People/Ben.md', added: true, line: LINE } });
        expect(w.created).toHaveLength(1);
        expect(topics('5 People/Ben.md')).toEqual([LINE]);
    });

    it('a note that ends inside an open code block is not written: the topic would not be an agenda topic', async () => {
        w.add('5 People/Cara.md', '```text\nDraft');
        const r = await raiseTopic(p as never, input({ person: { path: '5 People/Cara.md' } }));
        expect(r).toEqual({ ok: false, error: 'write-failed' });
        expect(w.disk.get('5 People/Cara.md')).toBe('```text\nDraft');
    });

    it('an Undo that throws before the write keeps the raise, so the next Undo takes the line back', async () => {
        w.add('5 People/Anna.md', ANNA);
        const row = input();
        await raiseTopic(p as never, row);
        const plugin = p as unknown as { app: { vault: { read: (f: { path: string }) => Promise<string> } } };
        const real = plugin.app.vault.read;
        plugin.app.vault.read = async () => { throw new Error('locked'); };
        expect(await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: row.raiseId })).toEqual({ ok: false, error: 'write-failed' });
        plugin.app.vault.read = real;
        expect(await removeTopic(p as never, { path: '5 People/Anna.md', line: LINE, raiseId: row.raiseId })).toEqual({ ok: true, value: { removed: true } });
        expect(w.disk.get('5 People/Anna.md')).toBe(ANNA);
    });
});
