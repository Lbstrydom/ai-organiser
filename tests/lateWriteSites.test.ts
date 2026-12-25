/**
 * Every place that writes straight into an open editor. A tab keeps its editor when another note is opened in it, so a write after a wait
 * (an AI's answer, a window, a file read) can land in the wrong note. A result that comes later is written with `writeResult`
 * (src/ui/resultWindow.ts), which holds the note it was asked in. A new site here fails until it is listed with the reason why it is safe.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const SITES: Record<string, [count: number, why: string]> = {
    'src/services/noteEdit/noteWritePort.ts': [2, 'the write seam: finds the editor by the note, in the same turn as the write'],
    'src/utils/editorUtils.ts': [2, 'the helpers themselves'],
    'src/utils/noteStructure.ts': [10, 'the helpers themselves'],
    'src/commands/integrationCommands.ts': [3, 'the selection goes to Pending, and the structure is added, in the turn of the click'],
    'src/commands/highlightCommands.ts': [1, 'checks that the same words of the same note are still selected'],
    'src/commands/generateCommands.ts': [3, 'tags: only while the editor still shows the note that was tagged'],
    'src/commands/clearCommands.ts': [1, 'after clearing the whole vault: the open note was cleared too, and is looked up in that turn'],
    'src/commands/smartNoteCommands.ts': [1, 'find resources: only while the tab still shows that note'],
    'src/services/sketch/sketchExport.ts': [1, 'the page goes into the open note only while it is that note (samePlace), else through applyNoteEdit'],
    'src/ui/modals/MermaidChatModal.ts': [3, 'only while the tab shows the window\'s own note, else writeResult'],
    'src/ui/modals/UnifiedChatModal.ts': [2, 'insert last answer: the note in front, in the turn of the click'],
};

const HELPERS = 'insertAtCursor|replaceSelectionWithBlock|addToReferencesSection|addToPendingIntegration|ensureStandardStructure|ensureNoteStructureIfEnabled|ensureReferencesExists|ensurePendingIntegrationExists';
const WRITE = new RegExp(`(?<!function |private |\\.)\\b(?:${HELPERS})\\(|\\.replaceRange\\(|(?:ditor|\\bed|\\bcm)\\)?\\??\\.(?:setValue|replaceSelection|setLine|transaction|processLines|undo|redo)\\(`, 'g');

function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
}

const count = (text: string): number => text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '').match(WRITE)?.length ?? 0;

describe('writes into an open editor', () => {
    it('are all listed with the reason why they cannot reach another note', () => {
        const root = join(__dirname, '..');
        const found = Object.fromEntries(sources(join(root, 'src')).map((f) => [relative(root, f).replace(/\\/g, '/'), count(readFileSync(f, 'utf8'))] as const).filter(([, n]) => n > 0));
        expect(found).toEqual(Object.fromEntries(Object.entries(SITES).map(([f, [n]]) => [f, n])));
    });
    it('are seen in each way they can be written', () => {
        for (const line of ['editor.setValue(x)', 'view.editor.replaceRange(x, a, b)', 'this.editor?.replaceSelection(x)', 'insertAtCursor(editor, x)', 'ensureNoteStructureIfEnabled(e, s)', '(view.editor).setLine(1, x)']) expect(count(line), line).toBe(1);
        for (const line of ['// editor.setValue(x)', 'dropdown.setValue(x)', 'new NoteMutation().replaceSelection(sel, x)', 'export function insertAtCursor(editor: Editor) {']) expect(count(line), line).toBe(0);
    });
});
