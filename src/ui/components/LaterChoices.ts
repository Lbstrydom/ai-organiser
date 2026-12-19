/**
 * The three ways to choose a later day: tomorrow, next week, or a date picked. One component for the filing window, the "Bring back on…"
 * window and the Later button of a waiting-page row, so the choices read and behave the same wherever they are. The caller owns the buttons
 * (a window locks them while it works) and what choosing a day does.
 */
export interface LaterChoicesText { later: string; tomorrow: string; nextWeek: string; pick: string; pickLabel: string; pickConfirm: string }

export interface LaterChoicesOptions {
    text: LaterChoicesText;
    choices: { tomorrow: string; nextWeek: string };
    /** Makes a button the caller tracks (locks, listens, releases) */
    button(parent: HTMLElement, label: string, onClick: () => void, cls?: string): HTMLButtonElement;
    onPick(day: string): void;
    /** The earliest day the date picker offers (a day after today); the writer still refuses anything else */
    min?: string;
}

export function renderLaterChoices(el: HTMLElement, o: LaterChoicesOptions): void {
    const laterRow = el.createDiv({ cls: 'ai-organiser-filing-row' });
    const pickHost = el.createDiv();
    let pickInput: HTMLInputElement | null = null;
    laterRow.createSpan({ text: o.text.later });
    o.button(laterRow, o.text.tomorrow, () => o.onPick(o.choices.tomorrow));
    o.button(laterRow, o.text.nextWeek, () => o.onPick(o.choices.nextWeek));
    o.button(laterRow, o.text.pick, () => {
        // One row, directly under Later: clicking again only brings the focus back to it.
        if (pickInput) { pickInput.focus(); return; }
        pickHost.addClass('ai-organiser-filing-row');
        pickHost.createSpan({ text: o.text.pickLabel });
        const input = pickHost.createEl('input', { type: 'date', attr: { 'aria-label': o.text.pickLabel, ...(o.min ? { min: o.min } : {}) } });
        pickInput = input;
        o.button(pickHost, o.text.pickConfirm, () => { if (input.value) o.onPick(input.value); }, 'mod-cta');
        input.focus();
    });
}
