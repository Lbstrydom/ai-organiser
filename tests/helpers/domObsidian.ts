/** The Obsidian mock with windows and buttons that are drawn. It imports nothing of the plugin, so a `vi.mock` factory can use it. */
import { vi } from 'vitest';

/** The windows that are open, the one in front last. */
export const openWindows: object[] = [];

export function domObsidian(real: object): object {
    class DomModal {
        contentEl = document.createElement('div');
        modalEl = document.createElement('div');
        containerEl = this.modalEl;
        titleEl = document.createElement('h2');
        constructor(public app: unknown) {}
        setTitle(t: string): void { this.modalEl.setAttribute('data-title', t); }
        onOpen(): void { /* the window's own */ }
        onClose(): void { /* the window's own */ }
        open(): void { openWindows.push(this); document.body.append(this.modalEl); this.modalEl.append(this.contentEl); this.onOpen(); }
        close(): void { if (!this.modalEl.isConnected) return; this.modalEl.remove(); openWindows.splice(openWindows.indexOf(this), 1); this.onClose(); }
    }
    class ButtonComponent {
        buttonEl = document.createElement('button');
        constructor(parent: HTMLElement) { parent.append(this.buttonEl); }
        setButtonText(t: string): this { this.buttonEl.textContent = t; return this; }
        onClick(fn: () => void): this { this.buttonEl.addEventListener('click', fn); return this; }
        setClass(c: string): this { this.buttonEl.classList.add(c); return this; }
        setCta(): this { this.buttonEl.classList.add('mod-cta'); return this; }
        setDisabled(d: boolean): this { this.buttonEl.disabled = d; return this; }
    }
    class Component {
        private ends: (() => void)[] = [];
        load(): void { /* nothing to load */ }
        register(fn: () => void): void { this.ends.push(fn); }
        unload(): void { for (const fn of this.ends.splice(0)) fn(); }
    }
    return { ...real, Component, ButtonComponent, requestUrl: vi.fn(), Modal: DomModal, setIcon: vi.fn(), setTooltip: vi.fn() };
}

/** A `Setting` whose fields are real inputs, for windows that are used through their fields. */
export class DomSetting {
    settingEl = document.createElement('div');
    nameEl = document.createElement('span');
    descEl = document.createElement('span');
    constructor(parent: HTMLElement) { parent.append(this.settingEl); this.settingEl.className = 'setting-item'; this.settingEl.append(this.nameEl, this.descEl); }
    setName(t: string): this { this.nameEl.textContent = t; return this; }
    setDesc(t: string): this { this.descEl.textContent = t; return this; }
    setDisabled(d: boolean): this { for (const el of Array.from(this.settingEl.querySelectorAll('button, input'))) (el as HTMLButtonElement).disabled = d; return this; }
    addButton(cb: (c: unknown) => unknown): this {
        const buttonEl = document.createElement('button');
        this.settingEl.append(buttonEl);
        const button = {
            buttonEl,
            setButtonText: (t: string) => { buttonEl.textContent = t; return button; },
            onClick: (fn: () => void) => { buttonEl.addEventListener('click', fn); return button; },
            setCta: () => { buttonEl.classList.add('mod-cta'); return button; },
            setDisabled: (d: boolean) => { buttonEl.disabled = d; return button; },
        };
        cb(button);
        return this;
    }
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
