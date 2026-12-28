/**
 * Digitisation Commands — Smart Digitisation Feature (Phase 3)
 */
import { actionIcon, actionName } from '../core/actionRegistry';
import { Notice, MarkdownView, TFile, Editor, MarkdownFileInfo, Modal } from 'obsidian';
import AIOrganiserPlugin from '../main';
import { saveResultNote } from '../services/resultNote';
import { logger } from '../utils/logger';
import { VisionService, type DigitiseResult } from '../services/visionService';
import { VisionPreviewModal } from '../ui/modals/VisionPreviewModal';
import { CompressionConfirmModal } from '../ui/modals/CompressionConfirmModal';
import { ImageProcessorService, type ProcessedImage } from '../services/imageProcessorService';
import { withStoppableProgress } from '../services/progress';
import { detectEmbeddedContent } from '../utils/embeddedContentDetector';
import { ensurePrivacyConsent } from '../services/privacyNotice';
import { holdNote, type NoteTarget } from '../services/noteEdit/applyNoteEdit';
import { writtenIn } from '../ui/resultWindow';

export function registerDigitisationCommands(plugin: AIOrganiserPlugin) {
    const visionService = new VisionService(plugin);

    // Command: Digitise image
    plugin.addCommand({
        id: 'digitise-image',
        name: actionName(plugin.t, 'digitise-image'),
        icon: actionIcon('digitise-image'),
        editorCallback: async (editor: Editor, ctx: MarkdownView | MarkdownFileInfo) => {
            const view = ctx instanceof MarkdownView ? ctx : null;
            if (!view) return;
            await digitiseImageCommand(plugin, visionService, editor, view);
        }
    });
}

/** The lines (0-based) of the note in `view` that embed `image`. */
export function linesEmbedding(plugin: AIOrganiserPlugin, view: MarkdownView, image: TFile): number[] {
    return detectEmbeddedContent(plugin.app, view.editor.getValue(), view.file || undefined).items
        .filter((item) => item.type === 'image' && item.resolvedFile?.path === image.path)
        .map((item) => item.lineNumber - 1);
}

/**
 * Digitise the image that was right-clicked in the note: that one, whatever else the note embeds. The result is inserted at the
 * cursor, and a right-click on a picture does not always move it, so it goes to the end of the picture's line first.
 */
export async function digitiseClickedImage(plugin: AIOrganiserPlugin, view: MarkdownView, image: TFile): Promise<void> {
    const { editor } = view;
    const lines = linesEmbedding(plugin, view, image);
    const at = editor.getCursor().line;
    if (lines.length > 0) {
        const line = lines.reduce((best, l) => (Math.abs(l - at) < Math.abs(best - at) ? l : best));
        editor.setCursor({ line, ch: editor.getLine(line).length });
    }
    await digitiseImageCommand(plugin, new VisionService(plugin), editor, view, image);
}

/** Digitise a picture that was clicked in the list of files: no note is part of this, so the text goes to a note of its own. */
export function digitisePicture(plugin: AIOrganiserPlugin, image: TFile): Promise<void> {
    return digitiseImages(plugin, new VisionService(plugin), () => Promise.resolve([image]), 'new');
}

/**
 * Main digitise command handler — supports batch processing of multiple images
 */
async function digitiseImageCommand(
    plugin: AIOrganiserPlugin,
    visionService: VisionService,
    editor: Editor,
    view: MarkdownView,
    clicked?: TFile
) {
    // Held before the first wait: the text goes into the note the picture was read in
    await digitiseImages(plugin, visionService, () => (clicked ? Promise.resolve([clicked]) : findTargetImages(plugin, visionService, editor, view)), holdNote(plugin.app, view));
}

/** `into`: the note the text goes to; 'new' makes a note of its own for each picture. */
async function digitiseImages(plugin: AIOrganiserPlugin, visionService: VisionService, targets: () => Promise<TFile[]>, into: NoteTarget | null | 'new'): Promise<void> {
    // Check if provider supports vision
    const canDigitise = visionService.canDigitise();
    if (!canDigitise.supported) {
        new Notice(canDigitise.reason || 'Vision not supported');
        return;
    }

    // Find target image(s) FIRST — no point asking for privacy consent if
    // there's nothing to digitise (persona round 7 error-audit P2: Maya was
    // shown a privacy dialog on an empty note, only to be told "no image
    // found" after approving).
    const imageFiles = await targets();
    if (imageFiles.length === 0) {
        new Notice(plugin.t.digitisation?.noImageFound || 'No image found to digitise');
        return;
    }

    // Ensure privacy consent for cloud provider (once upfront, only when we
    // actually have work to do)
    const serviceType = plugin.settings.serviceType === 'cloud'
        ? plugin.settings.cloudServiceType
        : plugin.settings.serviceType;
    const proceed = await ensurePrivacyConsent(plugin, serviceType);
    if (!proceed) return;

    // Process each image sequentially
    for (let i = 0; i < imageFiles.length; i++) {
        const progressMsg = imageFiles.length > 1
            ? `Digitising ${i + 1}/${imageFiles.length}: ${imageFiles[i].basename}...`
            : (plugin.t.digitisation?.digitising || 'Digitising image...');
        if (!await digitiseSingleImage(plugin, visionService, imageFiles[i], progressMsg, into)) return; // stopped: no next picture
    }
}

/**
 * Process a single image: VLM call (busy), preview (interactive), optional compression
 */
async function digitiseSingleImage(
    plugin: AIOrganiserPlugin,
    visionService: VisionService,
    imageFile: TFile,
    progressMsg: string,
    into: NoteTarget | null | 'new'
): Promise<boolean> {
    type Phase = 'processing' | 'extracting' | 'raw';
    const tp = plugin.t.progress;

    // VLM call wrapped in reporter — persistent phase label replaces the
    // silent status-bar-only previous UX. Preview modal + compression still
    // run OUTSIDE the reporter so the user's decisions aren't rushed.
    const r = await withStoppableProgress<Awaited<ReturnType<typeof visionService.digitiseWithImage>>, Phase>(
        {
            plugin,
            initialPhase: { key: 'processing', params: { name: imageFile.basename, current: 1, total: 1 } },
            resolvePhase: (p) => {
                if (p.key === 'raw' && typeof p.params?.text === 'string') return p.params.text;
                if (p.key === 'processing') {
                    const tmpl = tp.digitisation.processing;
                    return Object.entries(p.params || {}).reduce(
                        (acc, [k, v]) => acc.replace(`{${k}}`, String(v)),
                        tmpl,
                    );
                }
                return tp.digitisation.extracting;
            },
        },
        async (reporter) => {
            // Single-image path — use the legacy progressMsg as the initial
            // phase text so callers that pass contextual info keep it.
            if (progressMsg) reporter.setPhase({ key: 'raw', params: { text: progressMsg } });
            return visionService.digitiseWithImage(imageFile, { signal: reporter.signal });
        },
    );
    if (!r.ok) return r.error !== 'cancelled';

    const { result, processedImage } = r.value;
    const imageDataUrl = await loadImageDataUrl(plugin.app, imageFile);
    const saveAsNote = into === 'new' ? (text: string) => saveResultNote(plugin, imageFile, plugin.t.messages.pictureNoteName.replace('{name}', () => imageFile.basename), text) : undefined;
    const target = into === 'new' ? null : into;
    const action = await showVisionPreview(plugin, result, imageDataUrl, target, saveAsNote);

    if (action === 'insert' && !saveAsNote) {
        const said = plugin.t.digitisation.inserted;
        new Notice(target ? writtenIn(plugin, target, said) : said);
    } else if (action === 'copy') {
        new Notice(plugin.t.digitisation?.copied || 'Copied to clipboard');
    }

    if (action !== 'discard' && shouldOfferCompression(plugin, imageFile, processedImage)) {
        await offerImageCompression(plugin, imageFile, processedImage);
    }
    return true;
}

/**
 * Promise-wrap VisionPreviewModal for deterministic chaining
 */
function showVisionPreview(
    plugin: AIOrganiserPlugin,
    result: DigitiseResult,
    imageDataUrl: string,
    into: NoteTarget | null,
    saveAsNote?: (text: string) => Promise<boolean>
): Promise<'insert' | 'copy' | 'discard'> {
    return new Promise(resolve => {
        new VisionPreviewModal(plugin, result, imageDataUrl, into, resolve, saveAsNote).open();
    });
}

/**
 * Determine if image compression offer should be shown (image-scoped; audio uses postRecordingStorage).
 */
export function shouldOfferCompression(
    plugin: AIOrganiserPlugin,
    file: TFile,
    processed: ProcessedImage
): boolean {
    const setting = plugin.settings.offerMediaCompression;
    if (setting === 'never') return false;

    // Only offer if there's meaningful savings (>10%)
    if (processed.originalSizeBytes > 0) {
        const savingsPercent = 1 - (processed.processedSizeBytes / processed.originalSizeBytes);
        if (savingsPercent < 0.1) return false;
    }

    // Must have replacement blob available
    if (!processed.replacementBlob) return false;

    if (setting === 'always') return true;
    // 'large-files'
    return file.stat.size > plugin.settings.mediaCompressionThreshold;
}

/**
 * Show compression confirm modal and perform replacement if user accepts
 */
async function offerImageCompression(
    plugin: AIOrganiserPlugin,
    imageFile: TFile,
    processedImage: ProcessedImage
): Promise<void> {
    const modal = new CompressionConfirmModal(
        plugin,
        processedImage.originalSizeBytes,
        processedImage.processedSizeBytes,
        imageFile.name,
        processedImage.wasConverted
    );
    modal.open();
    const choice = await modal.waitForChoice();

    if (choice.action !== 'keep-compressed' || !processedImage.replacementBlob) return;

    try {
        const imageProcessor = new ImageProcessorService(plugin.app);
        const replaceResult = await imageProcessor.replaceOriginal(
            imageFile, processedImage.replacementBlob, processedImage.mediaType
        );
        const t = plugin.t.compression;
        const msg = replaceResult.backlinksMigrated > 0
            ? `${t?.replaceSuccess || 'File replaced'} (${(t?.backlinksMigrated || '{n} backlinks updated').replace('{n}', String(replaceResult.backlinksMigrated))})`
            : t?.replaceSuccess || 'File replaced successfully';
        new Notice(msg);
    } catch (err) {
        logger.error('Digitise', 'Replace failed:', err);
        new Notice(plugin.t.compression?.replaceFailed || 'Failed to replace file');
    }
}

/**
 * Find target image(s) to digitise.
 * Priority:
 * 1. Single image in note → auto-select (no picker needed)
 * 2. Multiple images → multi-select picker, with cursor-adjacent image pre-selected
 *
 * NOTE: The cursor-nearest heuristic is intentionally NOT used to auto-select when
 * multiple images are present. Doing so silently ignores other pages — the primary
 * cause of multi-page handwritten notes only producing a single-page extraction.
 * Exported for testability.
 */
export async function findTargetImages(
    plugin: AIOrganiserPlugin,
    visionService: VisionService,
    editor: Editor,
    view: MarkdownView
): Promise<TFile[]> {
    const content = editor.getValue();
    const cursor = editor.getCursor();

    // Detect all images in note
    const detectionResult = detectEmbeddedContent(plugin.app, content, view.file || undefined);
    const images = detectionResult.items.filter(
        item => item.type === 'image' && item.resolvedFile instanceof TFile
    );

    if (images.length === 0) {
        return [];
    }

    if (images.length === 1) {
        const file = images[0].resolvedFile;
        return file instanceof TFile ? [file] : [];
    }

    // Multiple images — show picker so user can select all pages they want.
    // Pre-select whichever image is closest to the cursor as a convenience hint.
    const resolved = images.map(img => img.resolvedFile).filter((f): f is TFile => f instanceof TFile);
    const nearestImage = visionService.findNearestImage(content, cursor.line, 3);
    const preSelected = (nearestImage?.resolvedFile instanceof TFile)
        ? nearestImage.resolvedFile
        : null;
    return await showMultiImagePicker(plugin, resolved, preSelected);
}

/** Max images to auto-select to avoid accidental VLM cost */
const MAX_AUTO_SELECT = 5;

/**
 * Show multi-select picker modal for batch digitisation.
 * @param preSelected - Image to pre-select (cursor-adjacent hint). When null and
 *   the image count is within MAX_AUTO_SELECT, all images are pre-selected so the
 *   user can immediately click Digitise for a full multi-page extraction.
 * Exported for testability.
 */
export async function showMultiImagePicker(
    plugin: AIOrganiserPlugin,
    images: TFile[],
    preSelected: TFile | null = null
): Promise<TFile[]> {
    return new Promise((resolve) => {
        class MultiImagePickerModal extends Modal {
            private readonly selectedSet = new Set<TFile>();
            private confirmed = false;
            private ctaButton!: HTMLButtonElement;

            onOpen() {
                const { contentEl } = this;
                contentEl.empty();
                contentEl.addClass('ai-organiser-multi-image-picker');

                const t = plugin.t.digitisation;

                contentEl.createEl('h2', {
                    text: t?.selectImages || 'Select Images to Digitise'
                });

                // Select All / Deselect All controls
                const controls = contentEl.createEl('div', { cls: 'select-controls' });
                const selectAllBtn = controls.createEl('button', {
                    text: t?.selectAll || 'Select All'
                });
                const deselectAllBtn = controls.createEl('button', {
                    text: t?.deselectAll || 'Deselect All'
                });

                selectAllBtn.onclick = () => {
                    images.forEach(img => this.selectedSet.add(img));
                    this.updateCheckboxes(contentEl);
                };
                deselectAllBtn.onclick = () => {
                    this.selectedSet.clear();
                    this.updateCheckboxes(contentEl);
                };

                // Image list with checkboxes
                const list = contentEl.createEl('div', { cls: 'ai-organiser-image-picker-list' });

                // Default selection: if a cursor-adjacent image was identified, pre-select
                // only that one (user likely wants a specific page). Otherwise pre-select all
                // when within MAX_AUTO_SELECT — common case for photographed multi-page notes.
                if (preSelected) {
                    this.selectedSet.add(preSelected);
                } else if (images.length <= MAX_AUTO_SELECT) {
                    images.forEach(img => this.selectedSet.add(img));
                }

                for (const image of images) {
                    const item = list.createEl('label', { cls: 'ai-organiser-image-picker-item' });
                    const checkbox = item.createEl('input', { type: 'checkbox' });
                    checkbox.checked = this.selectedSet.has(image);
                    checkbox.dataset.path = image.path;
                    checkbox.onchange = () => {
                        if (checkbox.checked) {
                            this.selectedSet.add(image);
                        } else {
                            this.selectedSet.delete(image);
                        }
                        this.updateCta();
                    };
                    const textContainer = item.createEl('span', { cls: 'ai-organiser-image-picker-label' });
                    textContainer.createEl('span', { text: image.basename });
                    textContainer.createEl('small', { text: ` (${image.parent?.path || ''})` });
                }

                // Action buttons
                const buttonContainer = contentEl.createEl('div', { cls: 'modal-button-container' });
                const cancelButton = buttonContainer.createEl('button', {
                    text: plugin.t.common?.cancel || 'Cancel'
                });
                cancelButton.onclick = () => {
                    this.selectedSet.clear();
                    this.close();
                };
                this.ctaButton = buttonContainer.createEl('button', { cls: 'mod-cta' });
                this.updateCta();
                this.ctaButton.onclick = () => {
                    this.confirmed = true;
                    this.close();
                };
            }

            private updateCta() {
                const count = this.selectedSet.size;
                const t = plugin.t.digitisation;
                this.ctaButton.textContent = (t?.digitiseCount || 'Digitise {count} images')
                    .replace('{count}', String(count));
                this.ctaButton.disabled = count === 0;
            }

            private updateCheckboxes(container: HTMLElement) {
                const checkboxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
                checkboxes.forEach(cb => {
                    const img = images.find(i => i.path === cb.dataset.path);
                    cb.checked = img ? this.selectedSet.has(img) : false;
                });
                this.updateCta();
            }

            onClose() {
                const { contentEl } = this;
                contentEl.empty();
                // Only return selections if user explicitly clicked the CTA button
                resolve(this.confirmed ? [...this.selectedSet] : []);
            }
        }

        new MultiImagePickerModal(plugin.app).open();
    });
}

/**
 * Load image as data URL for preview
 */
async function loadImageDataUrl(app: import('obsidian').App, file: TFile): Promise<string> {
    const arrayBuffer = await app.vault.readBinary(file);
    const blob = new Blob([arrayBuffer]);

    // Convert to base64 data URL
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result === 'string') {
                resolve(reader.result);
            } else {
                reject(new Error('Failed to read image as data URL'));
            }
        };
        reader.onerror = () => reject(reader.error ?? new Error('Failed to read image'));
        reader.readAsDataURL(blob);
    });
}
