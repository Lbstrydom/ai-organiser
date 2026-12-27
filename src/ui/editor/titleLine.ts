/** One drawn line under a note's title, in Live Preview and in Reading view. Never written into the note. */
import { StateEffect, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField, MarkdownView, type App, type MarkdownPostProcessorContext } from 'obsidian';

/** What to draw for a note; `key` changes when the line does. Null: no line. */
export type TitleLineOf = (path: string) => { key: string; draw: (doc: Document) => HTMLElement } | null;

const TITLE = /^# \S/;

/** 0-based line of the note's title: the first level-1 heading. */
export function titleLine(lines: Iterable<string>): number {
    let n = 0;
    for (const line of lines) { if (TITLE.test(line)) return n; n++; }
    return -1;
}

class LineWidget extends WidgetType {
    constructor(private readonly key: string, private readonly make: (doc: Document) => HTMLElement) { super(); }
    eq(other: WidgetType): boolean { return other instanceof LineWidget && other.key === this.key; }
    toDOM(view: EditorView): HTMLElement { return this.make(view.dom.ownerDocument); }
    ignoreEvent(): boolean { return true; }
}

/** `side`: the order of two lines under one title, lower first. */
export function titleLineHost(of: TitleLineOf, side: number): { extension: Extension; inReading: (el: HTMLElement, ctx: MarkdownPostProcessorContext) => void; redraw: (view: MarkdownView) => void } {
    const redrawn = StateEffect.define<null>();
    const build = (state: EditorState): DecorationSet => {
        const path = state.field(editorInfoField, false)?.file?.path;
        const line = path !== undefined && state.field(editorLivePreviewField, false) === true ? of(path) : null;
        const n = line ? titleLine(state.doc.iterLines()) : -1;
        if (!line || n < 0) return Decoration.none;
        return Decoration.set([Decoration.widget({ widget: new LineWidget(line.key, line.draw), side }).range(state.doc.line(n + 1).to)]);
    };
    return {
        extension: ViewPlugin.fromClass(class {
            decorations: DecorationSet;
            constructor(view: EditorView) { this.decorations = build(view.state); }
            update(u: ViewUpdate): void {
                if (u.docChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(redrawn))) || u.startState.field(editorLivePreviewField, false) !== u.state.field(editorLivePreviewField, false)) this.decorations = build(u.state);
            }
        }, { decorations: (v) => v.decorations }),
        inReading: (el, ctx) => {
            const line = of(ctx.sourcePath);
            const title = line ? el.querySelector('h1') : null;
            const info = title ? ctx.getSectionInfo(el) : null;
            if (!line || !title || !info || info.lineStart !== titleLine(info.text.split('\n'))) return;
            title.insertAdjacentElement('afterend', line.draw(el.ownerDocument));
        },
        redraw: (view) => {
            try { (view.editor as unknown as { cm?: EditorView }).cm?.dispatch({ effects: redrawn.of(null) }); } catch { /* an editor mid-update: its next change draws it */ }
            try { view.previewMode.rerender(true); } catch { /* not in Reading view */ }
        },
    };
}

/** The open Markdown views that show a file */
export const openNotes = (app: App): MarkdownView[] => app.workspace.getLeavesOfType('markdown').flatMap((l) => (l.view instanceof MarkdownView && l.view.file ? [l.view] : []));

/** A button inside a drawn line: neither the title nor the editor's cursor takes the click. */
export function lineButton(doc: Document, text: string, run: () => void): HTMLButtonElement {
    const b = doc.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); run(); });
    return b;
}
