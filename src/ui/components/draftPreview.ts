/**
 * Draws a text that is not in a note yet, so that it can be judged. It may come from a web page: nothing it asks for is fetched, run or hidden.
 * It is drawn by Obsidian itself, so what other installed plugins do with the words of any note they do here too, as they will once it is added.
 */
import { MarkdownRenderer, type App, type Component } from 'obsidian';
import { logger } from '../../utils/logger';
import { listen } from '../utils/domUtils';

/** Not seen by the reader, and enough to stop the sign before it from doing something. */
const STOP = '\u200C';

/** The text with everything that would act or disappear when it is drawn left standing as words. */
export function harmless(text: string): string {
    const shown = text
        // Pictures and embedded notes are links: a picture would be fetched, and would tell its server that it was read
        .replace(/!+\[/g, '[')
        // No HTML, and no comment that is written but not shown
        .replace(/</g, `<${STOP}`)
        .replace(/%(?=%)/g, `%${STOP}`)
        // Code is shown, not run: the blocks of other plugins, and their short forms in a line
        .replace(/(`+|~{3,})([ \t]*)(?=[^\s`~])/g, `$1$2${STOP}`)
        .replace(/(`\s+)(?=\$?=)/g, `$1${STOP}`)
        // Definitions of links and footnotes are not drawn; a folded box is open
        .replace(/\]:/g, `]${STOP}:`)
        .replace(/^((?:[ \t>*+-]|\d+[.)]|\[[ xX]\])*>[ \t]*\[![^\]\n]+\])-/gm, '$1+');
    // At the very beginning --- would open properties
    return shown.startsWith('---') ? `\n${shown}` : shown;
}

const isWeb = (link: Element): boolean => /^https?:\/\//i.test(link.getAttribute('href') ?? '');

/** Draw `text` in `el`; it goes away with `component`. A link to a web page can be opened, anything else in it does nothing. */
export function drawDraft(app: App, component: Component, el: HTMLElement, text: string, path: string): void {
    el.addClass('ai-organiser-draft', 'markdown-rendered');
    // The middle button makes an event of its own
    for (const kind of ['click', 'auxclick'] as const) component.register(listen(el, kind, (e) => {
        const link = (e.target as HTMLElement | null)?.closest?.('a');
        if (!link || isWeb(link)) return;
        e.preventDefault();
        e.stopPropagation();
    }, { capture: true }));
    void MarkdownRenderer.render(app, harmless(text), el, path, component).then(() => {
        for (const box of Array.from(el.querySelectorAll('input'))) box.disabled = true;
        // Where a link goes, before it is opened
        for (const link of Array.from(el.querySelectorAll('a'))) {
            if (isWeb(link)) link.setAttribute('title', link.getAttribute('href') ?? '');
            else link.removeAttribute('href');
        }
    }).catch((e: unknown) => {
        logger.warn('Integration', 'A preview could not be drawn', e);
        el.empty();
        el.createEl('pre', { text });
    });
}
