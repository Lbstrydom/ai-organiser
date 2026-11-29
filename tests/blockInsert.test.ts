/**
 * An "insert at cursor" block stands alone: it never joins the text before or after it,
 * and never adds blank lines that are already there (fleet p-20261129142033-6461).
 *
 * Both insert paths are covered: the editor helper (`insertAtCursor`) and the write
 * seam's anchored insert (`insertAtAnchorText` with `{ block: true }`).
 */

import { insertAtCursor, replaceSelectionWithBlock } from '../src/utils/editorUtils';
import { insertAtAnchorText, NoteMutation } from '../src/services/noteEdit/noteMutation';

/** A string-backed editor: enough of the Obsidian `Editor` for the insert helpers. */
function fakeEditor(initial: string, from: number, to = from) {
    let value = initial;
    const offsetToPos = (offset: number) => {
        const lines = value.slice(0, offset).split('\n');
        return { line: lines.length - 1, ch: lines[lines.length - 1].length };
    };
    const posToOffset = (pos: { line: number; ch: number }) =>
        value.split('\n').slice(0, pos.line).reduce((n, l) => n + l.length + 1, 0) + pos.ch;
    const splice = (text: string, a: number, b: number) => { value = value.slice(0, a) + text + value.slice(b); };
    return {
        getValue: () => value,
        offsetToPos,
        posToOffset,
        getCursor: (side?: 'from' | 'to') => offsetToPos(side === 'from' ? from : to),
        replaceRange: (text: string, a: { line: number; ch: number }, b?: { line: number; ch: number }) =>
            splice(text, posToOffset(a), posToOffset(b ?? a)),
        replaceSelection: (text: string) => splice(text, from, to),
        setCursor: vi.fn(),
    } as any;
}

const CASES: { name: string; before: string; after: string; expected: string }[] = [
    { name: 'position 0 with text after it', before: '', after: 'First line\nSecond', expected: 'BLOCK\n\nFirst line\nSecond' },
    { name: 'mid-line', before: 'Hello ', after: 'world', expected: 'Hello \n\nBLOCK\n\nworld' },
    { name: 'end of a line with text on the next', before: 'One', after: '\nTwo', expected: 'One\n\nBLOCK\n\nTwo' },
    { name: 'start of a line under text', before: 'One\n', after: 'Two', expected: 'One\n\nBLOCK\n\nTwo' },
    { name: 'end of file', before: 'Text', after: '', expected: 'Text\n\nBLOCK\n' },
    { name: 'end of file after a newline', before: 'Text\n', after: '', expected: 'Text\n\nBLOCK\n' },
    { name: 'empty note', before: '', after: '', expected: 'BLOCK\n' },
    { name: 'blank lines already on both sides', before: 'A\n\n', after: '\n\nB', expected: 'A\n\nBLOCK\n\nB' },
    { name: 'extra blank lines already present', before: 'A\n\n\n', after: '\n\n\nB', expected: 'A\n\n\nBLOCK\n\n\nB' },
    { name: 'end of file with a trailing newline already there', before: 'A\n\n', after: '\n', expected: 'A\n\nBLOCK\n' },
    { name: 'whitespace-only lines count as blank', before: 'A\n  \n', after: '\n \nB', expected: 'A\n  \nBLOCK\n \nB' },
    // The cursor line's indentation stays with the note; it must not indent the block into code.
    { name: 'indented blank line', before: 'Intro\n\n    ', after: '\nTail', expected: 'Intro\n\nBLOCK\n    \nTail' },
    { name: 'after four spaces, before text', before: 'Intro\n\n    ', after: 'Tail', expected: 'Intro\n\nBLOCK\n\n    Tail' },
    { name: 'after a tab, under text', before: 'One\n\t', after: 'two', expected: 'One\n\nBLOCK\n\n\ttwo' },
    { name: 'indented first line', before: '    ', after: '', expected: 'BLOCK\n    ' },
];

// The block's own surrounding newlines must not stack on the note's.
const PADDED_BLOCK = '\n\nBLOCK\n';

describe('insertAtCursor — standalone block', () => {
    it.each(CASES)('$name', ({ before, after, expected }) => {
        const editor = fakeEditor(before + after, before.length);
        insertAtCursor(editor, PADDED_BLOCK);
        expect(editor.getValue()).toBe(expected);
    });

    it('keeps a block that opens with --- off the first line, so it is not read as frontmatter', () => {
        const editor = fakeEditor('Body', 0);
        insertAtCursor(editor, '---\n\n## Related Notes');
        expect(editor.getValue()).toBe('\n---\n\n## Related Notes\n\nBody');
    });

    it('keeps the first line indentation of the block', () => {
        const editor = fakeEditor('', 0);
        insertAtCursor(editor, '    code');
        expect(editor.getValue()).toBe('    code\n');
    });

    it('returns the offset the block starts at', () => {
        const editor = fakeEditor('One\nTwo', 3);
        expect(insertAtCursor(editor, 'BLOCK')).toBe('One\n\n'.length);
    });

    it('writes nothing for an empty block', () => {
        const editor = fakeEditor('One', 1);
        expect(insertAtCursor(editor, ' \n ')).toBeNull();
        expect(editor.getValue()).toBe('One');
    });
});

describe('replaceSelectionWithBlock', () => {
    it('replaces the selection and separates the block from the text around it', () => {
        const editor = fakeEditor('keep DROP tail', 5, 9);
        expect(replaceSelectionWithBlock(editor, 'BLOCK')).toBe(true);
        expect(editor.getValue()).toBe('keep \n\nBLOCK\n\n tail');
    });

    it('does not let the indentation before a selection indent the block', () => {
        const editor = fakeEditor('A\n\n    DROP', 7, 11);
        replaceSelectionWithBlock(editor, 'BLOCK');
        expect(editor.getValue()).toBe('A\n\nBLOCK\n');
        expect(editor.setCursor).toHaveBeenCalledWith({ line: 3, ch: 0 });
    });

    it('leaves the selection alone for an empty block', () => {
        const editor = fakeEditor('keep DROP', 5, 9);
        expect(replaceSelectionWithBlock(editor, '')).toBe(false);
        expect(editor.getValue()).toBe('keep DROP');
    });
});

describe('anchored cursor insert — block mode (write seam)', () => {
    // Anchors must be unique in the note, so cases whose text before the cursor repeats are fine
    // here: each `before` is itself the whole anchor.
    it.each(CASES)('$name', ({ before, after, expected }) => {
        const r = insertAtAnchorText(before + after, before, PADDED_BLOCK, { block: true });
        expect(r.ok && r.value.content).toBe(expected);
    });

    it('NoteMutation.insertBlockAtAnchor uses block mode', () => {
        const r = new NoteMutation().insertBlockAtAnchor('', 'BLOCK').build()('First line');
        expect(r.ok && r.value.content).toBe('BLOCK\n\nFirst line');
    });

    it('stands alone when the anchor is lost and the block lands before the trailing sections', () => {
        const r = insertAtAnchorText('Body\n---\n## References\n', 'GONE', 'BLOCK', { block: true });
        expect(r.ok && r.value.content).toBe('Body\n\nBLOCK\n\n---\n## References\n');
        expect(r.ok && r.value.info).toBe('degraded-append');
    });

    it('stays verbatim without block mode (inline links)', () => {
        const r = insertAtAnchorText('see  here', 'see ', '[x](y)');
        expect(r.ok && r.value.content).toBe('see [x](y) here');
    });
});
