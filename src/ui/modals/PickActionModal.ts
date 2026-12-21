import { App, Modal, setIcon } from 'obsidian';
import { listen } from '../utils/domUtils';

/** One thing the person can pick: what it is called, a line on what it does, and what runs. */
export interface PickOption {
    readonly label: string;
    readonly desc: string;
    readonly icon: string;
    readonly run: () => void;
}

/**
 * A short list of related actions behind one menu item ("Share this meeting…", "Add to this meeting…"): one item per job in the menu,
 * the choice one click further. Picking closes the window first, then runs the choice.
 */
export class PickActionModal extends Modal {
    private cleanups: Array<() => void> = [];

    constructor(app: App, private readonly heading: string, private readonly options: readonly PickOption[]) {
        super(app);
    }

    onOpen(): void {
        this.setTitle(this.heading);
        const list = this.contentEl.createEl('ul', { cls: 'ai-organiser-action-rows' });
        for (const o of this.options) {
            const row = list.createEl('li', { cls: 'ai-organiser-action-row' });
            const button = row.createEl('button', { cls: 'ai-organiser-pick-action' });
            setIcon(button.createSpan({ cls: 'ai-organiser-pick-action-icon' }), o.icon);
            const text = button.createSpan({ cls: 'ai-organiser-action-row-text' });
            text.createSpan({ text: o.label, cls: 'ai-organiser-action-row-title' });
            text.createSpan({ text: o.desc, cls: 'setting-item-description' });
            this.cleanups.push(listen(button, 'click', () => { this.close(); o.run(); }));
        }
    }

    onClose(): void {
        for (const c of this.cleanups.splice(0)) c();
        this.contentEl.empty();
    }
}

/** Nothing to pick from: nothing happens. One option: it runs at once. More: the person picks. */
export function pickAndRun(app: App, heading: string, options: readonly PickOption[]): void {
    if (options.length === 1) options[0].run();
    else if (options.length > 1) new PickActionModal(app, heading, options).open();
}
