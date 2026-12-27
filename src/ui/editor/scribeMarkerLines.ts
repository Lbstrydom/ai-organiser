/**
 * The Scribe import's marker comments in the editor: small, faint and on one line, so they stay out of the way of writing
 * and are still there to be seen. Drawing only; the text is not touched.
 */
import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';

export const SCRIBE_MARKER = /^<!-- \/?aio:scribe\b.*-->\s*$/;
const faint = Decoration.line({ class: 'ai-organiser-scribe-marker' });

function decorate(view: EditorView): DecorationSet {
    const builder = new RangeSetBuilder<Decoration>();
    for (const { from, to } of view.visibleRanges) {
        for (let pos = from; pos <= to;) {
            const line = view.state.doc.lineAt(pos);
            if (SCRIBE_MARKER.test(line.text)) builder.add(line.from, line.from, faint);
            pos = line.to + 1;
        }
    }
    return builder.finish();
}

export const scribeMarkerLines = ViewPlugin.fromClass(class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
        this.decorations = decorate(view);
    }

    update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged) this.decorations = decorate(update.view);
    }
}, { decorations: (plugin) => plugin.decorations });
