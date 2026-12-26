// @vitest-environment happy-dom
/** Renaming a saved conversation from the picker: by keyboard, more than once, without opening it. */
import { describe, it, expect, vi } from 'vitest';

vi.mock('obsidian', async () => await import('./mocks/obsidian'));

import { ChatResumePickerModal } from '../src/ui/modals/ChatResumePickerModal';

type Opts = { cls?: string; text?: string; attr?: Record<string, string> };
/** The Obsidian element helpers a conversation row uses. */
function child(parent: HTMLElement, tag: string, o: Opts = {}): HTMLElement {
    const el = document.createElement(tag);
    if (o.cls) el.className = o.cls;
    if (o.text) el.textContent = o.text;
    for (const [k, v] of Object.entries(o.attr ?? {})) el.setAttribute(k, v);
    Object.assign(el, {
        createDiv: (x?: Opts) => child(el, 'div', x),
        createSpan: (x?: Opts) => child(el, 'span', x),
        createEl: (t: string, x?: Opts) => child(el, t, x),
    });
    parent.appendChild(el);
    return el;
}

const press = (el: Element, key: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('rename a conversation in the resume picker', () => {
    it('writes once when a blur follows Enter, and keeps the old title when the write fails', async () => {
        const rename = vi.fn().mockRejectedValue(new Error('disk full'));
        const modal = Object.assign(Object.create(ChatResumePickerModal.prototype), {
            t: { resumeRename: 'Rename', resumeMessages: '{count} messages', resumeSlides: '{count} slides' },
            persistenceService: { renameConversation: rename },
            resolve: vi.fn(),
            close: vi.fn(),
            formatTimeAgo: () => 'now',
        }) as { renderConversationRow(c: HTMLElement, conv: unknown): void };
        const host = child(document.body, 'div');
        modal.renderConversationRow(host, { filePath: 'a.md', title: 'First', mode: 'chat', messageCount: 1 });
        press(host.querySelector('.ai-organiser-resume-row-rename')!, 'Enter');
        const input = host.querySelector('input')!;
        input.value = 'Second';
        press(input, 'Enter');
        input.dispatchEvent(new Event('blur'));
        await settle();
        expect(rename).toHaveBeenCalledTimes(1);
        expect(host.querySelector('.ai-organiser-choice-title')!.textContent).toBe('First');
        expect(host.querySelector('input')).toBeNull();
    });

    it('Enter on the pencil edits the title, twice in a row, and never resumes the conversation', async () => {
        const rename = vi.fn().mockResolvedValue(undefined);
        const resolved = vi.fn();
        const modal = Object.assign(Object.create(ChatResumePickerModal.prototype), {
            t: { resumeRename: 'Rename', resumeMessages: '{count} messages', resumeSlides: '{count} slides' },
            persistenceService: { renameConversation: rename },
            resolve: resolved,
            close: vi.fn(),
            formatTimeAgo: () => 'now',
        }) as { renderConversationRow(c: HTMLElement, conv: unknown): void };
        const host = child(document.body, 'div');
        modal.renderConversationRow(host, { filePath: 'a.md', title: 'First', mode: 'chat', messageCount: 1 });
        const row = host.querySelector('.ai-organiser-resume-conv-row')!;

        for (const title of ['Second', 'Third']) {
            press(row.querySelector('.ai-organiser-resume-row-rename')!, 'Enter');
            const input = row.querySelector('input')!;
            input.value = title;
            press(input, 'Enter');
            await settle();
            expect(row.querySelector('.ai-organiser-choice-title')!.textContent).toBe(title);
        }
        expect(rename.mock.calls.map((c) => c[1])).toEqual(['Second', 'Third']);
        expect(resolved).not.toHaveBeenCalled();
        expect(row.querySelector<HTMLButtonElement>('button.ai-organiser-choice-row')!.hidden).toBe(false);
    });
});
