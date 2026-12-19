import { describe, it, expect, vi } from 'vitest';
import { MarkdownView } from 'obsidian';
import { fileButtonKey, refreshActionButtons } from '../src/ui/meetingActionsButton';

describe('the File button follows the setting and the note\'s place', () => {
    const deps = (on: () => boolean) => ({ active: () => true, label: () => 'Review', open: () => undefined, file: { active: (p: string) => on() && p.startsWith('0 Inbox/'), label: () => 'File', open: () => undefined } });
    it('the key changes when the setting turns on, and when the note leaves the inbox', () => {
        let on = false;
        const d = deps(() => on);
        const off = fileButtonKey(d, '0 Inbox/a.md');
        on = true;
        const shown = fileButtonKey(d, '0 Inbox/a.md');
        expect(shown).not.toBe(off);
        expect(fileButtonKey(d, '2 Areas/a.md')).toBe(off);
    });
    it('open editors get a refresh and open previews render again', () => {
        const dispatch = vi.fn();
        const rerender = vi.fn();
        const view = Object.assign(new (MarkdownView as unknown as new () => object)(), { editor: { cm: { dispatch } }, previewMode: { rerender } });
        refreshActionButtons({ workspace: { getLeavesOfType: () => [{ view }, { view: {} }] } } as never);
        expect(dispatch).toHaveBeenCalledTimes(1);
        expect(rerender).toHaveBeenCalledWith(true);
    });
});
