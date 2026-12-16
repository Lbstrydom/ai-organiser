/** The Obsidian mock with windows and buttons that are drawn. It imports nothing of the plugin, so a `vi.mock` factory can use it. */
import { vi } from 'vitest';

export function domObsidian(real: object): object {
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        constructor(public app: unknown) {}
        setTitle(t: string): void { this.modalEl.setAttribute('data-title', t); }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { if (!this.modalEl.isConnected) return; this.modalEl.remove(); this.onClose(); }
    }
    class ButtonComponent {
        buttonEl = document.createElement('button');
        constructor(parent: HTMLElement) { parent.append(this.buttonEl); }
        setButtonText(t: string): this { this.buttonEl.textContent = t; return this; }
        onClick(fn: () => void): this { this.buttonEl.addEventListener('click', fn); return this; }
        setCta(): this { return this; }
        setDisabled(d: boolean): this { this.buttonEl.disabled = d; return this; }
    }
    return { ...real, ButtonComponent, requestUrl: vi.fn(), Modal: DomModal, setIcon: vi.fn(), setTooltip: vi.fn() };
}
