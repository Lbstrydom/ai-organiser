/** `aio-later` text edits: whatever shape the note has, set then remove gives back every other byte. */
import { describe, it, expect } from 'vitest';
import { setLaterText, removeLaterText, removeLaterChecked } from '../src/services/filing/laterDate';

const PROPS: string[][] = [
    [], ['title: x'], ['title: x', 'tags: [a, b]'], ['tags:', '  - a', '  - b'], ['desc: |', '  one', '', '  two', 'after: 1'],
];
const BODIES = ['', 'Plain D.\n\nLine.\n', '---\nnot frontmatter\n---\ntext\n', '\n\ntext', 'x'];
const EOLS = ['\n', '\r\n'];

const build = (props: string[], body: string, eol: string): string => (props.length === 0 ? body : `---${eol}${props.join(eol)}${eol}---${eol}${body}`).replace(/\r?\n/g, (m, off, s) => (off >= 0 ? m : m)) ;

describe('removeLaterText keeps every other byte', () => {
    it('the example from the real app', () => {
        expect(removeLaterText('---\naio-later: "2026-12-20"\n---\nPlain D.\n\nLine.\n')).toBe('Plain D.\n\nLine.\n');
    });

    for (const eol of EOLS) {
        for (const props of PROPS) {
            for (const body of BODIES) {
                const original = props.length === 0 ? body.replace(/\n/g, eol) : `---${eol}${props.join(eol)}${eol}---${eol}${body.replace(/\n/g, eol)}`;
                it(`set then remove: ${JSON.stringify(eol)} props=${props.length} body=${JSON.stringify(body).slice(0, 20)}`, () => {
                    const set = setLaterText(original, '2026-12-20');
                    // A body that itself opens with `---` and is not YAML reads as broken frontmatter: nothing is written, which is the point of the guard.
                    if (props.length === 0 && body.startsWith('---')) { expect(set.ok).toBe(false); return; }
                    expect(set.ok).toBe(true);
                    if (!set.ok) return;
                    expect(set.value).toMatch(/aio-later: "?2026-12-20"?/);
                    const back = removeLaterChecked(set.value);
                    expect(back.ok && back.value).toBe(original);
                });
            }
        }
    }

    const VALUES: Array<[string, string[]]> = [
        ['quoted', ['aio-later: "2026-12-20"']], ['single quoted', ["aio-later: '2026-12-20'"]], ['unquoted', ['aio-later: 2026-12-20']],
        ['quoted key', ['"aio-later": 2026-12-20']], ['list', ['aio-later:', '  - 2026-12-20']], ['block', ['aio-later: |', '  2026-12-20', '', '  more']],
    ];
    for (const eol of EOLS) {
        for (const [name, lines] of VALUES) {
            for (const [where, before, after] of [['first', [], ['title: x', 'tags: [a]']], ['middle', ['title: x'], ['tags: [a]']], ['last', ['title: x', 'tags: [a]'], []], ['only', [], []]] as Array<[string, string[], string[]]>) {
                it(`removes a ${name} value that is ${where} (${JSON.stringify(eol)})`, () => {
                    const body = 'Body line.\n\nSecond.\n'.replace(/\n/g, eol);
                    const withIt = `---${eol}${[...before, ...lines, ...after].join(eol)}${eol}---${eol}${body}`;
                    const expected = before.length + after.length === 0 ? body : `---${eol}${[...before, ...after].join(eol)}${eol}---${eol}${body}`;
                    const out = removeLaterChecked(withIt);
                    expect(out.ok && out.value).toBe(expected);
                });
            }
        }
    }

    it('a blank line after the value stays, one inside it goes', () => {
        const out = removeLaterChecked('---\naio-later: |\n  a\n\n  b\n\ncategory: Work\n---\nx\n');
        expect(out.ok && out.value).toBe('---\n\ncategory: Work\n---\nx\n');
    });

    it('writes nothing when the frontmatter cannot be read', () => {
        const bad = '---\naio-later: [unclosed\ntitle: x\n---\nbody\n';
        expect(removeLaterChecked(bad).ok).toBe(false);
        expect(removeLaterChecked('no frontmatter at all\n')).toEqual({ ok: true, value: 'no frontmatter at all\n' });
    });
});
void build;

describe('setLaterText over a date Obsidian wrote unquoted', () => {
    it('replaces it, whatever its shape', () => {
        for (const v of ['aio-later: 2098-01-01', 'aio-later: "2098-01-01"', 'aio-later:\n  - 2098-01-01']) {
            const out = setLaterText(`---\ntitle: x\n${v}\ntags: [a]\n---\nbody\n`, '2099-01-05');
            expect(out.ok && out.value).toMatch(/aio-later: "?2099-01-05"?/);
            expect(out.ok && out.value).not.toContain('2098');
            expect(out.ok && out.value.endsWith('---\nbody\n')).toBe(true);
        }
    });
});
