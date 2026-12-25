import { Editor } from 'obsidian';

import { standaloneBlock } from './blockInsert';
import { guardActiveNote } from './protectedGuard';

/**
 * Low-level editor insertion helpers.
 *
 * NOTE: the canonical write seam for the command layer is `applyNoteEdit`
 * (`src/services/noteEdit/applyNoteEdit.ts`) — capture-then-verify against the
 * file open at command start, with the Reviewed Edits gate. These primitives write in whichever
 * note the editor shows at that moment, and a tab keeps its editor when another note is opened
 * in it. So they are only for a write in the same turn as the click; after any wait, hold the
 * note (`holdNote`) and use `writeResult` (`src/ui/resultWindow.ts`).
 * `tests/lateWriteSites.test.ts` lists every place that uses them.
 */

/**
 * Insert content at the editor cursor as a standalone block (see `standaloneBlock`).
 * Returns the offset the block starts at, or null when nothing was written.
 */
export function insertAtCursor(editor: Editor, content: string): number | null {
    const offset = editor.posToOffset(editor.getCursor());
    const fitted = standaloneBlock(editor.getValue(), offset, offset, content);
    if (!fitted) return null;
    if (!guardActiveNote(editor)) return null;
    editor.replaceRange(fitted.text, editor.offsetToPos(fitted.from));
    return fitted.from + fitted.blockStart;
}

/**
 * Replace the selection (or insert at the cursor) with a standalone block, leaving the
 * cursor after it. Returns false when nothing was written.
 */
export function replaceSelectionWithBlock(editor: Editor, content: string): boolean {
    const from = editor.posToOffset(editor.getCursor('from'));
    const to = editor.posToOffset(editor.getCursor('to'));
    const fitted = standaloneBlock(editor.getValue(), from, to, content);
    if (!fitted) return false;
    if (!guardActiveNote(editor)) return false;
    editor.replaceRange(fitted.text, editor.offsetToPos(fitted.from), editor.offsetToPos(fitted.to));
    editor.setCursor(editor.offsetToPos(fitted.from + fitted.text.length));
    return true;
}

/**
 * Pure SSOT for the append-as-new-sections insert point: the character offset
 * immediately before the earliest References / Pending Integration section, or the
 * end of the document when neither exists. Shared so the insert position is decided
 * in exactly one place (R3-M3).
 */
export function findAppendSectionOffset(fullText: string): number {
    const refMatch = fullText.match(/(?:^|\n)## References\b/);
    const pendMatch = fullText.match(/(?:^|\n)## Pending Integration\b/);
    const positions = [refMatch?.index, pendMatch?.index].filter((i): i is number => i != null);
    return positions.length > 0 ? Math.min(...positions) : fullText.length;
}

