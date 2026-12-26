import { Notice, setIcon } from 'obsidian';
import { JOB_ICONS, type Job } from '../../core/jobIcons';

/** The job's icon before the words of a heading or a notice. It repeats them, so a screen reader skips it. */
export function markJob(el: HTMLElement | undefined, job: Job): void {
    if (!el?.ownerDocument) return; // not drawn
    const icon = el.ownerDocument.createElement('span');
    icon.className = 'ai-organiser-job-icon';
    icon.setAttribute('aria-hidden', 'true');
    setIcon(icon, JOB_ICONS[job]);
    el.prepend(icon);
}

/** A notice about one job, with its icon. */
export function jobNotice(job: Job, message: string, duration?: number): void {
    markJob(new Notice(message, duration).messageEl, job);
}
