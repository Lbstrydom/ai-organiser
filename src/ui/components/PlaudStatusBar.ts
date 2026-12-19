/**
 * The Plaud status item: only what the "N waiting" item must not swallow. It says when the sign-in expired and how many recordings are
 * being made into notes, and it says once when one is finished or has failed ("note is ready"). The counts of new recordings, meetings
 * to review and meetings waiting for names live in the one waiting item (`WaitingStatusBar`). Desktop only; it follows the runtime's
 * sticky check status and never starts work itself.
 */
import { Notice, Platform } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { plural } from '../../utils/plural';
import { plaudImportActive } from '../../services/plaudImport/plaudGate';
import { isUnderWay } from '../../services/meetingPipeline/processingJournal';

export class PlaudStatusBar {
    private el: HTMLElement | null = null;
    private underWay = new Set<string>();
    private unsubscribe: (() => void) | null = null;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly open: () => void, private readonly openSetup: () => void = () => undefined) {}

    mount(): void {
        const runtime = this.plugin.plaudImport;
        if (!runtime || Platform.isMobile || this.el || typeof this.plugin.addStatusBarItem !== 'function') return;
        const el = this.plugin.addStatusBarItem();
        el.addClass('ai-organiser-plaud-status-item');
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.setAttribute('aria-label', this.plugin.t.meetingPipeline.statusNewTooltip);
        el.hide();
        // A signed-out status opens the setup; otherwise the recordings list.
        const activate = (): void => { if (this.signedOut()) this.openSetup(); else this.open(); };
        el.addEventListener('click', activate);
        el.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); } });
        this.el = el;
        this.unsubscribe = runtime.subscribe(() => { this.followProcessing(); this.update(); });
        this.followProcessing();
        this.update();
    }

    /** Says once when a recording this session saw under way is finished or has failed: the window may be closed by then. */
    private followProcessing(): void {
        const proc = this.plugin.plaudImport?.processing;
        if (!proc) return;
        const t = this.plugin.t.meetingPipeline;
        const entries = proc.entries();
        // A written note gets its final name just after it is saved as written, so it is announced only when its worker has ended: the
        // message must carry the name the person will find.
        const going = entries.filter((e) => isUnderWay(e) || (this.underWay.has(e.plaudId) && e.stage === 'written' && (e.renameIntent !== undefined || proc.isWorkingOn(e.plaudId))));
        const still = new Set(going.map((e) => e.plaudId));
        for (const e of entries) {
            if (!this.underWay.has(e.plaudId) || still.has(e.plaudId) || (e.stage !== 'written' && e.stage !== 'failed')) continue;
            const name = e.notePath.slice(e.notePath.lastIndexOf('/') + 1).replace(/\.md$/i, '');
            new Notice((e.stage === 'written' ? t.processingReady : t.processingNotDone).replace('{name}', () => name), 8000);
        }
        this.underWay = still;
    }

    private update(): void {
        const el = this.el;
        const runtime = this.plugin.plaudImport;
        if (!el || !runtime) return;
        // Quiet and sticky: the sign-in expired. One status item, no notice, until a check works again.
        if (this.signedOut()) {
            const t = this.plugin.t.meetingPipeline;
            el.setText(t.statusSignedOut);
            el.setAttribute('aria-label', t.statusSignedOutTip);
            el.show();
            return;
        }
        el.setAttribute('aria-label', this.plugin.t.meetingPipeline.statusNewTooltip);
        if (this.underWay.size > 0 && runtime.processing.enabled() && !runtime.processing.pausedCode) {
            el.setText(plural(this.plugin.t.meetingPipeline.statusProcessing, this.underWay.size));
            el.show();
            return;
        }
        el.hide();
    }

    private signedOut(): boolean {
        return plaudImportActive(this.plugin.settings) && this.plugin.settings.plaudAutoCheck && this.plugin.plaudImport?.checkStatus().code === 'plaud-signed-out';
    }

    dispose(): void {
        this.unsubscribe?.();
        this.el?.remove();
        this.el = null;
    }
}
