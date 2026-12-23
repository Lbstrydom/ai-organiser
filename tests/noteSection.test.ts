import { describe, it, expect } from 'vitest';
import { insertItem, readSection } from '../src/utils/noteSection';
import { isPlainNoteName } from '../src/utils/noteName';

const SPEC = { heading: 'Wanted results', item: /^- (.*)$/ };

describe('insertItem', () => {
    it('adds the section at the end, keeping CRLF and every other byte', () => {
        expect(insertItem('# P\r\n\r\nNotes.\r\n', SPEC, '- A').text).toBe('# P\r\n\r\nNotes.\r\n\r\n## Wanted results\r\n\r\n- A\r\n');
    });
    it('adds after the last item and what is indented under it, before the next heading', () => {
        expect(insertItem('## wanted results\n\n- A\n  more\n\n## Next\n', SPEC, '- B').text).toBe('## wanted results\n\n- A\n  more\n- B\n\n## Next\n');
    });
    it('a heading inside code is not a section', () => {
        expect(readSection('```\n## Wanted results\n```\n', SPEC).found).toBe(false);
    });
});

describe('isPlainNoteName', () => {
    it('takes a plain name and refuses the rest', () => {
        expect(isPlainNoteName('Pilot programme')).toBe(true);
        for (const bad of ['', '.hidden', 'a/b', 'a#b', 'a^b', 'a[b]', 'x'.repeat(101), 'a\nb']) expect(isPlainNoteName(bad), bad).toBe(false);
    });
});
