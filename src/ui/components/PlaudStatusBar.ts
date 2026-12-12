/**
 * "N new Plaud recordings" in the status bar. Desktop only, hidden at zero and while the feature is off. A click opens the recordings
 * list. It follows the runtime's sticky check status; it never starts work itself.
 */
import { Platform } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { plural } from '../../utils/plural';

export class PlaudStatusBar {
    private el: HTMLElement | null = null;
    private unsubscribe: (() => void) | null = null;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly open: () => void) {}

    mount(): void {
        const runtime = this.plugin.plaudImport;
        if (!runtime || Platform.isMobile || this.el || typeof this.plugin.addStatusBarItem !== 'function') return;
        const el = this.plugin.addStatusBarItem();
        el.addClass('ai-organiser-plaud-status-item');
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.setAttribute('aria-label', this.plugin.t.meetingPipeline.statusNewTooltip);
        el.hide();
        el.addEventListener('click', this.open);
        el.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.open(); } });
        this.el = el;
        this.unsubscribe = runtime.subscribe(() => this.update());
        this.update();
    }

    private update(): void {
        const el = this.el;
        const runtime = this.plugin.plaudImport;
        if (!el || !runtime) return;
        const count = runtime.checkStatus().newCount ?? 0;
        if (count <= 0 || !this.plugin.settings.plaudAutoCheck) { el.hide(); return; }
        el.setText(plural(this.plugin.t.meetingPipeline.statusNewRecordings, count));
        el.show();
    }

    dispose(): void {
        this.unsubscribe?.();
        this.el?.remove();
        this.el = null;
    }
}
