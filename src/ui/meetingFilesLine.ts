/**
 * One quiet line under the title of a meeting note, only while something waits: files added and not used yet, a note that joined and is not in
 * the summary yet, or an inbox note that looks like its own. Drawn in Reading view and Live Preview, never written. What it shows is worked
 * out after the note changed, never while drawing, and nothing is sent or read by a provider for it.
 */
import { StateEffect, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { debounce, editorInfoField, editorLivePreviewField, MarkdownView, Notice, Platform, type MarkdownPostProcessorContext } from 'obsidian';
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
const redraw = StateEffect.define<null>();
const SETTLE_MS = 700;
const TITLE = /^# \S/;

export class MeetingFilesLine {
    private readonly waiting = new Map<string, Waiting>();
    private round = 0;
    private readonly look = debounce(() => { void this.refresh(); }, SETTLE_MS, true);

    constructor(private readonly plugin: AIOrganiserPlugin) {}

    private on(): boolean { return !Platform.isMobile && meetingDocumentsOn(this.plugin.settings) && this.plugin.plaudImport !== null; }

    register(): void {
        const { plugin } = this;
        plugin.registerMarkdownPostProcessor((el, ctx) => this.inReading(el, ctx));
        plugin.registerEditorExtension([this.extension()]);
        const ask = (): void => { if (this.on() || this.waiting.size > 0) this.look(); };
        plugin.registerEvent(plugin.app.workspace.on('file-open', ask));
        plugin.registerEvent(plugin.app.metadataCache.on('resolve', ask));
        plugin.registerEvent(plugin.app.vault.on('delete', ask));
        plugin.app.workspace.onLayoutReady(() => { ask(); whenPicturesSettle(plugin, ask); });
    }

    /** Works out the lines of the open meeting notes; only a changed one is drawn again. */
    private async refresh(): Promise<void> {
        const round = ++this.round;
        const views = this.plugin.app.workspace.getLeavesOfType('markdown').flatMap((l) => (l.view instanceof MarkdownView && l.view.file ? [l.view] : []));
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
            for (const view of changed) {
                try { (view.editor as unknown as { cm?: EditorView }).cm?.dispatch({ effects: redraw.of(null) }); } catch { /* an editor mid-update: its next change draws it */ }
                try { view.previewMode.rerender(true); } catch { /* not in Reading view */ }
            }
        } catch (e) { logger.warn('MeetingDocs', 'What waits for a meeting note could not be worked out', e); }
    }

    private draw(doc: Document, path: string, w: Waiting): HTMLElement {
        const t = this.plugin.t.meetingJoin;
        const line = doc.createElement('span');
        line.className = 'ai-organiser-meeting-files-line';
        const say = (text: string, cls = ''): void => { const s = doc.createElement('span'); s.textContent = text; s.className = cls; line.appendChild(s); };
        const button = (text: string, run: () => void): void => {
            const b = doc.createElement('button');
            b.type = 'button';
            b.textContent = text;
            // Neither the title nor the editor's cursor takes the click
            b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
            b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); run(); });
            line.appendChild(b);
        };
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

    private inReading(el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
        const w = this.waiting.get(ctx.sourcePath);
        const title = w ? el.querySelector('h1') : null;
        const info = title ? ctx.getSectionInfo(el) : null;
        if (!w || !title || !info || info.lineStart !== titleLine(info.text.split('\n'))) return;
        title.insertAdjacentElement('afterend', this.draw(el.ownerDocument, ctx.sourcePath, w));
    }

    private extension(): Extension {
        const build = (state: EditorState): DecorationSet => {
            const path = state.field(editorInfoField, false)?.file?.path;
            const w = path !== undefined && state.field(editorLivePreviewField, false) === true ? this.waiting.get(path) : undefined;
            const n = w ? titleLine(state.doc.iterLines()) : -1;
            if (!w || path === undefined || n < 0) return Decoration.none;
            const draw = (doc: Document): HTMLElement => this.draw(doc, path, w);
            return Decoration.set([Decoration.widget({ widget: new LineWidget(JSON.stringify([path, w]), draw), side: 3 }).range(state.doc.line(n + 1).to)]);
        };
        return ViewPlugin.fromClass(class {
            decorations: DecorationSet;
            constructor(view: EditorView) { this.decorations = build(view.state); }
            update(u: ViewUpdate): void {
                if (u.docChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(redraw))) || u.startState.field(editorLivePreviewField, false) !== u.state.field(editorLivePreviewField, false)) this.decorations = build(u.state);
            }
        }, { decorations: (v) => v.decorations });
    }
}

class LineWidget extends WidgetType {
    constructor(private readonly key: string, private readonly make: (doc: Document) => HTMLElement) { super(); }
    eq(other: WidgetType): boolean { return other instanceof LineWidget && other.key === this.key; }
    toDOM(view: EditorView): HTMLElement { return this.make(view.dom.ownerDocument); }
    ignoreEvent(): boolean { return true; }
}

/** 0-based line of the note's title: the first level-1 heading. */
export function titleLine(lines: Iterable<string>): number {
    let n = 0;
    for (const line of lines) { if (TITLE.test(line)) return n; n++; }
    return -1;
}

