import { setIcon } from 'obsidian';

/**
 * One choice in a window: a real button with an icon, a title and one line, so Tab reaches it, Enter
 * and Space choose it and the focus is seen. Every window that offers a short list of choices uses it.
 */
export interface ChoiceRowOptions {
    icon?: string;
    title: string;
    description?: string;
    disabled?: boolean;
    onChoose: () => void;
}

export function createChoiceRow(parent: HTMLElement, options: ChoiceRowOptions): HTMLButtonElement {
    const row = parent.createEl('button', { cls: 'ai-organiser-choice-row', attr: { type: 'button' } });
    if (options.icon) setIcon(row.createSpan({ cls: 'ai-organiser-choice-icon', attr: { 'aria-hidden': 'true' } }), options.icon);
    const text = row.createSpan({ cls: 'ai-organiser-choice-text' });
    text.createSpan({ cls: 'ai-organiser-choice-title', text: options.title });
    if (options.description) text.createSpan({ cls: 'ai-organiser-choice-desc', text: options.description });
    row.disabled = !!options.disabled;
    row.addEventListener('click', () => { if (!row.disabled) options.onChoose(); });
    return row;
}
