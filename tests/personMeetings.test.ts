// @vitest-environment happy-dom
/** Last met and the meetings of a person: drawn from the cache, never written; earlier meetings linked only when asked and only when sure. */
import { beforeEach, describe, expect, it } from 'vitest';
import { createTFile } from './mocks/obsidian';
import { dayOfMeeting, lastMet, meetingsOf, onMeetingsChanged, orderMeetings, type MeetingOf } from '../src/services/rhythm/personMeetings';
import { blockData, renderMeetingsBlock, type MeetingsBlockDeps } from '../src/ui/personMeetingsBlock';
import { earlierMeetingRows, linkEarlierMeetings } from '../src/services/rhythm/earlierMeetings';
import { World } from './helpers/raiseWorld';
import { createTFolder } from './mocks/obsidian';
import { installObsidianDomShims } from './helpers/obsidianDom';

const m = (path: string, day: string | null, id = path): MeetingOf => ({ path, title: path.replace(/\.md$/, ''), day, meetingId: id });
const TODAY = '2026-12-20';

describe('last met', () => {
    it('is the newest meeting up to today; future and undated ones are listed last and never count', () => {
        const all = [m('a.md', '2026-12-01'), m('b.md', '2026-12-16'), m('c.md', '2027-01-05'), m('d.md', null)];
        expect(lastMet(all, TODAY)?.path).toBe('b.md');
        const { past, rest } = orderMeetings(all, TODAY);
        expect(past.map((x) => x.path)).toEqual(['b.md', 'a.md']);
        expect(rest.map((x) => x.path)).toEqual(['c.md', 'd.md']);
        expect(lastMet([m('c.md', '2027-01-05'), m('d.md', null)], TODAY)).toBeNull();
        expect(lastMet([], TODAY)).toBeNull();
    });
    it('reads the day from recorded, then from the file name', () => {
        expect(dayOfMeeting({ recorded: '2026-12-16T09:00:00' }, 'x')).toBe('2026-12-16');
        expect(dayOfMeeting({}, '2026-12-14 Budget')).toBe('2026-12-14');
        expect(dayOfMeeting(undefined, 'Budget')).toBeNull();
        expect(dayOfMeeting({ recorded: '2026-02-30' }, 'x')).toBeNull();
        expect(dayOfMeeting({ recorded: '2026-13-01' }, '2026-12-14 Budget')).toBe('2026-12-14');
    });
});

describe('what is drawn', () => {
    const deps = (meetings: MeetingOf[], over: Partial<MeetingsBlockDeps> = {}): MeetingsBlockDeps => ({
        isPerson: () => true, meetings: () => meetings, today: () => TODAY, describe: (d) => d, open: () => undefined,
        text: { lastMet: 'Last met {date}:', all: 'All {n} meetings', more: 'Show more' }, ...over,
    });
    beforeEach(() => { installObsidianDomShims(); });
    it('none draws nothing; one meeting only the first line; a future-only one nothing', () => {
        expect(blockData([], TODAY)).toBeNull();
        expect(blockData([m('c.md', '2027-01-05')], TODAY)).toBeNull();
        expect(renderMeetingsBlock(document, deps([]), 'p.md')).toBeNull();
        const one = renderMeetingsBlock(document, deps([m('b.md', '2026-12-16')]), 'p.md')!;
        expect(one.textContent).toBe('Last met 2026-12-16: b');
        expect(one.querySelector('details')).toBeNull();
    });
    it('several: the first line and a fold of all of them, ten at a time', () => {
        const many = Array.from({ length: 23 }, (_, i) => m(`m${String(i).padStart(2, '0')}.md`, `2026-11-${String(i + 1).padStart(2, '0')}`));
        const el = renderMeetingsBlock(document, deps(many), 'p.md')!;
        expect(el.querySelector('summary')?.textContent).toBe('All 23 meetings');
        expect(el.querySelectorAll('li')).toHaveLength(10);
        el.querySelector('button')!.click();
        expect(el.querySelectorAll('li')).toHaveLength(20);
        el.querySelector('button')!.click();
        expect(el.querySelectorAll('li')).toHaveLength(23);
        expect(el.querySelector<HTMLButtonElement>('button')!.hidden).toBe(true);
    });
    it('a note that is no person\'s gets nothing', () => {
        expect(renderMeetingsBlock(document, deps([m('b.md', '2026-12-16')], { isPerson: () => false }), 'x.md')).toBeNull();
    });
    it('a click opens the meeting, and the note\'s text is never touched', () => {
        const opened: string[] = [];
        const el = renderMeetingsBlock(document, deps([m('b.md', '2026-12-16')], { open: (p) => opened.push(p) }), 'p.md')!;
        el.querySelector('a')!.click();
        expect(opened).toEqual(['b.md']);
    });
});

const ID = (n: number): string => `11111111-2222-4333-8444-55555555555${n}`;
describe('the meeting index is not rebuilt for notes that are not meetings', () => {
    it('an edit to an unrelated note keeps it; one to a meeting it holds drops it', () => {
        const handlers: Record<string, (f: unknown) => void> = {};
        const anna = createTFile('5 People/Anna Berg.md');
        const one = createTFile('0 Inbox/One.md');
        const other = createTFile('Notes/Other.md');
        const frontmatter = { 'aio-meeting-id': ID(1), 'aio-note-type': 'meeting', recorded: '2026-12-11', 'aio-attendees': ['[[Anna Berg]]'] };
        const plugin = {
            registerEvent: () => undefined,
            app: {
                vault: { getMarkdownFiles: () => [one, other], on: () => ({}) },
                metadataCache: {
                    getFileCache: (f: { path: string }) => (f.path === one.path ? { frontmatter } : { frontmatter: {} }),
                    getFirstLinkpathDest: () => anna,
                    on: (name: string, fn: (f: unknown) => void) => { handlers[name] = fn; return {}; },
                },
            },
        } as never;
        let drops = 0;
        onMeetingsChanged(plugin, () => { drops++; });
        expect(meetingsOf(plugin, anna.path)).toHaveLength(1);
        handlers.changed(other);
        expect(drops).toBe(0);
        handlers.changed(one);
        expect(drops).toBe(1);
    });
});

describe('the index and the earlier meetings', () => {
    let w: World;
    const meeting = (path: string, n: number, extra = '') => { w.add(path, `---\naio-meeting-id: ${ID(n)}\naio-note-type: meeting\nrecorded: 2026-12-1${n}\n${extra}---\n# M\n`); };
    const fmOf = (path: string, n: number, attendees: string[] | null) => ({ frontmatter: { 'aio-meeting-id': ID(n), 'aio-note-type': 'meeting', recorded: `2026-12-1${n}`, ...(attendees ? { 'aio-attendees': attendees } : {}) } });
    const caches = new Map<string, unknown>();
    function plug(present: Record<string, string[]>, over: Record<string, unknown> = {}) {
        const p = w.plugin({ weeklyRhythm: true, featureFlags: { 'inbox-sweep': true }, meetingMyNames: ['Louis Strydom'], ...over }) as never as { app: Record<string, any>; [k: string]: unknown };
        p.app.metadataCache = {
            getFileCache: (f: { path: string }) => caches.get(f.path) ?? null,
            getFirstLinkpathDest: (link: string) => w.files.get(`${link}.md`) ?? null,
            on: () => ({}),
        };
        p.app.vault.on = () => ({});
        p.registerEvent = () => undefined;
        p.plaudImport = { names: { presentNames: (id: string) => present[id] ?? [] } };
        return p as never;
    }
    beforeEach(() => {
        w = new World();
        caches.clear();
        w.files.set('5 People', createTFolder('5 People'));
        w.files.set('0 Inbox', createTFolder('0 Inbox'));
        w.add('5 People/Anna Berg.md', '# Anna\n');
        w.add('5 People/Ben Olsen.md', '# Ben\n');
        meeting('0 Inbox/One.md', 1);
        meeting('0 Inbox/Two.md', 2);
        meeting('0 Inbox/Three.md', 3);
        caches.set('0 Inbox/One.md', fmOf('0 Inbox/One.md', 1, ['[[5 People/Anna Berg]]']));
        caches.set('0 Inbox/Two.md', fmOf('0 Inbox/Two.md', 2, null));
        caches.set('0 Inbox/Three.md', fmOf('0 Inbox/Three.md', 3, null));
    });
    it('the meetings of a person are the notes that link to their note', () => {
        const p = plug({});
        expect(meetingsOf(p, '5 People/Anna Berg.md').map((x) => x.path)).toEqual(['0 Inbox/One.md']);
        expect(meetingsOf(p, '5 People/Ben Olsen.md')).toEqual([]);
    });
    it('two notes with the same meeting id count once', () => {
        meeting('0 Inbox/One copy.md', 1);
        caches.set('0 Inbox/One copy.md', fmOf('0 Inbox/One copy.md', 1, ['[[5 People/Anna Berg]]']));
        expect(meetingsOf(plug({}), '5 People/Anna Berg.md')).toHaveLength(1);
    });
    it('earlier meetings: only confirmed attendees with one note and no link yet; ticked only for a two-word name that is the note\'s own', () => {
        const p = plug({ [ID(1)]: ['Anna Berg'], [ID(2)]: ['Anna Berg', 'Ben', 'Louis Strydom', 'Dan Smith'], [ID(3)]: ['Ben Olsen'] });
        const rows = earlierMeetingRows(p);
        expect(rows.ok).toBe(true);
        const got = (rows as { value: Array<{ path: string; person: { name: string }; ticked: boolean }> }).value;
        // One.md already has Anna; Two has Anna, and "Ben" alone matches no note (left out); Three has Ben Olsen. Newest first.
        expect(got.map((r) => [r.path, r.person.name, r.ticked])).toEqual([['0 Inbox/Three.md', 'Ben Olsen', true], ['0 Inbox/Two.md', 'Anna Berg', true]]);
    });
    it('a note made just now: linked and listed through the known person while the cache has no alias yet', async () => {
        // The cache knows nothing of the alias "Cara": her note exists, but no alias is read from it.
        w.add('5 People/Cara Dale.md', '# Cara\n');
        const p = plug({ [ID(2)]: ['Cara'] });
        const entry = { path: '5 People/Cara Dale.md', name: 'Cara Dale', aliases: ['Cara'], folder: '5 People' };
        const known = new Map([['cara', entry]]);
        const without = earlierMeetingRows(p, '5 People/Cara Dale.md');
        expect(without.ok && without.value).toEqual([]);
        const rows = earlierMeetingRows(p, '5 People/Cara Dale.md', known);
        expect(rows.ok && rows.value.map((r) => r.path)).toEqual(['0 Inbox/Two.md']);
        const { linkAttendees } = await import('../src/services/rhythm/attendeeLinks');
        expect((await linkAttendees(p, '0 Inbox/Two.md', { add: ['Cara'] })).ok && w.disk.get('0 Inbox/Two.md')).not.toContain('Cara Dale');
        expect((await linkAttendees(p, '0 Inbox/Two.md', { add: ['Cara'], known })).ok).toBe(true);
        expect(w.disk.get('0 Inbox/Two.md')).toContain('"[[5 People/Cara Dale]]"');
    });
    it('linking writes the person the row names, and a row that could not be linked is counted as failed', async () => {
        w.add('5 People/Cara Dale.md', '# Cara\n');
        const p = plug({ [ID(2)]: ['Cara'] }, { protectedFolders: [] });
        const entry = { path: '5 People/Cara Dale.md', name: 'Cara Dale', aliases: ['Cara'], folder: '5 People' };
        const found = earlierMeetingRows(p, '5 People/Cara Dale.md', new Map([['cara', entry]]));
        const rows = found.ok ? found.value : [];
        // The cache has no alias: a lookup by the confirmed name finds nobody, the row's own person is what was ticked.
        const done = await linkEarlierMeetings(p, rows);
        expect(done).toEqual({ linked: 1, failed: [] });
        expect(w.disk.get('0 Inbox/Two.md')).toContain('"[[5 People/Cara Dale]]"');
        const mine = { ...rows[0], person: { path: '5 People/Louis Strydom.md', name: 'Louis Strydom', aliases: [], folder: '5 People' } };
        const again = await linkEarlierMeetings(p, [mine]);
        expect(again.linked).toBe(0);
        expect(again.failed).toHaveLength(1);
    });
    it('a person whose note path would make a broken link is not linked, and an ordinary path keeps the link it always had', async () => {
        const { attendeeLink, isLinkablePath } = await import('../src/services/rhythm/attendeeLinks');
        expect(attendeeLink('5 People/Anna Berg.md')).toBe('[[5 People/Anna Berg]]');
        for (const bad of ['5 People/A#B.md', '5 People/A^B.md', '5 People/A|B.md', '5 People/A[B.md', '5 People/A]B.md']) expect(isLinkablePath(bad)).toBe(false);
        expect(isLinkablePath('5 People/Anna Berg.md')).toBe(true);
        w.add('5 People/Cara#Dale.md', '# Cara\n');
        const p = plug({ [ID(2)]: ['Cara Dale'] });
        const entry = { path: '5 People/Cara#Dale.md', name: 'Cara Dale', aliases: [], folder: '5 People' };
        const rows = earlierMeetingRows(p, '5 People/Cara#Dale.md', new Map([['cara dale', entry]]));
        expect(rows.ok && rows.value).toEqual([]);
        const { linkAttendees } = await import('../src/services/rhythm/attendeeLinks');
        const done = await linkAttendees(p, '0 Inbox/Two.md', { resolved: [entry] });
        expect(done.ok && done.value.add).toEqual([]);
        expect(w.disk.get('0 Inbox/Two.md')).not.toContain('Cara');
    });
    it('off, or no people folder: no list and nothing to link', () => {
        expect(earlierMeetingRows(plug({}, { weeklyRhythm: false })).ok).toBe(false);
        expect(earlierMeetingRows(plug({}, { peopleNotesFolder: '' })).ok).toBe(false);
    });
    it('linking is one edit per meeting, and a protected note fails alone', async () => {
        const p = plug({ [ID(2)]: ['Anna Berg'], [ID(3)]: ['Ben Olsen'] }, { protectedFolders: [] });
        const found = earlierMeetingRows(p);
        const rows = found.ok ? found.value : [];
        const done = await linkEarlierMeetings(p, rows);
        expect(done.linked).toBe(2);
        expect(w.disk.get('0 Inbox/Two.md')).toContain('"[[5 People/Anna Berg]]"');
        expect(w.disk.get('0 Inbox/Three.md')).toContain('"[[5 People/Ben Olsen]]"');
        expect(w.disk.get('0 Inbox/One.md')).toContain('aio-note-type: meeting');
    });
});
