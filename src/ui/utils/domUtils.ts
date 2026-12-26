/**
 * Adds an event listener and returns a cleanup function.
 * Usage: this.cleanups.push(listen(el, 'click', handler));
 */

import { Platform } from 'obsidian';

export function listen<K extends keyof HTMLElementEventMap>(
    el: HTMLElement | Document,
    event: K,
    handler: (e: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions
): () => void {
    el.addEventListener(event, handler as EventListener, options);
    return () => el.removeEventListener(event, handler as EventListener, options);
}

let nameCounter = 0;

/**
 * Names a container (group, list, region, radiogroup) from a hidden line placed just before it, by `aria-labelledby`. An `aria-label` on a container
 * makes Obsidian draw a hint box over its whole content; icon-only buttons keep their `aria-label`, which is a short tooltip on a small target.
 */
export function nameContainer(container: HTMLElement, text: string): void {
    const id = `ai-organiser-name-${++nameCounter}`;
    const doc = container.ownerDocument;
    if (!doc) return;
    const span = doc.createElement('span');
    span.className = 'ai-organiser-visually-hidden';
    span.id = id;
    span.textContent = text;
    container.parentElement?.insertBefore(span, container);
    container.setAttribute('aria-labelledby', id);
}

/** The same, for a container whose visible heading is its name: said once, not twice. */
export function nameByHeading(container: HTMLElement, heading: HTMLElement): void {
    heading.id = `ai-organiser-name-${++nameCounter}`;
    container.setAttribute('aria-labelledby', heading.id);
}

/**
 * The buttons under a result are drawn "discard, copy, keep". On a phone the first one is under the thumb and must keep the result:
 * the row is turned round, and discarding, then last, is not red.
 */
export function mainFirstOnPhone(discard: HTMLElement | undefined): void {
    const row = discard?.parentElement;
    if (!Platform.isPhone || !discard || !row) return;
    row.append(...Array.from(row.children).reverse());
    // What setWarning() adds, on this Obsidian and on older ones
    for (const cls of ['mod-warning', 'mod-destructive', 'mod-cta']) discard.removeClass(cls);
}
