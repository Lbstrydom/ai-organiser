/**
 * Off-screen host for the render checks (slide designer plan, section 5).
 *
 * The preview shows one slide at a time and hides the rest with `display:none`, so a hidden
 * slide has no layout and cannot be measured there. This module measures EVERY slide the same
 * way, whichever slide the user is looking at:
 *
 *   1. the preview document is serialised with its "hide this slide" class removed, so every
 *      slide is laid out (`measurementHtml`);
 *   2. that HTML is loaded into a sandboxed iframe (`allow-same-origin` only, like the preview:
 *      no script ever runs, and slide CSS never enters the host DOM) of the deck's true
 *      1920 x 1080 design size, positioned outside the viewport but with real layout
 *      (never `display:none` or `visibility:hidden`);
 *   3. once its fonts and images are ready, `runRenderChecks` measures all slides in one pass;
 *   4. the iframe is removed, on every path.
 *
 * Returns `Result<RenderCheckResult>`; a failure to measure is an error code, never an empty pass.
 */

import { err, ok, type Result } from '../../core/result';
import { RENDER_SLIDE_H, RENDER_SLIDE_W, runRenderChecks, type RenderCheckContext, type RenderCheckResult } from './renderChecks';

/** Stable codes for a measurement that did not run. */
export type LayoutCheckError = 'layout-no-host' | 'layout-timeout' | 'layout-aborted' | 'layout-load-failed' | 'layout-failed';

export const RENDER_CHECK_HOST_CLASS = 'ai-organiser-render-check-host';
const DEFAULT_TIMEOUT_MS = 5000;

export interface DeckLayoutInput {
    /** The rendered deck as the preview holds it (any slide may be on screen). */
    sourceDoc: Document;
    /** The document the off-screen iframe is mounted in (the preview's owner document). */
    hostDoc: Document;
    /** Class the preview uses to hide the slides that are not on screen; removed before measuring. */
    revealClass?: string;
    minFontPx?: RenderCheckContext['minFontPx'];
    signal?: AbortSignal;
    timeoutMs?: number;
}

/** The preview document as HTML with every slide laid out (the hide class removed). */
export function measurementHtml(sourceDoc: Document, revealClass?: string): string {
    const root = sourceDoc.documentElement.cloneNode(true) as HTMLElement;
    if (revealClass) {
        for (const el of Array.from(root.getElementsByClassName(revealClass))) el.classList.remove(revealClass);
    }
    return `<!DOCTYPE html>\n${root.outerHTML}`;
}

/** Waits for the frame's load, fonts and images, or `timeoutMs` / abort. Never rejects. */
async function frameReady(frame: HTMLIFrameElement, signal: AbortSignal | undefined, timeoutMs: number): Promise<'ready' | LayoutCheckError> {
    let timer: number | undefined;
    let onAbort: (() => void) | undefined;
    let onLoad: (() => void) | undefined;
    const limit = new Promise<LayoutCheckError>((resolve) => {
        timer = window.setTimeout(() => resolve('layout-timeout'), timeoutMs);
        onAbort = (): void => resolve('layout-aborted');
        signal?.addEventListener('abort', onAbort);
    });
    const work = (async (): Promise<'ready' | LayoutCheckError> => {
        await new Promise<void>((resolve) => {
            onLoad = (): void => resolve();
            frame.addEventListener('load', onLoad);
        });
        const doc = frame.contentDocument;
        if (!doc) return 'layout-load-failed';
        await doc.fonts?.ready;
        // A broken image would give a layout the user does not see: not a measurement.
        const decoded = await Promise.all(Array.from(doc.images).map((img) => img.decode().then(() => true, () => false)));
        return decoded.every(Boolean) ? 'ready' : 'layout-load-failed';
    })().catch((): LayoutCheckError => 'layout-load-failed');
    try {
        return await Promise.race([work, limit]);
    } finally {
        if (timer !== undefined) window.clearTimeout(timer);
        if (onAbort) signal?.removeEventListener('abort', onAbort);
        if (onLoad) frame.removeEventListener('load', onLoad);
    }
}

/**
 * Measures every slide of the deck off screen. The one measuring path for all slides.
 * Never throws; the host iframe is always removed.
 */
export async function checkDeckLayout(input: DeckLayoutInput): Promise<Result<RenderCheckResult>> {
    if (input.signal?.aborted) return err('layout-aborted');
    const body = input.hostDoc?.body;
    if (!body) return err('layout-no-host');
    let frame: HTMLIFrameElement | null = null;
    try {
        const html = measurementHtml(input.sourceDoc, input.revealClass);
        frame = input.hostDoc.createElement('iframe');
        frame.className = RENDER_CHECK_HOST_CLASS;
        frame.setAttribute('sandbox', 'allow-same-origin');
        frame.setAttribute('aria-hidden', 'true');
        frame.setAttribute('tabindex', '-1');
        frame.setAttribute('title', 'Slide layout check');
        // The viewport IS the design size, so every slide is measured at scale 1.
        frame.setAttribute('width', String(RENDER_SLIDE_W));
        frame.setAttribute('height', String(RENDER_SLIDE_H));
        frame.srcdoc = html;
        // Listen before inserting, so the srcdoc load cannot be missed.
        const loaded = frameReady(frame, input.signal, input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        body.appendChild(frame);
        const state = await loaded;
        if (state !== 'ready') return err(state);
        const doc = frame.contentDocument;
        if (!doc) return err('layout-load-failed');
        return ok(runRenderChecks({ doc, minFontPx: input.minFontPx }));
    } catch {
        return err('layout-failed');
    } finally {
        frame?.remove();
    }
}
