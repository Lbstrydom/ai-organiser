import { markJob } from './jobNotice';
import { Notice } from 'obsidian';
import type { Job } from '../../core/jobIcons';
import { logger } from '../../utils/logger';

/** Tell the person what was done, with Undo (and Next on the page). The notice stays long enough to use. */
export function doneNotice(text: string, undo: (() => Promise<void>) | null, undoLabel: string, next: (() => void) | undefined, nextLabel: string, job?: Job): void {
    const doc = activeDocument;
    const frag = doc.createDocumentFragment();
    const line = doc.createElement('div');
    line.textContent = text;
    const row = doc.createElement('div');
    row.className = 'ai-organiser-filing-notice';
    frag.append(line, row);
    const notice = new Notice(frag, 12000);
    if (job) markJob(line, job);
    const button = (label: string, cls = ''): HTMLButtonElement => { const b = doc.createElement('button'); b.textContent = label; if (cls) b.className = cls; row.appendChild(b); return b; };
    if (undo) {
        const b = button(undoLabel);
        b.addEventListener('click', () => { b.disabled = true; void undo().catch((e: unknown) => logger.error('Filing', 'Undo failed', e)).finally(() => notice.hide()); });
    }
    if (next) {
        const b = button(nextLabel, 'mod-cta');
        b.addEventListener('click', () => { notice.hide(); next(); });
    }
}
