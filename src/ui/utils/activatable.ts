/** Make a non-button element a keyboard-operable button: role, tab stop, Enter and Space. The activation never reaches an enclosing row. */
export function makeActivatable(el: HTMLElement, onActivate: () => void): void {
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    el.addEventListener('click', (e) => {
        e.stopPropagation();
        onActivate();
    });
    el.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        onActivate();
    });
}
