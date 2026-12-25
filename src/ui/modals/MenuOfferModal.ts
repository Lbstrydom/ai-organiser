/**
 * What the row "…: turn on…" or "…: set up…" of a picture or a PDF opens: what the action needs, and the way there. It runs nothing by
 * itself. When nothing is missing any more it says so, and only the button with the action's own name runs it.
 */
import { ButtonComponent, Modal, Notice, type App } from 'obsidian';
import type { Translations } from '../../i18n/types';
import { logger } from '../../utils/logger';

/** What is missing now, looked up when the window opens. */
export interface OfferState {
    /** The feature that is off, by name. */
    readonly off: string | null;
    /** What the AI needs, in one line; null when it can do it. */
    readonly ai: string | null;
}

export interface MenuOffer {
    /** The row's action, such as "Summarize this PDF". */
    readonly title: string;
    readonly description: string;
    readonly state: () => Promise<OfferState>;
    readonly turnOn: () => void;
    readonly openSettings: () => void;
    readonly run: () => void;
    /** Keeps the row out of the menus from now on; false when that could not be saved. */
    readonly hide: () => Promise<boolean>;
}

export class MenuOfferModal extends Modal {
    private closed = false;

    constructor(app: App, private readonly t: Translations, private readonly offer: MenuOffer) { super(app); }

    onOpen(): void {
        void this.show().catch((e: unknown) => { logger.error('Menu', 'Could not say what an action needs', e); if (!this.closed) this.draw({ off: null, ai: this.t.pluginMenu.offer.unknown }); });
    }

    private async show(): Promise<void> {
        const state = await this.offer.state();
        if (!this.closed) this.draw(state);
    }

    private draw({ off, ai }: OfferState): void {
        const o = this.t.pluginMenu.offer;
        const { contentEl, offer } = this;
        const ready = off === null && ai === null;
        this.setTitle(ready ? offer.title : o.title.replace('{action}', () => offer.title));
        contentEl.empty();
        contentEl.createEl('p', { text: offer.description });
        if (off !== null) contentEl.createEl('p', { text: o.off.replace('{feature}', () => off) });
        if (ai !== null) contentEl.createEl('p', { text: ai });
        if (ready) contentEl.createEl('p', { text: o.ready });

        const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
        const button = (text: string, run: () => void): ButtonComponent => new ButtonComponent(buttons).setButtonText(text).onClick(run);
        const go = (run: () => void) => (): void => { this.close(); run(); };
        if (!ready) button(o.hide, () => { void this.hide(off !== null); });
        button(o.cancel, () => this.close());
        if (ai !== null) button(o.settings, go(offer.openSettings));
        const main = off !== null ? button(o.turnOn, go(offer.turnOn)) : ready ? button(offer.title, go(offer.run)) : null;
        main?.setCta();
    }

    private async hide(off: boolean): Promise<void> {
        const o = this.t.pluginMenu.offer;
        if (!await this.offer.hide()) { new Notice(this.t.features.saveError, 6000); return; }
        this.close();
        new Notice(off ? o.hiddenOff : o.hiddenSetup, 8000);
    }

    onClose(): void {
        this.closed = true;
        this.contentEl.empty();
    }
}
