/**
 * Visual search consent + status panel (plan §10b Settings registration, C15/C17/C18).
 *
 * Mounted INSIDE the Semantic Search settings block, deliberately UNGATED on the
 * `visual-search` feature flag (C17): the user must be able to read the destination/
 * privacy copy and click Enable BEFORE the feature is on. Only indexing workers,
 * retrieval, and destructive teardown gate on `isFeatureEnabled('visual-search')`.
 *
 * The page reads: what does the job now, the key, Start, then the options. The pre-start copy names ALL THREE
 * vault-exit flows (C18): page images → embedding backend; matching page text → active LLM (default on, named);
 * rendered page images → active vision LLM (default off, C5). No page leaves before Start (`visualStart.ts`).
 */
import { Notice, Setting } from 'obsidian';
import { BaseSettingSection } from './BaseSettingSection';
import { PLUGIN_SECRET_IDS } from '../../core/secretIds';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { getCohereVisualApiKey } from '../../services/apiKeyHelpers';
import { toldText } from '../../services/aiFailure';
import { capabilityChoice } from '../../services/azure/resolveAzureCapability';
import { pagePictureUse } from '../../services/visualEmbedding/cohereV4VisualEmbeddingService';
import { chooseCohereForNewKey, chooseVisualCompany, companyOf, hasVisualConsent, offerVisualStart, testPagePictures, visualWorkload } from '../../services/visualEmbedding/visualStart';
import { isFeatureEnabled, resolveDisable } from '../../services/featureService';
import { selectVisualBackend, fnv1a64Hex, type VisualBackendSelection } from '../../services/visualEmbedding/visualBackendResolver';
import { probeAzureCohereV4Image } from '../../services/visualEmbedding/azureCohereV4ImageProbe';
import { isAzureMode } from '../../services/azure/endpointResolver';
import { logger } from '../../utils/logger';

export class VisualSearchSettingsSection extends BaseSettingSection {
    private busy = false;
    private timer: number | null = null;

    async display(): Promise<void> {
        const t = this.plugin.t.settings.visualSearch;
        const container = this.containerEl;
        const enabled = isFeatureEnabled(this.plugin.settings, 'visual-search');
        const selection = await selectVisualBackend(this.plugin);
        const hasKey = !!await getCohereVisualApiKey(this.plugin);
        const azure = isAzureMode(this.plugin.settings);
        const byo = !azure || capabilityChoice(this.plugin, 'visual-embeddings').mode === 'byo';
        const ready = selection.kind === 'ready' ? selection.cfg : null;
        const started = !!ready && enabled && hasVisualConsent(this.plugin.settings, ready);
        const name = ready ? (companyOf(ready) === 'azure' ? 'Azure' : 'Cohere') : byo || hasKey ? 'Cohere' : 'Azure';

        container.createEl('p', { text: t.description, cls: 'setting-item-description' });

        // ── One state: what does the job, whether it was tested, and how far it is ──
        const status = container.createEl('p', { cls: 'setting-item-description ai-organiser-visual-status' });
        const tested = ready ? await this.testedText(ready) : { text: '', failed: false };
        // Shown only when the reading has stopped with PDFs left: a batch that failed is not tried again by itself.
        const retry = new Setting(container)
            .setName(t.retryButton)
            .addButton((btn) => btn.setButtonText(t.retryButton).onClick(() => { void this.after(() => this.plugin.restartVisualLane()); }));
        const draw = (): void => {
            status.setText([this.stateLine(enabled, selection, started, hasKey, tested.failed), tested.text].filter(Boolean).join(' '));
            retry.settingEl.toggleClass('ai-organiser-hidden', !(started && this.stoppedWithSomeLeft()));
        };
        draw();
        this.watch(status, draw, started);
        if (name === 'Cohere' && ready) {
            const note = container.createEl('p', { text: `${t.trialNote} `, cls: 'setting-item-description' });
            note.createEl('a', { text: t.trialLink, href: 'https://docs.cohere.com/docs/rate-limits' });
        }

        if (selection.kind === 'probe-needed') {
            new Setting(container)
                .setName(t.probeButton)
                .setDesc(t.statusProbeNeeded)
                .addButton((btn) => btn.setButtonText(t.probeButton).setCta().onClick(() => { void this.runProbe(selection); }));
        }
        // With both at hand, say which one is used and let it be changed.
        if (azure && hasKey) {
            const other = byo ? 'azure' : 'cohere';
            new Setting(container)
                .setName(byo ? t.useAzure : t.useCohere)
                .setDesc(byo ? t.useAzureDesc : t.useCohereDesc)
                .addButton((btn) => btn.setButtonText(byo ? t.useAzure : t.useCohere).onClick(() => {
                    void this.after(async () => {
                        await chooseVisualCompany(this.plugin, other);
                        await this.plugin.restartVisualLane();
                        await testPagePictures(this.plugin);
                    });
                }));
        }

        // ── BYO Cohere key — dedicated secret (C22) ──
        this.renderApiKeyField({
            name: t.byoKeyName,
            desc: byo || !hasKey ? t.byoKeyDesc : t.byoKeyUnused,
            secretId: PLUGIN_SECRET_IDS.COHERE_VISUAL,
            onChange: () => {
                void this.after(async () => {
                    if (!await getCohereVisualApiKey(this.plugin)) return;
                    await chooseCohereForNewKey(this.plugin);
                    // With a yes given before, the key may be all that was missing: start the reading now.
                    await this.plugin.restartVisualLane();
                    await testPagePictures(this.plugin);
                });
            },
        });

        // ── What leaves, then Start ──
        const consent = container.createDiv({ cls: 'ai-organiser-visual-consent' });
        consent.createEl('strong', { text: t.consentHeading });
        const list = consent.createEl('ul');
        list.createEl('li', { text: t.consentIndexing.replace('{backend}', name) });
        list.createEl('li', { text: t.consentPageText });
        list.createEl('li', { text: t.consentSynthesisImages });
        this.renderStart(enabled, !!ready && !tested.failed, started);
        this.renderOptions();
    }

    private renderStart(enabled: boolean, ready: boolean, started: boolean): void {
        const t = this.plugin.t.settings.visualSearch;
        const paused = this.plugin.settings.visualSearchPaused;
        if (ready && !started) {
            new Setting(this.containerEl)
                .setName(t.startButton)
                .addButton((btn) => btn.setButtonText(t.startButton).setCta().onClick(() => { void offerVisualStart(this.plugin, true); }));
        }
        if (started) {
            new Setting(this.containerEl)
                .setName(paused ? t.resumeButton : t.stopButton)
                .setDesc(paused ? '' : t.stopDesc)
                .addButton((btn) => btn.setButtonText(paused ? t.resumeButton : t.stopButton).onClick(() => {
                    void this.after(async () => {
                        this.plugin.settings.visualSearchPaused = !paused;
                        await this.plugin.saveSettings();
                        await this.plugin.restartVisualLane();
                    });
                }));
        }
        if (!enabled) return;
        new Setting(this.containerEl)
            .setName(t.disableButton)
            .setDesc(t.disableDesc)
            .addButton((btn) => btn.setButtonText(t.disableButton).onClick(() => {
                const { flags } = resolveDisable(this.plugin.settings, 'visual-search');
                void this.plugin.applyFeatureFlags(flags);
            }));
    }

    private renderOptions(): void {
        const t = this.plugin.t.settings.visualSearch;
        const container = this.containerEl;

        // ── Per-flow consent toggles (C18 #2 / C5 #3) ──
        new Setting(container)
            .setName(t.pageTextToggle)
            .setDesc(t.pageTextToggleDesc)
            .addToggle((toggle) => toggle
                .setValue(this.plugin.settings.allowVisualPageTextInRag)
                .onChange(async (value) => {
                    this.plugin.settings.allowVisualPageTextInRag = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(container)
            .setName(t.synthesisImagesToggle)
            .setDesc(t.synthesisImagesToggleDesc)
            .addToggle((toggle) => toggle
                .setValue(this.plugin.settings.allowVisualSynthesisImages)
                .onChange(async (value) => {
                    this.plugin.settings.allowVisualSynthesisImages = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(container)
            .setName(t.maxPagesLabel)
            .setDesc(t.maxPagesDesc)
            .addSlider((slider) => slider
                .setLimits(1, 100, 1)
                .setValue(this.plugin.settings.maxVisualPagesPerAttachment)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.plugin.settings.maxVisualPagesPerAttachment = value;
                    await this.plugin.saveSettings();
                }));

        container.createEl('p', { text: t.pptGuidance, cls: 'setting-item-description' });
    }

    /** Nothing is running or waiting, nobody stopped it, and not all is read. */
    private stoppedWithSomeLeft(): boolean {
        const service = this.plugin.visualService;
        if (!service || service.isReading || this.plugin.settings.visualSearchPaused || this.plugin.visualCooldown?.isCoolingDown()) return false;
        const { done, total } = service.progress();
        return done < total;
    }

    private stateLine(enabled: boolean, selection: VisualBackendSelection, started: boolean, hasKey: boolean, failed: boolean): string {
        const t = this.plugin.t.settings.visualSearch;
        if (this.busy) return t.statusTesting;
        switch (selection.kind) {
            case 'ready': {
                const name = companyOf(selection.cfg) === 'azure' ? `Azure "${selection.cfg.modelId}"` : 'Cohere';
                const unused = companyOf(selection.cfg) === 'azure' && hasKey ? ` ${t.keyNotUsed}` : '';
                if (!started) return (failed ? t.statusTestFailed : t.statusNotStarted).replace('{company}', name) + unused;
                const out = visualWorkload(this.plugin);
                // While the reading is still being set up there is no count yet.
                const progress = this.plugin.visualService?.progress() ?? { done: 0, total: out.pdfs };
                const key = this.plugin.visualCooldown?.isCoolingDown() ? t.statusLimit
                    : this.plugin.settings.visualSearchPaused ? t.statusPaused
                        : this.stoppedWithSomeLeft() ? t.statusPartly
                            // Only Cohere's own address has a pace of ours; said while something is left to do.
                            : companyOf(selection.cfg) === 'cohere' && progress.done < progress.total
                                ? `${t.statusReading} ${t.pace.replace('{rpm}', String(this.plugin.settings.cohereVisualRpm))}` : t.statusReading;
                const left = out.keptOut ? ` ${t.keptOut.replace('{pdfs}', String(out.keptOut)).replace('{folders}', out.folders.join(', '))}` : '';
                return key.replace('{company}', name).replace('{done}', String(progress.done)).replace('{total}', String(progress.total)) + unused + left;
            }
            case 'probe-needed':
                return t.statusProbeNeeded;
            case 'unavailable':
                // A saved key that the Azure choice leaves unused is the thing to say, not that Azure has no name.
                if (hasKey && selection.reason === 'no-deployment') return t.statusKeyNotChosen;
                if (!enabled && selection.reason === 'missing-key') return t.statusDisabled;
                switch (selection.reason) {
                    case 'off': return t.statusOff;
                    case 'missing-key': return t.statusMissingKey;
                    case 'no-deployment': return t.statusNoDeployment;
                    case 'no-endpoint': return t.statusNoEndpoint;
                    case 'azure-foundry-key-missing':
                        return formatGuidance(describeError(this.plugin.t, selection.reason));
                    case 'azure-unsupported-no-byo': return t.statusAzureUnsupportedNoByo;
                }
        }
    }

    private async testedText(cfg: NonNullable<Extract<VisualBackendSelection, { kind: 'ready' }>['cfg']>): Promise<{ text: string; failed: boolean }> {
        const t = this.plugin.t.settings.visualSearch;
        const use = pagePictureUse(cfg);
        const unclear = await this.plugin.aiHeard.unclearOf(use);
        if (unclear) return { text: `✗ ${toldText(this.plugin.t, unclear)}`, failed: false };
        const heard = await this.plugin.aiHeard.of(use);
        if (!heard) return { text: t.notTested, failed: false };
        return heard.failure
            ? { text: `✗ ${toldText(this.plugin.t, heard.failure)}`, failed: heard.failure === 'key-refused' }
            : { text: t.testedOk.replace('{date}', new Date(heard.at).toLocaleDateString()), failed: false };
    }

    /** While the page is shown, keep the count of PDFs read up to date. */
    private watch(el: HTMLElement, draw: () => void, started: boolean): void {
        if (this.timer !== null) window.clearInterval(this.timer);
        this.timer = null;
        if (!started) return;
        this.timer = window.setInterval(() => {
            if (el.isConnected) draw();
            else if (this.timer !== null) { window.clearInterval(this.timer); this.timer = null; }
        }, 5000);
    }

    /** One change at a time, then draw the page again and ask to start if that is now possible. */
    private async after(change: () => Promise<void>): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        this.containerEl.querySelector('.ai-organiser-visual-status')?.setText(this.plugin.t.settings.visualSearch.statusTesting);
        try {
            await change();
        } finally {
            this.busy = false;
        }
        await this.rerender();
        if (this.plugin.settings.featureFlags?.['visual-search'] !== false) await offerVisualStart(this.plugin);
    }

    /** Run the DP-2 probe; persist ONLY definitive results (CA2 — never `needs-retry`). */
    private async runProbe(selection: Extract<VisualBackendSelection, { kind: 'probe-needed' }>): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        const t = this.plugin.t.settings.visualSearch;
        const notice = new Notice(t.statusProbeRunning, 0);
        try {
            const result = await probeAzureCohereV4Image(selection.cfg, fnv1a64Hex, () => Date.now());
            if (result.status === 'needs-retry') {
                new Notice(t.probeRetry.replace('{reason}', result.reason ?? 'unknown'));
            } else {
                this.plugin.settings.azureVisualImageProbe = result;
                await this.plugin.saveSettings();
                new Notice(result.status === 'supported'
                    ? t.probeSupported
                    : t.probeUnsupported.replace('{reason}', result.reason ?? 'unknown'));
            }
        } catch (e) {
            // probeAzureCohereV4Image never throws by contract — belt and braces.
            logger.error('Search', `Visual probe failed unexpectedly: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            notice.hide();
            this.busy = false;
            // Start again with what is known now; a stopped reading stays stopped, and only a company without a yes is asked about.
            this.plugin.settings.visualSearchDeclined = '';
            await this.plugin.restartVisualLane();
            await this.rerender();
            await offerVisualStart(this.plugin);
        }
    }

    private async rerender(): Promise<void> {
        await this.settingTab.render();
    }
}
