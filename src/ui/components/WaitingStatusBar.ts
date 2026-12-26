/**
 * The one "N waiting for you" status item. It draws the waiting store's snapshot and nothing else, so its number is the page's number.
 * Desktop only (a phone has no status bar: the page is in the ribbon menu and the picker). It opens the page.
 */
import { JOB_ICONS } from '../../core/jobIcons';
import { Platform, setIcon } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { Translations } from '../../i18n/types';
import { plural } from '../../utils/plural';
import type { WaitingSnapshot } from '../../services/process/waitingModel';
import type { WaitingStore } from '../../services/process/waitingStore';
import { PROCESS_GROUPS } from '../../services/process/processProjection';

/** What the item says for a snapshot, or null when it should be hidden. Pure. */
export function waitingStatus(s: WaitingSnapshot | null, t: Translations['process']): { text: string; tip: string } | null {
    if (!s) return null;
    const parts = PROCESS_GROUPS.filter((g) => s.parts[g] > 0).map((g) => plural(t.statusParts[g], s.parts[g]));
    if (!s.complete) parts.push(t.statusIncomplete);
    if (s.reading > 0) parts.push(plural(t.statusReading, s.reading));
    const tip = parts.length > 0 ? `${parts.join(', ')}. ${t.statusTip}` : t.statusTip;
    if (s.count > 0) {
        // The number alone does not say what waits: the two largest groups are named, the tip has them all.
        const groups = PROCESS_GROUPS.filter((g) => s.parts[g] > 0).sort((a, b) => s.parts[b] - s.parts[a]);
        const two = groups.slice(0, 2).map((g) => plural(t.statusParts[g], s.parts[g])).join(', ');
        const what = groups.length > 2 ? t.statusWaitingMore.replace('{what}', () => two) : two;
        return { text: t.statusWaiting.replace('{count}', String(s.count)).replace('{what}', () => what), tip };
    }
    if (!s.complete) return { text: t.statusIncomplete, tip };
    if (s.reading > 0) return { text: plural(t.statusReading, s.reading), tip };
    return null;
}

export class WaitingStatusBar {
    private el: HTMLElement | null = null;
    private unsubscribe: (() => void) | null = null;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly store: WaitingStore, private readonly open: () => void) {}

    mount(): void {
        if (Platform.isMobile || this.el || typeof this.plugin.addStatusBarItem !== 'function') return;
        const el = this.plugin.addStatusBarItem();
        el.addClass('ai-organiser-waiting-status-item');
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.hide();
        el.addEventListener('click', this.open);
        el.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.open(); } });
        this.el = el;
        this.unsubscribe = this.store.subscribe((s) => this.draw(s));
    }

    private draw(s: WaitingSnapshot): void {
        const el = this.el;
        if (!el) return;
        const out = waitingStatus(s, this.plugin.t.process);
        if (!out) { el.hide(); return; }
        el.empty();
        setIcon(el.createSpan({ cls: 'ai-organiser-waiting-status-icon' }), JOB_ICONS.waiting);
        el.createSpan({ text: out.text });
        el.setAttribute('aria-label', out.tip);
        el.show();
    }

    dispose(): void {
        this.unsubscribe?.();
        this.unsubscribe = null;
        this.el?.remove();
        this.el = null;
    }
}
