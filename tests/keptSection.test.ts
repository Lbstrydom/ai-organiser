/** The sections the plugin keeps at the end of a note: found, filled, emptied and left out, with every other byte as it was. */
import { describe, expect, it } from 'vitest';
import { asEntryBody, balanced, dropEmptyOwn, entriesOf, mainEnd, nextStepOf, putInto, sectionText, sectionsOf, takeOut, withNextStep, withoutKept } from '../src/utils/keptSection';
import { extractSourcesFromPending, formatPendingContent, sourcesOfEntry, stripTrailingSections } from '../src/utils/noteStructure';
import { addPendingText, addReferenceText, mainContentText, NoteMutation, replaceMainContentText } from '../src/services/noteEdit/noteMutation';

const crlf = (t: string) => t.replace(/\n/g, '\r\n');
const both = (t: string): [string, string][] => [['LF', t], ['CRLF', crlf(t)]];
const SOURCE = { type: 'manual' as const, title: 'Added 14:32', date: '2026-01-02', content: 'Words of somebody else.' };
const REF = { type: 'web' as const, title: 'Page', link: 'https://a.example/x', isInternal: false };
const FENCED = '# T\n\n```md\n---\n\n## Kept for later\n\nAn example.\n\n## References\n```\n\nMine.\n';
/** Notes a person can have. */
const NOTES: Record<string, string> = {
    plain: '# T\n\nMine.\n', 'no line end': '# T\n\nMine.', empty: '', properties: '---\ntags: [a]\n---\n\nMine.\n', 'only properties': '---\ntags: [a]\n---\n',
    fenced: FENCED, 'open fence': '# T\n\nMine.\n\n```js\n## References\nlet a;\n', 'ends in a rule': 'Mine.\n\n---\n', 'own references': '# T\n\n## References\n\nMy reading list.\n\n## My view\n\nMine.\n',
    'pending of the person': '# T\n\n## Pending\n\nAsk Anna.\n', bom: '\uFEFF---\na: 1\n---\nMine.\n',
};
/** A code block that was left open is closed by the section below it, and nothing else. */
const closedFence = (t: string) => (t.includes('let a;') ? `${t.trim()}${t.includes('\r\n') ? '\r\n' : '\n'}\`\`\`` : t.trim());
const noteCases = Object.entries(NOTES).flatMap(([name, t]) => both(t).map(([end, text]) => [`${name}, ${end}`, text] as const));

describe('finding the sections', () => {
    it.each(['Kept for later', 'Pending Integration', 'kept for later', 'PENDING INTEGRATION', 'References'])('knows "%s"', (name) => {
        for (const [, t] of both(`Mine.\n\n---\n\n## ${name}\n\nText.\n`)) expect(sectionsOf(t)).toHaveLength(1);
    });
    it('does not see headings in code, in the properties, or of another level or name', () => {
        for (const t of [FENCED, '---\nx: |\n  ## References\n---\nMine.\n', '### References\n', '# Kept for later\n', '## Pending\n', '## References and more\n', '~~~\n## Kept for later\n~~~\n', '- ```\n  ## References\n  ```\n']) expect(sectionsOf(t)).toEqual([]);
    });
    it('ends a section at the next heading of level 1 or 2, not at one in code or of level 3', () => {
        const t = '## Kept for later\n\n### A\n```\n## not a heading\n```\n\n# Mine\n\nText.\n';
        expect(withoutKept(t)).toBe('# Mine\n\nText.\n');
    });
});

describe('what a reader for an AI gets', () => {
    it.each(noteCases)('the very same text when nothing is kept: %s', (_n, t) => { expect(withoutKept(t)).toBe(t); });
    it.each(noteCases)('the same text when something is kept: %s', (_n, t) => {
        expect(withoutKept(addPendingText(t, SOURCE))).not.toContain('somebody else');
        expect(withoutKept(addPendingText(t, SOURCE)).trim()).toBe(closedFence(t));
    });
    it('leaves out two sections, and keeps what stands after them', () => {
        expect(withoutKept('A\n\n---\n\n## Pending Integration\n\nx\n\n---\n\n## References\n\nr\n\n## Kept for later\n\ny\n\n## Mine\n\nB\n')).toBe('A\n\n---\n\n## References\n\nr\n\n## Mine\n\nB\n');
    });
});

describe('a heading comes with its first entry and goes with its last', () => {
    it.each(noteCases)('keep and take out gives the note back: %s', (_n, t) => {
        const kept = addPendingText(t, SOURCE);
        expect(entriesOf(kept)).toHaveLength(1);
        expect(kept).toContain('## Kept for later');
        const out = takeOut(kept, entriesOf(kept).map((e) => e.raw));
        expect(out.missing).toEqual([]);
        expect(out.text.trim()).toBe(closedFence(t));
        if (/[^\n]\r?\n$/.test(t) && !t.includes('let a;')) expect(out.text).toBe(t);
    });
    it.each(noteCases)('nothing of the note changes when something is kept or referred to: %s', (_n, t) => {
        for (const now of [addPendingText(t, SOURCE), addReferenceText(t, REF), addReferenceText(addPendingText(t, SOURCE), REF)]) {
            let i = 0;
            for (const line of t.split('\n')) { const at = now.indexOf(line, i); expect(at).toBeGreaterThanOrEqual(i); i = at; }
            if (t.includes('\r\n')) expect(now.replace(/\r\n/g, '')).not.toContain('\n');
        }
    });
    it.each(noteCases)('two kept things, one section: %s', (_n, t) => {
        const two = addPendingText(addPendingText(t, SOURCE), { ...SOURCE, title: 'Second' });
        expect(two.match(/## Kept for later/g)!.length - (t.match(/## Kept for later/g)?.length ?? 0)).toBe(1);
        expect(entriesOf(two).map((e) => e.title)).toEqual(['Second', 'Added 14:32']);
    });
    it('uses the section of an older note under its old name', () => {
        const t = addPendingText('A\n\n---\n\n## Pending Integration\n\n### Source: Old\n\nx\n', SOURCE);
        expect(t).not.toContain('Kept for later');
        expect(entriesOf(t)).toHaveLength(2);
    });
    it('a line above the divider does not become a heading, and an open code block does not swallow the section', () => {
        expect(addPendingText('Last line', SOURCE)).toContain('Last line\n\n---\n\n## Kept for later\n');
        expect(entriesOf(addPendingText(NOTES['open fence'], SOURCE))).toHaveLength(1);
    });
    it.each([
        ['empty, as the plugin wrote it', 'A\n\n---\n\n## References\n\n\n---\n\n## Pending Integration\n\n', 'A\n'],
        ['without the blank line', 'A\n\n---\n## References\n', 'A\n'],
        ['empty in the middle', 'A\n\n---\n\n## Pending Integration\n\n## Mine\n\nB\n', 'A\n\n## Mine\n\nB\n'],
    ])('removes a heading that is %s', (_n, t, out) => { for (const [i, [, x]] of both(t).entries()) expect(dropEmptyOwn(x)).toBe(i ? crlf(out) : out); });
    it.each([
        'A\n\n## References\n', 'A\n\n---\n\n## references\n', 'A\n\n---\n\n\n## References\n', 'A\n\n---\n\n## References\n\nx\n', '---\na: 1\n---\n## References\n', FENCED,
        'A\n\n---\n\n### References\n', 'A\n\n***\n\n## Kept for later\n', 'A\n\n---\n\n## Pending\n',
    ])('leaves every other heading: %j', (t) => { for (const [, x] of both(t)) expect(dropEmptyOwn(x)).toBe(x); });
});

describe('what is kept', () => {
    it('takes a text with headings, setext headings and an open code block as one entry', () => {
        const content = '# Big\n\nTitle\n=====\n\n## Sub\n\n```\ncode';
        const t = addPendingText(addPendingText('A\n', SOURCE), { ...SOURCE, title: 'Long', content });
        const [first, second] = entriesOf(t);
        expect(first.text).toBe('#### Big\n\n#### Title\n\n##### Sub\n\n```\ncode\n```');
        expect(second.text).toBe(SOURCE.content);
        expect(takeOut(t, [first.raw]).text).toBe(addPendingText('A\n', SOURCE));
    });
    it.each(['```\na', '~~~~\n```\na', '- ```\n  a', 'text', '```\na\n```', '> ```\n> a'])('nothing put in can swallow what follows: %j', (text) => {
        for (const x of [asEntryBody(text), balanced(text)]) expect(sectionsOf(`${x}\n\n## References\n\nx\n`)).toHaveLength(1);
    });
    it('reads loose text by paragraph, and lists of links by line', () => {
        const t = '## Pending Integration\n\nA thought\nof two lines.\n\n- https://a.example\n- [B](https://b.example)\n  my note on it\n\n![[c.pdf]]\nhttps://d.example\n';
        expect(entriesOf(t).map((e) => e.raw)).toEqual(['A thought\nof two lines.', '- https://a.example', '- [B](https://b.example)\n  my note on it', '![[c.pdf]]', 'https://d.example']);
    });
    it('puts a new one above the entries and below loose text, which stays apart from it', () => {
        const t = addPendingText('## Kept for later\n\nLoose.\n\n### Source: Old\n\nx\n', SOURCE);
        expect(entriesOf(t).map((e) => e.title)).toEqual([null, 'Added 14:32', 'Old']);
    });
    it('of two the same one goes; a changed one stays and is named', () => {
        const t = '## Kept for later\n\n### A\n\nx\n\n### A\n\nx\n\n### B\n\ny\n';
        const { text, missing } = takeOut(t, ['### A\n\nx', '### B\n\nold y']);
        expect(entriesOf(text).map((e) => e.title)).toEqual(['A', 'B']);
        expect(missing).toEqual(['### B\n\nold y']);
    });
    it('what was typed right below an entry stays when the entry goes', () => {
        expect(takeOut('## Kept for later\n\n### A\n\nx\n\nMy new thought.\n', ['### A\n\nx']).text).toBe('## Kept for later\n\nMy new thought.\n');
    });
    it('a heading the person wrote stays when its last entry was used', () => {
        expect(takeOut('A\n\n## Kept for later\n\nx\n', ['x']).text).toBe('A\n\n## Kept for later\n\n');
    });
});

describe('the sources of kept things', () => {
    const links = (t: string) => extractSourcesFromPending(t).map((s) => [s.title, s.link, s.isInternal]);
    it('finds a titled link with its title, also in a list and with brackets in the address', () => {
        expect(links('- [My page](https://a.example/x)\n- [Wiki](https://w.example/A_(b))\n(see https://c.example/long-title).')).toEqual([
            ['My page', 'https://a.example/x', false], ['Wiki', 'https://w.example/A_(b)', false], ['Long Title — c.example', 'https://c.example/long-title', false],
        ]);
    });
    it('knows a file with and without brackets after "From", and a linked file, but not a linked note', () => {
        expect(links('### Source: F\n> From: files/a.pdf\n\n[[b.docx|B]] and [[A note]]\n\n### Source: G\n> From: [[files/c.pdf]]')).toEqual([['F', 'files/a.pdf', true], ['b.docx', 'b.docx', true], ['G', 'files/c.pdf', true]]);
    });
    it('writes a file in brackets', () => {
        expect(formatPendingContent({ ...SOURCE, link: 'a.pdf', content: '' })).toBe('### Source: Added 14:32 (2026-01-02)\n> From: [[a.pdf]]');
    });
});

describe('the main part', () => {
    it.each([
        ['ends at the sections that end the note', 'A\n\n---\n\n## References\n\nr\n\n---\n\n## Kept for later\n\nk\n', 'A'],
        ['has the references a person wrote in the middle', 'A\n\n## References\n\nr\n\n## Mine\n\nB\n', 'A\n\n## References\n\nr\n\n## Mine\n\nB'],
        ['ends at a kept section in the middle', 'A\n\n---\n\n## Kept for later\n\nk\n\n## Mine\n\nB\n', 'A'],
    ])('%s, and what is replaced is what was sent', (_n, t, main) => {
        expect(mainContentText(t)).toBe(main);
        expect(stripTrailingSections(t).trim()).toBe(main);
        const next = replaceMainContentText(t, 'NEW');
        expect(next).toBe(t.replace(main, 'NEW').replace(/^NEW\n$/, 'NEW'));
    });
    it('says whether text of the person stands below what is kept', () => {
        expect(mainEnd('A\n\n## Kept for later\n\nk\n\n## Mine\n\nB\n')?.after).toBe(true);
        expect(mainEnd('A\n\n## Kept for later\n\nk\n\n## References\n\nB\n')?.after).toBe(false);
    });
});

describe('the next step', () => {
    it.each([
        ['', 'Next: call Anna\n'], ['# T\n', '# T\n\nNext: call Anna\n'], ['# T', '# T\n\nNext: call Anna\n'], ['# T\n\nMine.\n', '# T\n\nNext: call Anna\n\nMine.\n'],
        ['# T\nMine.\n', '# T\n\nNext: call Anna\n\nMine.\n'], ['Mine.\n', 'Next: call Anna\n\nMine.\n'], ['---\na: 1\n---\nMine.\n', '---\na: 1\n---\nNext: call Anna\n\nMine.\n'],
        ['---\na: 1\n---\n\n# T\n\n## H\n', '---\na: 1\n---\n\n# T\n\nNext: call Anna\n\n## H\n'], ['---\na: 1\n---', '---\na: 1\n---\nNext: call Anna\n'],
        ['# T\n\nNext: of a\nparagraph.\n', '# T\n\nNext: call Anna\n\nNext: of a\nparagraph.\n'],
    ])('stands below the properties and the title: %j', (t, out) => {
        for (const crlfs of [false, true]) {
            const r = withNextStep(crlfs ? crlf(t) : t, ' call  Anna ', null);
            // A note of one line has no line ends of its own yet
            expect(r).toEqual({ ok: true, value: crlfs && t.includes('\n') ? crlf(out) : out });
            expect(nextStepOf(out)).toBe('call Anna');
        }
    });
    it('takes the place of the one that was shown, and of nothing else', () => {
        const t = '# T\n\nNext: old\n\nMine.\n\nNext: mine\n';
        for (const [i, [, x]] of both(t).entries()) {
            const out = t.replace('old', 'new');
            expect(withNextStep(x, 'new', 'old')).toEqual({ ok: true, value: i ? crlf(out) : out });
            expect(withNextStep(x, 'new', null)).toEqual({ ok: false, error: 'next-step-changed' });
        }
        expect(withNextStep('# T\n', 'new', 'old').ok).toBe(false);
        expect(new NoteMutation().nextStep('new', 'other').build()(t)).toEqual({ ok: false, error: 'next-step-changed' });
    });
    it('is read only in its own place and form', () => {
        for (const t of ['Mine.\n\nNext: x\n', '# T\n\nnext: x\n', '# T\n\nNext:\n', '- Next: x\n', '```\nNext: x\n```\n', '# T\n\nNext: x\nmore\n']) expect(nextStepOf(t)).toBeNull();
    });
});

it('puts a reference in the section, above what is kept', () => {
    expect(putInto('A\n\n---\n\n## Kept for later\n\nk\n', 'references', '> r')).toBe('A\n\n---\n\n## References\n> r\n\n---\n\n## Kept for later\n\nk\n');
    expect(putInto('## References', 'references', '> r')).toBe('## References\n> r\n');
});

describe('an underlined heading', () => {
    const NOTE = (line: string) => `Mine.\n\n---\n\n## Kept for later\n\n### Source: A (2026-01-01)\n\nTheirs.\n\nMy own\nview\n${line}\n\nWood is best.\n`;
    it.each(['===', '----', '-'])('%s ends the kept section, so the text under it stays the person\'s', (line) => {
        for (const [, x] of both(NOTE(line))) {
            const own = x.slice(x.indexOf('My own'));
            expect(withoutKept(x)).toBe(`${x.slice(0, x.indexOf('---'))}${own}`);
            expect(entriesOf(x)).toMatchObject([{ title: 'A', text: 'Theirs.' }]);
            expect(takeOut(x, entriesOf(x).map((e) => e.raw)).text).toBe(`${x.slice(0, x.indexOf('---'))}${own}`);
        }
    });
    it('is not a divider right below a text, a list or a table', () => {
        const above = '## Kept for later\n\nTheirs.\n---\n\n## References\n> r\n';
        expect(entriesOf(above)).toMatchObject([{ text: 'Theirs.' }]);
        for (const own of ['- one\n---', '> said\n---', '| a |\n---']) expect(sectionsOf(`## Kept for later\n\n${own}\n\nMore.\n`)[0].to).toBe(6);
    });
    it('is a title too: the next step goes below it, and in a kept text it becomes a small one', () => {
        expect(withNextStep('Boats\n=====\n\nMine.\n', 'Go', null)).toEqual({ ok: true, value: 'Boats\n=====\n\nNext: Go\n\nMine.\n' });
        expect(asEntryBody('Long\ntitle\n===\n\nx')).toBe('#### Long title\n\nx');
    });
});

it('a reference of more lines takes the line ends of the note, also where the section is there already', () => {
    for (const t of ['A\r\n', 'A\r\n\r\n---\r\n\r\n## References\r\n> old\r\n']) expect(putInto(t, 'references', '> r\n> s')).not.toMatch(/[^\r]\n/);
});
it('two addresses that differ in capitals after the first slash are two sources; the host can be written either way', () => {
    const links = (kept: string) => extractSourcesFromPending(kept).map((s) => s.link);
    expect(links('https://a.example/Report and https://a.example/report and https://A.example/report')).toEqual(['https://a.example/Report', 'https://a.example/report']);
    expect(links('![[Plan.pdf]] ![[plan.pdf]]')).toEqual(['Plan.pdf']);
});

describe('underlines', () => {
    it.each([['- one\n- two'], ['> said'], ['| a | b |\n|---|---|\n| c | d |'], ['1. one']])('--- below %j is a divider, also with words above it', (block) => {
        for (const eol of ['\n', '\r\n']) {
            const words = `Notes:\n${block}\n---\nmore`;
            const note = `Mine.\n\n## Kept for later\n\n${words}\n`.replace(/\n/g, eol);
            expect(asEntryBody(words)).toBe(words);
            expect(sectionText(note, 'kept').replace(/\r/g, '')).toBe(words);
        }
    });
    it('bold words can be a heading, and two headings in a row are two', () => {
        expect(asEntryBody('**Bold**\n---\nx')).toBe('#### **Bold**\nx');
        expect(asEntryBody('Title\n===\nPara\n---\nx')).toBe('#### Title\n##### Para\nx');
    });
});

it('a shortened address in the title of a kept link is no second source', () => {
    const [entry] = entriesOf('## Kept for later\n\n### Source: https://example.com/repo... (2026-01-01)\n> From: https://example.com/report-2026\n');
    expect(sourcesOfEntry(entry).map((s) => s.link)).toEqual(['https://example.com/report-2026']);
});
