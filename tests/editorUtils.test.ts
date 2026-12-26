/**
 * Tests for Editor Utilities
 */

import { insertAtCursor, findAppendSectionOffset } from '../src/utils/editorUtils';

function createMockEditor(content = '', cursorLine = 0, cursorCh = 0) {
    return {
        getCursor: vi.fn().mockReturnValue({ line: cursorLine, ch: cursorCh }),
        posToOffset: vi.fn((pos: { line: number; ch: number }) =>
            content.split('\n').slice(0, pos.line).reduce((n, l) => n + l.length + 1, 0) + pos.ch),
        getValue: vi.fn().mockReturnValue(content),
        replaceRange: vi.fn(),
        offsetToPos: vi.fn((offset: number) => {
            // Simple offset-to-pos: count newlines
            const lines = content.substring(0, offset).split('\n');
            return { line: lines.length - 1, ch: lines[lines.length - 1].length };
        })
    } as any;
}

describe('Editor Utils', () => {
    describe('insertAtCursor', () => {
        it('should call replaceRange with padded content at cursor position', () => {
            const editor = createMockEditor();
            insertAtCursor(editor, 'Hello World');

            expect(editor.replaceRange).toHaveBeenCalledWith(
                'Hello World\n',
                { line: 0, ch: 0 }
            );
        });

        it('should use the current cursor position', () => {
            const editor = createMockEditor('a\n\n\n\n\nabcdefghij', 5, 10);
            insertAtCursor(editor, 'Test');

            expect(editor.getCursor).toHaveBeenCalled();
            expect(editor.replaceRange).toHaveBeenCalledWith(
                '\n\nTest\n',
                { line: 5, ch: 10 }
            );
        });
    });

    describe('findAppendSectionOffset', () => {
        it.each([
            ['before References', 'Main content here\n\n## References\n- Source 1', '\n## References'],
            ['before Pending Integration when that comes first', 'Main\n\n## Pending Integration\nStuff\n\n## References\n- S', '\n## Pending Integration'],
            ['before References when that comes first', 'Main\n\n## References\n- S\n\n## Pending Integration\nStuff', '\n## References'],
            ['at the start when the note opens with References', '## References\n- Source 1', '## References'],
            ['before the divider above them', 'Main\n\n---\n\n## References\n- S', '\n---'],
            ['the same with Windows line ends', 'Main\r\n\r\n---\r\n\r\n## Kept for later\r\nx', '\r\n---'],
        ])('is %s', (_name, content, at) => {
            expect(findAppendSectionOffset(content)).toBe(content.indexOf(at));
        });

        it('is the end of a note without such sections', () => {
            expect(findAppendSectionOffset('Main content only')).toBe('Main content only'.length);
        });
    });
});
