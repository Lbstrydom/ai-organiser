/** What the menu remembers of a note's text (src/services/textMarks.ts). */
import { describe, it, expect, vi } from 'vitest';
import { TFile } from 'obsidian';
import { FILL_MAX, LINK_NOTE_MAX_SIZE, LINK_NOTE_MAX_TEXT, readTextMarks, TextMarks, textBesideLinks } from '../src/services/textMarks';

vi.stubGlobal('window', globalThis);
const VIDEO = 'https://www.youtube.com/watch?v=abc123def45';
const file = (path = 'A.md') => Object.assign(new TFile(), { path, extension: path.split('.').pop()! });

describe('readTextMarks', () => {
    it('mostly a link: an address with little text beside it; properties and headings do not count', () => {
        expect(readTextMarks(`---\nnote: ${'x'.repeat(2000)}\n---\n# ${'Title '.repeat(200)}\n\n[Watch](${VIDEO})\n\nLooks useful.`).mostlyLink).toBe(true);
        expect(readTextMarks(`${VIDEO}\n\n${'w'.repeat(LINK_NOTE_MAX_TEXT)}`).mostlyLink).toBe(true);
        expect(readTextMarks(`${VIDEO}\n\n${'w'.repeat(LINK_NOTE_MAX_TEXT + 1)}`).mostlyLink).toBe(false);
    });
    it('a saved film with a title and a description is; a note of one\'s own with one link is not', () => {
        const saved = `# How a lock gate works\n\n${VIDEO}\n\nA clear film of eleven minutes about the gates of a canal, with drawings of the valves and a model that opens and closes. The second half is about repairs, and what happens when the water on both sides is not level. Good for the talk in spring.`;
        expect(readTextMarks(saved).mostlyLink).toBe(true);
        const own = `${'I think the gates should be painted before the winter, and the valves can wait until spring. '.repeat(5)}\nSee ${VIDEO}`;
        expect(textBesideLinks(own)).toBeGreaterThan(450);
        expect(readTextMarks(own).mostlyLink).toBe(false);
    });
    it('a large note is an ordinary note, also when it is nearly all links', () => {
        expect(readTextMarks(`${VIDEO}\n`.repeat(400))).toMatchObject({ webLinks: true, mostlyLink: false, video: false });
    });
    it('counts the size in bytes, as the file has it: the same answer when it is read ahead and when it is open', () => {
        const at = (n: number): string => `---\nnote: ${'ä'.repeat(n)}\n---\n${VIDEO}`;
        const room = (LINK_NOTE_MAX_SIZE - at(0).length) / 2;
        expect(readTextMarks(at(Math.floor(room))).mostlyLink).toBe(true);
        expect(at(Math.floor(room) + 1).length).toBeLessThan(LINK_NOTE_MAX_SIZE);
        expect(readTextMarks(at(Math.floor(room) + 1)).mostlyLink).toBe(false);
    });
    it('a long article with a video at its end is not', () => {
        expect(readTextMarks(`${'word '.repeat(4000)}\n${VIDEO}`)).toEqual({ webLinks: true, sources: true, storyline: false, mostlyLink: false, video: false });
    });
    it('no address, or one in the properties only, is not', () => {
        expect(readTextMarks('Short note').mostlyLink).toBe(false);
        expect(readTextMarks(`---\nurl: ${VIDEO}\n---\nShort note`).mostlyLink).toBe(false);
    });
    it('counts no address and no markdown around it', () => {
        expect(textBesideLinks(`- [A b](${VIDEO})\r\n- **c**`)).toBe('A b c'.length);
    });
    it('a note of 5 MB is read in well under a second, also when it is one long line', () => {
        for (const text of [`${'word '.repeat(9)}\n`.repeat(110_000), 'a'.repeat(5_000_000), 'https://a.b/ '.repeat(400_000), '[('.repeat(2_500_000), '---\n'.repeat(1_250_000)]) {
            const start = performance.now();
            readTextMarks(text);
            expect(performance.now() - start).toBeLessThan(1000);
        }
    });
});

describe('TextMarks', () => {
    it('reads an opened note once, and knows nothing of a note it has not seen', async () => {
        const marks = new TextMarks();
        const a = file();
        const read = vi.fn(async () => VIDEO);
        expect(marks.of(a)).toBeNull();
        await marks.opened(a, read);
        await marks.opened(a, read);
        expect(marks.of(a)?.mostlyLink).toBe(true);
        expect(read).toHaveBeenCalledTimes(1);
        await marks.opened(file('a.png'), read);
        expect(read).toHaveBeenCalledTimes(1);
    });
    it('a change during a slow read is not replaced by the older text', async () => {
        const marks = new TextMarks();
        const a = file();
        let done: (t: string) => void = () => {};
        const reading = marks.opened(a, () => new Promise((r) => { done = r; }));
        marks.remember(a, 'No address any more');
        done(VIDEO);
        await reading;
        expect(marks.of(a)?.webLinks).toBe(false);
    });
    it('a note that cannot be read stays unknown, and is tried again the next time', async () => {
        const marks = new TextMarks();
        const a = file();
        await expect(marks.opened(a, () => Promise.reject(new Error('locked')))).rejects.toThrow('locked');
        expect(marks.of(a)).toBeNull();
        await marks.opened(a, async () => VIDEO);
        expect(marks.of(a)?.webLinks).toBe(true);
    });
    it('counts a part between two rules as text, also right under the properties', () => {
        expect(readTextMarks(`---\na: b\n---\n---\n${'words '.repeat(200)}\n---\n${VIDEO}`).mostlyLink).toBe(false);
    });
    it('keeps a change made to a note that was left while its first reading was still going on', async () => {
        const on: Record<string, (...x: never[]) => void> = {};
        const listen = (n: string, fn: (...x: never[]) => void) => { on[n] = fn; return {}; };
        const [a, b] = [file('A.md'), file('B.md')];
        let done: (text: string) => void = () => {};
        const cachedRead = vi.fn(() => new Promise<string>((r) => { done = r; }));
        const marks = new TextMarks();
        marks.watch({ registerEvent: vi.fn(), register: vi.fn(), app: { vault: { cachedRead }, metadataCache: { on: listen }, workspace: { on: listen, onLayoutReady: () => {}, getActiveFile: () => b } } } as never);
        const open = on['file-open'] as unknown as (f: TFile) => void;
        open(a);
        open(a);
        expect(cachedRead).toHaveBeenCalledTimes(1);
        (on.changed as unknown as (f: TFile, t: string) => void)(a, VIDEO);
        done('old words');
        await new Promise((r) => setTimeout(r, 0));
        expect(marks.of(a)?.mostlyLink).toBe(true);
    });
    it('follows what is opened and changed, and starts with the open note', async () => {
        const on: Record<string, (...x: never[]) => void> = {};
        const listen = (n: string, fn: (...x: never[]) => void) => { on[n] = fn; return {}; };
        const [open, other] = [file(), file('B.md')];
        let ready: () => void = () => {};
        const cachedRead = vi.fn(async () => VIDEO);
        const registerEvent = vi.fn();
        const marks = new TextMarks();
        marks.watch({ registerEvent, register: vi.fn(), app: { vault: { cachedRead }, metadataCache: { on: listen }, workspace: { on: listen, onLayoutReady: (fn: () => void) => { ready = fn; }, getActiveFile: () => open } } } as never);
        expect(registerEvent).toHaveBeenCalledTimes(2);
        expect(cachedRead).not.toHaveBeenCalled();
        ready();
        await vi.waitFor(() => expect(marks.of(open)?.mostlyLink).toBe(true));
        const changed = on.changed as unknown as (f: TFile, t: string) => void;
        changed(open, 'text');
        expect(marks.of(open)).toEqual({ webLinks: false, sources: false, storyline: false, mostlyLink: false, video: false });
        // A sync or a first index reports every note with its text: a small one is remembered for free, a large one that nobody opened is left alone
        changed(other, 'x'.repeat(LINK_NOTE_MAX_SIZE) + VIDEO);
        expect(marks.of(other)).toBeNull();
        changed(other, VIDEO);
        expect(marks.of(other)?.mostlyLink).toBe(true);
        (on['file-open'] as unknown as (f: TFile | null) => void)(null);
        expect(cachedRead).toHaveBeenCalledTimes(1);
    });
});

describe('reading ahead', () => {
    const sized = (path: string, size: number, mtime = 1) => Object.assign(file(path), { stat: { size, mtime, ctime: 1 } });
    it('reads the small notes nobody opened, the newest first, one at a time, and stops at the most for one session', async () => {
        const marks = new TextMarks();
        const known = sized('Known.md', 10, 99_999);
        marks.remember(known, 'x');
        const notes = Array.from({ length: 6000 }, (_, i) => sized(`${i}.md`, 100, i));
        let running = 0;
        const read = vi.fn(async (_f: TFile) => { expect(++running).toBe(1); await Promise.resolve(); running--; return VIDEO; });
        expect(await marks.fill([known, sized('Large.md', LINK_NOTE_MAX_SIZE + 1, 99_999), sized('Empty.md', 0, 99_999), sized('a.png', 10, 99_999), ...notes], read, () => false)).toBe(FILL_MAX);
        expect(read.mock.calls[0][0].path).toBe('5999.md');
        expect(read).toHaveBeenCalledTimes(FILL_MAX);
        expect(marks.of(notes[5999])?.mostlyLink).toBe(true);
        expect(marks.of(notes[0])).toBeNull();
    });
    it('gives the app its turn, goes past a note that cannot be read, and stops when the plugin does', async () => {
        const marks = new TextMarks();
        const notes = Array.from({ length: 60 }, (_, i) => sized(`${i}.md`, 100, 100 - i));
        let turns = 0;
        const tick = setInterval(() => { turns++; }, 1);
        const slow = vi.fn(async (f: TFile) => { const end = performance.now() + 2; while (performance.now() < end) { /* work */ } if (f.path === '3.md') throw new Error('locked'); return 'x'; });
        const done = await marks.fill(notes, slow, () => slow.mock.calls.length >= 40);
        clearInterval(tick);
        expect(done).toBe(39);
        expect(turns).toBeGreaterThan(3);
        expect(marks.of(notes[4])).not.toBeNull();
    });
    it('a change that comes while a note is read ahead wins; a burst of changes is remembered without reading', async () => {
        const marks = new TextMarks();
        const a = sized('A.md', 100);
        let done: (t: string) => void = () => {};
        const filling = marks.fill([a], () => new Promise((r) => { done = r; }), () => false);
        marks.remember(a, 'No address any more');
        done(VIDEO);
        await filling;
        expect(marks.of(a)?.webLinks).toBe(false);
        const on: Record<string, (...x: never[]) => void> = {};
        const listen = (n: string, fn: (...x: never[]) => void) => { on[n] = fn; return {}; };
        const cachedRead = vi.fn();
        marks.watch({ registerEvent: vi.fn(), register: vi.fn(), app: { vault: { cachedRead }, metadataCache: { on: listen }, workspace: { on: listen, onLayoutReady: () => {}, getActiveFile: () => null } } } as never);
        const burst = Array.from({ length: 3000 }, (_, i) => sized(`${i}.md`, 100));
        for (const f of burst) (on.changed as unknown as (f: TFile, t: string) => void)(f, VIDEO);
        expect(await marks.fill(burst, cachedRead, () => false)).toBe(0);
        expect(cachedRead).not.toHaveBeenCalled();
    });
    it('starts some seconds after the layout is ready, and not at all when the plugin is gone by then', async () => {
        vi.useFakeTimers();
        try {
            for (const unload of [false, true]) {
                let stop: () => void = () => {};
                const cachedRead = vi.fn(async () => VIDEO);
                const note = sized('A.md', 100);
                new TextMarks().watch({ registerEvent: vi.fn(), register: (fn: () => void) => { stop = fn; }, app: { vault: { cachedRead, getMarkdownFiles: () => [note] }, metadataCache: { on: () => ({}) }, workspace: { on: () => ({}), onLayoutReady: (fn: () => void) => fn(), getActiveFile: () => null } } } as never);
                expect(cachedRead).not.toHaveBeenCalled();
                if (unload) stop();
                await vi.advanceTimersByTimeAsync(10_000);
                expect(cachedRead).toHaveBeenCalledTimes(unload ? 0 : 1);
            }
        } finally { vi.useRealTimers(); }
    });

    it('unloaded before the layout was ready: nothing is read any more', () => {
        const cachedRead = vi.fn(async () => 'x');
        let ready = (): void => {}, stop = (): void => {};
        new TextMarks().watch({ registerEvent: vi.fn(), register: (fn: () => void) => { stop = fn; }, app: { vault: { cachedRead, getMarkdownFiles: () => [] }, metadataCache: { on: () => ({}) }, workspace: { on: () => ({}), onLayoutReady: (fn: () => void) => { ready = fn; }, getActiveFile: () => file() } } } as never);
        stop();
        ready();
        expect(cachedRead).not.toHaveBeenCalled();
    });
});
