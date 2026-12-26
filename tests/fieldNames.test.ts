// @vitest-environment happy-dom
/** A screen reader says what each field is, and Enter keeps a result: nothing is thrown away by habit. */
import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { installObsidianDomShims } from './helpers/obsidianDom';
import { keepFieldsNamed } from '../src/ui/utils/domUtils';

installObsidianDomShims();
const root = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const accessibleName = (el: Element) =>
    el.getAttribute('aria-label') ?? document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent ?? '';

function row(parent: HTMLElement, name: string, tag: string): HTMLElement {
    const item = parent.createDiv({ cls: 'setting-item' });
    item.createDiv({ cls: 'setting-item-name', text: name });
    return item.createEl(tag as 'input');
}

describe('field names', () => {
    it('takes the name of the setting row, else the text shown while empty, and leaves a given name', () => {
        const box = document.body.appendChild(document.createElement('div'));
        const date = row(box, 'Date', 'input');
        const style = row(box, 'Summary style', 'select');
        const ask = box.createDiv().createEl('textarea', { attr: { placeholder: 'Ask a question' } });
        const named = box.createEl('input', { attr: { 'aria-label': 'Already' } });
        keepFieldsNamed(box);
        expect([date, style, ask, named].map(accessibleName)).toEqual(['Date', 'Summary style', 'Ask a question', 'Already']);
    });

    it('names a field that the window draws later', async () => {
        const box = document.body.appendChild(document.createElement('div'));
        keepFieldsNamed(box);
        const later = row(box, 'Location', 'input');
        await new Promise((r) => setTimeout(r, 0));
        expect(accessibleName(later)).toBe('Location');
    });

    it('keeps the name a label gives, and watches a window once', () => {
        const box = document.body.appendChild(document.createElement('div'));
        const item = box.createDiv({ cls: 'setting-item' });
        item.createDiv({ cls: 'setting-item-name', text: 'Row name' });
        item.createEl('label', { text: 'Own label', attr: { for: 'own-field' } });
        const own = item.createEl('input', { attr: { id: 'own-field' } });
        const observe = vi.spyOn(window.MutationObserver.prototype, 'observe');
        keepFieldsNamed(box);
        keepFieldsNamed(box);
        expect(own.hasAttribute('aria-labelledby')).toBe(false);
        expect(observe).toHaveBeenCalledTimes(1);
        observe.mockRestore();
    });

    it.each([
        'UnifiedChatModal', 'MermaidChatModal', 'ExportModal', 'FlashcardExportModal', 'TranslateModal',
        'MinutesCreationModal', 'MeetingNoteChangesModal', 'OneDriveLinkModal', 'SketchPadModal', 'MultiSourceModal', 'TagPickerModal',
    ])('%s names its fields', (name) => {
        expect(read(`src/ui/modals/${name}.ts`)).toContain('keepFieldsNamed(');
    });
});

describe('red is for removing something of the person’s own', () => {
    it.each([
        'src/ui/modals/SummaryResultModal.ts', 'src/ui/modals/ReviewEditsModal.ts', 'src/ui/modals/WebReaderModal.ts',
    ])('%s does not draw a draft or a list in red', (file) => {
        expect(read(file)).not.toContain('setWarning');
    });

    it('does not draw stopping a wait in red', () => {
        expect(read('src/services/progress/progressReporter.ts')).not.toContain('mod-warning');
    });

    it.each(['SummaryResultModal', 'ImprovePreviewModal', 'ReviewEditsModal'])('%s starts the keyboard on the button that keeps the text', (name) => {
        expect(read(`src/ui/modals/${name}.ts`)).toContain('btn.buttonEl?.focus(');
    });
});
