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
const watched = new WeakSet<HTMLElement>();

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

/**
 * Gives every field in a window a name for a screen reader: the name of its setting row, else the text it shows
 * while empty. A field that has a name keeps it. Also covers what the window draws later.
 */
export function keepFieldsNamed(root: HTMLElement): void {
    const run = () => {
        for (const field of Array.from(root.querySelectorAll<HTMLElement>('input, select, textarea'))) {
            if (field.hasAttribute('aria-label') || field.hasAttribute('aria-labelledby') || field.closest('label') || (field as HTMLInputElement).labels?.length) continue;
            const row = field.closest('.setting-item')?.querySelector<HTMLElement>('.setting-item-name');
            if (row?.textContent?.trim()) {
                row.id ||= `ai-organiser-name-${++nameCounter}`;
                field.setAttribute('aria-labelledby', row.id);
                continue;
            }
            const shown = field.getAttribute('placeholder');
            if (shown) nameContainer(field, shown);
        }
    };
    run();
    // Naming adds a hidden line beside the field, never a new field, so this settles at once
    const view = root.ownerDocument?.defaultView;
    if (!view || watched.has(root)) return;
    watched.add(root);
    new view.MutationObserver(run).observe(root, { childList: true, subtree: true });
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

/** Tab goes round inside the window: from its last control it would otherwise leave for the app behind it. */
export function keepTabInside(modalEl: HTMLElement): void {
    modalEl.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return;
        const all = Array.from(modalEl.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]'))
            .filter(el => !el.hidden && !el.hasAttribute('disabled') && el.getAttribute('tabindex') !== '-1');
        if (all.length === 0) return;
        const last = all.length - 1;
        const at = all.indexOf(modalEl.ownerDocument.activeElement as HTMLElement);
        if (e.shiftKey ? at !== 0 : at !== last) return;
        e.preventDefault();
        all[e.shiftKey ? last : 0].focus();
    });
}

/**
 * A click beside a window that holds filled-in fields must not close it; Escape, the close button and Cancel still do.
 * Capture on the container runs before Obsidian's own handler on the dimmed background.
 */
export function keepOpenOnOutsideClick(modal: { containerEl?: HTMLElement }): void {
    const container = modal.containerEl;
    if (!container) return;
    container.addEventListener('click', (e) => {
        const target = e.target as HTMLElement | null;
        if (target === container || target?.classList.contains('modal-bg')) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }, true);
}
