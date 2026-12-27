/**
 * One quiet line under the title of a meeting note, only while something waits: files added and not used yet, a note that joined and is not in
 * the summary yet, or an inbox note that looks like its own. Drawn in Reading view and Live Preview, never written. What it shows is worked
 * out after the note changed, never while drawing, and nothing is sent or read by a provider for it.
 */
import { debounce, Notice, Platform } from 'obsidian';
import { lineButton, openNotes, titleLineHost } from './editor/titleLine';
import type AIOrganiserPlugin from '../main';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { filesNotUsed, leaveFilesOut } from '../services/meetingPipeline/join/meetingFiles';
import { latePages, whenPicturesSettle } from '../services/meetingPipeline/join/latePages';
import { updateWaits } from '../services/meetingPipeline/join/pendingUpdate';
import { shownPlaceholders } from '../services/meetingPipeline/join/placeholderAnswer';
import { isMeetingNote } from '../services/meetingPipeline/meetingClaim';
import { describeLlm, recipientName } from '../services/meetingPipeline/meetingEgress';
import { meetingDocumentsOn } from '../services/plaudImport/plaudGate';
import { plural } from '../utils/plural';
import { logger } from '../utils/logger';
import { openMeetingDocuments } from './modals/MeetingDocumentsModal';

interface Waiting { files: string[]; /** Of these, in no note: they came later */ late: number; update: boolean; notes: Array<{ path: string; title: string }>; reads: string }
const SETTLE_MS = 700;

export class MeetingFilesLine {
    private readonly waiting = new Map<string, Waiting>();
    private round = 0;
    private readonly host = titleLineHost((path) => {
        const w = this.waiting.get(path);
        return w ? { key: JSON.stringify([path, w]), draw: (doc) => this.draw(doc, path, w) } : null;
    }, 3);
    private readonly look = debounce(() => { void this.refresh(); }, SETTLE_MS, true);

    constructor(private readonly plugin: AIOrganiserPlugin) {}

    private on(): boolean { return !Platform.isMobile && meetingDocumentsOn(this.plugin.settings) && this.plugin.plaudImport !== null; }

    register(): void {
        const { plugin } = this;
        plugin.registerMarkdownPostProcessor(this.host.inReading);
        plugin.registerEditorExtension([this.host.extension]);
        const ask = (): void => { if (this.on() || this.waiting.size > 0) this.look(); };
        plugin.registerEvent(plugin.app.workspace.on('file-open', ask));
        plugin.registerEvent(plugin.app.metadataCache.on('resolve', ask));
        plugin.registerEvent(plugin.app.vault.on('delete', ask));
        plugin.app.workspace.onLayoutReady(() => { ask(); whenPicturesSettle(plugin, ask); });
    }

    /** Works out the lines of the open meeting notes; only a changed one is drawn again. */
    private async refresh(): Promise<void> {
        const round = ++this.round;
        const views = openNotes(this.plugin.app);
        try {
            const next = new Map<string, Waiting>();
            if (this.on()) {
                const reads = recipientName(describeLlm(this.plugin.settings));
                let suggested: Awaited<ReturnType<typeof shownPlaceholders>>['suggested'] | null = null;
                for (const view of views) {
                    const path = view.file?.path ?? '';
                    const text = view.editor.getValue();
                    const meeting = next.has(path) ? null : isMeetingNote(text);
                    if (!meeting) continue;
                    suggested ??= (await shownPlaceholders(this.plugin)).suggested;
                    const files = await filesNotUsed(this.plugin, path, text);
                    const came = files.length > 0 ? latePages(this.plugin).get(meeting.meetingId) ?? [] : [];
                    const w: Waiting = { files, late: files.filter((f) => came.includes(f)).length, update: updateWaits(text), notes: suggested.filter((s) => s.meetingId === meeting.meetingId).map(({ path: p, title }) => ({ path: p, title })), reads };
                    if (w.files.length > 0 || w.update || w.notes.length > 0) next.set(path, w);
                }
            }
            // A later look has begun: it saw the newer note
            if (round !== this.round) return;
            const changed = views.filter((v) => { const p = v.file?.path ?? ''; return JSON.stringify(this.waiting.get(p)) !== JSON.stringify(next.get(p)); });
            this.waiting.clear();
            for (const [p, w] of next) this.waiting.set(p, w);
            for (const view of changed) this.host.redraw(view);
        } catch (e) { logger.warn('MeetingDocs', 'What waits for a meeting note could not be worked out', e); }
    }

    private draw(doc: Document, path: string, w: Waiting): HTMLElement {
        const t = this.plugin.t.meetingJoin;
        const line = doc.createElement('span');
        line.className = 'ai-organiser-meeting-files-line';
        const say = (text: string, cls = ''): void => { const s = doc.createElement('span'); s.textContent = text; s.className = cls; line.appendChild(s); };
        const button = (text: string, run: () => void): void => { line.appendChild(lineButton(doc, text, run)); };
        if (w.files.length > 0 || w.update) {
            const added = w.files.length - w.late;
            say([added > 0 ? plural(t.filesAdded, added) : '', w.late > 0 ? plural(t.cameLater, w.late) : ''].filter(Boolean).join(' ') || t.noteAdded);
            button(w.files.length > 0 ? plural(t.useFiles, w.files.length) : t.updateNow, () => openMeetingDocuments(this.plugin, path, { start: w.reads }));
            if (w.files.length > 0) button(t.leaveOut, () => { void this.leave(path, w.files); });
            say(t.readBy.replace('{recipient}', () => w.reads), 'ai-organiser-text-muted');
        }
        for (const note of w.notes) {
            say(t.noteLooks.replace('{title}', () => note.title));
            button(t.look, () => openMeetingDocuments(this.plugin, path));
        }
        return line;
    }

    private async leave(path: string, files: readonly string[]): Promise<void> {
        const done = await leaveFilesOut(this.plugin, path, files);
        if (!done.ok) new Notice(formatGuidance(describeError(this.plugin.t, done.error)), 9000);
        this.look();
    }

}
