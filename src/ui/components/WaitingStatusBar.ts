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
    const meetings = s.groups.find((g) => g.group === 'meetings')?.items.filter((i) => i.uncounted !== true) ?? [];
    const named = meetings.filter((i) => i.route.type === 'names').length;
    const toReview = meetings.filter((i) => i.route.type === 'meeting-review').length;
    const split = [named > 0 ? plural(t.statusToName, named) : '', toReview > 0 ? plural(t.statusToReview, toReview) : ''].filter(Boolean).join(', ');
    const at = s.parts.meetings > 0 && split ? parts.indexOf(plural(t.statusParts.meetings, s.parts.meetings)) : -1;
    if (at >= 0) parts[at] = `${parts[at]} (${split})`;
    if (!s.complete) parts.push(t.statusIncomplete);
    if (s.reading > 0) parts.push(plural(t.statusReading, s.reading));
    const tip = parts.length > 0 ? `${parts.join(', ')}. ${t.statusTip}` : t.statusTip;
    if (s.count > 0) {
        // Meetings first, then the notes to file (else the largest other kind), then how many more wait: short enough for a narrow window, the tip has all.
        const others = PROCESS_GROUPS.filter((g) => g !== 'meetings' && s.parts[g] > 0).sort((a, b) => Number(b === 'filing') - Number(a === 'filing') || s.parts[b] - s.parts[a]);
        const say = (g: (typeof others)[number]): string => plural(g === 'filing' ? t.statusNotes : t.statusParts[g], s.parts[g]);
        const shown = [...(s.parts.meetings > 0 ? [plural(t.statusParts.meetings, s.parts.meetings)] : []), ...others.slice(0, 1).map(say)];
        const rest = others.slice(1).reduce((n, g) => n + s.parts[g], 0);
        if (rest > 0) shown.push(`+${rest}`);
        return { text: shown.join(' · '), tip };
    }
    if (!s.complete) return { text: t.statusIncomplete, tip };
    if (s.reading > 0) return { text: plural(t.statusReading, s.reading), tip };
    return null;
}

export class WaitingStatusBar {
    private el: HTMLElement | null = null;
    private unsubscribe: (() => void) | null = null;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly store: WaitingStore, private readonly open: (at?: 'meetings') => void) {}

    private meetings = false;

    mount(): void {
        if (Platform.isMobile || this.el || typeof this.plugin.addStatusBarItem !== 'function') return;
        const el = this.plugin.addStatusBarItem();
        el.addClass('ai-organiser-waiting-status-item');
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.hide();
        const go = (): void => this.open(this.meetings ? 'meetings' : undefined);
        el.addEventListener('click', go);
        el.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
        this.el = el;
        this.unsubscribe = this.store.subscribe((s) => this.draw(s));
    }

    private draw(s: WaitingSnapshot): void {
        const el = this.el;
        if (!el) return;
        this.meetings = s.parts.meetings > 0;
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
