import { describe, it, expect, beforeEach } from 'vitest';
import { createTFile, createTFolder } from './mocks/obsidian';
import { buildPersonIndex, lookupPerson, normaliseName, readPersonEntries, readTopics, validatePeopleFolder, readCounter, type PersonEntry } from '../src/services/rhythm/personNotes';

const person = (path: string, aliases: string[] = []): PersonEntry => {
    const name = path.split('/').pop()!.replace(/\.md$/, '');
    return { path, name, aliases, folder: path.slice(0, path.lastIndexOf('/')) };
};
const people = [person('5 People/Anna Berg.md', ['Anna']), person('5 People/Anna Berg 2.md', ['Anna']), person('5 People/Ben Olsen.md'), person('5 People/Team/Cara Dahl.md', ['C. Dahl']), person('5 People/Anja Vos.md')];
const index = buildPersonIndex(people);

describe('lookupPerson', () => {
    it('one exact match on the file name is found, case and spaces ignored', () => {
        for (const name of ['Ben Olsen', 'ben olsen', ' BEN   OLSEN ', 'benolsen']) expect(lookupPerson(index, name)).toMatchObject({ kind: 'found', person: { path: '5 People/Ben Olsen.md' } });
    });
    it('one exact match on an alias is found, also in a subfolder', () => {
        expect(lookupPerson(index, 'c. dahl')).toMatchObject({ kind: 'found', person: { path: '5 People/Team/Cara Dahl.md' } });
    });
    it('a note whose file name and alias are the same name counts once', () => {
        const one = buildPersonIndex([person('5 People/Dan.md', ['Dan'])]);
        expect(lookupPerson(one, 'Dan')).toMatchObject({ kind: 'found' });
    });
    it('two notes with the same alias are asked, listed with their folders', () => {
        const r = lookupPerson(index, 'Anna');
        expect(r.kind).toBe('ambiguous');
        expect(r.kind === 'ambiguous' && r.candidates.map((c) => c.path)).toEqual(['5 People/Anna Berg.md', '5 People/Anna Berg 2.md']);
    });
    it('a first name only is not a match: same first name first, then everybody', () => {
        const r = lookupPerson(index, 'Ben');
        expect(r).toMatchObject({ kind: 'none', make: 'Ben' });
        expect(r.kind === 'none' && r.sameFirstName.map((p) => p.name)).toEqual(['Ben Olsen']);
        expect(r.kind === 'none' && r.all).toHaveLength(5);
    });
    it('no match at all offers to make a note', () => {
        const r = lookupPerson(index, 'Zoe Kim');
        expect(r).toMatchObject({ kind: 'none', make: 'Zoe Kim' });
        expect(r.kind === 'none' && r.sameFirstName).toEqual([]);
    });
    it('an empty name matches nothing', () => {
        expect(lookupPerson(index, '  ').kind).toBe('none');
    });
    it('normalising ignores case and every space', () => {
        expect(normaliseName(' A n\tNa ')).toBe('anna');
    });
});

describe('validatePeopleFolder', () => {
    const s = { protectedFolders: ['Secret'], sweepInboxFolders: ['0 Inbox'], pluginFolder: 'AI-Organiser', outputRoot: 'AI-Organiser' } as never;
    const exists = (p: string): boolean => ['5 People', 'Secret/People', '0 Inbox/Sub', 'AI-Organiser/Out', 'Areas', '0 Inbox'].includes(p);
    it('empty means no agendas', () => expect(validatePeopleFolder('  ', s, exists)).toEqual({ ok: true, value: '' }));
    it('an existing ordinary folder is taken, normalised', () => expect(validatePeopleFolder('/5 People/', s, exists)).toEqual({ ok: true, value: '5 People' }));
    it('a folder that is not there', () => expect(validatePeopleFolder('Nope', s, exists)).toEqual({ ok: false, error: 'people-folder-missing' }));
    it('a protected folder', () => expect(validatePeopleFolder('Secret/People', s, exists)).toEqual({ ok: false, error: 'protected-path' }));
    it('an inbox folder, one inside it, or a plugin output folder', () => {
        for (const bad of ['0 Inbox', '0 Inbox/Sub', 'AI-Organiser/Out']) expect(validatePeopleFolder(bad, s, exists)).toEqual({ ok: false, error: 'people-folder-invalid' });
    });
    it('a folder that holds an inbox or output folder', () => {
        const root = { ...(s as object), sweepInboxFolders: ['Areas/Inbox'] } as never;
        expect(validatePeopleFolder('Areas', root, exists)).toEqual({ ok: false, error: 'people-folder-invalid' });
    });
    it('a path outside the vault', () => {
        for (const bad of ['../x', 'C:\\x', '.hidden']) expect(validatePeopleFolder(bad, s, () => true)).toEqual({ ok: false, error: 'people-folder-invalid' });
    });
});

describe('the cache and the topics', () => {
    let disk: Map<string, string>;
    let files: Map<string, ReturnType<typeof createTFile>>;
    let headings: Map<string, string[] | null>;
    let failing: Set<string>;
    const plugin = (): never => ({
        settings: { peopleNotesFolder: '5 People' },
        app: {
            vault: {
                getAbstractFileByPath: (p: string) => (p === '5 People' ? createTFolder('5 People') : files.get(p) ?? null),
                getMarkdownFiles: () => [...files.values()],
                cachedRead: async (f: { path: string }) => { if (failing.has(f.path)) throw new Error('locked'); return disk.get(f.path) ?? ''; },
            },
            metadataCache: { getFileCache: (f: { path: string }) => { const h = headings.get(f.path); return h === null || h === undefined ? null : { headings: h.map((heading) => ({ heading })), frontmatter: undefined }; } },
        },
    }) as never;
    const add = (path: string, text: string, hs: string[] | null): void => { const f = createTFile(path); files.set(path, f); disk.set(path, text); headings.set(path, hs); };
    beforeEach(() => { disk = new Map(); files = new Map(); headings = new Map(); failing = new Set(); readCounter.reads = 0; });

    it('the entries come from the cache: file name, aliases, folder; a people file is no person', () => {
        const f = createTFile('5 People/Team/Cara.md'); f.parent = createTFolder('5 People/Team');
        files.set(f.path, f);
        files.set('5 People/aio-people-0123456789ab.md', createTFile('5 People/aio-people-0123456789ab.md'));
        files.set('Other/X.md', createTFile('Other/X.md'));
        const r = readPersonEntries(plugin());
        expect(r.ok && r.value.map((p) => [p.name, p.folder])).toEqual([['Cara', '5 People/Team']]);
    });
    it('no folder set, or a folder that is gone: the reason, not an empty list', () => {
        expect(readPersonEntries({ settings: { peopleNotesFolder: '' }, app: {} } as never)).toEqual({ ok: false, error: 'people-folder-missing' });
        expect(readPersonEntries({ settings: { peopleNotesFolder: 'Gone' }, app: { vault: { getAbstractFileByPath: () => null } } } as never)).toEqual({ ok: false, error: 'people-folder-missing' });
    });
    it('a note whose headings show no Agenda is not read', async () => {
        add('5 People/A.md', '## Agenda\n- [ ] x\n', ['Notes']);
        files.get('5 People/A.md')!.stat.mtime = Date.now() - 60_000;
        expect(await readTopics(plugin(), '5 People/A.md')).toEqual({ state: 'ok', open: [] });
        expect(readCounter.reads).toBe(0);
    });
    it('a note changed a moment ago is read itself: its headings can still be the old ones', async () => {
        add('5 People/A.md', '## Agenda\n- [ ] x\n', ['Notes']);
        files.get('5 People/A.md')!.stat.mtime = Date.now();
        const r = await readTopics(plugin(), '5 People/A.md');
        expect(r.state === 'ok' && r.open.map((t) => t.text)).toEqual(['x']);
    });
    it('a note is read once per change, and again after it changed', async () => {
        add('5 People/A.md', '## Agenda\n- [ ] x\n- [x] y\n', ['Agenda']);
        const p = plugin();
        const first = await readTopics(p, '5 People/A.md');
        expect(first.state === 'ok' && first.open.map((t) => t.text)).toEqual(['x']);
        await readTopics(p, '5 People/A.md');
        expect(readCounter.reads).toBe(1);
        disk.set('5 People/A.md', '## Agenda\n- [ ] x\n- [ ] z\n');
        files.get('5 People/A.md')!.stat.mtime += 5;
        const again = await readTopics(p, '5 People/A.md');
        expect(again.state === 'ok' && again.open).toHaveLength(2);
        expect(readCounter.reads).toBe(2);
    });
    it('unreadable, gone or over 1 MB is unavailable, never "no topics", and is tried again next time', async () => {
        add('5 People/A.md', '## Agenda\n- [ ] x\n', ['Agenda']);
        failing.add('5 People/A.md');
        const p = plugin();
        expect(await readTopics(p, '5 People/A.md')).toEqual({ state: 'unavailable' });
        failing.clear();
        expect((await readTopics(p, '5 People/A.md')).state).toBe('ok');
        expect(await readTopics(p, '5 People/Gone.md')).toEqual({ state: 'unavailable' });
        add('5 People/Big.md', '## Agenda\n', ['Agenda']);
        files.get('5 People/Big.md')!.stat.size = 1_000_001;
        expect(await readTopics(p, '5 People/Big.md')).toEqual({ state: 'unavailable' });
        // Over 1 MB with headings that show no Agenda is still unavailable, never "no topics"
        add('5 People/BigNotes.md', '## Notes\n', ['Notes']);
        files.get('5 People/BigNotes.md')!.stat.size = 1_000_001;
        expect(await readTopics(p, '5 People/BigNotes.md')).toEqual({ state: 'unavailable' });
    });
});

describe('readTopics: a note that changes while it is read', () => {
    it('is not remembered under its new version, and the next read sees the new topic', async () => {
        const { readTopics } = await import('../src/services/rhythm/personNotes');
        const f = createTFile('5 People/Race.md');
        let disk = '## Agenda\n\n- [ ] One\n';
        let first = true;
        const plugin = {
            app: {
                metadataCache: { getFileCache: () => null },
                vault: { getAbstractFileByPath: () => f, cachedRead: async () => { const old = disk; if (first) { first = false; f.stat.mtime += 5; disk = `${old}- [ ] Two\n`; } return old; } },
            },
        } as never;
        const a = await readTopics(plugin, '5 People/Race.md');
        expect(a.state === 'ok' && a.open).toHaveLength(1);
        const b = await readTopics(plugin, '5 People/Race.md');
        expect(b.state === 'ok' && b.open).toHaveLength(2);
    });
});
