/** The Obsidian mock with windows and buttons that are drawn. It imports nothing of the plugin, so a `vi.mock` factory can use it. */
import { vi } from 'vitest';

export function domObsidian(real: object): object {
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        titleEl = document.createElement('h2');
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
        setCta(): this { this.buttonEl.classList.add('mod-cta'); return this; }
        setDisabled(d: boolean): this { this.buttonEl.disabled = d; return this; }
    }
    return { ...real, ButtonComponent, requestUrl: vi.fn(), Modal: DomModal, setIcon: vi.fn(), setTooltip: vi.fn() };
}

/** A `Setting` whose fields are real inputs, for windows that are used through their fields. */
export class DomSetting {
    settingEl = document.createElement('div');
    constructor(parent: HTMLElement) { parent.append(this.settingEl); }
    setName(t: string): this { this.settingEl.append(Object.assign(document.createElement('span'), { textContent: t })); return this; }
    setDesc(t: string): this { return this.setName(t); }
    addText(cb: (c: unknown) => unknown): this {
        const inputEl = document.createElement('input');
        this.settingEl.append(inputEl);
        const text = {
            inputEl,
            getValue: () => inputEl.value,
            setValue: (v: string) => { inputEl.value = v; return text; },
            setPlaceholder: (v: string) => { inputEl.placeholder = v; return text; },
            onChange: (fn: (v: string) => void) => { inputEl.addEventListener('input', () => fn(inputEl.value)); return text; },
        };
        cb(text);
        return this;
    }
    addDropdown(cb: (c: unknown) => unknown): this {
        const selectEl = document.createElement('select');
        this.settingEl.append(selectEl);
        const list = {
            selectEl,
            getValue: () => selectEl.value,
            setValue: (v: string) => { selectEl.value = v; return list; },
            addOption: (value: string, label: string) => { selectEl.append(Object.assign(document.createElement('option'), { value, textContent: label })); return list; },
            onChange: (fn: (v: string) => void) => { selectEl.addEventListener('change', () => fn(selectEl.value)); return list; },
        };
        cb(list);
        return this;
    }
}
