/**
 * "Open from last time" at the top of a meeting note, in Reading view and Live Preview: the same places as "Last met" on a person's note. Drawn,
 * never written. Each drawn block keeps itself up to date and lets go of its listeners when it leaves the page.
 */
import { RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField, MarkdownRenderChild, MarkdownView, type App, type MarkdownPostProcessorContext } from 'obsidian';
import { isMeetingNote } from '../services/meetingPipeline/meetingClaim';
import { afterProperties, isFirstSection } from './personMeetingsBlock';

export interface OpenPointsBlockDeps {
    active: () => boolean;
    /** Draw into the element and keep it up to date; returns its release */
    mount: (host: HTMLElement, path: string, drawn?: () => void) => () => void;
}

const CLASS = 'ai-organiser-open-points';

class BlockChild extends MarkdownRenderChild {
    private release: (() => void) | null = null;
    constructor(el: HTMLElement, private readonly deps: OpenPointsBlockDeps, private readonly path: string) { super(el); }
    onload(): void { this.release = this.deps.mount(this.containerEl, this.path); }
    onunload(): void { this.release?.(); this.release = null; }
}

export function openPointsPostProcessor(deps: OpenPointsBlockDeps) {
    return (el: HTMLElement, ctx: MarkdownPostProcessorContext): void => {
        if (!deps.active()) return;
        const info = ctx.getSectionInfo(el);
        if (!info || isMeetingNote(info.text)?.kind !== 'meeting' || !isFirstSection(info)) return;
        const host = el.ownerDocument.createElement('div');
        host.className = CLASS;
        el.prepend(host);
        ctx.addChild(new BlockChild(host, deps, ctx.sourcePath));
    };
}

const redraw = StateEffect.define<null>();

class BlockWidget extends WidgetType {
    constructor(private readonly deps: OpenPointsBlockDeps, private readonly path: string) { super(); }
    // The block keeps itself up to date, so typing in the note never makes a new one
    eq(other: WidgetType): boolean { return other instanceof BlockWidget && other.path === this.path; }
    toDOM(view: EditorView): HTMLElement {
        const host = view.dom.ownerDocument.createElement('div');
        host.className = CLASS;
        releases.set(host, this.deps.mount(host, this.path, () => view.requestMeasure()));
        return host;
    }
    destroy(dom: HTMLElement): void { releases.get(dom)?.(); releases.delete(dom); }
    ignoreEvent(): boolean { return true; }
}
const releases = new WeakMap<HTMLElement, () => void>();

export function openPointsExtension(deps: OpenPointsBlockDeps): Extension {
    const build = (state: EditorState): DecorationSet => {
        const builder = new RangeSetBuilder<Decoration>();
        const path = state.field(editorInfoField, false)?.file?.path;
        if (path && state.field(editorLivePreviewField, false) === true && deps.active() && state.doc.lines > 1 && state.doc.line(1).text.trim() === '---') {
            const at = afterProperties(state.doc);
            if (at !== null && isMeetingNote(`${state.doc.sliceString(0, at)}\n`)?.kind === 'meeting') builder.add(at, at, Decoration.widget({ widget: new BlockWidget(deps, path), side: 1, block: true }));
        }
        return builder.finish();
    };
    return StateField.define<DecorationSet>({
        create: (state) => build(state),
        update: (value, tr) => (tr.docChanged || tr.effects.some((e) => e.is(redraw)) || tr.startState.field(editorLivePreviewField, false) !== tr.state.field(editorLivePreviewField, false) ? build(tr.state) : value),
        provide: (f) => EditorView.decorations.from(f),
    });
}

/** The switch changed: open notes get the block or lose it. A note whose page is as it should be is left alone. */
export function refreshOpenPoints(app: App, deps: OpenPointsBlockDeps, isMeeting: (path: string) => boolean): void {
    for (const leaf of app.workspace.getLeavesOfType('markdown')) {
        const view = leaf.view;
        if (!(view instanceof MarkdownView) || !view.file) continue;
        const due = deps.active() && isMeeting(view.file.path);
        if (due === (view.containerEl.getElementsByClassName(CLASS).length > 0)) continue;
        try { (view.editor as unknown as { cm?: EditorView } | null)?.cm?.dispatch({ effects: redraw.of(null) }); } catch { /* an editor mid-update: the next change redraws */ }
        try { view.previewMode?.rerender(true); } catch { /* not in Reading view */ }
    }
}
