// @vitest-environment happy-dom
/** Windows that offer a short list of choices use one real button, so the keyboard reaches each one. */
import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

vi.mock('obsidian', async (orig) => {
    const real = await (await import('./helpers/domModal')).withDomModal(orig);
    // Buttons that are on the page, so the test can see where the keyboard is
    class Setting {
        constructor(private readonly host: HTMLElement) {}
        addButton(build: (b: unknown) => void): this {
            const buttonEl = this.host.appendChild(document.createElement('button'));
            const button = { buttonEl, setButtonText(text: string) { buttonEl.textContent = text; return button; }, onClick() { return button; } };
            build(button);
            return this;
        }
    }
    return { ...real, Setting };
});

import { installObsidianDomShims } from './helpers/obsidianDom';
import { createChoiceRow } from '../src/ui/components/ChoiceRow';
import { ChatResumePickerModal } from '../src/ui/modals/ChatResumePickerModal';
import { ClearTagsScopeModal } from '../src/ui/modals/ClearTagsScopeModal';
import { EnhanceNoteModal } from '../src/ui/modals/EnhanceNoteModal';

installObsidianDomShims();
const root = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

describe('one choice row', () => {
    it('is a button named by its title and line, and chooses once per click', () => {
        const parent = document.createElement('div');
        const onChoose = vi.fn();
        const row = createChoiceRow(parent, { icon: 'folder', title: 'Current folder', description: '3 notes', onChoose });
        expect(row.tagName).toBe('BUTTON');
        expect(row.textContent).toContain('Current folder');
        expect(row.textContent).toContain('3 notes');
        row.click();
        expect(onChoose).toHaveBeenCalledTimes(1);
    });

    it('cannot be chosen when disabled', () => {
        const parent = document.createElement('div');
        const onChoose = vi.fn();
        const row = createChoiceRow(parent, { title: 'Current folder', disabled: true, onChoose });
        expect(row.disabled).toBe(true);
        row.click();
        expect(onChoose).not.toHaveBeenCalled();
    });

    it('draws each way to improve a note as a button that runs it', async () => {
        const run = vi.fn();
        const plugin = { t: { modals: { enhance: { title: 'Improve' }, cancel: 'Cancel' } } };
        const modal = new EnhanceNoteModal({} as never, plugin as never, [
            { id: 'a', label: 'Diagram', description: 'Draw it', onClick: run },
        ] as never);
        modal.onOpen();
        const rows = modal.contentEl.querySelectorAll<HTMLButtonElement>('button.ai-organiser-choice-row');
        expect(rows).toHaveLength(1);
        rows[0].click();
        await Promise.resolve();
        expect(run).toHaveBeenCalledTimes(1);
    });

    it.each([
        'TagScopeModal', 'ClearTagsScopeModal', 'EmbedScanScopeModal', 'EnhanceNoteModal', 'ChatResumePickerModal',
    ])('%s draws its choices with it', (name) => {
        expect(read(`src/ui/modals/${name}.ts`)).toContain('createChoiceRow(');
    });

    it('shows where the keyboard is', () => {
        expect(read('styles.css')).toMatch(/button\.ai-organiser-choice-row:focus-visible \{[^}]*box-shadow: 0 0 0 2px/);
    });

    it('starts Remove tags on Cancel, so Enter removes nothing', () => {
        vi.useFakeTimers();
        const onConfirm = vi.fn();
        const plugin = {
            t: { modals: { clearTagsScope: { title: 'Remove', thisNote: 'This note', currentFolder: 'Folder', entireVault: 'Vault' }, cancel: 'Cancel' } },
            getNonExcludedMarkdownFiles: () => [], getNonExcludedMarkdownFilesFromFolder: () => [],
        };
        const modal = new ClearTagsScopeModal({ workspace: { getActiveFile: () => null } } as never, plugin as never, onConfirm);
        modal.open();
        vi.runAllTimers();
        vi.useRealTimers();
        expect(document.activeElement?.textContent).toBe('Cancel');
        expect(onConfirm).not.toHaveBeenCalled();
        modal.close();
    });

    it('arrows skip the choices of a closed section and of a row being renamed', () => {
        const box = document.body.appendChild(document.createElement('div'));
        const add = (parent: HTMLElement, title: string) => createChoiceRow(parent, { title, onChoose: () => {} });
        const first = add(box, 'New');
        add(box.appendChild(document.createElement('details')), 'Folded project');
        add(box, 'Renamed now').hidden = true;
        const last = add(box, 'Last');
        const modal = Object.create(ChatResumePickerModal.prototype) as { setupKeyboardNav(el: HTMLElement): void };
        modal.setupKeyboardNav(box);
        first.focus();
        first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        expect(document.activeElement).toBe(last);
    });
});
