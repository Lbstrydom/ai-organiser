/** What the menu remembers of a note's text (src/services/textMarks.ts). */
import { describe, it, expect, vi } from 'vitest';
import { TFile } from 'obsidian';
import { LINK_NOTE_MAX_TEXT, readTextMarks, TextMarks, textBesideLinks } from '../src/services/textMarks';

const VIDEO = 'https://www.youtube.com/watch?v=abc123def45';
const file = (path = 'A.md') => Object.assign(new TFile(), { path, extension: path.split('.').pop()! });

describe('readTextMarks', () => {
    it('mostly a link: an address with little text beside it; properties and headings do not count', () => {
        expect(readTextMarks(`---\nnote: ${'x'.repeat(2000)}\n---\n# ${'Title '.repeat(200)}\n\n[Watch](${VIDEO})\n\nLooks useful.`).mostlyLink).toBe(true);
        expect(readTextMarks(`${VIDEO}\n\n${'w'.repeat(LINK_NOTE_MAX_TEXT)}`).mostlyLink).toBe(true);
        expect(readTextMarks(`${VIDEO}\n\n${'w'.repeat(LINK_NOTE_MAX_TEXT + 1)}`).mostlyLink).toBe(false);
    });
    it('a long article with a video at its end is not', () => {
        expect(readTextMarks(`${'word '.repeat(4000)}\n${VIDEO}`)).toEqual({ webLinks: true, storyline: false, mostlyLink: false });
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
        marks.watch({ registerEvent: vi.fn(), app: { vault: { cachedRead }, metadataCache: { on: listen }, workspace: { on: listen, onLayoutReady: () => {}, getActiveFile: () => b } } } as never);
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
        marks.watch({ registerEvent, app: { vault: { cachedRead }, metadataCache: { on: listen }, workspace: { on: listen, onLayoutReady: (fn: () => void) => { ready = fn; }, getActiveFile: () => open } } } as never);
        expect(registerEvent).toHaveBeenCalledTimes(2);
        expect(cachedRead).not.toHaveBeenCalled();
        ready();
        await vi.waitFor(() => expect(marks.of(open)?.mostlyLink).toBe(true));
        const changed = on.changed as unknown as (f: TFile, t: string) => void;
        changed(open, 'text');
        expect(marks.of(open)).toEqual({ webLinks: false, storyline: false, mostlyLink: false });
        // A sync or a first index reports every note: one that nobody opened is left alone
        changed(other, VIDEO);
        expect(marks.of(other)).toBeNull();
        (on['file-open'] as unknown as (f: TFile | null) => void)(null);
        expect(cachedRead).toHaveBeenCalledTimes(1);
    });
});
