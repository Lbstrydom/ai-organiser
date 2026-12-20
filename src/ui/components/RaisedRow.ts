/**
 * What a row says after it was raised: where the matter is now, and the two things that can still be done in this window, Next meeting… and
 * Undo. Said in visible text, never in a tooltip only. The window owns the buttons' meaning; this draws them.
 */
import { renderLaterChoices, type LaterChoicesText } from './LaterChoices';
import { listen } from '../utils/domUtils';

export interface RaisedRowOptions {
    /** "On Anna's agenda, not sent to Google Tasks" */
    status: string;
    undoLabel: string;
    nextLabel: string;
    laterText: LaterChoicesText;
    choices: { tomorrow: string; nextWeek: string };
    min: string;
    /** Whether Next meeting… is offered: only while the person's note has no future date */
    offerNext: boolean;
    onUndo(): void;
    onNext(day: string): void;
}

export interface RaisedRowHandle { setBusy(on: boolean): void; say(text: string): void; hideNext(): void; destroy(): void }

export function renderRaisedRow(host: HTMLElement, o: RaisedRowOptions): RaisedRowHandle {
    const cleanups: Array<() => void> = [];
    const buttons: HTMLButtonElement[] = [];
    const root = host.createDiv({ cls: 'ai-organiser-raised-row' });
    const status = root.createDiv({ cls: 'ai-organiser-raised-status', text: o.status, attr: { role: 'status' } });
    const note = root.createDiv({ cls: 'setting-item-description', attr: { role: 'status', 'aria-live': 'polite' } });
    const actions = root.createDiv({ cls: 'ai-organiser-raised-actions' });
    const make = (parent: HTMLElement, label: string, onClick: () => void, cls = ''): HTMLButtonElement => {
        const b = parent.createEl('button', { text: label, ...(cls ? { cls } : {}) });
        buttons.push(b);
        cleanups.push(listen(b, 'click', onClick));
        return b;
    };
    let nextHost: HTMLElement | null = null;
    let nextButton: HTMLButtonElement | null = null;
    if (o.offerNext) {
        nextButton = make(actions, o.nextLabel, () => {
            if (nextHost) return;
            nextHost = root.createDiv();
            renderLaterChoices(nextHost, { text: o.laterText, choices: o.choices, min: o.min, button: (p, l, c, cls) => make(p, l, c, cls), onPick: (day) => o.onNext(day) });
        });
    }
    make(actions, o.undoLabel, () => o.onUndo());
    return {
        setBusy: (on) => { for (const b of buttons) b.disabled = on; },
        say: (text) => { note.setText(text); },
        hideNext: () => { nextHost?.remove(); nextButton?.remove(); nextHost = null; },
        destroy: () => { for (const c of cleanups.splice(0)) c(); status.remove(); root.remove(); },
    };
}
