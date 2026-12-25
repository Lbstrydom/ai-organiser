/**
 * Research Usage Service
 *
 * Tracks operation counts and estimated spend by day/month/provider/tier.
 * Provides budget status snapshots and guardrail enforcement (AD-11, AD-12).
 * Persists to AI-Organiser/Config/research-usage.json.
 */

import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import type { AIOrganiserSettings } from '../../core/settings';
import { resolvePluginPath } from '../../core/settings';
import { ensureFolderExists } from '../../utils/minutesUtils';
import type { PaidTier, UsageLedger, ResearchBudgetStatus, BudgetStatusLevel } from './researchTypes';
import { logger } from '../../utils/logger';
import { FIXED } from '../../core/fixedValues';

/** Per-operation cost estimates (AD-18). Not billing-accurate — documented approximations. */
const COST_PER_OPERATION: Record<PaidTier, number> = {
    'brightdata-serp': 0.003,
    'web-unlocker': 0.001,
    'scraping-browser': 0.010,
    'claude-web-search': 0.010,
};

function createEmptyLedger(): UsageLedger {
    const now = new Date();
    return {
        version: 1,
        month: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`,
        totals: { estimatedUsd: 0, operations: 0 },
        byProvider: {},
        dailyCounts: {},
    };
}

function getCurrentMonth(): string {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getTodayKey(): string {
    const now = new Date();
    return now.toISOString().slice(0, 10);
}

const isCount = (n: unknown): boolean => typeof n === 'number' && n >= 0 && Number.isFinite(n);

function isLedger(value: unknown): value is UsageLedger {
    const { version, month, totals, byProvider, dailyCounts } = (value ?? {}) as Partial<UsageLedger>;
    return isCount(version) && version !== 0 && typeof month === 'string' && /^\d{4}-\d{2}$/.test(month) && isCount(totals?.estimatedUsd) && isCount(totals?.operations)
        && typeof byProvider === 'object' && byProvider !== null
        && Object.values(byProvider).every((entry: UsageLedger['byProvider'][string] | null) => isCount(entry?.count) && isCount(entry?.estimatedUsd))
        && Object.values(dailyCounts ?? {}).every((day: unknown) => typeof day === 'object' && day !== null && !Array.isArray(day) && Object.values(day).every(isCount));
}

/** What the file holds and what was counted while it could not be read. */
function added(kept: UsageLedger, more: UsageLedger): UsageLedger {
    const sum = { ...kept, totals: { ...kept.totals }, byProvider: { ...kept.byProvider }, dailyCounts: { ...kept.dailyCounts } };
    sum.totals.estimatedUsd += more.totals.estimatedUsd;
    sum.totals.operations += more.totals.operations;
    for (const [name, { count, estimatedUsd }] of Object.entries(more.byProvider)) {
        const was = sum.byProvider[name] ?? { count: 0, estimatedUsd: 0 };
        sum.byProvider[name] = { count: was.count + count, estimatedUsd: was.estimatedUsd + estimatedUsd };
    }
    for (const [day, counts] of Object.entries(more.dailyCounts ?? {})) {
        sum.dailyCounts[day] = { ...sum.dailyCounts[day] };
        for (const [name, count] of Object.entries(counts)) sum.dailyCounts[day][name] = (sum.dailyCounts[day][name] ?? 0) + count;
    }
    return sum;
}

export class ResearchUsageService {
    private ledger: UsageLedger;
    private readonly filePath: string;
    private loading: Promise<void> | null = null;
    private unreadable = false;
    /** One write after the other, so an older count never lands last. */
    private writing: Promise<void> = Promise.resolve();

    constructor(
        private app: App,
        private settings: AIOrganiserSettings,
    ) {
        this.ledger = createEmptyLedger();
        const folder = resolvePluginPath(settings, 'Config', 'Config');
        this.filePath = `${folder}/research-usage.json`;
    }

    /** Ensure ledger is loaded from disk, once: two operations at the same time wait for the same reading. */
    ensureLoaded(): Promise<void> {
        return this.loading ??= this.loadLedger().then((ledger) => {
            // Not read now: count on in memory, write nothing over the file, and read it again the next time.
            this.unreadable = ledger === null;
            this.checkMonthRollover();
            if (ledger === null) this.loading = null;
            else if (ledger.month === this.ledger.month) this.ledger = added(ledger, this.ledger);
        });
    }

    /** Record a single paid operation. Persists to disk after recording. */
    async recordOperation(tier: PaidTier): Promise<void> {
        await this.ensureLoaded();
        this.checkMonthRollover();

        const cost = COST_PER_OPERATION[tier] ?? 0;
        this.ledger.totals.estimatedUsd += cost;
        this.ledger.totals.operations += 1;

        if (!this.ledger.byProvider[tier]) {
            this.ledger.byProvider[tier] = { count: 0, estimatedUsd: 0 };
        }
        this.ledger.byProvider[tier].count += 1;
        this.ledger.byProvider[tier].estimatedUsd += cost;

        // Track daily counts for informational display
        const today = getTodayKey();
        if (!this.ledger.dailyCounts) this.ledger.dailyCounts = {};
        if (!this.ledger.dailyCounts[today]) this.ledger.dailyCounts[today] = {};
        this.ledger.dailyCounts[today][tier] = (this.ledger.dailyCounts[today][tier] || 0) + 1;

        await this.persistLedger();
    }

    /** Record a free-tier operation for informational tracking only. */
    async recordFreeOperation(provider: string): Promise<void> {
        await this.ensureLoaded();
        this.checkMonthRollover();
        const today = getTodayKey();
        if (!this.ledger.dailyCounts) this.ledger.dailyCounts = {};
        if (!this.ledger.dailyCounts[today]) this.ledger.dailyCounts[today] = {};
        this.ledger.dailyCounts[today][provider] = (this.ledger.dailyCounts[today][provider] || 0) + 1;
        await this.persistLedger();
    }

    /** Get current budget status against configured thresholds. */
    getBudgetStatus(): ResearchBudgetStatus {
        // Obsidian can stay open into a new month: what was spent last month must not block this one.
        this.checkMonthRollover();
        if (!this.settings.enableResearchUsageGuardrails) {
            return { level: 'ok', estimatedSpendUsd: this.ledger.totals.estimatedUsd, budgetUsd: 0, percentUsed: 0 };
        }

        const budget = this.settings.researchMonthlyBudgetUsd;
        const spent = this.ledger.totals.estimatedUsd;
        const percent = budget > 0 ? Math.round((spent / budget) * 100) : 0;

        let level: BudgetStatusLevel = 'ok';
        let message: string | undefined;

        if (this.settings.researchBlockAtLimit && percent >= 100) {
            level = 'blocked';
            message = `Monthly budget limit reached (~$${spent.toFixed(2)}).`;
        } else if (percent >= FIXED.researchWarnPercent) {
            level = 'warn';
            message = `Estimated spend: ~$${spent.toFixed(2)} of $${budget.toFixed(2)} monthly budget (${percent}%)`;
        }

        return { level, estimatedSpendUsd: spent, budgetUsd: budget, percentUsed: percent, message };
    }

    /** Get formatted summary for UI display. */
    getUsageSummary(): { estimatedUsd: string; operations: number; status: BudgetStatusLevel } {
        const status = this.getBudgetStatus();
        return {
            estimatedUsd: `$${this.ledger.totals.estimatedUsd.toFixed(2)}`,
            operations: this.ledger.totals.operations,
            status: status.level,
        };
    }

    /**
     * Convenience check for a specific tier. Returns whether the operation is allowed
     * and an optional user-facing message (warning or block reason).
     * Orchestrator calls this before each paid operation.
     */
    checkBudget(_tier: PaidTier): { allowed: boolean; message?: string } {
        if (!this.settings.enableResearchUsageGuardrails) {
            return { allowed: true };
        }

        const status = this.getBudgetStatus();
        if (status.level === 'blocked') {
            const budget = this.settings.researchMonthlyBudgetUsd;
            return {
                allowed: false,
                message: `Monthly budget limit reached (~$${status.estimatedSpendUsd.toFixed(2)} of $${budget.toFixed(2)}). Override or adjust budget in settings.`,
            };
        }
        if (status.level === 'warn') {
            return { allowed: true, message: status.message };
        }
        return { allowed: true };
    }

    /** Reset ledger to empty state. Used from settings UI. */
    async resetUsage(): Promise<void> {
        await this.ensureLoaded();
        this.ledger = createEmptyLedger();
        await this.persistLedger();
    }

    /** Get raw ledger for settings display. */
    getLedger(): UsageLedger {
        return { ...this.ledger };
    }

    // ═══ PRIVATE ═══

    /** Keeps the broken file aside, beside an older one; null when that cannot be done, so that nothing is written over it. */
    private async setAside(file: TFile): Promise<UsageLedger | null> {
        logger.warn('Research', 'Research usage ledger malformed, creating backup and starting fresh');
        const aside = this.filePath + '.bak';
        try {
            await this.app.vault.rename(file, this.app.vault.getAbstractFileByPath(aside) ? `${aside}-${Date.now()}` : aside);
            return createEmptyLedger();
        } catch {
            logger.warn('Research', 'The malformed ledger could not be kept aside');
            return null;
        }
    }

    /** Load ledger from disk; null when the file is there and cannot be read now. Handles malformed files gracefully (AD-11). */
    private async loadLedger(): Promise<UsageLedger | null> {
        try {
            const file = this.app.vault.getAbstractFileByPath(this.filePath);
            if (!file || !(file instanceof TFile)) return createEmptyLedger();

            const content = await this.app.vault.read(file);
            let parsed: unknown;
            try {
                parsed = JSON.parse(content);
            } catch {
                return await this.setAside(file);
            }

            return isLedger(parsed) ? parsed : await this.setAside(file);
        } catch {
            logger.warn('Research', 'The research usage ledger could not be read');
            return null;
        }
    }

    /** Check if month has rolled over; reset if so. */
    private checkMonthRollover(): void {
        const currentMonth = getCurrentMonth();
        if (this.ledger.month !== currentMonth) {
            this.ledger = createEmptyLedger();
        }
    }

    /** Persist ledger to disk. */
    private persistLedger(): Promise<void> {
        return (this.writing = this.writing.then(() => this.writeLedger()));
    }

    private async writeLedger(): Promise<void> {
        if (this.unreadable) return;
        try {
            const folder = resolvePluginPath(this.settings, 'Config', 'Config');
            await ensureFolderExists(this.app.vault, folder);
            const json = JSON.stringify(this.ledger, null, 2);
            const file = this.app.vault.getAbstractFileByPath(this.filePath);
            if (file && file instanceof TFile) {
                await this.app.vault.modify(file, json);
            } else {
                await this.app.vault.create(this.filePath, json);
            }
        } catch (e) {
            logger.warn('Research', 'Failed to persist research usage ledger:', e);
        }
    }
}
