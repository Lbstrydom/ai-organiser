/**
 * "Last met 16 December: Budget sign-off" at the top of a person's note, with "All 7 meetings" folded under it, in Reading view and Live
 * Preview (a post-processor and an editor extension, like the Review actions button). Drawn, never written: the note's text is not touched.
 * One meeting has no second line; none draws nothing. Only for a note inside the people folder, while Raise with… is available.
 */
import { RangeSetBuilder, StateEffect, StateField, type Extension, type Text } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField, MarkdownView, type App, type MarkdownPostProcessorContext } from 'obsidian';
import { titleWithoutDay } from '../utils/dateInTitle';
import { orderMeetings, type MeetingOf } from '../services/rhythm/personMeetings';

export interface MeetingsBlockDeps {
    /** Off, or no people folder set, or the note is not a person's: nothing is drawn. */
    isPerson: (path: string) => boolean;
    meetings: (path: string) => MeetingOf[];
    today: () => string;
    describe: (day: string) => string;
    open: (meetingPath: string) => void;
    text: { lastMet: string; all: string; more: string };
}

const PAGE = 10;
const CLASS = 'ai-organiser-person-meetings';

/** On every drawn block: what it shows. A view is compared by its own blocks, so two panes on one note never take each other's word for it. */
const KEY_ATTR = 'data-ai-key';
/** What each open view was last asked to draw, for a view whose block is not in its page; gone with the view. */
const asked = new WeakMap<object, string>();

/** What the block of this note would show now, as a string; 'none' when it shows nothing, null when the note is no person's. */
export function blockKey(deps: MeetingsBlockDeps, path: string): string | null {
    if (!deps.isPerson(path)) return null;
    const data = blockData(deps.meetings(path), deps.today());
    return data ? JSON.stringify([data.last?.path, data.all.map((m) => [m.path, m.title, m.day])]) : 'none';
}

/** What is drawn for these meetings, or null when there is nothing to draw. */
export function blockData(meetings: readonly MeetingOf[], today: string): { last: MeetingOf | null; all: MeetingOf[] } | null {
    if (meetings.length === 0) return null;
    const { past, rest } = orderMeetings(meetings, today);
    const last = past[0] ?? null;
    // One meeting: no second line. A meeting still to come or without a date never counts as the last time.
    if (last === null && meetings.length < 2) return null;
    return { last, all: [...past, ...rest] };
}

function link(doc: Document, m: MeetingOf, open: (p: string) => void): HTMLElement {
    const a = doc.createElement('a');
    a.className = 'internal-link';
    a.tabIndex = 0;
    a.setAttribute('role', 'link');
    a.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); open(m.path); } });
    a.textContent = titleWithoutDay(m.title, m.day);
    a.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    a.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); open(m.path); });
    return a;
}

export function renderMeetingsBlock(doc: Document, deps: MeetingsBlockDeps, path: string): HTMLElement | null {
    if (!deps.isPerson(path)) return null;
    const data = blockData(deps.meetings(path), deps.today());
    if (!data) return null;
    const root = doc.createElement('div');
    root.className = CLASS;
    root.setAttribute(KEY_ATTR, blockKey(deps, path) ?? 'none');
    if (data.last?.day) {
        const line = doc.createElement('div');
        line.className = `${CLASS}-last`;
        line.append(`${deps.text.lastMet.replace('{date}', deps.describe(data.last.day))} `, link(doc, data.last, deps.open));
        root.append(line);
    }
    if (data.all.length > 1) {
        const fold = doc.createElement('details');
        fold.className = `${CLASS}-all`;
        const summary = doc.createElement('summary');
        summary.textContent = deps.text.all.replace('{n}', String(data.all.length));
        const list = doc.createElement('ul');
        let shown = 0;
        const more = doc.createElement('button');
        more.type = 'button';
        more.textContent = deps.text.more;
        const draw = (): void => {
            for (const m of data.all.slice(shown, shown + PAGE)) {
                const li = doc.createElement('li');
                li.append(m.day ? `${deps.describe(m.day)}: ` : '', link(doc, m, deps.open));
                list.append(li);
            }
            shown = Math.min(data.all.length, shown + PAGE);
            more.hidden = shown >= data.all.length;
        };
        more.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); draw(); });
        draw();
        fold.append(summary, list, more);
        root.append(fold);
    }
    return root;
}

/** Is this the first section after the properties, where a block at the top of a note goes. */
export function isFirstSection(info: { text: string; lineStart: number }): boolean {
    const lines = info.text.split(/\r?\n/);
    let first = 0;
    if (lines[0]?.trim() === '---') { const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---'); first = end === -1 ? 0 : end + 1; }
    while (first < lines.length && lines[first].trim() === '') first++;
    return info.lineStart === first;
}

/** Reading view: the block goes at the top of the first section after the properties. */
export function personMeetingsPostProcessor(deps: MeetingsBlockDeps) {
    return (el: HTMLElement, ctx: MarkdownPostProcessorContext): void => {
        if (!deps.isPerson(ctx.sourcePath)) return;
        const info = ctx.getSectionInfo(el);
        if (!info || !isFirstSection(info)) return;
        const block = renderMeetingsBlock(el.ownerDocument, deps, ctx.sourcePath);
        if (block) el.prepend(block);
    };
}

/** Sent to an editor whose block has to be drawn again. */
const refreshBlock = StateEffect.define<null>();

/**
 * Whether this view's own page shows something other than what is due: a block that is drawn and now should not be (the switch went off, the
 * people folder changed), a block with other data, or none where one is due and none was asked for yet.
 */
function viewNeedsRedraw(view: MarkdownView, key: string | null): boolean {
    const root = (view as unknown as { containerEl?: HTMLElement }).containerEl;
    const blocks = root && typeof root.getElementsByClassName === 'function' ? Array.from(root.getElementsByClassName(CLASS)) : [];
    if (key === null || key === 'none') return blocks.length > 0;
    if (blocks.length > 0) return blocks.some((b) => b.getAttribute(KEY_ATTR) !== key);
    return asked.get(view) !== key;
}

/**
 * Only the open notes of people whose block now shows something else are drawn again: a Reading view that is not one of them is never
 * rerendered (a rerender loses the scroll place and stops audio). Returns how many leaves were redrawn.
 */
export function refreshMeetingBlocksNow(app: App, deps: MeetingsBlockDeps): number {
    let n = 0;
    for (const leaf of app.workspace.getLeavesOfType('markdown')) {
        const view = leaf.view;
        if (!(view instanceof MarkdownView)) continue;
        const path = view.file?.path;
        if (!path) continue;
        let key: string | null;
        try { key = blockKey(deps, path); } catch { continue; }
        if (!viewNeedsRedraw(view, key)) continue;
        n++;
        // Marked as asked only when a redraw really went out: one that failed is tried again by the next refresh.
        let sent = false;
        try { const cm = (view.editor as unknown as { cm?: EditorView } | null)?.cm; if (cm) { cm.dispatch({ effects: refreshBlock.of(null) }); sent = true; } } catch { /* an editor mid-update: the next change redraws */ }
        try { const pm = (view as unknown as { previewMode?: { rerender(full?: boolean): void } }).previewMode; if (pm) { pm.rerender(true); sent = true; } } catch { /* not in Reading view */ }
        if (sent) asked.set(view, key ?? 'none');
    }
    return n;
}

let pending: number | null = null;
/** The same, after a burst of changes has settled. */
export function refreshMeetingBlocks(app: App, deps: MeetingsBlockDeps, wait = 400): void {
    if (pending !== null) window.clearTimeout(pending);
    pending = window.setTimeout(() => { pending = null; refreshMeetingBlocksNow(app, deps); }, wait);
}

class BlockWidget extends WidgetType {
    constructor(private readonly deps: MeetingsBlockDeps, private readonly path: string, private readonly key: string) { super(); }
    eq(other: WidgetType): boolean { return other instanceof BlockWidget && other.key === this.key; }
    toDOM(view: EditorView): HTMLElement {
        return renderMeetingsBlock(view.dom.ownerDocument, this.deps, this.path) ?? view.dom.ownerDocument.createElement('div');
    }
    ignoreEvent(): boolean { return true; }
}

/** The end of the properties; the start of the note when it has none. Null only for properties that never close. */
export function afterProperties(doc: Text): number | null {
    if (doc.lines < 1 || doc.line(1).text.trim() !== '---') return 0;
    for (let i = 2; i <= doc.lines; i++) if (doc.line(i).text.trim() === '---') return doc.line(i).to;
    return null;
}

/** Live Preview: the block sits below the properties. */
export function personMeetingsExtension(deps: MeetingsBlockDeps): Extension {
    const build = (state: EditorView['state']): DecorationSet => {
        const builder = new RangeSetBuilder<Decoration>();
        const path = state.field(editorInfoField, false)?.file?.path;
        if (path && state.field(editorLivePreviewField, false) === true && deps.isPerson(path)) {
            const at = afterProperties(state.doc);
            const data = at === null ? null : blockData(deps.meetings(path), deps.today());
            if (at !== null && data) builder.add(at, at, Decoration.widget({ widget: new BlockWidget(deps, path, JSON.stringify([data.last?.path, data.all.map((m) => [m.path, m.title, m.day])])), side: 1, block: true }));
        }
        return builder.finish();
    };
    return StateField.define<DecorationSet>({
        create: (state) => build(state),
        update: (value, tr) => (tr.docChanged || tr.effects.some((e) => e.is(refreshBlock)) || tr.startState.field(editorLivePreviewField, false) !== tr.state.field(editorLivePreviewField, false) ? build(tr.state) : value),
        provide: (f) => EditorView.decorations.from(f),
    });
}
