/**
 * The inbox notes that look like the person's own from this meeting, each with what is in it: one click adds it, one says it is not. Used in the
 * names window and in the documents window. Without such a note it draws nothing. Nothing is read by a provider for it.
 */
import type AIOrganiserPlugin from '../../main';
import { sayBelongs } from '../../commands/meetingJoinCommands';
import { filesNotUsed } from '../../services/meetingPipeline/join/meetingFiles';
import { filesOf } from '../../services/meetingPipeline/join/meetingHold';
import { shownPlaceholders } from '../../services/meetingPipeline/join/placeholderAnswer';
import { embedCount, readPlaceholderText } from '../../services/meetingPipeline/join/placeholderText';
import { describeLlm, recipientName } from '../../services/meetingPipeline/meetingEgress';
import { plural } from '../../utils/plural';
import { logger } from '../../utils/logger';
import { sketchStart } from '../../services/sketch/sketchPage';
import { listen } from '../utils/domUtils';
import { noteSays } from './joinWords';

interface Row { path: string; title: string; says: string }

export class JoinSection {
    private rows: Row[] = [];
    private files: string[] = [];
    private of: string | null = null;
    private turn = 0;
    /** The meeting the rows are of: a look that fails keeps them */
    private shows: string | null = null;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly redraw: () => void, /** Pressing Add; the recipient named beside the button goes along */ private readonly add: (path: string, recipient: string) => void, /** Also says which files of this note are not used yet */ private readonly unused?: { notePath: string; use: () => void }) {}

    /** Looks again for this meeting; draws again only when there is something, or something went. */
    async load(meetingId: string): Promise<void> {
        this.of = meetingId;
        const turn = ++this.turn;
        const rows: Row[] = [];
        let files: string[] = [];
        try {
            for (const p of (await shownPlaceholders(this.plugin)).suggested.filter((x) => x.meetingId === meetingId)) {
                const file = this.plugin.app.vault.getFileByPath(p.path);
                if (!file) continue;
                const { body, tasks, lines } = readPlaceholderText(await this.plugin.app.vault.cachedRead(file));
                rows.push({ path: p.path, title: p.title, says: noteSays(this.plugin.t, { files: embedCount(body), missing: filesOf(this.plugin, file).missing, lines, tasks: tasks.length, by: p.by, sameDay: p.sameDay }) });
            }
            const note = this.unused ? this.plugin.app.vault.getFileByPath(this.unused.notePath) : null;
            if (note) files = await filesNotUsed(this.plugin, note.path, await this.plugin.app.vault.cachedRead(note));
        } catch (e) { logger.warn('MeetingDocs', 'The notes that look like this meeting could not be read', e); if (this.shows === meetingId) return; }
        if (this.turn !== turn) return;
        const changed = JSON.stringify([rows, files]) !== JSON.stringify([this.rows, this.files]);
        this.shows = meetingId;
        this.rows = rows;
        this.files = files;
        if (changed) this.redraw();
    }

    /** Files and handwritten pages the summary would not know of: said before it is made, so a meeting is dealt with once. */
    private drawUnused(el: HTMLElement, cleanups: Array<() => void>): void {
        if (this.files.length === 0) return;
        const t = this.plugin.t.meetingJoin;
        const pages = this.files.filter((f) => sketchStart(f) !== null).length;
        const line = el.createDiv({ cls: 'ai-organiser-meeting-docs-line', attr: { role: 'status' } });
        const what = [[this.files.length - pages, t.unusedFiles], [pages, t.unusedPages]] as const;
        line.createSpan({ text: t.notUsedYet.replace('{what}', () => what.filter(([n]) => n > 0).map(([n, text]) => plural(text, n)).join(t.and)) });
        const b = line.createEl('button', { text: t.useThem, attr: { type: 'button', 'data-ctl': 'use-files' } });
        cleanups.push(listen(b, 'click', () => this.unused?.use()));
    }

    draw(el: HTMLElement, cleanups: Array<() => void>): void {
        this.drawUnused(el, cleanups);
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
