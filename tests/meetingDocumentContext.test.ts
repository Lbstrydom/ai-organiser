import { describe, expect, it } from 'vitest';
import { differences, MAX_WORDS_CHARS, numberOf, pointerIndex, wordsOf, type ContextDocument } from '../src/services/meetingPipeline/meetingDocs/documentContext';
import { documentListOf, MAX_MEETING_DOCUMENTS, withAgendaPath, withDocumentPaths, agendaPathOf } from '../src/services/meetingPipeline/agendaLink';
import { documentWords } from '../src/services/minutesService';

const place = (n: number, title: string, text: string, hidden = false) => ({ n, title, parts: [{ kind: 'text' as const, text }], ...(hidden ? { hidden: true as const } : {}) });
const doc = (path: string, places: ReturnType<typeof place>[], kind: 'pptx' | 'pdf' | 'docx' = 'pptx'): ContextDocument => ({
    path, doc: { kind, places, pictures: [], hasNotes: false, counts: { total: places.length, empty: 0, hidden: 0, shortened: 0, charts: 0, unread: 0 } as never },
});
const DECK = doc('Decks/review.pptx', [
    place(1, 'Agenda', 'Welcome and the plan for today'),
    place(2, 'Databricks migration', 'Move the G&D scoring app to Databricks by 31 January, 40% done'),
    place(3, 'Budget', 'Licences cost €12,000 a year; the plan is to cut 25%'),
    place(4, 'Secret plans', 'Hidden slide text', true),
]);

describe('the words of the documents', () => {
    it('keeps names, product terms, acronyms and figures, in order, once', () => {
        const words = wordsOf([DECK]);
        expect(words).toEqual(expect.arrayContaining(['Databricks', 'G&D', '31 January', '40%', '€12,000', '25%']));
        expect(words.indexOf('Databricks')).toBeLessThan(words.indexOf('€12,000'));
        expect(words.filter((w) => w.toLowerCase() === 'databricks')).toHaveLength(1);
    });
    it('leaves out ordinary words in capitals and hidden slides', () => {
        const words = wordsOf([DECK]);
        // "Move" and "Welcome" open a line; "plan" is used in lower case, so "Plan" is an ordinary word
        expect(words).not.toContain('Move');
        expect(words.join(' | ')).not.toMatch(/Agenda Welcome|Budget Licences/);
        expect(words).not.toContain('Welcome');
        expect(words.join(' ')).not.toContain('Hidden');
        expect(words.join(' ')).not.toContain('Secret');
    });
    it('stays within its bound', () => {
        const many = doc('a.pdf', Array.from({ length: 400 }, (_, i) => place(i + 1, `Project Alpha${i}`, `Vendor Zeta${i} costs €${i}00`)), 'pdf');
        const words = wordsOf([many]);
        expect(words.reduce((n, w) => n + w.length + 3, 0)).toBeLessThanOrEqual(MAX_WORDS_CHARS);
        expect(words.length).toBeLessThanOrEqual(300);
    });
    it('go into the reading only as spelling, and not at all without words', () => {
        expect(documentWords(undefined)).toBe('');
        expect(documentWords([])).toBe('');
        const block = documentWords(['Databricks', 'a\nb <x>']);
        expect(block).toContain('<document_words>');
        expect(block).toContain('Use them only to spell correctly what was said');
        expect(block).toContain('- Databricks');
        expect(block).toContain('- a b x');
        expect(block.endsWith('</document_words>')).toBe(true);
    });
});

describe('a line points to the slide its talk was about', () => {
    const lines = [
        { at: 0, text: 'Welcome everyone.' },
        { at: 600, text: 'Where are we with the Databricks migration of the scoring app?' },
        { at: 620, text: 'About forty percent, we aim for the end of January.' },
        { at: 1200, text: 'The licences are the big cost this year.' },
    ];
    const index = pointerIndex([DECK], lines);
    it('names the slide when one stands out', () => {
        expect(index.pointer('The migration to Databricks continues', 620)?.label).toBe('slide 2');
        expect(index.pointer('Cut the licence budget', 1200)?.label).toBe('slide 3');
    });
    it('names none without a clear match, and never a hidden slide', () => {
        expect(index.pointer('Lunch was good', 0)).toBeNull();
        expect(index.pointer('Secret plans hidden slide text', null)).toBeNull();
    });
    it('names the document as well when there are several', () => {
        const two = pointerIndex([DECK, doc('Reports/q4 report.pdf', [place(1, 'Staffing', 'Two engineers join in March')], 'pdf')], lines);
        expect(two.pointer('Two engineers join in March for staffing', null)?.label).toBe('q4 report, page 1');
    });
});

describe('figures that differ from the slide', () => {
    const at = (n: number) => ({ doc: 0, place: DECK.doc.places[n - 1], label: `slide ${n}` });
    it('says what was said and what the slide shows', () => {
        expect(differences('About 15% is done', at(2))).toEqual(['Said 15%, slide 2 shows 40%']);
        expect(differences('Ready by 28 February', at(2))).toEqual(['Said 28 February, slide 2 shows 31 January']);
        expect(differences('Licences cost €10,000', at(3))).toEqual(['Said €10,000, slide 3 shows €12,000']);
    });
    it('compares amounts and percentages as values, whatever way they are written', () => {
        expect(differences('Licences cost 12000 EUR', at(3))).toEqual([]);
        expect(differences('Licences cost 12,000 euros', at(3))).toEqual([]);
        expect(differences('Licences cost 12k€', at(3))).toEqual([]);
        const million = { doc: 0, place: place(8, 'Fund', 'The fund is $1,000,000'), label: 'slide 8' };
        expect(differences('A $1 million fund', million)).toEqual([]);
        expect(differences('A $2 million fund', million)).toEqual(['Said $2 million, slide 8 shows $1,000,000']);
        expect(differences('40.0% done', at(2))).toEqual([]);
        // Twelve, or twelve thousand: not plain, so never said to differ
        expect(differences('Licences cost €12.000', at(3))).toEqual([]);
    });
    it('reads written numbers only when they are plain', () => {
        expect([numberOf('12,000'), numberOf('1.234.567'), numberOf('1.234,5'), numberOf('1,234.5'), numberOf('40,5'), numberOf('7')]).toEqual([12000, 1234567, 1234.5, 1234.5, 40.5, 7]);
        expect([numberOf('12.000'), numberOf('1,2345'), numberOf('1.2.3')]).toEqual([null, null, null]);
    });
    it('says nothing when it agrees, or when the slide is not plain about it', () => {
        expect(differences('40% is done by 31 Jan', at(2))).toEqual([]);
        expect(differences('Forty percent', at(2))).toEqual([]);
        const two = { doc: 0, place: place(9, 'Mix', 'Phase one 20%, phase two 60%'), label: 'slide 9' };
        expect(differences('Phase one is 30%', two)).toEqual([]);
    });
});

describe('the documents named in the note', () => {
    const NOTE = '---\naio-meeting-id: m1\n---\n# Review\n';
    it('round-trips, keeps the agenda and other keys, and replaces itself', () => {
        const one = withDocumentPaths(withAgendaPath(NOTE, 'Agendas/a.md')!, ['Decks/x.pptx', 'Reports/$& y.pdf'])!;
        expect(documentListOf(one)).toEqual(['Decks/x.pptx', 'Reports/$& y.pdf']);
        expect(agendaPathOf(one)).toBe('Agendas/a.md');
        expect(one).toContain('aio-meeting-id: m1');
        const two = withDocumentPaths(one, ['Decks/z.pptx'])!;
        expect(documentListOf(two)).toEqual(['Decks/z.pptx']);
        expect(two.match(/aio-documents/g)).toHaveLength(1);
        expect(two.endsWith('# Review\n')).toBe(true);
    });
    it('refuses a path that cannot be stored, an empty list or too many', () => {
        expect(withDocumentPaths(NOTE, ['../x.pdf'])).toBeNull();
        expect(withDocumentPaths(NOTE, ['a]].pdf'])).toBeNull();
        expect(withDocumentPaths(NOTE, [])).toBeNull();
        expect(withDocumentPaths(NOTE, Array.from({ length: MAX_MEETING_DOCUMENTS + 1 }, (_, i) => `d${i}.pdf`))).toBeNull();
    });
    it('reads a list whole or not at all', () => {
        expect(documentListOf('# no frontmatter\naio-documents: ["[[x.pdf]]"]\n')).toBe('none');
        expect(documentListOf('---\naio-documents: []\n---\n')).toBe('none');
        expect(documentListOf('---\naio-documents: Decks/x.pptx\n---\n')).toBe('invalid');
        expect(documentListOf('---\naio-documents: ["[[Decks/a.pptx]]", 42]\n---\n')).toBe('invalid');
        expect(documentListOf('---\naio-documents: [garbage "[[Decks/x.pptx]]" garbage]\n---\n')).toBe('invalid');
        expect(documentListOf('---\naio-documents: ["[[../x.pdf]]"]\n---\n')).toBe('invalid');
        const tooMany = `---\naio-documents: [${Array.from({ length: MAX_MEETING_DOCUMENTS + 1 }, (_, i) => `"[[d${i}.pdf]]"`).join(', ')}]\n---\n`;
        expect(documentListOf(tooMany)).toBe('invalid');
    });
    it('round-trips a file name with a comma', () => {
        const note = withDocumentPaths('---\n---\n', ['Reports/Budget, revised.pdf', 'Decks/a.pptx'])!;
        expect(documentListOf(note)).toEqual(['Reports/Budget, revised.pdf', 'Decks/a.pptx']);
        expect(documentListOf("---\naio-documents: ['[[x, y.pdf]]', [[z.pdf]]]\n---\n")).toEqual(['x, y.pdf', 'z.pdf']);
    });
    it('reads and replaces the block list the property editor writes', () => {
        const block = '---\ntitle: x\naio-documents:\n  - "[[Decks/old.pptx]]"\n  - "[[Reports/r.pdf]]"\nother: value\n---\nBody\n';
        expect(documentListOf(block)).toEqual(['Decks/old.pptx', 'Reports/r.pdf']);
        expect(documentListOf('---\naio-documents:\n- "[[a.pdf]]"\n---\n')).toEqual(['a.pdf']);
        expect(documentListOf('---\naio-documents:\n  - "[[a.pdf]]"\n  - nope\n---\n')).toBe('invalid');
        const next = withDocumentPaths(block, ['Decks/new.pptx'])!;
        expect(next).toBe('---\ntitle: x\naio-documents: ["[[Decks/new.pptx]]"]\nother: value\n---\nBody\n');
        const agenda = withAgendaPath('---\naio-agenda:\n  "[[old.md]]"\nz: 1\n---\n', 'new.md')!;
        expect(agenda).toBe('---\naio-agenda: "[[new.md]]"\nz: 1\n---\n');
        expect(agendaPathOf('---\naio-agenda:\n  "[[old.md]]"\n---\n')).toBeNull();
    });
});

describe('figures that differ go under Check these', () => {
    it('at the end of that section, before any heading after it, or in a section of their own', async () => {
        const { underChecks } = await import('../src/services/meetingPipeline/leanMinutes');
        expect(underChecks('### Check these\nWhy:\n\n- a\n\n### Later\n- b', 'G')).toBe('### Check these\nWhy:\n\n- a\n\nG\n\n### Later\n- b');
        expect(underChecks('### Check these\nWhy:\n\n- a', 'G')).toBe('### Check these\nWhy:\n\n- a\n\nG');
        expect(underChecks('### Other\n- x', 'G')).toBe('### Other\n- x\n\n### Check these\nG');
        expect(underChecks('', 'G')).toBe('### Check these\nG');
    });
});
