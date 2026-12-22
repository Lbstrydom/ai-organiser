/**
 * Presentation exporter (TD-SSR-02 Phase 4).
 *
 * Pure export logic extracted from PresentationModeHandler: rich IR→PPTX render
 * with a dom-to-pptx fallback, the transient-anchor file download, and the deck
 * HTML vault write (filename sanitisation + collision-safe path). Takes the deck
 * artifacts + a resolved ExportTheme as inputs; owns NO deck/lifecycle state.
 *
 * The handler keeps the orchestration shell (busy guards, mutationLock, phase,
 * preview/iframe access, user notices) and delegates the actual export here.
 */

import { getPresentationOutputFullPath } from '../../../core/settings';
import type { ModalContext } from '../ChatModeHandler';
import type { ExportTheme } from '../../../services/export/exportTheme';
import type { SlideDeckIr } from '../../../services/presentationIr/slideIr';
import type { TrackerMode } from '../../../services/presentationIr/tracker';
import type { StatusColors } from '../../../services/presentationIr/houseStyleRender';
import type { ResolvedBrandAssets } from '../../../services/export/brand/brandRenderContext';
import { extractDeckTitle } from '../../../services/prompts/presentationChatPrompts';
import { logger } from '../../../utils/logger';
import { assertWritable } from '../../../core/protectedPaths';
import { describeError, formatGuidance } from '../../../core/friendlyErrors';
import type { ActiveTemplate } from '../../../services/slideTemplate/templateProfileService';

export class PresentationExporter {
    /**
     * Build + download a PPTX. Prefers the rich IR path (editable text boxes,
     * tables, notes); falls back to dom-to-pptx (rasterised iframe slides) when
     * the IR is absent or its render yields nothing. Throws on a hard failure
     * so the caller's try/catch surfaces it to the user.
     */
    async exportPptx(opts: {
        html: string;
        deckIr: SlideDeckIr | null;
        theme: ExportTheme;
        allSlides: HTMLElement[];
        ctx: ModalContext;
        /** Pre-resolved brand assets (icons/logo). Threaded into the rich IR
         *  renderer; absent → Lucide-only (unchanged). */
        brandAssets?: ResolvedBrandAssets;
        /** Plan §5.2; absent → 'legacy' (today's output). */
        overflowPolicy?: 'legacy' | 'reflow';
        /** Plan §7.2 house style; absent → no strip / today's status tones. */
        tracker?: TrackerMode;
        statusColors?: StatusColors;
    }): Promise<void> {
        const fileName = sanitizeFileName(extractDeckTitle(opts.html)) + '.pptx';
        const richBuffer = await this.tryRichPptx(opts.deckIr, opts.theme, opts.ctx, opts.brandAssets, opts.overflowPolicy, opts.tracker, opts.statusColors);
        if (richBuffer) {
            this.downloadBuffer(richBuffer, fileName);
            return;
        }
        // Parser returned zero slides (unexpected HTML shape) or no IR — fall
        // back to the legacy DOM-to-pptx path which rasterises the rendered
        // iframe. Loses editability but ships a usable file. (exportToPptx
        // triggers its own browser download.)
        const { exportToPptx } = await import('dom-to-pptx');
        await exportToPptx(opts.allSlides, { fileName });
    }

    /**
     * Build + download a deck inside the user's PowerPoint template (plan D1): the deck is planned onto the confirmed
     * layouts, the drawn content is rendered, and the slides are grafted into the template's own package. Fails closed:
     * any failure throws the template's guidance, and nothing falls back to a deck without the template.
     */
    async exportTemplatePptx(opts: {
        html: string;
        deckIr: SlideDeckIr | null;
        theme: ExportTheme;
        template: ActiveTemplate;
        ctx: ModalContext;
        brandAssets?: ResolvedBrandAssets;
        overflowPolicy?: 'legacy' | 'reflow';
        statusColors?: StatusColors;
    }): Promise<{ notices: number }> {
        const t = opts.ctx.plugin.t;
        const fail = (code: string): Error => new Error(formatGuidance(describeError(t, code)));
        if (!opts.deckIr) throw fail('slide-template-write-failed');
        const { planTemplateSlides } = await import('../../../services/slideTemplate/templateLayoutResolver');
        const { writeTemplatePackage } = await import('../../../services/slideTemplate/templatePackageWriter');
        const { browserXmlPorts } = await import('../../../services/slideTemplate/templateProfileService');
        const { renderDeckToPptx, CONTENT_TOO_LARGE } = await import('../../../services/presentationIr');
        const { profile, inspection, bytes } = opts.template;
        const plan = planTemplateSlides(opts.deckIr, profile, inspection, opts.theme.minFont?.body ?? 0);
        if (!plan.ok) throw fail(plan.error);
        const rendered = await renderDeckToPptx(opts.deckIr, opts.theme, {
            placeholderLabel: t.progress.presentation.slideRenderFailed,
            template: plan.value,
            ...(opts.brandAssets ? { brandAssets: opts.brandAssets } : {}),
            ...(opts.overflowPolicy === 'reflow' ? { overflowPolicy: opts.overflowPolicy } : {}),
            ...(opts.statusColors ? { statusColors: opts.statusColors } : {}),
        });
        if (!rendered.ok || !rendered.value.templatePlan) {
            logger.warn('Presentation', `template PPTX render failed: ${rendered.ok ? 'no plan' : rendered.error}`);
            const [code, at] = rendered.ok ? [] : rendered.error.split(':');
            if (code === CONTENT_TOO_LARGE) throw new Error([...(at ? [t.progress.presentation.templateSlideNumber.replace('{n}', at)] : []), fail(code).message].join(' '));
            throw fail('slide-template-write-failed');
        }
        const slides = [];
        for (const o of rendered.value.templatePlan) {
            const binding = profile.bindings[o.archetype];
            if (!binding) throw fail('slide-template-not-confirmed');
            slides.push({ layoutPath: o.layoutPath, binding: binding.slots, slots: o.slots });
        }
        const written = await writeTemplatePackage(
            { template: bytes, generated: new Uint8Array(rendered.value.buffer), slides, inspection, title: extractDeckTitle(opts.html) },
            browserXmlPorts(),
        );
        if (!written.ok) throw fail(written.error);
        for (const n of rendered.value.notices) logger.debug('Presentation', `template export: ${n.description}`);
        const out = new ArrayBuffer(written.value.byteLength);
        new Uint8Array(out).set(written.value);
        this.downloadBuffer(out, sanitizeFileName(extractDeckTitle(opts.html)) + '.pptx');
        return { notices: rendered.value.notices.length };
    }

    /**
     * Attempt the rich PPTX path: render the IR with pptxgenjs. Returns `null`
     * when there's no IR or the render fails (so the caller falls back to
     * dom-to-pptx). Never throws — failures degrade to the fallback.
     */
    private async tryRichPptx(
        deckIr: SlideDeckIr | null, theme: ExportTheme, ctx: ModalContext,
        brandAssets?: ResolvedBrandAssets,
        overflowPolicy?: 'legacy' | 'reflow',
        tracker?: TrackerMode,
        statusColors?: StatusColors,
    ): Promise<ArrayBuffer | null> {
        if (!deckIr) return null;
        try {
            const { renderDeckToPptx } = await import('../../../services/presentationIr');
            const result = await renderDeckToPptx(deckIr, theme, {
                placeholderLabel: ctx.plugin.t.progress.presentation.slideRenderFailed,
                ...(brandAssets ? { brandAssets } : {}),
                ...(overflowPolicy === 'reflow' ? { overflowPolicy } : {}),
                ...(tracker ? { tracker } : {}),
                ...(statusColors ? { statusColors } : {}),
            });
            if (result.ok) return result.value.buffer;
            logger.warn('Presentation', `IR PPTX render failed: ${result.error}`);
            return null;
        } catch (e) {
            logger.warn('Presentation', `Rich PPTX path failed, will fall back to dom-to-pptx: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /** Browser download of an ArrayBuffer via a transient anchor click. */
    private downloadBuffer(buffer: ArrayBuffer, fileName: string): void {
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        // Defer revoke to the next macrotask so the click has landed.
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
    }

    /** Write the deck HTML to the vault. Returns the created path. */
    async writeHtml(ctx: ModalContext, html: string): Promise<string> {
        const title = extractDeckTitle(html);
        const folder = getOutputFolder(ctx);
        const fileName = sanitizeFileName(title) + '.html';
        // The folder setting is user text: check it before touching the vault.
        assertWritableExport(ctx, `${folder}/${fileName}`);
        const path = await getAvailablePath(ctx, folder, fileName);
        assertWritableExport(ctx, path);
        await ctx.app.vault.create(path, html);
        return path;
    }
}

// ── File utilities (moved verbatim from PresentationModeHandler) ─────────────

function getOutputFolder(ctx: ModalContext): string {
    return getPresentationOutputFullPath(ctx.plugin.settings);
}

/** Deck exports never touch a protected folder; the error says what to do. */
function assertWritableExport(ctx: ModalContext, path: string): void {
    if (assertWritable(ctx.plugin.settings.protectedFolders, 'create', path).ok) return;
    throw new Error(formatGuidance(describeError(ctx.plugin.t, 'protected-path')));
}

function sanitizeFileName(name: string): string {
    return name.replace(/[/\\:*?"<>|]/g, '-').replace(/-+/g, '-').trim() || 'Presentation';
}

async function getAvailablePath(ctx: ModalContext, folder: string, fileName: string): Promise<string> {
    if (!ctx.app.vault.getAbstractFileByPath(folder)) {
        assertWritableExport(ctx, `${folder}/x`);
        await ctx.app.vault.createFolder(folder);
    }
    const base = `${folder}/${fileName}`;
    if (!ctx.app.vault.getAbstractFileByPath(base)) return base;

    const ext = fileName.includes('.') ? '.' + fileName.split('.').pop() : '';
    const stem = ext ? fileName.slice(0, -ext.length) : fileName;
    for (let i = 1; i < 999; i++) {
        const candidate = `${folder}/${stem} (${i})${ext}`;
        if (!ctx.app.vault.getAbstractFileByPath(candidate)) return candidate;
    }
    return base;
}
