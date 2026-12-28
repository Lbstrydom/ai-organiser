/**
 * Live Preview of a meeting or voice note: the plugin's marker lines, block ids and `[due:: ]` / `[at:: ]` fields are out of the way
 * on every line without the cursor. Decorations only: the note's text is never touched, and copying still gives it as written.
 */
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import type { Range } from '@codemirror/state';
import { editorInfoField, editorLivePreviewField } from 'obsidian';
import { hasMeetingClaim } from '../services/meetingPipeline/meetingClaim';
import { isMarkerLine } from '../utils/diffDisplay';
import { isMeetingFrontmatter, meetingFieldLabel } from './meetingFieldsPostProcessor';

export type HiddenRange =
    /** `whole`: the line holds nothing else, so it may lose its height too. */
    | { kind: 'marker'; from: number; to: number; whole: boolean }
    | { kind: 'block-id'; from: number; to: number }
    | { kind: 'field'; from: number; to: number; label: string };

const FRONTMATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/;
const NOTE_TYPE = /^aio-note-type[ \t]*:[ \t]*["']?(meeting|voice)["']?[ \t]*$/m;
const QUOTE = /^(?:[ \t]*>)*[ \t]*/;
const FENCE = /^(`{3,}|~{3,})/;
const BLOCK_ID = /(?:^|[ \t]+)\^aio-[a-z0-9]{6}[ \t]*$/;
const FIELD = /\[(at|due):: ([^\]\n]+)\]/g;
const CODE_SPAN = /(`+)[\s\S]*?\1/g;

function isMeetingText(text: string): boolean {
    const fm = FRONTMATTER.exec(text)?.[1];
    if (fm === undefined) return false;
    const type = NOTE_TYPE.exec(fm)?.[1];
    return isMeetingFrontmatter({ 'aio-note-type': type }) || hasMeetingClaim(text);
}

/** A line's hidden ranges, as offsets in the note. `body` starts after any quote marks. */
function lineRanges(line: string, start: number, prefix: number): HiddenRange[] {
    const body = line.slice(prefix);
    const trimmed = body.trim();
    // One comment and nothing else: words between two comments stay.
    if (trimmed.startsWith('<!--') && trimmed.indexOf('-->') === trimmed.length - 3 && isMarkerLine(body)) {
        return [{ kind: 'marker', from: start + prefix, to: start + line.length, whole: prefix === 0 }];
    }
    const code = Array.from(line.matchAll(CODE_SPAN), (m) => ({ from: m.index, to: m.index + m[0].length }));
    const inCode = (at: number): boolean => code.some((c) => at >= c.from && at < c.to);
    const out: HiddenRange[] = [];
    for (const m of line.matchAll(FIELD)) {
        if (!inCode(m.index)) out.push({ kind: 'field', from: start + m.index, to: start + m.index + m[0].length, label: meetingFieldLabel(m[1], m[2]) });
    }
    const id = BLOCK_ID.exec(line);
    if (id) out.push({ kind: 'block-id', from: start + id.index, to: start + line.length });
    return out;
}

/**
 * What Live Preview hides of a note, in document order: nothing unless it is a meeting or voice note. `activeLines` (1-based) are shown
 * as written, and so are the properties and fenced code.
 */
export function meetingHiddenRanges(text: string, activeLines: ReadonlySet<number>): HiddenRange[] {
    if (!isMeetingText(text)) return [];
    const bodyStart = FRONTMATTER.exec(text)?.[0].length ?? 0;
    const out: HiddenRange[] = [];
    let start = 0;
    let fence = '';
    text.split('\n').forEach((line, i) => {
        const at = start;
        start += line.length + 1;
        if (at < bodyStart) return;
        const prefix = QUOTE.exec(line)![0].length;
        const rest = line.slice(prefix);
        const mark = FENCE.exec(rest)?.[1];
        if (fence) {
            if (mark && mark[0] === fence[0] && mark.length >= fence.length && rest.trim() === mark) fence = '';
            return;
        }
        if (mark) { fence = mark; return; }
        if (!activeLines.has(i + 1)) out.push(...lineRanges(line, at, prefix));
    });
    return out;
}

class FieldLabel extends WidgetType {
    constructor(private readonly label: string) { super(); }
    eq(other: WidgetType): boolean { return other instanceof FieldLabel && other.label === this.label; }
    toDOM(view: EditorView): HTMLElement {
        const span = view.dom.ownerDocument.createElement('span');
        span.className = 'ai-organiser-meeting-field';
        span.textContent = this.label;
        return span;
    }
    // A click on the label puts the cursor there, which shows the line as written.
    ignoreEvent(): boolean { return false; }
}

const markerLine = Decoration.line({ class: 'ai-organiser-meeting-marker-line' });
const nothing = Decoration.replace({});

/**
 * The lines the cursor or a selection touches, while the editor has the focus and the person has been in the note: a note that opens
 * with its cursor on a mark does not show it.
 */
function activeLines(view: EditorView, touched: boolean): Set<number> {
    const lines = new Set<number>();
    if (!touched || !view.hasFocus) return lines;
    for (const r of view.state.selection.ranges) {
        const last = view.state.doc.lineAt(r.to).number;
        for (let n = view.state.doc.lineAt(r.from).number; n <= last; n++) lines.add(n);
    }
    return lines;
}

function build(view: EditorView, touched: boolean): DecorationSet {
    const doc = view.state.doc;
    // Cheap first: only Live Preview, and only a note that opens with properties, is read at all.
    if (view.state.field(editorLivePreviewField, false) !== true || doc.line(1).text.trim() !== '---') return Decoration.none;
    const decorations: Range<Decoration>[] = [];
    for (const r of meetingHiddenRanges(doc.toString(), activeLines(view, touched))) {
        if (!view.visibleRanges.some((v) => r.from <= v.to && r.to >= v.from)) continue;
        if (r.kind === 'marker' && r.whole) decorations.push(markerLine.range(doc.lineAt(r.from).from));
        const deco = r.kind === 'field' ? Decoration.replace({ widget: new FieldLabel(r.label) }) : nothing;
        decorations.push(deco.range(r.from, r.to));
    }
    return Decoration.set(decorations, true);
}

export function meetingLivePreviewExtension() {
    return ViewPlugin.fromClass(
        class {
            decorations: DecorationSet;
            /** The person has clicked, moved or typed in this note */
            private touched = false;
            private path: string | undefined;
            constructor(view: EditorView) { this.path = view.state.field(editorInfoField, false)?.file?.path; this.decorations = build(view, false); }
            update(u: ViewUpdate): void {
                const path = u.state.field(editorInfoField, false)?.file?.path;
                // A tab keeps its editor when another note is opened in it
                if (path !== this.path) { this.path = path; this.touched = false; }
                else if (u.transactions.some((tr) => tr.isUserEvent('select') || tr.isUserEvent('input') || tr.isUserEvent('delete'))) this.touched = true;
                const modeChanged = u.startState.field(editorLivePreviewField, false) !== u.state.field(editorLivePreviewField, false);
                if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || modeChanged) this.decorations = build(u.view, this.touched);
            }
        },
        { decorations: (v) => v.decorations },
    );
}
