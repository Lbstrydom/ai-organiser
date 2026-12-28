/**
 * The "Review actions" button next to the actions heading of a meeting or voice note (`## Actions`, `## Next steps` in a brief
 * note, `## Asked of you` in an information meeting's), in Reading view and Live Preview: the way from the note to the window that sends actions to Google Tasks. Display only: the note's text is never touched.
 */
import { MINE_HEADING, NOBODY_HEADING, OTHERS_HEADING } from '../services/meetingPipeline/noteHeadings';
import { RangeSetBuilder, StateEffect } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField, MarkdownView, type App, type MarkdownPostProcessorContext } from 'obsidian';
import { actionsHeadingFor, actionsHeadingLine } from '../services/meetingPipeline/meetingActions';
import { isMeetingNote } from '../services/meetingPipeline/meetingClaim';
import type { Job } from '../core/jobIcons';
import { markJob } from './components/jobNotice';

/** The heading texts that may hold a note's actions, one per layout. */
const CANDIDATES: ReadonlySet<string> = new Set([...(['classic', 'brief', 'info'] as const).map((l) => actionsHeadingFor(l)), MINE_HEADING, NOBODY_HEADING, OTHERS_HEADING].map((h) => h.replace(/^#+\s*/, '')));

export interface ActionsButtonDeps {
    /** Off (feature off, or a device without the review) shows no button. */
    active: () => boolean;
    label: () => string;
    open: (notePath: string) => void;
    /** Filing on: a second button, "File", while the note sits in an inbox folder. Absent or inactive adds nothing. */
    file?: { active: (notePath: string) => boolean; label: () => string; open: (notePath: string) => void };
}

const BUTTON_CLASS = 'ai-organiser-meeting-review-button';

/** Sent to every open editor when the buttons may have to change: the filing setting was turned on or off, or a note moved. */
const refreshButtons = StateEffect.define<null>();

/** What decides whether the File button is there: the path and whether filing offers it for that path. */
export function fileButtonKey(deps: ActionsButtonDeps, path: string | undefined): string {
    return path !== undefined && deps.file?.active(path) === true ? `file:${path}` : 'none';
}

/**
 * Open notes redraw their buttons now: Live Preview editors get a refresh effect (the extension rebuilds), Reading view previews render again.
 * Without this an open note shows the old buttons until it is closed and opened again.
 */
export function refreshActionButtons(app: App): void {
    for (const leaf of app.workspace.getLeavesOfType('markdown')) {
        const view = leaf.view;
        if (!(view instanceof MarkdownView)) continue;
        try { (view.editor as unknown as { cm?: EditorView } | null)?.cm?.dispatch({ effects: refreshButtons.of(null) }); } catch { /* an editor mid-update: the next change redraws */ }
        try { (view as unknown as { previewMode?: { rerender(full?: boolean): void } }).previewMode?.rerender(true); } catch { /* not in Reading view */ }
    }
}

function makeButton(doc: Document, action: { label: () => string; open: (notePath: string) => void }, path: () => string | undefined, job: Job, extraClass = ''): HTMLButtonElement {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = extraClass ? `${BUTTON_CLASS} ${extraClass}` : BUTTON_CLASS;
    b.textContent = action.label();
    markJob(b, job);
    // Neither the heading's fold toggle nor the editor's cursor takes the click.
    b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const p = path();
        if (p) action.open(p);
    });
    return b;
}

/** 1-based line of the heading that gets the button: a real meeting note with at least one action line; otherwise null. */
export function reviewButtonLine(text: string): number | null {
    return isMeetingNote(text) === null ? null : actionsHeadingLine(text);
}

export function meetingActionsButtonPostProcessor(deps: ActionsButtonDeps) {
    return (el: HTMLElement, ctx: MarkdownPostProcessorContext): void => {
        if (!deps.active()) return;
        // Cheap first: only a section with a level-2 heading that could be an actions heading is read at all.
        const h2s = Array.from(el.querySelectorAll('h2'));
        if (!h2s.some((h) => CANDIDATES.has(h.textContent?.trim() ?? ''))) return;
        const info = ctx.getSectionInfo(el);
        if (!info) return;
        // The note's own layout says which of them holds its actions.
        const line = reviewButtonLine(info.text);
        // The heading the button belongs to, as the note itself has it: the only section, or the first actions area
        const title = line === null ? '' : (info.text.split(/\r?\n/)[line - 1] ?? '').replace(/^#+\s*/, '').trim();
        const heading = h2s.find((h) => h.textContent?.trim() === title);
        if (!heading || line === null || line - 1 < info.lineStart || line - 1 > info.lineEnd) return;
        heading.appendChild(makeButton(el.ownerDocument, deps, () => ctx.sourcePath, 'reviewActions'));
        if (deps.file?.active(ctx.sourcePath)) heading.appendChild(makeButton(el.ownerDocument, deps.file, () => ctx.sourcePath, 'fileNote', 'ai-organiser-meeting-file-button'));
    };
}

class ReviewButtonWidget extends WidgetType {
    constructor(private readonly deps: ActionsButtonDeps, private readonly filing = false) { super(); }
    eq(other: WidgetType): boolean { return other instanceof ReviewButtonWidget && other.filing === this.filing; }
    // The path is read at the click, so a renamed note still opens at its own meeting.
    toDOM(view: EditorView): HTMLElement {
        const path = (): string | undefined => view.state.field(editorInfoField, false)?.file?.path;
        return this.filing && this.deps.file ? makeButton(view.dom.ownerDocument, this.deps.file, path, 'fileNote', 'ai-organiser-meeting-file-button') : makeButton(view.dom.ownerDocument, this.deps, path, 'reviewActions');
    }
    ignoreEvent(): boolean { return true; }
}

export function meetingActionsButtonExtension(deps: ActionsButtonDeps) {
    const build = (view: EditorView): DecorationSet => {
        const builder = new RangeSetBuilder<Decoration>();
        const doc = view.state.doc;
        // Cheap first: only Live Preview, and only a note that opens with properties, is read at all.
        if (deps.active() && view.state.field(editorLivePreviewField, false) === true && doc.line(1).text.trim() === '---') {
            const n = reviewButtonLine(doc.toString());
            if (n !== null && n <= doc.lines) {
                const at = doc.line(n).to;
                builder.add(at, at, Decoration.widget({ widget: new ReviewButtonWidget(deps), side: 1 }));
                const here = view.state.field(editorInfoField, false)?.file?.path;
                if (here && deps.file?.active(here)) builder.add(at, at, Decoration.widget({ widget: new ReviewButtonWidget(deps, true), side: 2 }));
            }
        }
        return builder.finish();
    };
    return ViewPlugin.fromClass(
        class {
            decorations: DecorationSet;
            private key: string;
            constructor(view: EditorView) { this.decorations = build(view); this.key = this.keyOf(view); }
            private keyOf(view: EditorView): string { return fileButtonKey(deps, view.state.field(editorInfoField, false)?.file?.path); }
            update(u: ViewUpdate): void {
                // The File button also follows the note's path and the filing setting, not only its text and mode.
                const key = this.keyOf(u.view);
                const asked = u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshButtons)));
                if (u.docChanged || asked || key !== this.key || u.startState.field(editorLivePreviewField, false) !== u.state.field(editorLivePreviewField, false)) {
                    this.key = key;
                    this.decorations = build(u.view);
                }
            }
        },
        { decorations: (v) => v.decorations },
    );
}
