/**
 * The inbox notes that look like the person's own from this meeting, each with what is in it: one click adds it, one says it is not. Used in the
 * names window and in the documents window. Without such a note it draws nothing. Nothing is read by a provider for it.
 */
import type AIOrganiserPlugin from '../../main';
import { sayBelongs } from '../../commands/meetingJoinCommands';
import { shownPlaceholders } from '../../services/meetingPipeline/join/placeholderAnswer';
import { readPlaceholderText } from '../../services/meetingPipeline/join/placeholderText';
import { describeLlm, recipientName } from '../../services/meetingPipeline/meetingEgress';
import { plural } from '../../utils/plural';
import { logger } from '../../utils/logger';
import { listen } from '../utils/domUtils';

interface Row { path: string; title: string; says: string }

export class JoinSection {
    private rows: Row[] = [];
    private of: string | null = null;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly redraw: () => void, /** Pressing Add; the recipient named beside the button goes along */ private readonly add: (path: string, recipient: string) => void) {}

    /** Looks again for this meeting; draws again only when there is something, or something went. */
    async load(meetingId: string): Promise<void> {
        this.of = meetingId;
        const rows: Row[] = [];
        try {
            const t = this.plugin.t.meetingJoin;
            for (const p of (await shownPlaceholders(this.plugin)).suggested.filter((x) => x.meetingId === meetingId)) {
                const file = this.plugin.app.vault.getFileByPath(p.path);
                if (!file) continue;
                const { body, tasks, lines } = readPlaceholderText(await this.plugin.app.vault.cachedRead(file));
                const files = (body.match(/!\[\[|!\[[^\]\n]*\]\(/g) ?? []).length;
                const counts = [[files, t.fileCount], [lines, t.lineCount], [tasks.length, t.taskCount]] as const;
                rows.push({ path: p.path, title: p.title, says: [...counts.filter(([n]) => n > 0).map(([n, text]) => plural(text, n)), p.sameDay ? t.madeSameDay : t.by[p.by]].join(' · ') });
            }
        } catch (e) { logger.warn('MeetingDocs', 'The notes that look like this meeting could not be read', e); }
        if (this.of !== meetingId) return;
        const changed = JSON.stringify(rows) !== JSON.stringify(this.rows);
        this.rows = rows;
        if (changed) this.redraw();
    }

    draw(el: HTMLElement, cleanups: Array<() => void>): void {
        if (this.rows.length === 0) return;
        const t = this.plugin.t.meetingJoin;
        const recipient = recipientName(describeLlm(this.plugin.settings));
        const box = el.createDiv({ cls: 'ai-organiser-meeting-join' });
        box.createEl('h4', { text: this.rows.length > 1 ? t.sectionMany : t.section });
        for (const row of this.rows) {
            const line = box.createDiv({ cls: 'ai-organiser-meeting-docs-line' });
            line.createEl('strong', { text: row.title });
            line.createSpan({ cls: 'ai-organiser-text-muted', text: row.says });
            const button = (text: string, control: string, run: () => void): void => {
                const b = line.createEl('button', { text, attr: { type: 'button', 'data-ctl': `${control}-${row.path}`, 'aria-label': `${text}: ${row.title}` } });
                cleanups.push(listen(b, 'click', run));
            };
            button(t.addAndTrash, 'join', () => this.add(row.path, recipient));
            button(t.notThis, 'not-meeting', () => { void sayBelongs(this.plugin, row.path, false).then(() => (this.of === null ? undefined : this.load(this.of))); });
        }
        box.createEl('p', { cls: 'setting-item-description', text: t.readBy.replace('{recipient}', () => recipient) });
    }
}
