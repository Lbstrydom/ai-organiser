/**
 * The one row used for "something is waiting for you": a title, an optional detail line and the actions that make sense.
 * The Process view draws every group with it; the hand-back and sweep reviews are meant to use the same component for their
 * item rows (a later step), so an action looks and behaves the same wherever it comes from.
 */
import { listen } from '../utils/domUtils';
import type { Job } from '../../core/jobIcons';
import { markJob } from './jobNotice';

export interface ActionRowButton {
    label: string;
    /** The whole of a short label, for a screen reader and on hover */
    tip?: string;
    /** The job this button does: its icon goes before the word */
    job?: Job;
    /** Only the job's icon, for a sign nearly everyone knows; the label is its tooltip and accessible name */
    iconOnly?: boolean;
    /** The first action is the primary one */
    onClick: () => void;
}

export interface ActionRowOptions {
    title: string;
    detail?: string;
    /** A line saying what the item is waiting on */
    held?: string;
    actions: readonly ActionRowButton[];
    /** More under the detail (a fold of lines, say); returns its own cleanup */
    extra?: (text: HTMLElement) => () => void;
}

/** Draw one row into `list` and return a cleanup that releases its listeners. */
export function renderActionRow(list: HTMLElement, options: ActionRowOptions): () => void {
    const row = list.createEl('li', { cls: 'ai-organiser-action-row' });
    const text = row.createDiv({ cls: 'ai-organiser-action-row-text' });
    text.createDiv({ text: options.title, cls: 'ai-organiser-action-row-title' });
    // A detail of several lines is drawn as separate lines; one without a line break is exactly what it always was.
    if (options.detail) for (const part of options.detail.split('\n')) text.createDiv({ text: part, cls: 'setting-item-description' });
    const extra = options.extra?.(text);
    if (options.held) text.createDiv({ text: options.held, cls: 'setting-item-description ai-organiser-capture-warning' });
    const buttons = row.createDiv({ cls: 'ai-organiser-action-row-buttons' });
    const cleanups: Array<() => void> = [];
    options.actions.forEach((a, i) => {
        const b = buttons.createEl('button', { text: a.iconOnly ? '' : a.label, cls: a.iconOnly ? 'clickable-icon ai-organiser-row-trash' : i === 0 ? 'mod-cta' : '' });
        if (a.job) markJob(b, a.job);
        if (a.tip || a.iconOnly) b.setAttribute('aria-label', a.tip ?? a.label);
        cleanups.push(listen(b, 'click', a.onClick));
    });
    if (extra) cleanups.push(extra);
    return () => { for (const c of cleanups.splice(0)) c(); };
}
