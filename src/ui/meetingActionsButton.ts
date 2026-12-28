/**
 * The "Review actions" button next to the actions heading of a meeting or voice note (`## Actions`, `## Next steps` in a brief
 * note, `## Asked of you` in an information meeting's), in Reading view and Live Preview: the way from the note to the window that sends actions to Google Tasks. Where the person has decided, the
 * action's line says what became of it and the button reads "Reviewed". Display only: the note's text is never touched.
 */
import { MINE_HEADING, NOBODY_HEADING, OTHERS_HEADING } from '../services/meetingPipeline/noteHeadings';
import { RangeSetBuilder, StateEffect } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField, MarkdownView, type App, type MarkdownPostProcessorContext } from 'obsidian';
import { actionsHeadingFor, actionsHeadingLine } from '../services/meetingPipeline/meetingActions';
import { isMeetingNote } from '../services/meetingPipeline/meetingClaim';
import type { Job } from '../core/jobIcons';
import { markJob } from './components/jobNotice';
import type { NoteMarks } from '../services/meetingPipeline/actionMarks';
import { lineBlockId, markSpan, type MarkWords } from './meetingActionMarkView';
import type { ActionMarks } from './meetingActionMarks';

/** The heading texts that may hold a note's actions, one per layout. */
const CANDIDATES: ReadonlySet<string> = new Set([...(['classic', 'brief', 'info'] as const).map((l) => actionsHeadingFor(l)), MINE_HEADING, NOBODY_HEADING, OTHERS_HEADING].map((h) => h.replace(/^#+\s*/, '')));

export interface ActionsButtonDeps {
    /** Off (feature off, or a device without the review) shows no button. */
    active: () => boolean;
    label: () => string;
    open: (notePath: string) => void;
    /** Where the actions stand. Absent: no line says anything and the button always reads as `label`. */
    marks?: { cache: ActionMarks; words: () => MarkWords };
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

/** The review button once nothing waits: quiet, with a check, and still the way to the window. */
function showReviewed(button: HTMLButtonElement, label: string): void {
    button.classList.add('is-reviewed');
    button.textContent = label;
    markJob(button, 'reviewed');
}

/** Reading view: the lines of one section say what became of their action. */
function markLines(el: HTMLElement, lineStart: number, text: string, marks: NoteMarks, words: MarkWords): void {
    const lines = text.split(/\r?\n/);
    for (const li of Array.from(el.querySelectorAll<HTMLElement>('li.task-list-item'))) {
        const line = lines[lineStart + Number(li.dataset.line)];
        const span = line === undefined ? null : markSpan(el.ownerDocument, line, marks, words);
        if (!span) continue;
        // At the end of the action's first line: a loose list wraps it in a paragraph, and more lines follow a line break
        const box = li.querySelector(':scope > p') ?? li;
        box.insertBefore(span, box.querySelector(':scope > br, :scope > ul, :scope > ol'));
    }
}

export function meetingActionsButtonPostProcessor(deps: ActionsButtonDeps) {
    return (el: HTMLElement, ctx: MarkdownPostProcessorContext): void | Promise<void> => {
        if (!deps.active()) return;
        const tasks = deps.marks && el.querySelector('li.task-list-item') ? ctx.getSectionInfo(el) : null;
        // An embedded section hands over its own text only: it is not the note, and must not speak for it
        const marking = tasks && deps.marks && isMeetingNote(tasks.text) !== null
            ? deps.marks.cache.load(ctx.sourcePath, tasks.text).then((marks) => { if (marks) markLines(el, tasks.lineStart, tasks.text, marks, deps.marks!.words()); })
            : undefined;
        const heading = headingButtons(el, ctx);
        return marking && heading ? Promise.all([marking, heading]).then(() => undefined) : marking ?? heading;
    };

    function headingButtons(el: HTMLElement, ctx: MarkdownPostProcessorContext): void | Promise<void> {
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
        const review = makeButton(el.ownerDocument, deps, () => ctx.sourcePath, 'reviewActions');
        heading.appendChild(review);
        if (deps.file?.active(ctx.sourcePath)) heading.appendChild(makeButton(el.ownerDocument, deps.file, () => ctx.sourcePath, 'fileNote', 'ai-organiser-meeting-file-button'));
        return deps.marks?.cache.load(ctx.sourcePath, info.text).then((marks) => { if (marks?.reviewed) showReviewed(review, deps.marks!.words().reviewed); });
    }
}

class MarkWidget extends WidgetType {
    constructor(private readonly line: string, private readonly marks: NoteMarks, private readonly words: MarkWords, private readonly state: string) { super(); }
    eq(other: WidgetType): boolean { return other instanceof MarkWidget && other.state === this.state; }
    toDOM(view: EditorView): HTMLElement { return markSpan(view.dom.ownerDocument, this.line, this.marks, this.words)!; }
}

class ReviewButtonWidget extends WidgetType {
    constructor(private readonly deps: ActionsButtonDeps, private readonly filing = false, private readonly reviewed = false) { super(); }
    eq(other: WidgetType): boolean { return other instanceof ReviewButtonWidget && other.filing === this.filing && other.reviewed === this.reviewed; }
    // The path is read at the click, so a renamed note still opens at its own meeting.
    toDOM(view: EditorView): HTMLElement {
        const path = (): string | undefined => view.state.field(editorInfoField, false)?.file?.path;
        if (this.filing && this.deps.file) return makeButton(view.dom.ownerDocument, this.deps.file, path, 'fileNote', 'ai-organiser-meeting-file-button');
        const review = makeButton(view.dom.ownerDocument, this.deps, path, 'reviewActions');
        if (this.reviewed && this.deps.marks) showReviewed(review, this.deps.marks.words().reviewed);
        return review;
    }
    ignoreEvent(): boolean { return true; }
}

export function meetingActionsButtonExtension(deps: ActionsButtonDeps) {
    const build = (view: EditorView): DecorationSet => {
        const builder = new RangeSetBuilder<Decoration>();
        const doc = view.state.doc;
        // Cheap first: only Live Preview, and only a note that opens with properties, is read at all.
        if (deps.active() && view.state.field(editorLivePreviewField, false) === true && doc.line(1).text.trim() === '---') {
            const text = doc.toString();
            const n = reviewButtonLine(text);
            const here = view.state.field(editorInfoField, false)?.file?.path;
            const marks = here && deps.marks && isMeetingNote(text) !== null ? deps.marks.cache.get(here, text) : null;
            const found: Array<{ at: number; side: number; widget: WidgetType }> = [];
            if (n !== null && n <= doc.lines) {
                const at = doc.line(n).to;
                found.push({ at, side: 1, widget: new ReviewButtonWidget(deps, false, marks?.reviewed === true) });
                if (here && deps.file?.active(here)) found.push({ at, side: 2, widget: new ReviewButtonWidget(deps, true) });
            }
            if (marks && marks.lines.size > 0 && deps.marks) {
                const words = deps.marks.words();
                for (let i = 1; i <= doc.lines; i++) {
                    const line = doc.line(i);
                    const id = lineBlockId(line.text);
                    const mark = id === null ? undefined : marks.lines.get(id);
                    // A line edited since the mark was worked out says nothing until it has been looked at again
                    if (mark && line.text.includes(mark.text)) found.push({ at: line.to, side: 1, widget: new MarkWidget(line.text, marks, words, mark.state) });
                }
            }
            for (const f of found.sort((a, b) => a.at - b.at || a.side - b.side)) builder.add(f.at, f.at, Decoration.widget({ widget: f.widget, side: f.side }));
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
