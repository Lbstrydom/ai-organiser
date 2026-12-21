import { startsWithDate } from '../../utils/dateInTitle';
import { listen, nameContainer } from '../utils/domUtils';

export interface SetAsideText { setAside: string; bringBack: string; bringBackNamed: string; showMore: string }
export interface SetAsideRow { path: string; title: string; until: string }

/**
 * Notes set aside until a later day, on the waiting page: a heading with the count, like every other group, then each note with its date and its own Bring back
 * (the date is kept for the others), `limit` rows at a time with Show more beyond. Returns the cleanups of its listeners.
 */
export function drawSetAside(el: HTMLElement, t: SetAsideText, rows: readonly SetAsideRow[], limit: number, on: { back(path: string, done: () => void): void; more(): void }): Array<() => void> {
    const cleanups: Array<() => void> = [];
    const box = el.createDiv({ cls: 'ai-organiser-process-muted' });
    const title = t.setAside.replace('{count}', String(rows.length));
    box.createEl('h4', { text: title });
    const list = box.createEl('ul', { cls: 'ai-organiser-filing-aside' });
    nameContainer(list, title);
    for (const s of rows.slice(0, limit)) {
        const li = list.createEl('li', { cls: 'ai-organiser-filing-aside-row' });
        li.createSpan({ text: startsWithDate(s.title, s.until) ? s.title : `${s.title} · ${s.until}`, cls: 'setting-item-description' });
        const btn = li.createEl('button', { text: t.bringBack, attr: { 'aria-label': t.bringBackNamed.replace('{title}', s.title) } });
        cleanups.push(listen(btn, 'click', () => { btn.disabled = true; on.back(s.path, () => { btn.disabled = false; }); }));
    }
    if (rows.length > limit) {
        const more = box.createEl('button', { text: t.showMore });
        cleanups.push(listen(more, 'click', () => on.more()));
    }
    return cleanups;
}
