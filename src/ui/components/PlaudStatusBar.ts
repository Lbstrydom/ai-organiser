/**
 * "N new Plaud recordings" in the status bar. Desktop only, hidden at zero and while the feature is off. A click opens the recordings
 * list. It follows the runtime's sticky check status; it never starts work itself.
 */
import { Notice, Platform, debounce } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { plural } from '../../utils/plural';
import { plaudImportActive } from '../../services/plaudImport/plaudGate';
import { meetingIdentityOf } from '../../services/meetingPipeline/meetingClaim';
import { isUnderWay } from '../../services/meetingPipeline/processingJournal';

export class PlaudStatusBar {
    private el: HTMLElement | null = null;
    private review: HTMLElement | null = null;
    private names: HTMLElement | null = null;
    private underWay = new Set<string>();
    private readonly refreshReview = debounce(() => this.updateReview(), 1500, true);
    private unsubscribe: (() => void) | null = null;

    constructor(private readonly plugin: AIOrganiserPlugin, private readonly open: () => void, private readonly openReview: () => void = () => undefined, private readonly openSetup: () => void = () => undefined, private readonly openNames: () => void = () => undefined) {}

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
        this.unsubscribe = runtime.subscribe(() => { this.followProcessing(); this.update(); this.updateNames(); this.refreshReview(); });
        this.followProcessing();
        this.update();
        // The unreviewed-actions badge reads only the metadata cache (no note is opened); it follows cache changes, debounced.
        const rv = this.plugin.addStatusBarItem();
        rv.addClass('ai-organiser-plaud-status-item');
        rv.setAttribute('role', 'button');
        rv.setAttribute('tabindex', '0');
        rv.hide();
        rv.addEventListener('click', this.openReview);
        rv.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.openReview(); } });
        this.review = rv;
        this.plugin.registerEvent(this.plugin.app.metadataCache.on('resolved', () => this.refreshReview()));
        this.updateReview();
        this.updateNames();
    }

    /** "N meetings waiting for names". The item is made when there is something to say, so nothing changes for someone who never uses it. */
    private updateNames(): void {
        const service = this.plugin.plaudImport?.names;
        if (!service || (!this.names && !service.isStarted())) return;
        const { waiting, toCheck } = service.counts();
        if (waiting + toCheck === 0 || !plaudImportActive(this.plugin.settings)) { this.names?.hide(); return; }
        const t = this.plugin.t;
        if (!this.names) {
            const el = this.plugin.addStatusBarItem();
            el.addClass('ai-organiser-plaud-status-item');
            el.setAttribute('role', 'button');
            el.setAttribute('tabindex', '0');
            el.addEventListener('click', this.openNames);
            el.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.openNames(); } });
            this.names = el;
        }
        const text = waiting > 0 ? plural(t.meetingPipeline.namesWaiting, waiting) : plural(t.meetingNames.statusToCheck, toCheck);
        const h = service.health();
        const trouble = h.unreadable + h.missing.length > 0 ? ` ${formatGuidance(describeError(t, 'meeting-people-unreadable'))}` : '';
        this.names.setText(text);
        this.names.setAttribute('aria-label', `${text}. ${t.meetingNames.statusTip}.${trouble}`);
        this.names.show();
    }

    /** Meetings whose note still says `aio-actions: pending`: the count, and after 48 hours the age of the oldest. */
    private updateReview(): void {
        const el = this.review;
        if (!el) return;
        const s = this.plugin.settings;
        if (!plaudImportActive(s)) { el.hide(); return; }
        const cache = this.plugin.app.metadataCache;
        let count = 0;
        let oldest = Number.POSITIVE_INFINITY;
        for (const file of this.plugin.app.vault.getMarkdownFiles()) {
            const fm = cache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
            // Only a real meeting note counts, the same strict test the review window applies (a well-formed id and a known note type).
            if (fm?.['aio-actions'] !== 'pending' || meetingIdentityOf(fm) === null) continue;
            count++;
            const recorded = typeof fm.recorded === 'string' ? Date.parse(fm.recorded) : file.stat.ctime;
            oldest = Math.min(oldest, Number.isFinite(recorded) ? recorded : file.stat.ctime);
        }
        if (count === 0) { el.hide(); return; }
        const t = this.plugin.t.meetingPipeline;
        const days = Math.floor((Date.now() - oldest) / 86_400_000);
        el.setText(plural(days >= 2 ? t.badgeOldest.replace('{days}', String(days)) : t.badgeMeetings, count));
        el.setAttribute('aria-label', t.reviewTitle);
        el.show();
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
        const count = runtime.checkStatus().newCount ?? 0;
        if (count <= 0 || !this.plugin.settings.plaudAutoCheck) { el.hide(); return; }
        el.setText(plural(this.plugin.t.meetingPipeline.statusNewRecordings, count));
        el.show();
    }

    private signedOut(): boolean {
        return plaudImportActive(this.plugin.settings) && this.plugin.settings.plaudAutoCheck && this.plugin.plaudImport?.checkStatus().code === 'plaud-signed-out';
    }

    dispose(): void {
        this.unsubscribe?.();
        this.el?.remove();
        this.el = null;
        this.review?.remove();
        this.review = null;
        this.names?.remove();
        this.names = null;
    }
}
