/** The diagram window's main button says whether it adds or replaces. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { MermaidChatModal } from '../src/ui/modals/MermaidChatModal';
import { en } from '../src/i18n/en';

const NOTE = '# N\n\n```mermaid\nflowchart TD\nA-->B\n```\n';

function label(blockFingerprint: string, text: string | undefined): string {
    const self = Object.assign(Object.create(MermaidChatModal.prototype), {
        plugin: { t: en }, applyBtn: { textContent: '' }, blockFingerprint, originalStartLine: 2,
        note: { openText: () => text }, editor: { getValue: () => text },
    }) as unknown as { nameApplyButton(): void; applyBtn: { textContent: string } };
    self.nameApplyButton();
    return self.applyBtn.textContent;
}

describe('the diagram button', () => {
    it('adds a new diagram', () => expect(label('', NOTE)).toBe('Add to my note'));
    it('replaces one that is in the note, also while another note is in front', () => {
        expect(label('flowchart TD\nA-->B', NOTE)).toBe('Replace the diagram');
        expect(label('flowchart TD\nA-->B', undefined)).toBe('Replace the diagram');
    });
    it('adds when the one it was opened on is gone', () => expect(label('flowchart TD\nA-->B', '# N\n')).toBe('Add to my note'));
});
