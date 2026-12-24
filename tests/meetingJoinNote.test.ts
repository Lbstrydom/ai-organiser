/** A placeholder note joins its meeting: words, tasks, trash and Undo, with a stop between each step. Invented meeting. */
import { beforeEach, describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../src/core/result';
import { parseMeetingActions } from '../src/services/meetingPipeline/meetingActions';
import { JOIN_FAILED, JOIN_NOT_A_PLACEHOLDER, JOIN_PROTECTED, JOIN_UNDO_FAILED, NoteJoiner, type JoinPorts, type Joined } from '../src/services/meetingPipeline/join/joinNote';
import { pendingOf, withoutPending, withPending } from '../src/services/meetingPipeline/join/pendingUpdate';
import { withWritten } from '../src/services/meetingPipeline/join/joinPorts';
import { archivedTasks, holdsArchive, readPlaceholderText, relink, typedTask, withoutArchive } from '../src/services/meetingPipeline/join/placeholderText';
import { keepEmbeds } from '../src/services/meetingPipeline/join/keepEmbeds';
import { notesPath, parseMyNotes } from '../src/services/meetingPipeline/noteChanges/myNotes';
import { MyNotesStore } from '../src/services/meetingPipeline/noteChanges/myNotesStore';
import { oneAtATimeByKey } from '../src/utils/smallHelpers';

const ID = '3f2a9c10-1111-4222-8333-444455556666';
const TRANSCRIPT = 'T/garden.md';
const NOTES = notesPath(TRANSCRIPT);
const MEETING = 'Inbox/Garden meeting.md';
const OLD = 'Inbox/Untitled.md';
const note = (actions = '**Me (Robin)**\n- [ ] Order the plants ^aio-aaaaaa'): string => `---
aio-meeting-id: ${ID}
aio-note-type: meeting
---
# Garden

<!-- aio:meeting-glance write=w1 -->
In short, a garden.
<!-- /aio:meeting-glance -->

## Actions
${actions}

My own line.
`;
const BODY = 'Ask about the hedge\n\n![[Pasted image 20261224101500.png]]\n- [ ] Call the nursery 📅 2026-12-30\n- [x] Print the plan\n\n```\n- [ ] not a task\n```\n\nlast line  \n';

let files: Map<string, string>;
let trashed: string[];
let fail: (step: string) => boolean;
let decided: Set<string>;
let rev: number;
const read = (p: string): Promise<Result<string | null>> => Promise.resolve(ok(files.get(p) ?? null));

function world(over: Partial<JoinPorts> = {}): NoteJoiner {
    const notes = new MyNotesStore({
        readText: read, exists: (p) => Promise.resolve(files.has(p)),
        create: (p, t) => { if (fail('notes')) return Promise.resolve(err('disk')); files.set(p, t); return Promise.resolve(ok(undefined)); },
        change: (p, b, t) => { if (fail('notes')) return Promise.resolve(err('disk')); if (files.get(p) !== b) return Promise.resolve(err('stale')); files.set(p, t); return Promise.resolve(ok(undefined)); },
        found: () => [...files].filter(([, t]) => t.includes(`aio-notes-of: ${ID}`)).map(([p]) => p),
    });
    return new NoteJoiner({
        enabled: () => true, readNote: read, allowed: () => true, mayTrash: () => true,
        meeting: (p) => (p === MEETING ? { meetingId: ID, transcriptPath: TRANSCRIPT } : null),
        links: () => [], target: () => () => ({ from: null, to: null }), notes,
        editNote: (p, _b, recompute) => {
            if (fail('note')) return Promise.resolve(err('disk'));
            const r = recompute(files.get(p)!);
            if (r.ok) files.set(p, r.value);
            return Promise.resolve(r.ok ? ok(undefined) : err(r.error));
        },
        trash: (p, t) => { if (fail('trash')) return Promise.resolve(err('disk')); if (files.get(p) !== t) return Promise.resolve(err('changed')); files.delete(p); trashed.push(p); return Promise.resolve(ok(undefined)); },
        restore: (p, t) => { const to = files.has(p) ? p.replace('.md', ' (2).md') : p; files.set(to, t); return Promise.resolve(ok(to)); },
        decided: () => Promise.resolve(decided), myNames: () => ['Robin'], headings: () => ({ from: 'From "{title}"', again: 'From "{title}", as it is now' }),
        pageHeading: () => 'Handwritten page, 10:12', revision: () => `x${++rev}`, changed: () => undefined, ...over,
    }, oneAtATimeByKey());
}
const good = async (r: Promise<Result<Joined>>): Promise<Joined> => { const v = await r; if (!v.ok) throw new Error(v.error); return v.value; };
const actions = (): string[] => parseMeetingActions(files.get(MEETING)!, ['Robin'], false).lines.map((l) => l.text);

beforeEach(() => { files = new Map([[MEETING, note()], [OLD, BODY]]); trashed = []; fail = () => false; decided = new Set(); rev = 0; });

describe('joining', () => {
    it('keeps every word, puts the open task in the list once, and only then trashes the note', async () => {
        const j = await good(world().join(MEETING, OLD));
        expect(files.get(NOTES)).toContain(BODY.trimEnd());
        expect(files.get(NOTES)).toContain('## From "Untitled"');
        expect(actions().sort()).toEqual(['Call the nursery', 'Order the plants']);
        expect(files.get(MEETING)).toContain('2026-12-30');
        expect(files.get(MEETING)).toContain('My own line.');
        expect(pendingOf(files.get(MEETING)!)).toBe('rx1');
        expect(j).toMatchObject({ trashed: true, found: 1 });
        expect(trashed).toEqual([OLD]);
    });

    it('gives the reading the words, not the picture line or the open task, and leaves the file as it is', async () => {
        await good(world().join(MEETING, OLD));
        const said = parseMyNotes(files.get(NOTES)!)!.entries.map((e) => e.text);
        expect(said).toContain('Ask about the hedge');
        expect(said.join('\n')).not.toMatch(/Pasted image|Call the nursery|aio-note/);
        expect(archivedTasks(files.get(NOTES)!)).toEqual([{ text: 'Call the nursery', due: '2026-12-30' }]);
    });

    it.each(['notes', 'note', 'trash'])('a stop at "%s" loses nothing, and joining again adds nothing twice', async (at) => {
        fail = (s) => s === at;
        const first = await world().join(MEETING, OLD);
        expect(files.get(OLD)).toBe(BODY);
        expect(first.ok).toBe(at === 'trash');
        fail = () => false;
        await good(world().join(MEETING, OLD));
        expect(files.get(NOTES)!.split('Ask about the hedge')).toHaveLength(2);
        expect(actions().filter((a) => a === 'Call the nursery')).toHaveLength(1);
        expect(files.has(OLD)).toBe(false);
    });

    it.each(['gone', 'unreadable', 'not changed'])('a note with no task stays in the inbox when the meeting note is %s after the edit', async (how) => {
        files.set(OLD, 'Only a line');
        let edited = false;
        const j = world({
            editNote: (p, _b, recompute) => { edited = true; const r = recompute(files.get(p)!); if (r.ok && how !== 'not changed') files.set(p, r.value); return Promise.resolve(ok(undefined)); },
            readNote: (p) => (edited && p === MEETING && how === 'gone' ? Promise.resolve(ok(null)) : edited && p === MEETING && how === 'unreadable' ? Promise.resolve(err('disk')) : read(p)),
        });
        expect((await j.join(MEETING, OLD)).ok).toBe(false);
        expect(files.get(OLD)).toBe('Only a line');
        expect(trashed).toEqual([]);
    });

    it('waits with the tasks when the note has no summary yet', async () => {
        files.set(MEETING, `---\naio-meeting-id: ${ID}\naio-note-type: meeting\n---\n# Garden\n\n![[a.mp3]]\n`);
        const j = await good(world().join(MEETING, OLD));
        expect(j).toMatchObject({ tasks: [], found: 1, trashed: true });
        expect(archivedTasks(files.get(NOTES)!)).toHaveLength(1);
    });

    it('does not add a task that is there in the same words', async () => {
        files.set(MEETING, note('**Me (Robin)**\n- [ ] Call the nursery. ^aio-bbbbbb'));
        expect((await good(world().join(MEETING, OLD))).tasks).toEqual([]);
        expect(actions()).toHaveLength(1);
    });

    it('refuses a note with blocks of the app, a meeting note and a protected one, with nothing written', async () => {
        const before = files.get(MEETING);
        files.set(OLD, 'x\n<!-- aio:capture -->\n');
        expect(await world().join(MEETING, OLD)).toEqual(err(JOIN_NOT_A_PLACEHOLDER));
        files.set(OLD, note());
        expect(await world().join(MEETING, OLD)).toEqual(err(JOIN_NOT_A_PLACEHOLDER));
        files.set(OLD, BODY);
        expect(await world({ mayTrash: () => false }).join(MEETING, OLD)).toEqual(err(JOIN_PROTECTED));
        expect(await world({ allowed: () => false }).join(MEETING, OLD)).toEqual(err('plaud-process-kept-out'));
        expect(files.get(MEETING)).toBe(before);
        expect(files.has(NOTES)).toBe(false);
    });

    it('a port that throws is a failure, not a rejection', async () => {
        expect(await world({ readNote: () => { throw new Error('x'); } }).join(MEETING, OLD)).toEqual(err(JOIN_FAILED));
    });

    it('a note changed since it was read stays, with its words safe', async () => {
        const j = await good(world({ trash: () => Promise.resolve(err('changed')) }).join(MEETING, OLD));
        expect(j).toMatchObject({ trashed: false, why: 'changed' });
        expect(files.has(OLD)).toBe(true);
    });

    it('keeps the person\'s own notes file and its line ends', async () => {
        const had = `---\r\naio-notes-of: ${ID}\r\n---\r\n- 2026-12-24 · mine ^n-abcdef\r\n`;
        files.set(NOTES, had);
        await good(world().join(MEETING, OLD));
        const now = files.get(NOTES)!;
        expect(now.startsWith(had.trimEnd())).toBe(true);
        expect(now.replace(/\r\n/g, '')).not.toContain('\n');
        fail = () => false;
        files.set(OLD, BODY);
        await good(world().join(MEETING, OLD));
        expect(files.get(NOTES)).toBe(now);
    });
});

describe('undo', () => {
    it('brings the note back as one that waits for a meeting, and takes back only what the join added', async () => {
        const w = world();
        const before = files.get(MEETING)!;
        const j = await good(w.join(MEETING, OLD));
        expect(await w.undo(j)).toEqual(ok({ path: OLD, left: 0 }));
        expect(files.get(OLD)).toBe(`---\naio-for-meeting: true\n---\n${BODY}`);
        expect(withoutPending(files.get(MEETING)!, pendingOf(files.get(MEETING)!))).toBe(before);
        expect(files.get(NOTES)).not.toContain('Ask about the hedge');
    });

    it('leaves a task that was sent, ticked or rewritten, and says so', async () => {
        const w = world();
        const j = await good(w.join(MEETING, OLD));
        decided = new Set(j.tasks);
        expect(await w.undo(j)).toMatchObject({ value: { left: 1 } });
        expect(actions()).toContain('Call the nursery');
    });

    it('only the last join of a meeting can be taken back, so what two notes share stays', async () => {
        const w = world();
        const a = await good(w.join(MEETING, OLD));
        files.set('Inbox/B.md', BODY);
        const b = await good(w.join(MEETING, 'Inbox/B.md'));
        expect(b).toMatchObject({ archive: null, tasks: [] });
        expect(await w.undo(a)).toEqual(err(JOIN_UNDO_FAILED));
        expect(await w.undo(b)).toMatchObject({ ok: true });
        expect(files.get(NOTES)).toContain('Ask about the hedge');
        expect(actions()).toContain('Call the nursery');
        expect(await w.undo(a)).toMatchObject({ ok: true });
        expect(files.get(NOTES)).not.toContain('Ask about the hedge');
    });
});

describe('what a review found', () => {
    const PROPS = (v: string): string => `---\nproject: ${v}\n---\nDiscuss the budget\n`;

    it('keeps the properties of two notes with the same words, and of notes with no words at all', async () => {
        for (const [i, text] of [PROPS('Garden'), PROPS('Nursery'), '---\nproject: Pond\n---\n', '---\nproject: Shed\n---\n'].entries()) {
            files.set(`Inbox/N${i}.md`, text);
            await good(world().join(MEETING, `Inbox/N${i}.md`));
        }
        for (const v of ['Garden', 'Nursery', 'Pond', 'Shed']) expect(files.get(NOTES)).toContain(`- project: ${v}`);
    });

    it('Undo leaves words that were added to the joined part since, and says so', async () => {
        const w = world();
        const j = await good(w.join(MEETING, OLD));
        files.set(NOTES, files.get(NOTES)!.replace('Ask about the hedge', 'Ask about the hedge\nNursery confirmed Friday'));
        expect(await w.undo(j)).toMatchObject({ value: { path: OLD, kept: true } });
        expect(files.get(NOTES)).toContain('Nursery confirmed Friday');
        expect(files.has(OLD)).toBe(true);
    });

    it.each(['note', 'notes'])('an Undo that stops at "%s" can be pressed again and makes no second note', async (at) => {
        const w = world();
        const j = await good(w.join(MEETING, OLD));
        fail = (s) => s === at;
        expect((await w.undo(j)).ok).toBe(false);
        fail = () => false;
        expect(await w.undo(j)).toEqual(ok({ path: OLD, left: 0 }));
        expect([...files.keys()].filter((k) => k.startsWith('Inbox/Untitled'))).toEqual([OLD]);
        expect(files.get(NOTES)).not.toContain('Ask about the hedge');
        expect(actions()).toEqual(['Order the plants']);
    });

    it('waits when the links known are of an older text', async () => {
        expect(await world({ links: () => null }).join(MEETING, OLD)).toEqual(err('meeting-join-note-changed'));
        expect(files.has(NOTES)).toBe(false);
    });

    it('writes links for the place where the notes file really is', async () => {
        files.set('Moved/mine.md', `---\naio-notes-of: ${ID}\n---\n`);
        const to: string[] = [];
        files.set(OLD, '![[p.png]]');
        await good(world({ links: () => [{ start: 0, end: 10, original: '![[p.png]]', link: 'p.png' }], target: (_from, at) => () => { to.push(at); return { from: 'Inbox/p.png', to: 'Moved/p.png' }; } }).join(MEETING, OLD));
        expect(to).toEqual(['Moved/mine.md']);
        expect(files.get('Moved/mine.md')).toContain('![[Inbox/p.png]]');
    });
});

describe('the small rules', () => {
    it('reads tasks as typed', () => {
        expect(typedTask('  * [ ] Do it [due:: 2026-12-31]')).toEqual({ text: 'Do it', due: '2026-12-31' });
        expect(typedTask('- [x] Done')).toBeNull();
        expect(readPlaceholderText('---\ntags: [a]\naio-for-meeting: true\n---\nx').properties).toEqual([['tags', '[a]']]);
    });

    it('takes the mark off only for the revision that was read', () => {
        const one = withPending(note(), 'a1');
        const two = withPending(one, 'b2');
        expect(withoutPending(two, pendingOf(one))).toBe(two);
        expect(pendingOf(withoutPending(two, pendingOf(two)))).toBeNull();
    });

    it('a part whose end is gone is not whole and is not cut out', () => {
        const cut = '## From "x"\n%% aio-note 0123456789ab %%\nwords\n';
        expect(holdsArchive(cut, '0123456789ab')).toBe(false);
        expect(withoutArchive(cut, '0123456789ab')).toBe(cut);
    });

    it('writes the full path only for a link that would lead elsewhere', () => {
        const text = 'a ![[pic.png|200]] b [[same]] c [d](my%20file.pdf)';
        const l = (original: string, link: string) => ({ start: text.indexOf(original), end: text.indexOf(original) + original.length, original, link });
        const links = [l('![[pic.png|200]]', 'pic.png'), l('[[same]]', 'same'), l('[d](my%20file.pdf)', 'my file.pdf')];
        const to = (link: string) => (link === 'same' ? { from: 'x/same.md', to: 'x/same.md' } : { from: `in/${link}`, to: null });
        expect(relink(text, links, to)).toBe('a ![[in/pic.png|200]] b [[same]] c [d](in/my%20file.pdf)');
        expect(relink(`!${text}`, links, to)).toBeNull();
        const from = (path: string) => () => ({ from: path, to: null });
        expect(relink('![[p.png|200]]', withWritten([], '![[p.png|200]]'), from('In #1/p.png'))).toBe('![200](In%20%231/p.png)');
        expect(relink('[P](p.png)', withWritten([], '[P](p.png)'), from('In #1/p.png'))).toBe('[P](In%20%231/p.png)');
        expect(withWritten([{ start: 0, end: 5, original: '[[a]]', link: 'a' }], '[[a]] [[b]]').map((l) => l.link)).toEqual(['a', 'b']);
    });

    it('a picture dropped into the summary stands below it after a remake', () => {
        const dropped = note().replace('In short, a garden.', 'In short, a garden.\n![[shot.png]]');
        const next = keepEmbeds(dropped, note().replace('a garden', 'a hedge'));
        expect(next).toContain('a hedge.\n<!-- /aio:meeting-glance -->\n\n![[shot.png]]\n');
        expect(keepEmbeds(next, next)).toBe(next);
        expect(keepEmbeds(note(), note())).toBe(note());
    });
});

describe('a handwritten page', () => {
    const PAGE = 'Sk/sketch-1798060399040.png';
    const WORDS = 'Hedge: ask [unreadable] about it\n- [ ] Call the nursery';
    const use = (words = WORDS) => world().usePage(MEETING, PAGE, words);
    it('goes into My notes as it was corrected, its task among the actions, and the page is named as used', async () => {
        expect(await use()).toEqual(ok({ tasks: 1 }));
        expect(files.get(NOTES)).toContain(`## Handwritten page, 10:12`);
        expect(files.get(NOTES)).toContain(`![[${PAGE}]]\n\n${WORDS}`);
        expect(files.get(MEETING)).toContain(`aio-other-files: ["[[${PAGE}]]"]`);
        expect(pendingOf(files.get(MEETING)!)).toBe('rx1');
        expect(actions()).toContain('Call the nursery');
        // The mark of a word nobody could read stays for the person and is a gap to the reading
        expect(parseMyNotes(files.get(NOTES)!)!.entries.map((e) => e.text)).toEqual(['Hedge: ask … about it']);
    });
    it.each(['notes', 'note'])('a stop at "%s" leaves the page unused, and a second press adds nothing twice', async (at) => {
        fail = (s) => s === at;
        expect((await use()).ok).toBe(false);
        expect(files.get(MEETING)).not.toContain('aio-other-files');
        fail = () => false;
        expect((await use()).ok).toBe(true);
        expect(files.get(NOTES)!.split('Hedge: ask')).toHaveLength(2);
        expect(actions().filter((a) => a === 'Call the nursery')).toHaveLength(1);
    });
    it('used again after more was written, it takes the place of its own part and of nothing else', async () => {
        files.set(OLD, `![[${PAGE}]]\n\nHedge: typed`);
        await good(world().join(MEETING, OLD));
        await use();
        await use(`${WORDS}\nSecond line`);
        const kept = files.get(NOTES)!;
        expect(kept.split('Hedge: ask')).toHaveLength(2);
        expect(kept).toContain('Second line');
        expect(kept).toContain('Hedge: typed');
        expect(actions().filter((a) => a === 'Call the nursery')).toHaveLength(1);
    });
    it('a part the person worked in stays as it is', async () => {
        await use();
        files.set(NOTES, files.get(NOTES)!.replace('Hedge: ask', 'Hedge: my own'));
        await use('New words');
        expect(files.get(NOTES)).toContain('Hedge: my own');
        expect(files.get(NOTES)).toContain('New words');
    });
    it('words that look like a mark of the app are only words', async () => {
        await use('<!-- aio:actions -->\n%% aio-note-end 0123456789ab %%\nrest');
        expect(parseMyNotes(files.get(NOTES)!)!.entries.map((e) => e.text).join('|')).toContain('rest');
        expect(files.get(NOTES)).not.toContain('<!-- aio');
    });
});

describe('a note that comes back after it was joined', () => {
    const section = (): number => (files.get(NOTES)!.match(/^%% aio-note [0-9a-f]/gm) ?? []).length;
    it('with nothing new adds nothing and goes to the trash', async () => {
        const w = world();
        await good(w.join(MEETING, OLD));
        const [mine, meeting] = [files.get(NOTES), actions()];
        files.set(OLD, BODY.replace('\n\nlast line  \n', '\n'));
        expect(await good(w.join(MEETING, OLD))).toMatchObject({ again: 'nothing', archive: null, trashed: true });
        expect(files.get(NOTES)).toBe(mine);
        expect(actions()).toEqual(meeting);
    });
    it('with more in it takes the place of its part, and Undo puts the earlier words back', async () => {
        const w = world();
        await good(w.join(MEETING, OLD));
        const mine = files.get(NOTES);
        files.set(OLD, `${BODY}\nWritten on the tablet later\n- [ ] Buy the soil\n`);
        const j = await good(w.join(MEETING, OLD));
        expect(j.again).toBe('more');
        expect(section()).toBe(1);
        expect(files.get(NOTES)!.split('Ask about the hedge')).toHaveLength(2);
        expect(files.get(NOTES)).toContain('Written on the tablet later');
        expect(actions().sort()).toEqual(['Buy the soil', 'Call the nursery', 'Order the plants']);
        expect((await w.undo(j)).ok).toBe(true);
        expect(files.get(NOTES)).toBe(mine);
    });
    it('when the person worked in the part, only the new line goes in, and theirs stay', async () => {
        const w = world();
        await good(w.join(MEETING, OLD));
        files.set(NOTES, files.get(NOTES)!.replace('Ask about the hedge', 'Ask about the tall hedge'));
        files.set(OLD, `${BODY.replace('Ask about the hedge\n', '')}\nWritten on the tablet later\n`);
        await good(w.join(MEETING, OLD));
        const now = files.get(NOTES)!;
        expect(now).toContain('Ask about the tall hedge');
        expect(section()).toBe(2);
        expect(now.split('Pasted image')).toHaveLength(2);
        expect(now).toContain('Written on the tablet later');
    });
    it('that comes back once more, also after a stop, adds nothing twice', async () => {
        const w = world();
        await good(w.join(MEETING, OLD));
        files.set(NOTES, files.get(NOTES)!.replace('Ask about the hedge', 'Ask about the tall hedge'));
        const later = `${BODY.replace('Ask about the hedge\n', '')}\nWritten on the tablet later\nThe gate is too small\nSoil\n`;
        files.set(OLD, later);
        fail = (s) => s === 'note';
        expect((await w.join(MEETING, OLD)).ok).toBe(false);
        fail = () => false;
        const once = files.get(NOTES)!;
        expect(once.split('The gate is too small')).toHaveLength(2);
        expect((await good(w.join(MEETING, OLD))).again).toBe('nothing');
        expect(files.get(NOTES)).toBe(once);
        files.set(OLD, later);
        expect((await good(w.join(MEETING, OLD))).again).toBe('nothing');
        expect(files.get(NOTES)).toBe(once);
    });
    it('another note of the same name is a note of its own', async () => {
        const w = world();
        await good(w.join(MEETING, OLD));
        files.set(OLD, 'Something else was said here\nAnd one more thing about soil\n');
        expect((await good(w.join(MEETING, OLD))).again).toBeUndefined();
        expect(section()).toBe(2);
    });
});
