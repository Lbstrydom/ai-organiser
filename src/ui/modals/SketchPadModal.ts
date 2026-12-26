/**
 * The sketch pad: a page to write on with a pen, a finger or a mouse. It saves as you go: after each stroke on this device, and into the
 * picture file on closing, on the next page and when the app goes to the background. There is no way out of it that loses what was written.
 */
import { MarkdownView, Modal, Notice, Platform, TFile, setIcon } from 'obsidian';
import { keepFieldsNamed } from '../utils/domUtils';
import AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { withBusyIndicator } from '../../utils/busyIndicator';
import { StrokeManager, type StoredStroke } from '../../services/sketch/strokeManager';
import { strokeKey } from '../../services/sketch/sketchMerge';
import { sketchPages, type SavedPage, type SketchPages, type SketchPlace } from '../../services/sketch/sketchExport';
import type { SketchPage } from '../../services/sketch/sketchDraft';
import { drawPage, drawStroke, PAGE_HEIGHT, PAGE_WIDTH } from '../../services/sketch/sketchRender';
import type { Result } from '../../core/result';
import { VisionService } from '../../services/visionService';
import { holdNote, type NoteTarget } from '../../services/noteEdit/applyNoteEdit';
import { writtenIn } from '../resultWindow';
import { logger } from '../../utils/logger';

type SketchTool = 'pen' | 'eraser';

/** CSS display size = half backing for retina-quality rendering */
const CANVAS_CSS_WIDTH = PAGE_WIDTH / 2;
const CANVAS_CSS_HEIGHT = PAGE_HEIGHT / 2;
/** At most one write to the device in this time */
const KEEP_MS = 400;
/** The hand lies on the page for a moment after the pen was lifted */
const PALM_MS = 700;
/** A pen that was seen once is there for good: the next pad does not have to learn it again. */
let penSeen = false;

export interface SketchTarget {
    /** The note new pages go into; null for a saved page opened on its own */
    note: string | null;
    place: SketchPlace | null;
    /** A saved page to write on */
    saved?: { page: SketchPage; background: ImageBitmap | null };
}

interface ToolButtonRefs {
    undo?: HTMLButtonElement;
    redo?: HTMLButtonElement;
    pen?: HTMLButtonElement;
    eraser?: HTMLButtonElement;
}

export class SketchPadModal extends Modal {
    private canvasEl!: HTMLCanvasElement;
    private wrapEl!: HTMLElement;
    private ctx!: CanvasRenderingContext2D;
    /** The finished strokes, so that a frame draws only the one under the pen */
    private base!: CanvasRenderingContext2D;
    private repaint = true;
    /** How large the page is shown; a line is as thick on the screen at any size */
    private zoom = 1;
    private readonly pages: SketchPages;
    private page: SketchPage | null;
    private background: ImageBitmap | null;
    private keepTimer: number | null = null;
    /** Written on since the last save */
    private dirty = false;
    /** The last save of this page, under way or done: closing waits for it also when nothing was written since */
    private saving: Promise<Result<SavedPage>> | null = null;
    private penAt = 0;
    private pan: { id: number; x: number; y: number } | null = null;
    private digitise = false;
    /** The note the pad was opened over: read words go there, whatever is in front by the time they are read. */
    private into: NoteTarget | null = null;
    private readonly cleanups: Array<() => void> = [];
    private strokeManager = new StrokeManager();
    private pointerId: number | null = null;
    private activeTool: SketchTool = 'pen';
    private activeColor: string;
    private activeWidth: number;
    private pointerType = '';
    private renderQueued = false;
    private buttonRefs: ToolButtonRefs = {};

    constructor(
        private plugin: AIOrganiserPlugin,
        private target: SketchTarget
    ) {
        super(plugin.app);
        this.pages = sketchPages(plugin);
        this.page = target.saved?.page ?? null;
        this.background = target.saved?.background ?? null;
        if (this.page) { this.strokeManager.load(this.page.strokes); this.inFile = new Set(this.page.strokes.map(strokeKey)); }
        this.activeColor = plugin.settings.sketchDefaultPenColour;
        this.activeWidth = plugin.settings.sketchDefaultPenWidth;
    }

    /** The next sketch starts with the pen of this one. */
    private keepPen(): void {
        this.plugin.settings.sketchDefaultPenColour = this.activeColor;
        this.plugin.settings.sketchDefaultPenWidth = this.activeWidth;
        this.plugin.saveSettings().catch((e) => { logger.warn('Sketch', 'The pen was not kept', e); });
    }

    onOpen(): void {
        keepFieldsNamed(this.contentEl);
        this.into = holdNote(this.app, this.app.workspace.getActiveViewOfType(MarkdownView));
        const t = this.plugin.t.sketch;
        this.contentEl.empty();
        this.contentEl.addClass('ai-organiser-sketch-modal');
        this.modalEl.addClass(Platform.isMobile ? 'ai-organiser-sketch-mobile' : 'ai-organiser-sketch-window');

        const header = this.contentEl.createEl('div', { cls: 'ai-organiser-sketch-toolbar' });
        this.createMainButtons(header);
        this.createStyleButtons(header);

        this.wrapEl = this.contentEl.createEl('div', { cls: 'ai-organiser-sketch-canvas-wrap' });
        this.canvasEl = this.wrapEl.createEl('canvas', { cls: 'ai-organiser-sketch-canvas' });
        this.canvasEl.width = PAGE_WIDTH;
        this.canvasEl.height = PAGE_HEIGHT;
        this.zoom = this.fit();
        this.showAtZoom();
        this.canvasEl.addClass('ai-organiser-touch-none');

        const under = this.contentEl.ownerDocument.createElement('canvas');
        under.width = PAGE_WIDTH;
        under.height = PAGE_HEIGHT;
        const ctx = this.canvasEl.getContext('2d');
        const base = under.getContext('2d');
        if (!ctx || !base) {
            new Notice(t.saveFailed || 'Failed to initialize sketch canvas');
            this.close();
            return;
        }
        this.ctx = ctx;
        this.base = base;
        this.bindPointerEvents();
        const doc = this.contentEl.ownerDocument;
        const hidden = (): void => { if (doc.visibilityState !== 'hidden') return; this.finishStroke(); void this.save(); };
        doc.addEventListener('visibilitychange', hidden);
        this.cleanups.push(() => doc.removeEventListener('visibilitychange', hidden));
        this.render();
    }

    /** Every way out comes here: Done, Escape, a tap outside, the back gesture. */
    onClose(): void {
        this.finishStroke();
        const page = this.snapshot();
        const saving = this.save();
        const digitise = this.digitise;
        for (const c of this.cleanups.splice(0)) c();
        this.contentEl.empty();
        if (!saving && page) this.pages.closed(page.start);
        void saving?.then(async (saved) => {
            if (page) this.pages.closed(page.start);
            if (!saved.ok) { if (page && !this.kept) this.pages.saveLater(page); return; }
            const t = this.plugin.t.sketch;
            // In the note the page is seen at once, and on a phone a notice would lie over the buttons of its header
            if (saved.value.inNote && page?.note === null) new Notice(page.on !== null ? t.savedAt.replace('{path}', () => saved.value.file.path) : t.saved);
            if (digitise || (this.plugin.settings.sketchAutoDigitise && this.target.saved === undefined)) await this.digitiseFile(saved.value.file);
        });
    }

    // ---- keeping what was written ------------------------------------------------------------------------------------------------

    /** The page as it stands now, for the device and for the file. Null: nothing was written yet. */
    private snapshot(): SketchPage | null {
        const had = this.page;
        if (had) this.strokeManager.renew(new Set(had.gone), strokeKey);
        const strokes = this.strokeManager.getStrokes();
        if (!had) {
            if (strokes.length === 0) return null;
            return this.page = { start: this.begun ?? Date.now(), strokes, gone: [], note: this.target.note, picture: null, on: null, embedded: false };
        }
        // What a file holds and the page no longer does was erased, also for the other devices
        const now = new Set(strokes.map(strokeKey));
        this.page = { ...had, strokes, gone: [...new Set([...had.gone, ...[...this.inFile].filter((k) => !now.has(k))])] };
        return this.page;
    }
    /** Whether the device has the last state of the page */
    private kept = true;
    private begun: number | null = null;
    /** Keys of the strokes that a file of this page holds or held */
    private inFile = new Set<string>();

    private changed(): void {
        this.dirty = true;
        this.keepTimer ??= window.setTimeout(() => this.keep(), KEEP_MS);
        this.updateButtonStates();
    }

    private keep(): void {
        if (this.keepTimer !== null) window.clearTimeout(this.keepTimer);
        this.keepTimer = null;
        const page = this.snapshot();
        // No room on the device: the file is the only safe place left
        if (page && !this.pages.drafts.keep(page)) void this.save();
    }

    /** Into the picture and the note. Null: nothing to save. */
    private save(): Promise<Result<SavedPage>> | null {
        if (!this.dirty) return this.saving;
        if (this.keepTimer !== null) window.clearTimeout(this.keepTimer);
        this.keepTimer = null;
        const page = this.snapshot();
        this.dirty = false;
        if (!page) return null;
        if (page.strokes.length === 0 && this.pages.isNew(page)) { this.pages.drafts.letGo(page); return null; }
        this.kept = this.pages.drafts.keep(page);
        // Before it is there: what is erased while it is being written must not come back
        for (const s of page.strokes) this.inFile.add(strokeKey(s));
        this.saving = this.pages.save(page, this.target.place).then((saved) => {
            const t = this.plugin.t.sketch;
            if (saved.ok && saved.value.added.length > 0) this.takeIn(page.start, saved.value.added);
            if (!saved.ok) { this.dirty = true; new Notice(formatGuidance(describeError(this.plugin.t, this.kept ? saved.error : 'sketch-in-memory')), 12_000); }
            else if (!saved.value.inNote) new Notice(t.notInNote.replace('{path}', () => saved.value.file.path), 12_000);
            return saved;
        });
        return this.saving;
    }

    /** Another device wrote on this page as well: its strokes are in the file, and from now on here. */
    private takeIn(start: number, strokes: readonly StoredStroke[]): void {
        new Notice(this.plugin.t.sketch.bothKept, 8000);
        if (this.page?.start !== start) return;
        for (const s of strokes) this.inFile.add(strokeKey(s));
        this.strokeManager.addFromElsewhere(strokes);
        this.repaint = true;
        this.requestRender();
    }

    /** A picture is shown whole, whatever its size. An empty page is shown as it always was. */
    private fit(): number {
        const { clientWidth, clientHeight } = this.wrapEl;
        if (!this.background || clientWidth === 0 || clientHeight === 0) return 1;
        return Math.max(0.1, Math.min(2, clientWidth / (this.background.width / 2), clientHeight / (this.background.height / 2)));
    }

    private showAtZoom(): void {
        this.canvasEl.setCssProps({ '--dynamic-width': `${CANVAS_CSS_WIDTH * this.zoom}px`, '--dynamic-height': `${CANVAS_CSS_HEIGHT * this.zoom}px` });
    }

    private nextPage(): void {
        this.finishStroke();
        if (!this.strokeManager.hasContent() && !this.page) return;
        const page = this.snapshot();
        void this.save()?.then(() => { if (page) this.pages.closed(page.start); });
        this.page = null;
        this.begun = null;
        this.background = null;
        this.zoom = 1;
        this.showAtZoom();
        this.inFile = new Set();
        this.dirty = false;
        this.saving = null;
        this.strokeManager = new StrokeManager();
        this.wrapEl.scrollTo({ left: 0, top: 0 });
        this.repaint = true;
        this.requestRender();
        this.updateButtonStates();
    }

    private createMainButtons(container: HTMLElement): void {
        const t = this.plugin.t.sketch;
        // First what is needed in a call: the next page, and the way back. These two keep their words on a small screen
        if (this.target.note !== null) this.makeButton(container, 'file-plus', t.nextPage, () => this.nextPage(), 'has-words');
        this.makeButton(container, 'check', this.target.note === null ? t.done : t.backToNote, () => this.close(), 'mod-cta has-words');
        this.buttonRefs.undo = this.makeButton(container, 'undo-2', t.undo || 'Undo', () => {
            this.strokeManager.undo();
            this.repaint = true;
            this.requestRender();
            this.changed();
        });
        this.buttonRefs.redo = this.makeButton(container, 'redo-2', t.redo || 'Redo', () => {
            this.strokeManager.redo();
            this.repaint = true;
            this.requestRender();
            this.changed();
        });

        this.buttonRefs.pen = this.makeButton(container, 'pen-tool', t.pen || 'Pen', () => {
            this.activeTool = 'pen';
            this.updateButtonStates();
        });
        this.buttonRefs.eraser = this.makeButton(container, 'eraser', t.eraser || 'Eraser', () => {
            this.activeTool = 'eraser';
            this.updateButtonStates();
        });

        this.makeButton(container, 'trash-2', t.clear || 'Clear', () => {
            this.strokeManager.clear();
            this.repaint = true;
            this.requestRender();
            this.changed();
        });
        this.makeButton(container, 'sparkles', t.doneAndDigitise || 'Done & Digitise', () => { this.digitise = true; this.dirty ||= this.strokeManager.hasContent(); this.close(); });
        this.updateButtonStates();
    }

    private createStyleButtons(container: HTMLElement): void {
        const colorBar = container.createEl('div', { cls: 'ai-organiser-sketch-style-row' });
        // UX-10: extended from 3 → 6 colours so colour-coding workflows
        // (done / question / insight) have the staple palette available.
        const colors = ['#000000', '#2563eb', '#dc2626', '#16a34a', '#ca8a04', '#9333ea'];
        for (const color of colors) {
            const btn = colorBar.createEl('button', { cls: 'ai-organiser-sketch-color ai-organiser-color-swatch' });
            btn.setCssProps({ '--swatch-color': color });
            btn.title = color;
            btn.setAttribute('aria-label', this.plugin.t.sketch.colourNames[color] ?? color);
            if (color.toLowerCase() === this.activeColor.toLowerCase()) {
                btn.addClass('is-active');
            }
            btn.onclick = () => {
                this.activeColor = color;
                this.keepPen();
                this.activeTool = 'pen';
                colorBar.querySelectorAll('.ai-organiser-sketch-color').forEach((el) => el.classList.remove('is-active'));
                btn.classList.add('is-active');
                this.updateButtonStates();
            };
        }

        const widthBar = container.createEl('div', { cls: 'ai-organiser-sketch-style-row' });
        const t2 = this.plugin.t.sketch;
        const widthLabels: Record<number, string> = {
            2: t2.thin || 'Thin',
            3: t2.medium || 'Med',
            5: t2.thick || 'Thick'
        };
        const widths = [2, 3, 5];
        for (const width of widths) {
            const btn = widthBar.createEl('button', {
                cls: 'ai-organiser-sketch-width',
                text: widthLabels[width]
            });
            if (width === this.activeWidth) {
                btn.addClass('is-active');
            }
            btn.onclick = () => {
                this.activeWidth = width;
                this.keepPen();
                this.activeTool = 'pen';
                widthBar.querySelectorAll('.ai-organiser-sketch-width').forEach((el) => el.classList.remove('is-active'));
                btn.classList.add('is-active');
                this.updateButtonStates();
            };
        }
    }

    private makeButton(
        container: HTMLElement,
        icon: string,
        label: string,
        onClick: () => void,
        cls?: string
    ): HTMLButtonElement {
        const btn = container.createEl('button', { cls: `ai-organiser-sketch-btn ${cls || ''}`.trim() });
        const iconEl = btn.createEl('span', { cls: 'ai-organiser-sketch-btn-icon' });
        setIcon(iconEl, icon);
        btn.createEl('span', { text: label, cls: 'ai-organiser-sketch-btn-label' });
        btn.setAttribute('aria-label', label);
        btn.onclick = onClick;
        return btn;
    }

    private updateButtonStates(): void {
        this.buttonRefs.undo?.classList.toggle('is-disabled', !this.strokeManager.canUndo());
        this.buttonRefs.redo?.classList.toggle('is-disabled', !this.strokeManager.canRedo());
        this.buttonRefs.pen?.classList.toggle('is-active', this.activeTool === 'pen');
        this.buttonRefs.eraser?.classList.toggle('is-active', this.activeTool === 'eraser');
    }

    private bindPointerEvents(): void {
        this.canvasEl.addEventListener('pointerdown', this.onPointerDown);
        this.canvasEl.addEventListener('pointermove', this.onPointerMove);
        this.canvasEl.addEventListener('pointerup', this.onPointerUpOrCancel);
        this.canvasEl.addEventListener('pointercancel', this.onPointerUpOrCancel);
        this.canvasEl.addEventListener('pointerleave', this.onPointerUpOrCancel);
    }

    private onPointerDown = (event: PointerEvent): void => {
        if (event.pointerType === 'pen') {
            this.sawPen();
            // The hand came down before the pen: that is no stroke
            if (this.pointerId !== null && this.pointerType === 'touch') { this.strokeManager.cancelCurrentStroke(); this.pointerId = null; this.repaint = true; }
        }
        if (penSeen && event.pointerType === 'touch') {
            // With a pen the finger moves the page, and the hand beside a writing pen does nothing
            event.preventDefault();
            if (this.pointerId === null && this.pan === null && Date.now() - this.penAt > PALM_MS) this.pan = { id: event.pointerId, x: event.clientX, y: event.clientY };
            return;
        }
        if (this.pointerId !== null || (event.pointerType === 'mouse' && event.button !== 0)) return;

        event.preventDefault();
        this.begun ??= Date.now();
        this.pointerId = event.pointerId;
        this.pointerType = event.pointerType;
        this.canvasEl.setPointerCapture?.(event.pointerId);
        const point = this.getCanvasPoint(event);
        if (this.activeTool === 'eraser') this.eraseAt(point);
        else this.strokeManager.startStroke(point.x, point.y, point.pressure, this.activeColor, Math.max(1, Math.min(8, this.activeWidth)) / this.zoom);
        this.requestRender();
        this.updateButtonStates();
    };

    private sawPen(): void {
        this.penAt = Date.now();
        this.pan = null;
        penSeen = true;
    }

    private eraseAt(point: { x: number; y: number }): void {
        if (!this.strokeManager.eraseAt(point.x, point.y, this.activeWidth * 6 / this.zoom)) return;
        this.repaint = true;
        this.changed();
    }

    private onPointerMove = (event: PointerEvent): void => {
        // A pen is known while it is still above the page, before the hand comes down
        if (event.pointerType === 'pen') this.sawPen();
        if (this.pan?.id === event.pointerId) {
            this.wrapEl.scrollLeft -= event.clientX - this.pan.x;
            this.wrapEl.scrollTop -= event.clientY - this.pan.y;
            this.pan = { id: event.pointerId, x: event.clientX, y: event.clientY };
            return;
        }
        if (this.pointerId === null || event.pointerId !== this.pointerId) return;
        if (event.buttons === 0 && event.pointerType !== 'pen') return;
        event.preventDefault();

        const point = this.getCanvasPoint(event);
        if (this.activeTool === 'eraser') this.eraseAt(point);
        else this.strokeManager.addPoint(point.x, point.y, point.pressure);
        this.requestRender();
    };

    private onPointerUpOrCancel = (event: PointerEvent): void => {
        if (this.pan?.id === event.pointerId) { this.pan = null; return; }
        if (this.pointerId === null || event.pointerId !== this.pointerId) return;
        event.preventDefault();
        if (event.pointerType === 'pen') this.penAt = Date.now();
        this.finishStroke();
        this.requestRender();
        this.updateButtonStates();
    };

    private finishStroke(): void {
        this.pointerId = null;
        this.strokeManager.endErase();
        const stroke = this.strokeManager.commitStroke();
        if (!stroke) return;
        if (this.base) drawStroke(this.base, stroke);
        this.changed();
    }

    private getCanvasPoint(event: PointerEvent): { x: number; y: number; pressure: number } {
        const rect = this.canvasEl.getBoundingClientRect();
        const scaleX = this.canvasEl.width / rect.width;
        const scaleY = this.canvasEl.height / rect.height;
        const x = (event.clientX - rect.left) * scaleX;
        const y = (event.clientY - rect.top) * scaleY;
        const pressure = event.pressure && event.pressure > 0 ? event.pressure : 0.5;
        return { x, y, pressure };
    }

    private requestRender(): void {
        if (this.renderQueued) return;
        this.renderQueued = true;
        window.requestAnimationFrame(() => {
            this.renderQueued = false;
            this.render();
        });
    }

    private render(): void {
        if (this.repaint) {
            this.repaint = false;
            drawPage(this.base, this.strokeManager.getStrokes(), this.background);
        }
        this.ctx.drawImage(this.base.canvas, 0, 0);
        const current = this.strokeManager.getCurrentStroke();
        if (current) drawStroke(this.ctx, current, true);
    }

    private async digitiseFile(file: TFile): Promise<void> {
        const { into } = this;
        try {
            await withBusyIndicator(this.plugin, async () => {
                const visionService = new VisionService(this.plugin);
                const digitiseResult = await visionService.digitise(file);
                const imageDataUrl = await this.loadImageDataUrl(file);
                const { VisionPreviewModal } = await import('./VisionPreviewModal');
                new VisionPreviewModal(this.plugin, digitiseResult, imageDataUrl, into, (action) => {
                    if (action === 'insert') {
                        const said = this.plugin.t.digitisation.inserted;
                        new Notice(into ? writtenIn(this.plugin, into, said) : said);
                    } else if (action === 'copy') {
                        new Notice(this.plugin.t.digitisation?.copied || 'Copied to clipboard');
                    }
                }).open();
            }, this.plugin.t.digitisation?.digitising || 'Digitising image...');
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            new Notice(`${this.plugin.t.sketch.readFailed}: ${message}`);
        }
    }

    private async loadImageDataUrl(file: TFile): Promise<string> {
        const arrayBuffer = await this.app.vault.readBinary(file);
        const bytes = new Uint8Array(arrayBuffer);
        let binary = '';
        for (const byte of bytes) {
            binary += String.fromCodePoint(byte);
        }
        return `data:image/png;base64,${btoa(binary)}`;
    }
}
