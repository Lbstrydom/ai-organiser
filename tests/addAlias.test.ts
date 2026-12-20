import { describe, it, expect } from 'vitest';
import { addAlias } from '../src/utils/frontmatterBlock';
import { readFrontmatterRecord } from '../src/utils/frontmatterKeys';

const BODY = 'Body line.\n\n## Agenda\n\n- [ ] one\n';
const aliases = (t: string): unknown => readFrontmatterRecord(t)?.aliases;

describe('addAlias', () => {
    const cases: Array<[string, string, string[]]> = [
        ['no aliases', `---\ntitle: Anna\n---\n${BODY}`, ['Anna B']],
        ['empty aliases', `---\ntitle: Anna\naliases:\n---\n${BODY}`, ['Anna B']],
        ['empty flow list', `---\naliases: []\ntitle: Anna\n---\n${BODY}`, ['Anna B']],
        ['one-line list', `---\naliases: [Ann, "A. Berg"]\ntitle: Anna\n---\n${BODY}`, ['Ann', 'A. Berg', 'Anna B']],
        ['multi-line list', `---\naliases:\n  - Ann\n  - Annie\ntitle: Anna\n---\n${BODY}`, ['Ann', 'Annie', 'Anna B']],
        ['one plain value', `---\naliases: Ann\ntitle: Anna\n---\n${BODY}`, ['Ann', 'Anna B']],
        ['no properties at all', BODY, ['Anna B']],
        ['empty block', `---\n---\n${BODY}`, ['Anna B']],
    ];
    for (const [name, text, want] of cases) {
        it(`${name}: writes a list, keeps the rest`, () => {
            const r = addAlias(text, 'Anna B');
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(aliases(r.value)).toEqual(want);
            expect(r.value.endsWith(BODY)).toBe(true);
            if (text.includes('title: Anna')) expect(readFrontmatterRecord(r.value)?.title).toBe('Anna');
        });
    }
    it('already there: unchanged, byte for byte', () => {
        const t = `---\naliases:\n  - Anna B\n---\n${BODY}`;
        expect(addAlias(t, 'Anna B')).toEqual({ ok: true, value: t });
    });
    it('other properties keep their bytes', () => {
        const t = `---\ntitle: Anna  # my note\ntags: [a, b]\naliases:\n  - Ann\nlater: 5\n---\n${BODY}`;
        const r = addAlias(t, 'Anna B');
        expect(r.ok && r.value).toBe(`---\ntitle: Anna  # my note\ntags: [a, b]\naliases:\n  - Ann\n  - Anna B\nlater: 5\n---\n${BODY}`);
    });
    it('CRLF stays CRLF', () => {
        const t = '---\r\ntitle: Anna\r\n---\r\nBody\r\n';
        const r = addAlias(t, 'Anna B');
        expect(r.ok && r.value).toBe('---\r\ntitle: Anna\r\naliases:\r\n  - Anna B\r\n---\r\nBody\r\n');
    });
    it('a name that needs quoting reads back the same', () => {
        const r = addAlias('---\ntitle: x\n---\nb\n', 'Smith: Anna #2');
        expect(r.ok && aliases(r.value)).toEqual(['Smith: Anna #2']);
    });
    const refused: Array<[string, string]> = [
        ['a mapping', '---\naliases:\n  first: Ann\n---\nb\n'],
        ['a number', '---\naliases: 42\n---\nb\n'],
        ['a list holding a number', '---\naliases:\n  - 1\n  - Ann\n---\nb\n'],
        ['a block scalar', '---\naliases: |\n  Ann\n  Annie\n---\nb\n'],
        ['a value on two lines', '---\naliases: Ann\n  Annie\n---\nb\n'],
        ['unreadable properties', '---\ntitle: [oops\n---\nb\n'],
        ['a block that never closes', '---\ntitle: x\nbody\n'],
        ['the key twice', '---\naliases: [a]\naliases: [b]\n---\nb\n'],
    ];
    for (const [name, text] of refused) {
        it(`refuses ${name} and writes nothing`, () => {
            const r = addAlias(text, 'Anna B');
            expect(r).toEqual({ ok: false, error: 'frontmatter-list-unwritable' });
        });
    }

    it('a comment inside the person\'s own alias list is never dropped silently: the write is refused and the text is left as it is', () => {
        for (const text of [
            `---\naliases:\n  - Ann # my pet name\n  - Annie\n---\n${BODY}`,
            `---\naliases:\n  # nicknames\n  - Ann\n---\n${BODY}`,
            `---\naliases: [Ann, Annie] # two\n---\n${BODY}`,
        ]) {
            expect(addAlias(text, 'Anna B')).toEqual({ ok: false, error: 'frontmatter-list-unwritable' });
        }
    });
    it('a comment on another property does not matter, and a # inside a word is not a comment (the item is quoted when written again)', () => {
        const t = `---\ntitle: Anna # mine\naliases:\n  - Ann#1\n---\n${BODY}`;
        const r = addAlias(t, 'Anna B');
        expect(r.ok && r.value).toBe(`---\ntitle: Anna # mine\naliases:\n  - "Ann#1"\n  - Anna B\n---\n${BODY}`);
    });
});
