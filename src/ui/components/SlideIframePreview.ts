/**
 * Slide Iframe Preview
 *
 * Renders HTML slides in a sandboxed iframe (srcdoc) inside the modal.
 * Same-origin access via allow-same-origin lets us navigate slides,
 * apply Haiku audit DOM fixes, and pass elements to dom-to-pptx.
 *
 * Accessibility: iframe has title, buttons have aria-labels, slide changes
 * announced via live region, keyboard navigation via ArrowLeft/ArrowRight.
 */

import type { DomFix, QualityResult, ReliabilityTier } from '../../services/chat/presentationTypes';
import { SLIDE_WIDTH, SLIDE_HEIGHT, DECK_CLASSES } from '../../services/chat/presentationConstants';
import { nameContainer } from '../utils/domUtils';

/** Class the preview puts on every slide that is not on screen (`display:none`). The layout
 *  checks remove it in their off-screen copy so every slide is measured. */
export const PREVIEW_HIDDEN_CLASS = 'pres-nav-hidden';

// ── CSS Sanitisation for DOM Fixes ──────────────────────────────────────────

/** Sanitize a CSS selector from LLM output (M13 fix — prevent CSS injection). */
export function sanitizeCssSelector(selector: string): string | null {
    // Reject selectors containing CSS block/rule injection characters or comment starters
    // M5 fix: removed \\ — valid CSS escape sequences don't pose injection risk here
    // M6 fix: reject (don't truncate) selectors >200 chars — truncation changes selector meaning
    if (/[{}@;/]/.test(selector)) return null;
    const trimmed = selector.trim();
    if (trimmed.length === 0 || trimmed.length > 200) return null;
    return trimmed;
}

/** CSS properties allowed in brand-audit DOM fixes. */
const ALLOWED_FIX_PROPERTIES = new Set([
    'color', 'background-color', 'background',
    'font-size', 'font-weight', 'font-style', 'font-family',
    'text-align', 'text-decoration', 'text-transform', 'line-height', 'letter-spacing',
    'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'border', 'border-radius', 'border-color', 'border-width', 'border-style',
    'width', 'height', 'max-width', 'max-height', 'min-width', 'min-height',
    'display', 'flex', 'flex-direction', 'justify-content', 'align-items', 'gap',
    'opacity', 'visibility', 'overflow',
    'box-shadow', 'text-shadow',
    'fill', 'stroke', 'stroke-width',
]);

/** Patterns that indicate malicious CSS values. */
// M7 fix: also block declaration delimiters (;{}) that could inject extra CSS rules
const DANGEROUS_VALUE_PATTERNS = /url\s*\(|expression\s*\(|behavior\s*:|javascript\s*:|<\/style>|[;{}]/i;

function isAllowedCssProperty(prop: string): boolean {
    return ALLOWED_FIX_PROPERTIES.has(prop.trim().toLowerCase());
}

function isSafeCssValue(value: string): boolean {
    return !DANGEROUS_VALUE_PATTERNS.test(value);
}

// ── postMessage Protocol ─────────────────────────────────────────────────────

const MSG_NONCE_LENGTH = 8;

interface SlideMessage {
    nonce: string;
    action: string;
    payload?: unknown;
}

export function generateNonce(): string {
    const arr = new Uint8Array(MSG_NONCE_LENGTH);
    crypto.getRandomValues(arr);
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

/** Element selection scope emitted by the iframe runtime when the user
 *  clicks an annotated subtree. `kind: 'slide'` fires on a click in slide
 *  whitespace; `kind: 'element'` carries the data-element path the runtime
 *  resolved. The handler interprets both. */
export type IframeSelectionEvent =
    | { kind: 'slide'; slideIndex: number }
    | { kind: 'element'; slideIndex: number; elementPath: string; elementKind: string };

export interface PreviewOptions {
    onSlideSelect?: (index: number) => void;
    /** Fires when the iframe runtime's delegated click hits an annotated
     *  subtree. Parent decides what scope the event represents. Optional —
     *  preview works without it for non-editable embeds. */
    onElementSelect?: (event: IframeSelectionEvent) => void;
    /** Empty-state placeholder text. Caller passes the i18n string so the
     *  component is i18n-agnostic. Defaults to a generic English fallback
     *  for any caller that hasn't migrated yet. */
    emptyPlaceholderText?: string;
    /** Tooltip template for slide-bg-hover overlay. Caller passes the
     *  i18n string with `{n}` placeholder for the 1-based slide index
     *  (audit Item 4). The runtime substitutes it on hover. */
    bgHoverLabelTemplate?: string;
}

type PreviewState = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

export class SlideIframePreview {
    private container: HTMLElement;
    private options: PreviewOptions;
    private iframe: HTMLIFrameElement | null = null;
    private html = '';
    private currentSlideIndex = 0;
    private slideCount = 0;
    private qualityResult: QualityResult | null = null;
    private reliability: ReliabilityTier | null = null;
    private state: PreviewState = 'idle';
    private resizeObserver: ResizeObserver | null = null;
    private renderToken = 0; // Guard stale iframe load callbacks (M13)
    private revision = 0; // Bumped whenever the srcdoc or a DOM fix changes what is painted
    private keyHandler: ((e: KeyboardEvent) => void) | null = null;
    private keyHandlerTarget: HTMLElement | null = null; // Track actual listener target (M3)
    private domFixStyle: HTMLStyleElement | null = null; // Reusable style tag for applyDomFixes (M4)
    private nonce = '';
    private messageHandler: ((e: MessageEvent) => void) | null = null;

    // Nav refs
    private navContainer: HTMLElement | null = null;
    private navCounter: HTMLElement | null = null;
    private prevBtn: HTMLButtonElement | null = null;
    private nextBtn: HTMLButtonElement | null = null;
    private liveRegion: HTMLElement | null = null;
    private iframeWrapper: HTMLElement | null = null;
    private iframeScaler: HTMLElement | null = null;
    private statusEl: HTMLElement | null = null;

    // Zoom: user multiplier applied on top of the fit-to-box scale. 1 = fit.
    // Lets the user enlarge a slide that the 16:9 letterbox would otherwise
    // keep small in a wide/short panel, and travels across device sizes since
    // it multiplies whatever the measured fit happens to be.
    private zoomFactor = 1;
    private fitScale = 1; // last measured fit-to-box scale (for the % readout)
    private zoomLabel: HTMLElement | null = null;
    private zoomInBtn: HTMLButtonElement | null = null;
    private zoomOutBtn: HTMLButtonElement | null = null;
    private zoomFitBtn: HTMLButtonElement | null = null;
    private static readonly ZOOM_STEP = 1.25;
    private static readonly ZOOM_MIN = 0.5; // relative to fit
    private static readonly ZOOM_MAX = 8;   // relative to fit

    constructor(container: HTMLElement, options: PreviewOptions = {}) {
        this.container = container;
        this.options = options;
    }

    // ── Public API ──────────────────────────────────────────────────────────

    setHtml(html: string): void {
        this.html = html;
        this.currentSlideIndex = 0;
        this.state = html ? 'loading' : 'idle';
        this.render();
    }

    getHtml(): string {
        return this.html;
    }

    /** Single authoritative slide change method (M14 fix) */
    goToSlide(index: number): void {
        if (index < 0 || index >= this.slideCount || this.state !== 'ready') return;
        this.currentSlideIndex = index;
        this.showActiveSlide(); // CSS toggle as fallback
        this.sendMessage('goToSlide', { index });
        this.updateNav();
        this.announce(`Slide ${index + 1} of ${this.slideCount}`);
        this.options.onSlideSelect?.(index);
    }

    /** Alias for external callers */
    navigateToSlide(index: number): void { this.goToSlide(index); }

    getSlideCount(): number { return this.slideCount; }
    getActiveIndex(): number { return this.currentSlideIndex; }
    getIframeDocument(): Document | null { return this.iframe?.contentDocument ?? null; }

    /** Counter bumped on every srcdoc change and every DOM fix, so a measurement can tell that the
     *  render it read has since been replaced. */
    get renderRevision(): number { return this.revision; }

    /**
     * Resolves once the iframe has loaded, `document.fonts.ready` has settled and every `<img>` has
     * decoded, or after `timeoutMs` / when `signal` aborts. `ready` is false on timeout, abort, a
     * detached iframe, or when the render changed while waiting (`revision` is the one measured).
     * Never rejects.
     */
    async whenReady(signal?: AbortSignal, timeoutMs = 3000): Promise<{ revision: number; ready: boolean }> {
        const revision = this.revision;
        const iframe = this.iframe;
        if (!iframe || signal?.aborted) return { revision, ready: false };
        let detach: (() => void) | undefined;
        const work = (async (): Promise<boolean> => {
            const loaded = (): Document | null => {
                const d = iframe.contentDocument;
                return d && d.readyState === 'complete' && this.state === 'ready' ? d : null;
            };
            if (!loaded()) {
                await new Promise<void>((resolve) => {
                    const done = (): void => { iframe.removeEventListener('load', done); resolve(); };
                    // A timeout or abort detaches the listener too, so repeated waits leave nothing behind.
                    detach = (): void => { iframe.removeEventListener('load', done); resolve(); };
                    iframe.addEventListener('load', done);
                    if (loaded()) done();
                });
            }
            const doc = iframe.contentDocument;
            if (!doc) return false;
            await doc.fonts?.ready;
            // A broken image is not ready: the checks would measure a layout the user does not see.
            const decoded = await Promise.all(Array.from(doc.images).map((img) => img.decode().then(() => true, () => false)));
            return decoded.every(Boolean);
        })().catch(() => false);
        let timer: number | undefined;
        let onAbort: (() => void) | undefined;
        const limit = new Promise<boolean>((resolve) => {
            timer = window.setTimeout(() => resolve(false), timeoutMs);
            onAbort = (): void => resolve(false);
            signal?.addEventListener('abort', onAbort);
        });
        const ok = await Promise.race([work, limit]);
        if (timer !== undefined) window.clearTimeout(timer);
        if (onAbort) signal?.removeEventListener('abort', onAbort);
        detach?.();
        return { revision, ready: ok && this.revision === revision && this.iframe === iframe && iframe.isConnected };
    }

    applyDomFixes(fixes: DomFix[]): void {
        const doc = this.getIframeDocument();
        if (!doc) return;
        this.revision++;

        // Sanitize CSS from audit LLM output before injecting into iframe
        const safeFixes = fixes.filter(fix =>
            sanitizeCssSelector(fix.selector) !== null
            && isAllowedCssProperty(fix.property)
            && isSafeCssValue(fix.value)
        );

        // Reuse a single <style> tag to avoid accumulating duplicate rules
        const rules = safeFixes
            .map(fix => `${sanitizeCssSelector(fix.selector)} { ${fix.property}: ${fix.value} !important; }`)
            .join('\n');

        if (!rules) {
            // H13 fix: clear stale rules when the new fix list is empty
            if (this.domFixStyle) {
                this.domFixStyle.textContent = '';
            }
            return;
        }

        if (!this.domFixStyle?.parentNode) {
            this.domFixStyle = doc.createElement('style');
            doc.head.appendChild(this.domFixStyle);
        }
        this.domFixStyle.textContent = rules;
    }

    setQuality(result: QualityResult | null): void {
        this.qualityResult = result;
        this.renderQualityBadge();
    }

    /** Set the reliability tier and render the badge. */
    setReliability(tier: ReliabilityTier | null): void {
        this.reliability = tier;
        this.renderReliabilityBadge();
    }

    dispose(): void {
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        if (this.keyHandler) {
            // M3: Remove from actual target (wrapper), not this.container
            const target = this.keyHandlerTarget ?? this.container;
            target.removeEventListener('keydown', this.keyHandler);
            this.keyHandler = null;
            this.keyHandlerTarget = null;
        }
        if (this.messageHandler) {
            window.removeEventListener('message', this.messageHandler);
            this.messageHandler = null;
        }
        this.renderToken++; // Invalidate pending loads
        this.container.empty();
        this.iframe = null;
        this.html = '';
        this.state = 'idle';
    }

    // ── Rendering ───────────────────────────────────────────────────────────

    private render(): void {
        this.renderToken++; // Invalidate prior iframe loads
        this.revision++;

        // M11 fix: dispose keyHandler before container.empty() to prevent listener leak
        if (this.keyHandler) {
            const target = this.keyHandlerTarget ?? this.container;
            target.removeEventListener('keydown', this.keyHandler);
            this.keyHandler = null;
            this.keyHandlerTarget = null;
        }

        // Clean up previous message listener before re-render
        if (this.messageHandler) {
            window.removeEventListener('message', this.messageHandler);
            this.messageHandler = null;
        }

        this.container.empty();

        if (this.state === 'idle') {
            // H2: Full state reset when returning to idle
            this.resizeObserver?.disconnect();
            this.resizeObserver = null;
            this.iframe = null;
            this.slideCount = 0;
            this.currentSlideIndex = 0;
            this.navStylesInjected = false;
            this.domFixStyle = null;
            this.navContainer = null;
            this.navCounter = null;
            this.prevBtn = null;
            this.nextBtn = null;
            this.liveRegion = null;
            this.iframeWrapper = null;
            this.iframeScaler = null;
            this.statusEl = null;
            this.zoomLabel = null;
            this.zoomInBtn = null;
            this.zoomOutBtn = null;
            this.zoomFitBtn = null;
            this.keyHandlerTarget = null;
            this.nonce = '';
            // Audit R1 H11: render an explicit empty-state placeholder so
            // the preview region stays present (stable layout + focus model)
            // instead of producing a silent blank area.
            this.container.createEl('div', {
                cls: 'ai-organiser-slide-preview-empty',
                text: this.options.emptyPlaceholderText
                    || 'No deck yet — generate slides to see a preview here.',
                attr: { role: 'status', 'aria-live': 'polite' },
            });
            return;
        }

        const wrapper = this.container.createEl('div', {
            cls: 'ai-organiser-pres-preview',
            attr: { role: 'region' },
        });
        nameContainer(wrapper, 'Slide preview');

        // H3: Reset per-iframe flags so new iframes get their own styles
        this.navStylesInjected = false;
        this.domFixStyle = null;

        // Phase 5: postMessage protocol — nonce ties messages to this iframe instance
        this.nonce = generateNonce();
        this.messageHandler = (e: MessageEvent) => {
            if (e.source !== this.iframe?.contentWindow) return;
            const data = e.data as SlideMessage | undefined;
            if (data?.nonce !== this.nonce) return;
            this.handleIframeMessage(data);
        };
        window.addEventListener('message', this.messageHandler);

        // Make wrapper focusable for keyboard nav (H5)
        wrapper.tabIndex = 0;
        this.keyHandlerTarget = wrapper; // M3: Track actual listener target
        this.keyHandler = (e: KeyboardEvent) => {
            if (e.key === 'ArrowLeft') { this.goToSlide(this.currentSlideIndex - 1); e.preventDefault(); }
            if (e.key === 'ArrowRight') { this.goToSlide(this.currentSlideIndex + 1); e.preventDefault(); }
            if (e.key === 'Home') { this.goToSlide(0); e.preventDefault(); }
            if (e.key === 'End') { this.goToSlide(this.slideCount - 1); e.preventDefault(); }
            if (e.key === '+' || e.key === '=') { this.zoomIn(); e.preventDefault(); }
            if (e.key === '-' || e.key === '_') { this.zoomOut(); e.preventDefault(); }
            if (e.key === '0') { this.zoomFit(); e.preventDefault(); }
        };
        wrapper.addEventListener('keydown', this.keyHandler);

        // Live region for accessibility announcements (H5)
        this.liveRegion = wrapper.createEl('div', {
            cls: 'sr-only',
            attr: { 'aria-live': 'polite', 'aria-atomic': 'true' },
        });

        // Status message area (H6)
        this.statusEl = wrapper.createEl('div', { cls: 'ai-organiser-pres-status' });

        // Iframe container
        this.iframeWrapper = wrapper.createEl('div', { cls: 'ai-organiser-pres-iframe-wrapper' });
        // Scaler reserves the scaled footprint so margin:auto centres the slide
        // and the wrapper can scroll when the user zooms beyond the panel.
        this.iframeScaler = this.iframeWrapper.createEl('div', { cls: 'ai-organiser-pres-iframe-scaler' });

        if (this.state === 'loading') {
            this.statusEl.textContent = 'Loading preview...';
        }

        const token = this.renderToken;

        // Phase 1B F7: assign srcdoc via the property setter AFTER the
        // iframe is created. Setting srcdoc in createEl's attr map routes
        // through setAttribute, which in Obsidian's helper can encode
        // attribute values (seen in the 2026-04-20 persona test: SVG
        // attributes retained their literal single quotes as `'24'`, and
        // inline <style> content rendered as body text). The property
        // setter preserves the raw HTML string verbatim.
        // Sandbox: `allow-same-origin` ONLY (NOT `allow-scripts`) — sanitizer
        // Phase 2 / Decision 7 Outcome A. The parent reads `iframe.contentDocument`
        // for slide nav, `applyDomFixes`, and dom-to-pptx export — that needs
        // same-origin, NOT scripts. The slide HTML is static (DOMPurify-sanitized,
        // no scripts) and the injected CSP is `default-src 'none'`, so NO script
        // ever needs to run in here. Dropping `allow-scripts` makes the sandbox a
        // real second layer (defense-in-depth) instead of dead surface: even if
        // the CSP were somehow bypassed, the sandbox still blocks all scripts.
        // (A spike confirmed the prior in-iframe runtime was CSP-blocked anyway.)
        this.iframe = this.iframeScaler.createEl('iframe', {
            cls: 'ai-organiser-pres-iframe',
            attr: {
                sandbox: 'allow-same-origin',
                title: 'Slide deck preview', // H5 accessibility
            },
        });
        this.iframe.srcdoc = this.html;

        this.iframe.addEventListener('load', () => {
            if (token !== this.renderToken) return; // Stale (M13)
            this.onIframeLoad();
        });

        // Navigation bar
        this.renderNavBar(wrapper);

        // Quality container
        wrapper.createEl('div', { cls: 'ai-organiser-pres-quality-container' });

        // Disclaimer
        wrapper.createEl('div', {
            cls: 'ai-organiser-pres-disclaimer',
            text: 'Preview. Final pptx may have minor layout differences.',
        });

        // ResizeObserver for responsive scaling (M12)
        this.resizeObserver?.disconnect();
        this.resizeObserver = new ResizeObserver(() => {
            if (this.state === 'ready') this.updateScale();
        });
        this.resizeObserver.observe(this.iframeWrapper);
    }

    private onIframeLoad(): void {
        const doc = this.getIframeDocument();
        if (!doc) {
            this.state = 'error';
            if (this.statusEl) this.statusEl.textContent = 'Failed to load preview.';
            return;
        }

        const slides = doc.querySelectorAll(`.${DECK_CLASSES.slide}`);
        this.slideCount = slides.length;

        if (this.slideCount === 0) {
            this.state = 'empty';
            if (this.statusEl) this.statusEl.textContent = 'No slides found in generated HTML.';
            this.updateNav();
            return;
        }

        this.state = 'ready';
        if (this.statusEl) this.statusEl.textContent = '';

        // NOTE (sanitizer Phase 2 / Decision 7 Outcome A): the in-iframe slide
        // runtime injection was REMOVED. The iframe sandbox no longer grants
        // `allow-scripts` and the CSP is `default-src 'none'`, so an injected
        // <script> cannot execute (a real-browser spike confirmed it was already
        // CSP-blocked). All navigation/scaling is parent-driven via the
        // same-origin contentDocument (showActiveSlide() toggles a CSS class;
        // updateScale() transforms the host iframe). In-iframe keyboard nav and
        // click-to-select-element editing are intentionally not supported in this
        // hardened model; prev/next + the wrapper keyboard handler still work.

        this.updateScale();
        this.showActiveSlide();
        this.updateNav();
        this.renderQualityBadge();

        // Defensive re-scale once layout is final. On a re-render the iframe
        // `load` can fire before the flex layout allocates the wrapper's height,
        // so the synchronous updateScale() above measures a too-small box and
        // the ResizeObserver never corrects it (the element's real size never
        // changed). A double rAF re-measures after the browser settles layout.
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
            if (this.state === 'ready') this.updateScale();
        }));
    }

    private updateScale(): void {
        if (!this.iframeWrapper || !this.iframe || !this.iframeScaler) return;
        // Scale the fixed 1920x1080 slide to fit the MEASURED container box
        // (driven by the flex layout) — no hard-coded vh budget. ResizeObserver
        // re-runs this on every layout change, so it adapts to any window/modal
        // size. The user's zoomFactor multiplies the fit so they can enlarge a
        // slide the 16:9 letterbox would otherwise keep small in a wide panel.
        const containerWidth = this.iframeWrapper.clientWidth || 600;
        const containerHeight = this.iframeWrapper.clientHeight || 360;
        const scaleByWidth = containerWidth / SLIDE_WIDTH;
        const scaleByHeight = containerHeight / SLIDE_HEIGHT;
        this.fitScale = Math.max(0.05, Math.min(scaleByWidth, scaleByHeight));
        const scale = Math.max(0.05, this.fitScale * this.zoomFactor);

        // The iframe renders at the native 1920x1080 box and is transform-scaled;
        // the scaler div reserves the SCALED footprint so margin:auto centres it
        // and the wrapper scrolls when zoomed past the panel edges.
        this.iframe.addClass('ai-organiser-scaled-iframe');
        this.iframe.setCssProps({
            '--iframe-scale': String(scale),
            '--iframe-width': `${SLIDE_WIDTH}px`,
            '--iframe-height': `${SLIDE_HEIGHT}px`,
        });
        this.iframeScaler.setCssProps({
            '--scaler-width': `${Math.round(SLIDE_WIDTH * scale)}px`,
            '--scaler-height': `${Math.round(SLIDE_HEIGHT * scale)}px`,
        });
        this.updateZoomReadout();
    }

    /** Adjust the zoom multiplier (relative to fit) and re-scale. */
    private setZoom(next: number): void {
        const clamped = Math.max(
            SlideIframePreview.ZOOM_MIN,
            Math.min(SlideIframePreview.ZOOM_MAX, next),
        );
        if (clamped === this.zoomFactor) return;
        this.zoomFactor = clamped;
        if (this.state === 'ready') this.updateScale();
        else this.updateZoomReadout();
    }

    private zoomIn(): void { this.setZoom(this.zoomFactor * SlideIframePreview.ZOOM_STEP); }
    private zoomOut(): void { this.setZoom(this.zoomFactor / SlideIframePreview.ZOOM_STEP); }
    private zoomFit(): void {
        // Reset to fit-to-box.
        if (this.zoomFactor === 1) { this.updateZoomReadout(); return; }
        this.zoomFactor = 1;
        if (this.state === 'ready') this.updateScale();
        else this.updateZoomReadout();
    }

    /** Render the on-screen zoom percentage (effective scale vs native size)
     *  and keep the +/- buttons disabled at their limits. */
    private updateZoomReadout(): void {
        const effective = this.fitScale * this.zoomFactor;
        if (this.zoomLabel) {
            this.zoomLabel.textContent = `${Math.round(effective * 100)}%`;
        }
        if (this.zoomInBtn) this.zoomInBtn.disabled = this.zoomFactor >= SlideIframePreview.ZOOM_MAX;
        if (this.zoomOutBtn) this.zoomOutBtn.disabled = this.zoomFactor <= SlideIframePreview.ZOOM_MIN;
        if (this.zoomFitBtn) this.zoomFitBtn.disabled = this.zoomFactor === 1;
    }

    private showActiveSlide(): void {
        const doc = this.getIframeDocument();
        if (!doc) return;

        // R2 H4 fix: use CSS class toggle instead of mutating inline display
        // This preserves original layout mode for dom-to-pptx export
        this.ensureNavigationStyles(doc);
        const slides = doc.querySelectorAll(`.${DECK_CLASSES.slide}`);
        slides.forEach((slide, i) => {
            slide.classList.toggle(PREVIEW_HIDDEN_CLASS, i !== this.currentSlideIndex);
        });
    }

    /** Inject navigation CSS into iframe once (non-destructive) */
    private navStylesInjected = false;
    private ensureNavigationStyles(doc: Document): void {
        if (this.navStylesInjected) return;
        const style = doc.createElement('style');
        style.textContent = `.${PREVIEW_HIDDEN_CLASS} { display: none !important; }`;
        doc.head?.appendChild(style);
        this.navStylesInjected = true;
    }

    // ── postMessage Protocol ──────────────────────────────────────────────────

    private sendMessage(action: string, payload?: unknown): void {
        if (!this.iframe?.contentWindow) return;
        const msg: SlideMessage = { nonce: this.nonce, action, payload };
        // M3 fix: use same-origin target instead of '*'
        this.iframe.contentWindow.postMessage(msg, window.location.origin || '*');
    }

    private handleIframeMessage(msg: SlideMessage): void {
        switch (msg.action) {
            case 'slideChanged': {
                const payload = msg.payload as { index: number; slideCount: number } | undefined;
                if (typeof payload?.index === 'number') {
                    this.currentSlideIndex = payload.index;
                    this.updateNav();
                    this.announce(`Slide ${payload.index + 1} of ${this.slideCount}`);
                    this.options.onSlideSelect?.(payload.index);
                }
                break;
            }
            case 'elementSelected': {
                const payload = msg.payload as
                    | { kind: 'slide'; slideIndex: number }
                    | { kind: 'element'; slideIndex: number; elementPath: string; elementKind: string }
                    | undefined;
                if (!payload || typeof payload.slideIndex !== 'number') break;
                if (payload.kind === 'slide') {
                    this.options.onElementSelect?.({ kind: 'slide', slideIndex: payload.slideIndex });
                } else if (
                    payload.kind === 'element'
                    && typeof payload.elementPath === 'string'
                    && typeof payload.elementKind === 'string'
                ) {
                    this.options.onElementSelect?.({
                        kind: 'element',
                        slideIndex: payload.slideIndex,
                        elementPath: payload.elementPath,
                        elementKind: payload.elementKind,
                    });
                }
                break;
            }
            case 'ready':
                // Runtime initialized inside iframe — no action needed
                break;
        }
    }

    // ── Navigation ──────────────────────────────────────────────────────────

    private renderNavBar(parent: HTMLElement): void {
        this.navContainer = parent.createEl('div', { cls: 'ai-organiser-pres-nav' });

        this.prevBtn = this.navContainer.createEl('button', {
            cls: 'ai-organiser-pres-nav-btn',
            text: '◄',
            attr: { 'aria-label': 'Previous slide' }, // H5
        });
        this.prevBtn.addEventListener('click', () => this.goToSlide(this.currentSlideIndex - 1));

        this.navCounter = this.navContainer.createEl('span', {
            cls: 'ai-organiser-pres-nav-counter',
            text: '— / —',
        });

        this.nextBtn = this.navContainer.createEl('button', {
            cls: 'ai-organiser-pres-nav-btn',
            text: '►',
            attr: { 'aria-label': 'Next slide' }, // H5
        });
        this.nextBtn.addEventListener('click', () => this.goToSlide(this.currentSlideIndex + 1));

        // Zoom controls — let the user enlarge/shrink the slide independent of
        // the fit-to-box scale. Works across device sizes since it multiplies fit.
        const zoomGroup = this.navContainer.createEl('div', { cls: 'ai-organiser-pres-zoom' });
        this.zoomOutBtn = zoomGroup.createEl('button', {
            cls: 'ai-organiser-pres-nav-btn',
            text: '−', // minus sign
            attr: { 'aria-label': 'Zoom out' },
        });
        this.zoomOutBtn.addEventListener('click', () => this.zoomOut());

        this.zoomLabel = zoomGroup.createEl('span', {
            cls: 'ai-organiser-pres-zoom-label',
            text: '100%',
            attr: { 'aria-live': 'polite' },
        });

        this.zoomInBtn = zoomGroup.createEl('button', {
            cls: 'ai-organiser-pres-nav-btn',
            text: '+',
            attr: { 'aria-label': 'Zoom in' },
        });
        this.zoomInBtn.addEventListener('click', () => this.zoomIn());

        this.zoomFitBtn = zoomGroup.createEl('button', {
            cls: 'ai-organiser-pres-nav-btn ai-organiser-pres-zoom-fit',
            text: 'Fit',
            attr: { 'aria-label': 'Fit slide to screen' },
        });
        this.zoomFitBtn.addEventListener('click', () => this.zoomFit());
    }

    private updateNav(): void {
        const isReady = this.state === 'ready' && this.slideCount > 0;

        if (this.navCounter) {
            this.navCounter.textContent = isReady
                ? `${this.currentSlideIndex + 1} / ${this.slideCount}`
                : '— / —';
        }
        if (this.prevBtn) {
            this.prevBtn.disabled = !isReady || this.currentSlideIndex <= 0;
        }
        if (this.nextBtn) {
            this.nextBtn.disabled = !isReady || this.currentSlideIndex >= this.slideCount - 1;
        }

        // L4: hide nav when only 1 slide
        if (this.navContainer) {
            this.navContainer.toggleClass('ai-organiser-hidden', this.slideCount <= 1);
        }
    }

    private announce(text: string): void {
        if (this.liveRegion) this.liveRegion.textContent = text;
    }

    // ── Quality Badge ───────────────────────────────────────────────────────

    private renderQualityBadge(): void {
        const container = this.container.querySelector('.ai-organiser-pres-quality-container');
        if (!container) return;
        (container as HTMLElement).empty();

        if (!this.qualityResult || this.state !== 'ready') return;
        const score = this.qualityResult.totalScore;
        const cls = score >= 80 ? 'quality-good' : score >= 50 ? 'quality-warn' : 'quality-poor';

        const badge = document.createElement('div');
        badge.className = `ai-organiser-pres-quality-badge ${cls}`;
        badge.textContent = `Quality: ${score}/100`;
        container.appendChild(badge);
        if (this.qualityResult.layoutStatus) {
            const status = badge.ownerDocument.createElement('div');
            status.className = 'ai-organiser-pres-layout-status';
            status.setAttribute('role', 'status');
            status.textContent = this.qualityResult.layoutStatus;
            container.appendChild(status);
        }
    }

    // ── Reliability Badge ────────────────────────────────────────────────────

    private renderReliabilityBadge(): void {
        const container = this.container.querySelector('.ai-organiser-pres-quality-container');
        if (!container) return;

        // Remove existing reliability badge if present
        const existing = container.querySelector('.ai-organiser-pres-reliability-badge');
        if (existing) existing.remove();

        if (!this.reliability || this.state !== 'ready') return;

        const labels: Record<ReliabilityTier, { text: string; cls: string }> = {
            'ok': { text: '\u2713 OK', cls: 'reliability-ok' },
            'warning': { text: '\u26A0 Warning', cls: 'reliability-warning' },
            'structurally-damaged': { text: '\u2715 Damaged', cls: 'reliability-damaged' },
            'unreliable': { text: '\u2715\u2715 Unreliable', cls: 'reliability-unreliable' },
        };

        const info = labels[this.reliability];
        const badge = document.createElement('div');
        badge.className = `ai-organiser-pres-reliability-badge ${info.cls}`;
        badge.textContent = info.text;
        container.insertBefore(badge, container.firstChild);
    }
}
