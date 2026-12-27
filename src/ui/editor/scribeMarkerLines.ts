/**
 * The Scribe import's marker comments in the editor: small, faint and on one line, so they stay out of the way of writing
 * and are still there to be seen. Drawing only; the text is not touched.
 */
import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';

export const SCRIBE_MARKER = /^<!-- \/?aio:scribe\b.*-->\s*$/;
const faint = Decoration.line({ class: 'ai-organiser-scribe-marker' });

function decorate(view: EditorView, active: () => boolean): DecorationSet {
    const builder = new RangeSetBuilder<Decoration>();
    if (!active()) return builder.finish();
    for (const { from, to } of view.visibleRanges) {
        for (let pos = from; pos <= to;) {
            const line = view.state.doc.lineAt(pos);
            if (SCRIBE_MARKER.test(line.text)) builder.add(line.from, line.from, faint);
            pos = line.to + 1;
        }
    }
    return builder.finish();
}

/** `active`: the import switched off later draws nothing, without a reload. */
export const scribeMarkerLines = (active: () => boolean) => ViewPlugin.fromClass(class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
        this.decorations = decorate(view, active);
    }

    update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged) this.decorations = decorate(update.view, active);
    }
}, { decorations: (plugin) => plugin.decorations });
