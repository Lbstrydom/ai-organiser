/**
 * Tag writes change the `tags` property and nothing else: every other byte of the note stays, the block is found in the CURRENT text (never at
 * cached positions), and the write goes through `writeNote` so an open editor and protected folders are handled. The metadata cache below is
 * deliberately out of date and wrong.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { MarkdownView } from 'obsidian';
import { createTFile } from './mocks/obsidian';
import { TagUtils } from '../src/utils/tagUtils';
import { removePropertyText } from '../src/utils/frontmatterBlock';
import { setActiveProtection } from '../src/core/protectedPaths';
import { readFrontmatterRecord, frontmatterText } from '../src/utils/frontmatterKeys';
import { load, FAILSAFE_SCHEMA } from 'js-yaml';

vi.stubGlobal('window', { setTimeout: (fn: () => void) => { fn(); return 0; } });
afterEach(() => setActiveProtection(null));

const STALE_CACHE = { frontmatterPosition: { start: { offset: 0 }, end: { offset: 12 } }, frontmatter: { tags: ['stale'], title: 'old' } };

function closed(initial: string, cache: unknown = STALE_CACHE) {
    let text = initial;
    const app = {
        vault: { process: async (_f: unknown, fn: (s: string) => string) => { text = fn(text); return text; }, read: async () => text, modify: vi.fn() },
        workspace: { getLeavesOfType: () => [] },
        metadataCache: { getFileCache: () => cache },
    };
    return { app, file: createTFile('Notes/a.md') as never, get text() { return text; }, modify: app.vault.modify };
}

/** An open editor that is ahead of the file. */
function open(disk: string, live: string) {
    let buffer = live;
    const view = Object.assign(new (MarkdownView as unknown as new () => object)(), {
        file: createTFile('Notes/a.md'),
        editor: {
            getValue: () => buffer, offsetToPos: (n: number) => n as never,
            replaceRange: (t: string, f: number, to: number) => { buffer = buffer.slice(0, f) + t + buffer.slice(to); },
        },
    });
    const app = { vault: { process: vi.fn(), read: async () => disk, modify: vi.fn() }, workspace: { getLeavesOfType: () => [{ view }] }, metadataCache: { getFileCache: () => STALE_CACHE } };
    return { app, file: view.file as never, get live() { return buffer; } };
}

const EOLS = ['\n', '\r\n'] as const;
const PROPS: string[][] = [
    [],
    ['title: Plan'],
    ['due: 2026-12-25 # agreed', 'title: "Quoted"', "note: 'single'"],
    ['# a comment', 'title: x', 'tag: keep-me'],
    ['desc: |', '  one', '', '  two', 'after: 1'],
];
const BODIES = ['Plain.\n\nLine.\n', '---\nnot frontmatter\n---\ntext\n', '\n\ntext', 'x'];
const build = (eol: string, props: string[], body: string): string => (props.length ? `---${eol}${props.join(eol)}${eol}---${eol}${body.replace(/\n/g, eol)}` : body.replace(/\n/g, eol));

describe('set then clear gives back the same bytes', () => {
    for (const eol of EOLS) for (const props of PROPS) for (const body of BODIES) {
        it(`${JSON.stringify(eol)} props=${props.length} body=${JSON.stringify(body.slice(0, 12))}`, async () => {
            const original = build(eol, props, body);
            const h = closed(original);
            // A body that itself opens with `---` and is not YAML reads as broken properties: refused, nothing written.
            if (props.length === 0 && body.startsWith('---')) {
                const refused = await TagUtils.updateNoteTags(h.app as never, h.file, ['alpha'], [], true);
                expect(refused.success).toBe(false);
                expect(h.text).toBe(original);
                return;
            }
            const set = await TagUtils.updateNoteTags(h.app as never, h.file, ['alpha', 'beta'], [], true);
            expect(set.success).toBe(true);
            expect(readFrontmatterRecord(h.text)?.tags).toEqual(['alpha', 'beta']);
            expect(h.modify).not.toHaveBeenCalled();
            const cleared = await TagUtils.clearTags(h.app as never, h.file);
            expect(cleared.success).toBe(true);
            expect(h.text).toBe(original);
        });
    }
});

describe('existing tags in every shape: only that property changes', () => {
    const shapes: Record<string, string[]> = {
        inline: ['tags: [x, y]'],
        list: ['tags:', '  - x', '  - y'],
        single: ['tags: x'],
        'with others': ['due: 2026-12-25 # agreed', 'tags: [x]', 'title: "Q"'],
    };
    for (const eol of EOLS) for (const [name, lines] of Object.entries(shapes)) {
        it(`${name} ${JSON.stringify(eol)}: replace`, async () => {
            const original = build(eol, lines, 'Body\n');
            const h = closed(original);
            const r = await TagUtils.updateNoteTags(h.app as never, h.file, ['n1'], [], true, true);
            expect(r.success).toBe(true);
            expect(readFrontmatterRecord(h.text)?.tags).toEqual(['n1']);
            expect(removePropertyText(h.text, 'tags')).toBe(removePropertyText(original, 'tags'));
        });
        it(`${name} ${JSON.stringify(eol)}: merge keeps the old ones`, async () => {
            const original = build(eol, lines, 'Body\n');
            const h = closed(original);
            await TagUtils.updateNoteTags(h.app as never, h.file, ['n1'], [], true, false);
            const tags = readFrontmatterRecord(h.text)?.tags as string[];
            expect(tags).toEqual(expect.arrayContaining(['n1', 'x']));
            expect(removePropertyText(h.text, 'tags')).toBe(removePropertyText(original, 'tags'));
        });
        it(`${name} ${JSON.stringify(eol)}: clear`, async () => {
            const original = build(eol, lines, 'Body\n');
            const h = closed(original);
            await TagUtils.clearTags(h.app as never, h.file);
            expect(h.text).toBe(removePropertyText(original, 'tags'));
        });
    }
    it('a date with a comment stays as written', async () => {
        const original = '---\ndue: 2026-12-25 # agreed\ntags: [x]\n---\nb\n';
        const h = closed(original);
        await TagUtils.clearTags(h.app as never, h.file);
        expect(h.text).toBe('---\ndue: 2026-12-25 # agreed\n---\nb\n');
    });
    it('clearing the only property leaves no empty block', async () => {
        const h = closed('---\ntags: [x]\n---\nbody\n');
        await TagUtils.clearTags(h.app as never, h.file);
        expect(h.text).toBe('body\n');
    });
});

describe('what it refuses and what it ignores', () => {
    it('properties it cannot read are an error that says what to do, and nothing is written', async () => {
        const original = '---\ntitle: Plan: part two\n---\nbody\n';
        const h = closed(original);
        const r = await TagUtils.updateNoteTags(h.app as never, h.file, ['a'], [], true);
        expect(r.success).toBe(false);
        expect(r.message).toMatch(/properties/i);
        expect(h.text).toBe(original);
        const c = await TagUtils.clearTags(h.app as never, h.file);
        expect(c.success).toBe(false);
        expect(h.text).toBe(original);
    });
    it('no tags is nothing to clear and nothing written', async () => {
        const original = '---\ntitle: x\n---\nb\n';
        const h = closed(original);
        const c = await TagUtils.clearTags(h.app as never, h.file);
        expect(c.success).toBe(true);
        expect(h.text).toBe(original);
    });
    it('`tag` is left alone', async () => {
        const h = closed('---\ntag: keep\n---\nb\n');
        await TagUtils.updateNoteTags(h.app as never, h.file, ['a'], [], true);
        expect(h.text).toContain('tag: keep');
    });
    it('a protected note is skipped', async () => {
        setActiveProtection(() => ['Notes']);
        const h = closed('b');
        const r = await TagUtils.updateNoteTags(h.app as never, h.file, ['a'], [], true);
        expect(r.protected).toBe(true);
        expect(h.text).toBe('b');
    });
});

describe('the cache is never used to cut text', () => {
    it('a stale cache does not cut into other properties or the body', async () => {
        const original = '---\ntitle: Plan\nowner: me\n---\nBody text that must stay.\n';
        const h = closed(original, STALE_CACHE);
        await TagUtils.updateNoteTags(h.app as never, h.file, ['a'], [], true);
        expect(removePropertyText(h.text, 'tags')).toBe(original);
    });
    it('no cache yet does not add a second block', async () => {
        const original = '---\ntitle: Plan\n---\nBody\n';
        const h = closed(original, null);
        await TagUtils.updateNoteTags(h.app as never, h.file, ['a'], [], true);
        expect(h.text.match(/^---$/gm)).toHaveLength(2);
        expect(h.text).toContain('title: Plan');
    });
    it('the existing tags come from the live text, not the cache', async () => {
        const h = open('---\ntitle: x\n---\nb\n', '---\ntitle: x\ntags: [typed]\n---\nb\n');
        await TagUtils.updateNoteTags(h.app as never, h.file, ['n'], [], true, false);
        expect(readFrontmatterRecord(h.live)?.tags).toEqual(expect.arrayContaining(['n', 'typed']));
        expect(readFrontmatterRecord(h.live)?.tags).not.toContain('stale');
    });
    it('source code never cuts note text at a cached frontmatter position', () => {
        const hits: string[] = [];
        const walk = (dir: string) => { for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(n) && /frontmatterPosition/.test(readFileSync(p, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n'))) hits.push(p); } };
        walk('src');
        expect(hits).toEqual([]);
    });
});

describe('line ends and spellings the line matcher does not know', () => {
    it('LF properties with a CRLF anywhere in the body are still the properties', async () => {
        const h = closed('---\ntags: [work]\ntitle: Plan\n---\nBody\r\nmore\n');
        await TagUtils.updateNoteTags(h.app as never, h.file, ['fresh'], [], true, true);
        expect(h.text).toBe('---\ntags:\n  - fresh\ntitle: Plan\n---\nBody\r\nmore\n');
    });
    it('a tags key spelled so the line matcher misses it is refused, never reported as cleared', async () => {
        for (const original of ['---\n"ta\\u0067s": [x]\ntitle: Plan\n---\nb\n', '---\n{tags: [x], title: Plan}\n---\nb\n']) {
            const h = closed(original);
            const c = await TagUtils.clearTags(h.app as never, h.file);
            expect(c.success).toBe(false);
            expect(h.text).toBe(original);
        }
    });
});

describe('a block that cannot be split is not a note without properties', () => {
    it('mixed line ends inside the block: refused, no second block', async () => {
        const original = '---\r\ntitle: x\n---\nBody\r\n';
        const h = closed(original);
        const r = await TagUtils.updateNoteTags(h.app as never, h.file, ['a'], [], true);
        expect(r.success).toBe(false);
        expect(h.text).toBe(original);
    });
});

describe('existing tags are kept as the person wrote them', () => {
    const asText = (text: string): string[] => {
        const rec = load(frontmatterText(text), { schema: FAILSAFE_SCHEMA }) as { tags?: unknown };
        return Array.isArray(rec.tags) ? rec.tags.map(String) : typeof rec.tags === 'string' ? [rec.tags] : [];
    };
    const TRICKY = ['2026-12-25', '007', '1.10', '0x1F', '1_000', 'true', '2024', '"null"', '"~"'];
    const typed = (v: string): string => v.replace(/^"|"$/g, '');
    for (const v of TRICKY) {
        it(`list item ${v}: merge keeps it as typed, clear reports it`, async () => {
            const original = `---\ntags:\n  - ${v}\n  - keep\ntitle: Plan\n---\nb\n`;
            const m = closed(original);
            await TagUtils.updateNoteTags(m.app as never, m.file, ['fresh'], [], true, false);
            expect(asText(m.text)).toEqual(['fresh', typed(v), 'keep']);
            expect(removePropertyText(m.text, 'tags')).toBe(removePropertyText(original, 'tags'));
            const c = closed(original);
            const r = await TagUtils.clearTags(c.app as never, c.file);
            expect(r.tags).toEqual([`#${typed(v)}`, '#keep']);
        });
        it(`single value ${v}: merge keeps it, replace drops it, clear reports it`, async () => {
            const original = `---\ntags: ${v}\n---\nb\n`;
            const m = closed(original);
            await TagUtils.updateNoteTags(m.app as never, m.file, ['fresh'], [], true, false);
            expect(asText(m.text)).toEqual(['fresh', typed(v)]);
            const p = closed(original);
            await TagUtils.updateNoteTags(p.app as never, p.file, ['fresh'], [], true, true);
            expect(asText(p.text)).toEqual(['fresh']);
            const c = closed(original);
            expect((await TagUtils.clearTags(c.app as never, c.file)).tags).toEqual([`#${typed(v)}`]);
        });
    }
    for (const v of ['null', '~', 'Null', 'NULL']) {
        it(`an unquoted ${v} means no tag: left out of a merge and of Clear`, async () => {
            for (const original of [`---\ntags:\n  - ${v}\n  - keep\n---\nb\n`, `---\ntags: ${v}\n---\nb\n`]) {
                const m = closed(original);
                await TagUtils.updateNoteTags(m.app as never, m.file, ['fresh'], [], true, false);
                expect(asText(m.text)).toEqual(original.includes('keep') ? ['fresh', 'keep'] : ['fresh']);
                const c = closed(original);
                expect((await TagUtils.clearTags(c.app as never, c.file)).tags).toEqual(original.includes('keep') ? ['#keep'] : []);
            }
        });
    }
    it('a tag the writer quoted itself reads back (a new tag called null)', async () => {
        const m = closed('---\ntitle: x\n---\nb\n');
        const r = await TagUtils.updateNoteTags(m.app as never, m.file, ['null'], [], true, true);
        expect(r.success).toBe(true);
        expect(asText(m.text)).toEqual(['null']);
    });
    it('empty list items are left out, never written as "null"', async () => {
        const original = '---\ntags:\n  -\n  - a\n  - ""\n---\nb\n';
        const m = closed(original);
        await TagUtils.updateNoteTags(m.app as never, m.file, ['fresh'], [], true, false);
        expect(asText(m.text)).toEqual(['fresh', 'a']);
        const c = closed(original);
        expect((await TagUtils.clearTags(c.app as never, c.file)).tags).toEqual(['#a']);
    });
    it('`tags: a, b` stays one value, as before', async () => {
        const m = closed('---\ntags: a, b\n---\nb\n');
        await TagUtils.updateNoteTags(m.app as never, m.file, ['fresh'], [], true, false);
        expect(asText(m.text)).toEqual(['fresh', 'a, b']);
    });
});
