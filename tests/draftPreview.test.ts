// @vitest-environment happy-dom
/** A text of an AI that read web pages, drawn before it is in a note: nothing is fetched, run or hidden. */
import { describe, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock('obsidian', async () => {
    const { domObsidian } = await import('./helpers/domObsidian');
    return { ...domObsidian(await import('./mocks/obsidian')), MarkdownRenderer: { render: at.render } };
});
import { Component } from 'obsidian';
import { drawDraft, harmless } from '../src/ui/components/draftPreview';
import { installObsidianDomShims } from './helpers/obsidianDom';

installObsidianDomShims();
const seen = (s: string) => s.replace(/\u200C/g, '|');

describe('harmless', () => {
    it.each([
        ['**bold** and _more_\n\n- one\n- two', '**bold** and _more_\n\n- one\n- two'],
        ['| a | b |\n|---|---|\n| 1 | 2 |', '| a | b |\n|---|---|\n| 1 | 2 |'],
        ['![x](https://t.example/p.png)', '[x](https://t.example/p.png)'],
        ['!![x](https://t.example/p.png)', '[x](https://t.example/p.png)'],
        ['![[Secret note]]', '[[Secret note]]'],
        ['<img src=x> a < b', '<|img src=x> a <| b'],
        ['%%not seen%%', '%|%not seen%|%'],
        ['5% of 10%', '5% of 10%'],
        ['```dataviewjs\nrun()\n```\n# After', '```|dataviewjs\nrun()\n```\n# After'],
        ['~~~ query\nx\n~~~', '~~~ |query\nx\n~~~'],
        ['say `$= run()` now', 'say `|$= run()` |now'],
        ['[a]: https://t.example', '[a]|: https://t.example'],
        ['> [^1]: hidden', '> [^1]|: hidden'],
        ['> [!note]- Folded\n> x', '> [!note]+ Folded\n> x'],
        ['- [Deadline]: Friday\n1. [a]: https://t.example', '- [Deadline]|: Friday\n1. [a]|: https://t.example'],
        ['- > [!note]- Folded\n1) - [ ] > [!tip]- Also', '- > [!note]+ Folded\n1) - [ ] > [!tip]+ Also'],
        ['see [!x]- here', 'see [!x]- here'],
        ['---\na: b\n---\nx', '\n---\na: b\n---\nx'],
    ])('%j', (text, drawn) => { expect(seen(harmless(text))).toBe(drawn); });
    it('changes nothing that is read', () => {
        const text = 'Use `code`, ~~old~~ and 100 %.\n\n```\nplain\n```\n\nEnd.';
        expect(harmless(text).replace(/\u200C/g, '')).toBe(text);
    });
});

describe('drawDraft', () => {
    const draw = async (html: string) => {
        at.render.mockReset().mockImplementation(async (_a: unknown, _t: string, el: HTMLElement) => { el.innerHTML = html; });
        const el = document.createElement('div'); document.body.append(el);
        const component = new Component();
        drawDraft({} as never, component, el, 'x', 'Boats.md');
        await new Promise((r) => setTimeout(r));
        return { el, component };
    };
    const stopped = (el: HTMLElement, sel: string, kind = 'click'): boolean => { const e = new MouseEvent(kind, { bubbles: true, cancelable: true }); el.querySelector(sel)!.dispatchEvent(e); return e.defaultPrevented; };
    it('only a link to a web page can be followed, and it says where it goes; a box cannot be ticked', async () => {
        const { el, component } = await draw('<a class="w" href="https://a.example">x</a><a class="o" href="obsidian://run?x"><b>y</b></a><a class="n" href="Note">z</a><input type="checkbox">');
        expect([stopped(el, '.w'), stopped(el, '.o b'), stopped(el, '.n')]).toEqual([false, true, true]);
        expect([stopped(el, '.w', 'auxclick'), stopped(el, '.o b', 'auxclick')]).toEqual([false, true]);
        expect(['.w', '.o', '.n'].map((s) => el.querySelector(s)!.getAttribute('href'))).toEqual(['https://a.example', null, null]);
        expect(el.querySelector('.w')!.getAttribute('title')).toBe('https://a.example');
        expect(el.querySelector('input')!.disabled).toBe(true);
        component.unload();
        expect(stopped(el, '.o b')).toBe(false);
    });
    it('what cannot be drawn is shown as it is', async () => {
        at.render.mockReset().mockRejectedValue(new Error('no'));
        const el = document.createElement('div');
        drawDraft({} as never, new Component(), el, '**x**', 'Boats.md');
        await new Promise((r) => setTimeout(r));
        expect(el.textContent).toBe('**x**');
    });
});
