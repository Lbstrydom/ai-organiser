/**
 * The "Review actions" button next to the `## Actions` heading of a meeting or voice note, in Reading view and Live Preview: the way from
 * the note to the window that sends actions to Google Tasks. Display only: the note's text is never touched.
 */
import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField, type MarkdownPostProcessorContext } from 'obsidian';
import { actionsHeadingLine } from '../services/meetingPipeline/meetingActions';
import { isMeetingNote } from '../services/meetingPipeline/meetingClaim';
import { ACTIONS_HEADING } from '../services/meetingPipeline/meetingNoteFormat';

export interface ActionsButtonDeps {
    /** Off (feature off, or a device without the review) shows no button. */
    active: () => boolean;
    label: () => string;
    open: (notePath: string) => void;
}

const BUTTON_CLASS = 'ai-organiser-meeting-review-button';

function makeButton(doc: Document, deps: ActionsButtonDeps, path: () => string | undefined): HTMLButtonElement {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = BUTTON_CLASS;
    b.textContent = deps.label();
    // Neither the heading's fold toggle nor the editor's cursor takes the click.
    b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const p = path();
        if (p) deps.open(p);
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
        const title = ACTIONS_HEADING.replace(/^#+\s*/, '');
        const heading = Array.from(el.querySelectorAll('h2')).find((h) => h.textContent?.trim() === title);
        if (!heading) return;
        const info = ctx.getSectionInfo(el);
        const line = info ? reviewButtonLine(info.text) : null;
        if (!info || line === null || line - 1 < info.lineStart || line - 1 > info.lineEnd) return;
        heading.appendChild(makeButton(el.ownerDocument, deps, () => ctx.sourcePath));
    };
}

class ReviewButtonWidget extends WidgetType {
    constructor(private readonly deps: ActionsButtonDeps) { super(); }
    eq(): boolean { return true; }
    // The path is read at the click, so a renamed note still opens at its own meeting.
    toDOM(view: EditorView): HTMLElement {
        return makeButton(view.dom.ownerDocument, this.deps, () => view.state.field(editorInfoField, false)?.file?.path);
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
            }
        }
        return builder.finish();
    };
    return ViewPlugin.fromClass(
        class {
            decorations: DecorationSet;
            constructor(view: EditorView) { this.decorations = build(view); }
            update(u: ViewUpdate): void {
                if (u.docChanged || u.startState.field(editorLivePreviewField, false) !== u.state.field(editorLivePreviewField, false)) this.decorations = build(u.view);
            }
        },
        { decorations: (v) => v.decorations },
    );
}
