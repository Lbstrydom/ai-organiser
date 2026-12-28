import { actionIcon, actionName } from '../core/actionRegistry';
import { describeError, formatGuidance } from '../core/friendlyErrors';
import { Editor, MarkdownFileInfo, MarkdownView, Notice, Platform, TFile } from 'obsidian';
import AIOrganiserPlugin from '../main';
import { isFeatureEnabled } from '../services/featureService';
import { sketchPages } from '../services/sketch/sketchExport';
import { watchPages } from '../services/sketch/pageWatch';
import { canWriteOn, isWrittenPage, sketchStart } from '../services/sketch/sketchPage';
import { addHeaderAction } from '../ui/headerAction';
import { addMenuProvider } from '../ui/pluginMenu';
import { SketchPadModal } from '../ui/modals/SketchPadModal';

/** A new page in the note of this view: at the cursor while it is open for writing, else at its end. */
function newPage(plugin: AIOrganiserPlugin, view: MarkdownView): void {
    if (!view.file) { new Notice(plugin.t.messages.openNoteFirst || 'Open a note first'); return; }
    new SketchPadModal(plugin, { note: view.file.path, place: { view, editor: view.editor } }).open();
}

/** A page or a picture to write on. `note`: the note that shows it; what is written on a picture takes its place there. */
async function openPage(plugin: AIOrganiserPlugin, file: TFile, note: string | null): Promise<void> {
    const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
    const opened = await sketchPages(plugin).open(file, note);
    if (!opened.ok) { new Notice(formatGuidance(describeError(plugin.t, opened.error)), 9000); return; }
    new SketchPadModal(plugin, { note, place: view && note !== null && view.file?.path === note ? { view, editor: view.editor } : null, saved: opened.value }).open();
}

/** The pen in the corner of a picture, drawn by the style sheet: this large for a finger */
const CORNER = 44;

/** The picture of a note under this event, and the note whose text shows it. */
function pictureAt(plugin: AIOrganiserPlugin, event: MouseEvent): { file: TFile; note: string | null; corner: boolean } | null {
    const embed = (event.target as HTMLElement | null)?.closest?.('.image-embed');
    const link = embed?.getAttribute('src')?.split(/[#|]/)[0] ?? '';
    if (!embed || !canWriteOn(link)) return null;
    const { metadataCache, workspace } = plugin.app;
    const view = workspace.getLeavesOfType('markdown').map((l) => l.view).find((v): v is MarkdownView => v instanceof MarkdownView && v.containerEl.contains(embed));
    if (!view?.file) return null;
    // A note shown in a note: the picture stands in the text of the inner one
    const inner = embed.parentElement?.closest('.markdown-embed')?.getAttribute('src')?.split(/[#|]/)[0];
    const note = inner ? metadataCache.getFirstLinkpathDest(inner, view.file.path) : view.file;
    const file = metadataCache.getFirstLinkpathDest(link, note?.path ?? view.file.path);
    if (!file) return null;
    const box = embed.getBoundingClientRect();
    return { file, note: note?.path ?? null, corner: event.clientX - box.left <= CORNER && event.clientY - box.top <= CORNER };
}

/** The windows notes are open in */
const documentsOf = (plugin: AIOrganiserPlugin): Document[] => [...new Set([activeDocument, ...plugin.app.workspace.getLeavesOfType('markdown').map((l) => l.view.containerEl.ownerDocument)])];

/** The picture of the last right-click or long press, and the note whose text shows it: Obsidian tells its menu only the picture. */
const lastMenu = new WeakMap<AIOrganiserPlugin, ReturnType<typeof pictureAt>>();

/** The pen in the corner of any picture opens it for writing. A tap elsewhere does what it always did, but for a page of the pad: that one opens by a pen or a finger. */
function openOnTap(plugin: AIOrganiserPlugin): void {
    const wanted = (event: MouseEvent): ReturnType<typeof pictureAt> => {
        if (!isFeatureEnabled(plugin.settings, 'sketch') || event.button !== 0) return null;
        const at = pictureAt(plugin, event);
        const byHand = 'pointerType' in event && (event.pointerType === 'touch' || event.pointerType === 'pen');
        return at && (at.corner || (byHand && sketchStart(at.file.path) !== null)) ? at : null;
    };
    const stop = (event: MouseEvent): void => { event.preventDefault(); event.stopPropagation(); };
    // The editor shows the link instead of the picture as soon as the button goes down
    const listenIn = (doc: Document): void => {
        plugin.registerDomEvent(doc, 'mousedown', (event) => { if (wanted(event)?.corner) stop(event); }, { capture: true });
        plugin.registerDomEvent(doc, 'contextmenu', (event) => { lastMenu.set(plugin, pictureAt(plugin, event)); }, { capture: true });
        plugin.registerDomEvent(doc, 'click', (event) => {
            const at = wanted(event);
            if (!at) return;
            stop(event);
            void openPage(plugin, at.file, at.note);
        }, { capture: true });
    };
    documentsOf(plugin).forEach(listenIn);
    // A note moved to a window of its own
    plugin.registerEvent(plugin.app.workspace.on('window-open', (win) => listenIn(win.doc)));
}

/** The style sheet draws the pens while the pad is on. */
function markBody(plugin: AIOrganiserPlugin): void {
    const mark = (): void => { for (const doc of documentsOf(plugin)) doc.body.toggleClass('ai-organiser-write-on-pictures', isFeatureEnabled(plugin.settings, 'sketch')); };
    plugin.registerEvent(plugin.app.workspace.on('layout-change', mark));
    plugin.register(() => { for (const doc of documentsOf(plugin)) doc.body.removeClass('ai-organiser-write-on-pictures'); });
    plugin.app.workspace.onLayoutReady(mark);
}

export function registerSketchCommands(plugin: AIOrganiserPlugin): void {
    plugin.addCommand({
        id: 'new-sketch',
        name: actionName(plugin.t, 'new-sketch'),
        icon: actionIcon('new-sketch'),
        editorCallback: (editor: Editor, ctx: MarkdownView | MarkdownFileInfo) => {
            const view = ctx instanceof MarkdownView ? ctx : null;
            if (!view) {
                new Notice(plugin.t.messages.openNoteFirst || 'Open a note first');
                return;
            }
            newPage(plugin, view);
        }
    });
    addMenuProvider(plugin, (target) => {
        const file = target.kind === 'file' ? target.file : null;
        if (!file || !canWriteOn(file.path) || !isFeatureEnabled(plugin.settings, 'sketch')) return [];
        const t = plugin.t.sketch;
        // Only a click on the picture in a note is about that note, and it is the note of the click, whatever is open when the item is chosen
        const at = target.kind === 'file' && target.link ? plugin.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path ?? null : null;
        // A note shown in this one: this note does not show the picture itself, so nothing in it changes
        const clicked = lastMenu.get(plugin);
        const holds = at !== null && plugin.app.metadataCache.resolvedLinks[at]?.[file.path] ? at : null;
        const note = at !== null && clicked?.file === file ? clicked.note : holds;
        const run = (): Promise<void> => openPage(plugin, file, note);
        return [{ id: 'open-sketch-page', title: isWrittenPage(file.path) ? t.writeOn : t.writeOnPicture, icon: 'pen-tool', run }];
    });
    // Not the pencil: that is Obsidian's own button for editing, right beside it. One tap from any open note, on a phone or tablet, where the command list is a long way off
    if (Platform.isMobile) addHeaderAction(plugin, { icon: 'pen-tool', title: plugin.t.sketch.writeHere, wants: () => isFeatureEnabled(plugin.settings, 'sketch'), run: (view) => newPage(plugin, view) });
    markBody(plugin);
    watchPages(plugin);
    // Pages that were being written when the app went away
    plugin.app.workspace.onLayoutReady(() => {
        openOnTap(plugin);
        void sketchPages(plugin).finishLeft().then((done) => {
            for (const r of done) new Notice(r.ok ? plugin.t.sketch.recovered.replace('{path}', () => r.value.file.path) : formatGuidance(describeError(plugin.t, r.error)), 12_000);
        });
    });
}
