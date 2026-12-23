/**
 * A changed note shown as a result: what may be the person's own and goes, short lists of what is new, changed and gone, and the new note
 * itself. Display only; the caller owns the buttons and the write.
 */
import { MarkdownRenderer, type App, type Component } from 'obsidian';
import type { Translations } from '../../i18n/types';
import { changeResult } from '../../utils/changeResult';
import type { DiffLine } from '../../utils/mermaidDiff';
import { bodyOf } from '../../utils/frontmatterBlock';
import { logger } from '../../utils/logger';
import { plural } from '../../utils/plural';

const SHORT = 8;
const LONG = 200;
const NOTE_TITLE = 'ai-organiser-result-note-title';

export interface ResultOptions {
    /** How often the app wrote each line of the note as it is now; null when that is not known */
    own: ReadonlyMap<string, number> | null;
    /** The note, for its links */
    path: string;
}

/** The note without its properties; pictures and embedded files as links, the plugin's fields in words, no ids */
function forReading(text: string, due: (d: string) => string): string {
    return bodyOf(text)
        .replace(/!(\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\))/g, '$1')
        .replace(/\[due:: ([^\]\n]*)\]/g, (_all, d: string) => `(${due(d.trim())})`)
        .replace(/ ?\[at:: [^\]\n]*\]/g, '')
        .replace(/ \^aio-\w+(?=\s*$)/gm, '');
}

export function drawChangeResult(el: HTMLElement, app: App, component: Component, diff: readonly DiffLine[], newContent: string, o: ResultOptions, t: Translations['modals']['reviewEdits']): void {
    const due = (d: string): string => (d === 'needed' ? t.resultDueNeeded : t.resultDue.replace('{date}', () => d));
    const r = changeResult(diff, o.own, { due, done: t.resultDone, open: t.resultOpen });
    const list = (title: string, lines: readonly string[], most: number, cls = ''): void => {
        if (lines.length === 0) return;
        const box = el.createDiv({ cls: `ai-organiser-result-part ${cls}`.trim() });
        box.createEl('h3', { text: `${title} (${lines.length})` });
        const ul = box.createEl('ul');
        for (const text of lines.slice(0, most)) ul.createEl('li', { text });
        if (lines.length > most) box.createEl('p', { cls: 'setting-item-description', text: t.resultMore.replace('{count}', String(lines.length - most)) });
    };
    // First what the person could lose
    if (r.yours === null) {
        if (r.gone.length + r.changed.length > 0) el.createEl('p', { cls: 'ai-organiser-result-warning', text: t.resultUnknown });
    } else if (r.yours.length > 0) {
        el.createEl('p', { cls: 'ai-organiser-result-warning', text: plural(t.resultYoursSays, r.yours.length) });
        list(t.resultYours, r.yours, LONG, 'is-yours');
    }
    const long = r.yours === null ? LONG : SHORT;
    list(t.resultGone, r.gone, long);
    list(t.resultChanged, r.changed.map((c) => `${c.from} → ${c.to}`), long);
    list(t.resultAdded, r.added, SHORT);
    if (r.added.length + r.gone.length + r.changed.length + (r.yours?.length ?? 0) === 0) el.createEl('p', { text: t.resultOnlyLooks });

    // Named by its heading: an aria-label would also show as a tooltip
    el.createEl('h3', { text: t.resultNote, attr: { id: NOTE_TITLE } });
    const note = el.createDiv({ cls: 'ai-organiser-result-note ai-organiser-meeting markdown-rendered', attr: { tabindex: '0', role: 'region', 'aria-labelledby': NOTE_TITLE } });
    const text = forReading(newContent, due);
    void MarkdownRenderer.render(app, text, note, o.path, component).catch((e: unknown) => {
        logger.warn('ReviewEdits', 'The new note could not be drawn', e);
        note.empty();
        note.createEl('pre', { text });
    });
}
