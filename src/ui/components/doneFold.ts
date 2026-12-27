/**
 * The closed "Done (n)" fold at the bottom of a review window: finished items look the same in every one (meetings, captures,
 * hand-backs). The window keeps whether it is open, so a redraw does not close it.
 */
import type { Translations } from '../../i18n/types';

export function drawDoneFold(parent: HTMLElement, t: Translations, count: number, open: boolean, onToggle: (open: boolean) => void): HTMLDetailsElement {
    const fold = parent.createEl('details', { cls: 'ai-organiser-meeting-done' });
    fold.open = open;
    fold.addEventListener('toggle', () => { onToggle(fold.open); });
    fold.createEl('summary', { text: t.meetingPipeline.doneHeading.replace('{count}', String(count)) });
    return fold;
}
