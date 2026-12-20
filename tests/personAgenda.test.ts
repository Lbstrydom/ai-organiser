import { describe, it, expect, beforeEach } from 'vitest';
import { createTFile } from './mocks/obsidian';
import { getTranslations } from '../src/i18n';
import { personAgendaText } from '../src/services/rhythm/personAgenda';
import { readReport, waitingByPerson, tickReportItem, reportReads } from '../src/services/rhythm/reportItems';
import { buildPersonIndex, type PersonEntry } from '../src/services/rhythm/personNotes';
import { readReportItems } from '../src/services/inboxSweep/sweepReport';

const words = getTranslations('en').rhythm;
const open = (n: number) => ({ state: 'ok' as const, open: Array.from({ length: n }, (_, i) => ({ line: i, raw: `- [ ] t${i}`, text: `t${i}`, open: true })) });
const item = (n: number) => ({ id: `aio-${n}`, text: 'x', ticked: false, day: '2026-12-01', source: null, waiting: { name: 'Anna' }, line: n });
const ok = (n: number) => ({ state: 'ok' as const, items: Array.from({ length: n }, (_, i) => item(i)) });

describe('the one text for a person', () => {
    it('says both parts, leaves a zero part out, says nothing when there is nothing', () => {
        expect(personAgendaText({ name: 'Anna', topics: open(4), waiting: ok(2) }, words)).toBe('Anna: 4 topics to raise, waiting for 2 things');
        expect(personAgendaText({ name: 'Anna', topics: open(1), waiting: ok(1) }, words)).toBe('Anna: 1 topic to raise, waiting for 1 thing');
        expect(personAgendaText({ name: 'Anna', topics: open(0), waiting: ok(2) }, words)).toBe('Anna: waiting for 2 things');
        expect(personAgendaText({ name: 'Anna', topics: open(3), waiting: ok(0) }, words)).toBe('Anna: 3 topics to raise');
        expect(personAgendaText({ name: 'Anna', topics: open(0), waiting: ok(0) }, words)).toBe('');
        expect(personAgendaText({ name: 'Anna', topics: open(2), waiting: { state: 'absent' } }, words)).toBe('Anna: 2 topics to raise');
    });
    it('a report that failed: the topics are still said, and what you wait for could not be checked', () => {
        expect(personAgendaText({ name: 'Anna', topics: open(4), waiting: { state: 'failed' } }, words)).toBe('Anna: 4 topics to raise. What you wait for could not be checked.');
        expect(personAgendaText({ name: 'Anna', topics: open(0), waiting: { state: 'failed' } }, words)).toBe('Anna: What you wait for could not be checked.');
    });
    it('a note that could not be read is never shown as no topics', () => {
        expect(personAgendaText({ name: 'Anna', topics: { state: 'unavailable' }, waiting: ok(2) }, words)).toBe('Anna: the agenda could not be read, waiting for 2 things');
        expect(personAgendaText({ name: 'Anna', topics: { state: 'unavailable' }, waiting: ok(0) }, words)).toBe('Anna: the agenda could not be read');
    });
});

const id = (n: number): string => `aio-${String(n).repeat(8)}-1111-1111-1111-${String(n).repeat(12)}`;
const line = (n: number, text: string, ticked = false): string => `- [${ticked ? 'x' : ' '}] ${text} ([[0 Inbox/Call.md]]) <!-- aio:task id=${id(n)} -->`;
const REPORT = (...lines: string[]): string => ['<!-- aio:sweep run=run-abc123 -->', '## Sweep 2026-12-01', ...lines, '<!-- /aio:sweep -->', ''].join('\n');

const person = (path: string, aliases: string[] = []): PersonEntry => ({ path, name: path.split('/').pop()!.replace(/\.md$/, ''), aliases, folder: '5 People' });

describe('waiting lines find their person', () => {
    const index = buildPersonIndex([person('5 People/Anna Berg.md', ['Anna']), person('5 People/Ben.md'), person('5 People/Cara.md', ['Sam']), person('5 People/Dan.md', ['Sam'])]);
    const join = (...lines: string[]): Record<string, string[]> => {
        const r = readReportItems(REPORT(...lines));
        if (!r.ok) throw new Error(r.error);
        return Object.fromEntries([...waitingByPerson(r.value, index)].map(([p, items]) => [p, items.map((i) => i.id)]));
    };
    it('a name, an alias, a link and a colon in the text', () => {
        expect(join(line(1, 'Waiting for Anna Berg: the offer'), line(2, 'Waiting for Anna: the budget'), line(3, 'Waiting for \\[\\[Ben\\]\\]: figures'), line(4, 'Waiting for Ben: see: this'))).toEqual({ '5 People/Anna Berg.md': [id(1), id(2)], '5 People/Ben.md': [id(3), id(4)] });
    });
    it('two notes with the name, none, the old form and a ticked line join nobody', () => {
        expect(join(line(1, 'Waiting for Sam: x'), line(2, 'Waiting for Zoe: x'), line(3, 'Waiting: x (Ben)'), line(4, 'Waiting for Ben: x', true))).toEqual({});
    });
    it('oldest first', () => {
        const r = readReportItems(['<!-- aio:sweep run=run-abc123 -->', '## Sweep 2026-12-05', line(1, 'Waiting for Ben: new'), '<!-- /aio:sweep -->', '<!-- aio:sweep run=run-abc124 -->', '## Sweep 2026-12-01', line(2, 'Waiting for Ben: old'), '<!-- /aio:sweep -->'].join('\n'));
        expect(r.ok && [...waitingByPerson(r.value, index).get('5 People/Ben.md')!].map((i) => i.id)).toEqual([id(2), id(1)]);
    });
});

describe('the report, read once per change', () => {
    let disk: string | Error;
    let file: ReturnType<typeof createTFile> | null;
    let writes: string[];
    const plugin = (over: Record<string, unknown> = {}) => ({
        t: getTranslations('en'),
        settings: { sweepReportPath: 'Inbox sweep report.md', protectedFolders: [], ...over },
        app: {
            vault: {
                getAbstractFileByPath: (p: string) => (file && p === file.path ? file : null),
                cachedRead: async () => { if (disk instanceof Error) throw disk; return disk; },
                read: async () => { if (disk instanceof Error) throw disk; return disk; },
                process: async (_f: unknown, fn: (d: string) => string) => { const next = fn(disk as string); disk = next; writes.push(next); return next; },
            },
            workspace: { getLeavesOfType: () => [] },
        },
    }) as never;
    beforeEach(() => { disk = REPORT(line(1, 'Waiting for Ben: a'), line(2, 'Waiting for Ben: a')); file = createTFile('Inbox sweep report.md'); writes = []; reportReads.count = 0; });

    it('is parsed once per change and again after it changed', async () => {
        const p = plugin();
        const a = await readReport(p);
        await readReport(p);
        expect(a.state === 'ok' && a.items).toHaveLength(2);
        expect(reportReads.count).toBe(1);
        file!.stat.mtime += 1;
        await readReport(p);
        expect(reportReads.count).toBe(2);
    });
    it('absent when not configured or deleted; failed, never empty, when unreadable or over 2 MB', async () => {
        expect(await readReport(plugin({ sweepReportPath: '' }))).toEqual({ state: 'absent' });
        const gone = file; file = null;
        expect(await readReport(plugin())).toEqual({ state: 'absent' });
        file = gone;
        disk = new Error('locked');
        expect(await readReport(plugin())).toEqual({ state: 'failed', error: 'sweep-report-unreadable' });
        disk = REPORT();
        file!.stat.size = 2 * 1024 * 1024 + 1;
        expect(await readReport(plugin())).toEqual({ state: 'failed', error: 'sweep-report-too-large' });
    });
    it('Done ticks the right line among equal texts and nothing else', async () => {
        const r = await tickReportItem(plugin(), id(2));
        expect(r).toEqual({ ok: true, value: undefined });
        expect(disk).toBe(REPORT(line(1, 'Waiting for Ben: a'), line(2, 'Waiting for Ben: a', true)));
    });
    it('a line that is gone says so and writes nothing; a protected report is refused', async () => {
        expect(await tickReportItem(plugin(), id(9))).toEqual({ ok: false, error: 'report-line-gone' });
        expect(writes).toEqual([]);
        expect(await tickReportItem(plugin({ protectedFolders: ['Inbox sweep report.md'] }), id(1))).toEqual({ ok: false, error: 'protected-path' });
    });
});

describe('audit findings', () => {
    it('a waiting line for a long name is still a waiting line, and joins its person', () => {
        const name = 'N'.repeat(80);
        const r = readReportItems(REPORT(line(1, `Waiting for ${name}: reply`)));
        expect(r.ok && r.value[0].waiting).toEqual({ name });
        const index = buildPersonIndex([person(`5 People/${name}.md`)]);
        expect(r.ok && [...waitingByPerson(r.value, index).keys()]).toEqual([`5 People/${name}.md`]);
    });
});

describe('a file that changes while it is read is not remembered', () => {
    it('the report', async () => {
        const f = createTFile('Inbox sweep report.md');
        let disk = REPORT(line(1, 'Waiting for Ben: a'));
        const p = {
            settings: { sweepReportPath: 'Inbox sweep report.md', protectedFolders: [] },
            app: { vault: { getAbstractFileByPath: () => f, cachedRead: async () => { const old = disk; f.stat.mtime += 5; disk = REPORT(line(1, 'Waiting for Ben: a'), line(2, 'Waiting for Ben: b')); return old; } } },
        } as never;
        reportReads.count = 0;
        const first = await readReport(p);
        expect(first.state === 'ok' && first.items).toHaveLength(1);
        const second = await readReport(p);
        expect(second.state === 'ok' && second.items).toHaveLength(2);
        expect(reportReads.count).toBe(2);
    });
});

describe('the facts behind the rows', () => {
    it('one text for the same facts, a person with nothing to say left out, a name two notes answer to joins nobody', async () => {
        const { agendaFactsFor, peopleForNames } = await import('../src/services/rhythm/agendaRows');
        const files = new Map<string, { f: ReturnType<typeof createTFile>; text: string }>();
        const add = (path: string, text: string) => { files.set(path, { f: createTFile(path), text }); };
        add('5 People/Anna Berg.md', '## Agenda\n\n- [ ] One\n- [ ] Two\n');
        add('5 People/Ben.md', '# Ben\n');
        add('5 People/Sam A.md', '# Sam\n');
        add('5 People/Sam B.md', '# Sam\n');
        add('Inbox sweep report.md', REPORT(line(1, 'Waiting for Anna Berg: the offer'), line(2, 'Waiting for Sam: x'), line(3, 'Waiting for Ben: a')));
        const plugin = {
            settings: { sweepReportPath: 'Inbox sweep report.md', protectedFolders: [] },
            app: {
                metadataCache: { getFileCache: () => null },
                vault: { getAbstractFileByPath: (p: string) => files.get(p)?.f ?? null, cachedRead: async (f: { path: string }) => files.get(f.path)!.text },
            },
        } as never;
        const index = buildPersonIndex([person('5 People/Anna Berg.md', ['Anna']), person('5 People/Ben.md'), person('5 People/Sam A.md', ['Sam']), person('5 People/Sam B.md', ['Sam'])]);
        const people = peopleForNames(index, ['Anna', 'anna berg', 'Sam', 'Zoe', 'Ben']);
        expect(people.map((p) => p.name)).toEqual(['Anna Berg', 'Ben']);
        const facts = await agendaFactsFor(plugin, index, index.people, words);
        expect(facts.map((f) => f.text)).toEqual(['Anna Berg: 2 topics to raise, waiting for 1 thing', 'Ben: waiting for 1 thing']);
        expect(facts[0].waiting.map((w) => w.id)).toEqual([id(1)]);
    });
});
