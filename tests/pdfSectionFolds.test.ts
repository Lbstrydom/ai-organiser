import { describe, it, expect } from 'vitest';
import { foldSections, unfoldSections } from '../src/utils/pdfSectionFolds';
import { toModelText } from '../src/utils/excalidrawContent';
import { parseMarkdown } from '../src/utils/markdownParser';

const titles = { page: 'Page {from}', pages: 'Pages {from}–{to}' };
const first = [
    'Words before any heading. (p. 1)', '', '## Safety', '', '### Sub', '- a point (p. 3)', '- another (pp. 5–6)', '',
    '| A | B |', '|---|---|', '| 1 | 2 |', '', '```', '## not a heading', '```', '', '> [!tip] Inside', '> said',
].join('\n');
const second = '## Care (p. 25)\nWash it. (p. 25)';
const parts = [{ from: 1, to: 20, text: first }, { from: 21, to: 40, text: second }];
const folded = foldSections(parts, titles);

/** Every line that says something, without headings and the folding marks */
const said = (text: string): string[] => text.split('\n').filter(l => l.trim() && !/^##? /.test(l));

describe('foldSections', () => {
    it('folds each section under its title, with its pages', () => {
        expect(folded.split('\n').filter(l => l.startsWith('> [!aio-section]'))).toEqual([
            '> [!aio-section]- Pages 1–20',
            '> [!aio-section]- Safety (pp. 3–6)',
            '> [!aio-section]- Care (p. 25)',
        ]);
    });

    it('keeps every line of the part summaries, in order', () => {
        const opened = unfoldSections(folded);
        const code = (t: string) => said(t.replace('## not a heading', 'CODE'));
        expect(code(opened)).toEqual(code(`${first}\n${second}`));
        expect(opened).toContain('```\n## not a heading\n```');
    });

    it('leaves no line outside its fold', () => {
        for (const block of folded.split('\n\n')) {
            expect(block.split('\n').every(l => l.startsWith('>'))).toBe(true);
        }
    });

    it('is read as headings by a model or an index and by export', () => {
        const note = `Short.\n\n${folded}\n\n*End.*`;
        expect(toModelText(note)).toContain('## Safety (pp. 3–6)\n### Sub\n- a point (p. 3)');
        expect(toModelText(note)).not.toContain('aio-section');
        const lines = parseMarkdown(note);
        expect(lines).toContainEqual({ type: 'heading2', content: 'Safety (pp. 3–6)' });
        expect(lines).toContainEqual(expect.objectContaining({ type: 'table_row', cells: ['1', '2'] }));
        expect(lines.some(l => l.content.includes('[!aio'))).toBe(false);
    });

    it('leaves a fold written as a code example alone', () => {
        const note = '```\n> [!aio-section]- Example\n> literal\n```';
        expect(unfoldSections(note)).toBe(note);
    });

    it('leaves a note without folds as it is', () => {
        const note = '> [!note]- Mine\n> kept';
        expect(unfoldSections(note)).toBe(note);
    });
});
