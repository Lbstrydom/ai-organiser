// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { drawSetAside } from '../src/ui/views/setAsideList';
import { getTranslations } from '../src/i18n';

type Opts = { text?: string; cls?: string; attr?: Record<string, string> };
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
proto.createEl = function (this: HTMLElement, tag: string, o: Opts = {}) { const e = document.createElement(tag); if (o.text) e.textContent = o.text; if (o.cls) e.className = o.cls; for (const [k, v] of Object.entries(o.attr ?? {})) e.setAttribute(k, v); this.appendChild(e); return e; };
proto.createDiv = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('div', o); };
proto.createSpan = function (this: HTMLElement, o: Opts = {}) { return (this as unknown as { createEl(t: string, o: Opts): HTMLElement }).createEl('span', o); };

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `0 Inbox/n${i}.md`, title: `Note ${i}`, until: '2026-12-25' }));

describe('the set-aside list on the waiting page', () => {
    it('each row has its own Bring back, named for its note, and brings back only that one', () => {
        const el = document.createElement('div');
        const back = vi.fn();
        drawSetAside(el, getTranslations('en').filing, rows(2), 20, { back, more: vi.fn() });
        const buttons = Array.from(el.querySelectorAll('button'));
        expect(buttons).toHaveLength(2);
        expect(buttons[1].getAttribute('aria-label')).toBe('Bring back Note 1');
        buttons[1].click();
        expect(back).toHaveBeenCalledWith('0 Inbox/n1.md', expect.any(Function));
        expect(el.textContent).toContain('Note 1 · 2026-12-25');
    });
    it('past twenty it says Show more instead of cutting the list silently', () => {
        const el = document.createElement('div');
        const more = vi.fn();
        drawSetAside(el, getTranslations('en').filing, rows(25), 20, { back: vi.fn(), more });
        expect(el.querySelectorAll('li')).toHaveLength(20);
        const showMore = Array.from(el.querySelectorAll('button')).find((b) => b.textContent === 'Show more')!;
        showMore.click();
        expect(more).toHaveBeenCalled();
        expect(el.textContent).toContain('Set aside until later (25)');
    });
});
