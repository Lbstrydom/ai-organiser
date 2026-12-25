/**
 * Specialist Providers Settings Section
 * Unified section for all feature-specific LLM/API provider configurations.
 * Consolidates YouTube (Gemini), PDF (Claude/Gemini) and Audio Transcription (Whisper)
 * provider/key configs in one visible place.
 */

import { Setting } from 'obsidian';
import { BaseSettingSection } from './BaseSettingSection';
import { readAiFacts } from '../../services/aiJobFacts';
import { answerJob, companyName, jobNeedText, wayByRoute, waysFor, type AiFacts, type AiJobId } from '../../services/aiJobs';
import { KEY_PAGES } from '../../services/keyCompany';
import { PLUGIN_SECRET_IDS, PROVIDER_TO_SECRET_ID } from '../../core/secretIds';
import type { AdapterType } from '../../services/adapters';
import { buildProviderOptions } from '../../services/adapters/providerRegistry';
import { isAzureMode } from '../../services/azure/endpointResolver';

export class SpecialistProvidersSettingsSection extends BaseSettingSection {
    async display(): Promise<void> {
        const t = this.plugin.t;
        const sp = t.settings.specialistProviders;
        const secretStorage = this.plugin.secretStorageService;
        const hasSecretStorage = secretStorage.isAvailable();
        const mainProvider = this.plugin.settings.cloudServiceType;

        // Section header
        this.createSectionHeader(sp?.title || 'Specialist providers', 'key');

        // Description
        const descEl = this.containerEl.createDiv({ cls: 'ai-organiser-settings-info' });
        descEl.createEl('p', {
            text: sp?.description || 'Some features require specific AI providers. Configure dedicated API keys here — they inherit from your main provider when possible.',
            cls: 'setting-item-description'
        });

        // === YOUTUBE (Gemini) — visible in all modes (Azure has no YouTube path) ===
        await this.renderYouTubeProvider(hasSecretStorage, mainProvider);

        if (isAzureMode(this.plugin.settings)) {
            // In Azure mode, Audio / PDF / Embeddings route through Azure
            // automatically — replace their provider dropdowns with a read-only
            // "Handled automatically by Azure" status. NOT a fallback: these are
            // genuinely served by the configured Azure resource.
            this.renderAzureAutoStatus();
        } else {
            const facts = await readAiFacts(this.plugin);
            if (facts.ok) {
                this.renderPdfProvider(facts.value);
                this.renderAudioProvider(facts.value);
            } else this.containerEl.createEl('p', { text: t.yourAi.unreadable });
        }

        // === AUDIT (Any provider, Opus recommended) ===
        this.renderAuditProvider();
    }

    // ─── Azure auto-routing status (Audio / PDF / Embeddings) ───────────

    /** Read-only status replacing Audio/PDF/Embeddings dropdowns in Azure mode. */
    private renderAzureAutoStatus(): void {
        const az = this.plugin.t.settings.llm.azure;
        const box = this.containerEl.createDiv({ cls: 'ai-organiser-azure-auto-status' });
        box.createEl('strong', { text: az.handledByAzureHeading });
        box.createEl('p', { text: az.handledByAzureDesc, cls: 'setting-item-description' });
        const list = box.createEl('ul');
        list.createEl('li', { text: az.autoAudio, cls: 'setting-item-description' });
        list.createEl('li', { text: az.autoPdf, cls: 'setting-item-description' });
        list.createEl('li', { text: az.autoEmbeddings, cls: 'setting-item-description' });
    }

    // ─── YouTube (Gemini) ───────────────────────────────────────────────

    private async renderYouTubeProvider(hasSecretStorage: boolean, mainProvider: string): Promise<void> {
        const yt = this.plugin.t.settings.youtube;
        const sp = this.plugin.t.settings.specialistProviders;
        const secretStorage = this.plugin.secretStorageService;
        const isGeminiMainProvider = mainProvider === 'gemini';

        let hasGeminiSecret = false;
        let hasDedicatedYouTubeKey = false;

        if (hasSecretStorage) {
            const geminiSecretId = PROVIDER_TO_SECRET_ID.gemini;
            [hasDedicatedYouTubeKey, hasGeminiSecret] = await Promise.all([
                secretStorage.hasSecret(PLUGIN_SECRET_IDS.YOUTUBE),
                geminiSecretId ? secretStorage.hasSecret(geminiSecretId) : Promise.resolve(false)
            ]);
        }

        const hasGeminiMainPlainKey = isGeminiMainProvider && !!this.plugin.settings.cloudApiKey;
        const hasGeminiProviderPlainKey = !!this.plugin.settings.providerSettings?.gemini?.apiKey;
        const hasGeminiKey = hasGeminiSecret || hasGeminiMainPlainKey
            || hasGeminiProviderPlainKey || hasDedicatedYouTubeKey;

        // Sub-header
        this.containerEl.createEl('h4', { text: sp?.youtubeHeader || '🎬 YouTube — gemini' });

        // In Azure mode YouTube still needs a separate Gemini key — Azure has no
        // YouTube/Gemini path. This is a genuine separate requirement, NOT a
        // fallback, so the YouTube provider stays fully visible here.
        if (isAzureMode(this.plugin.settings)) {
            this.containerEl.createDiv({
                cls: 'setting-item-description',
                text: this.plugin.t.settings.llm.azure.youtubeSeparateNote,
            });
        }

        // Report the *actual* source of the key, not a blanket "using main key"
        // claim. Fixes the lying-UI case where the user's main provider is
        // Claude but a stale Gemini key sits in one of the fallback slots,
        // and the old label misled them into thinking YouTube was configured.
        if (hasGeminiKey) {
            const sourceText = this.describeYouTubeKeySource({
                hasDedicatedYouTubeKey,
                hasGeminiSecret,
                hasGeminiMainPlainKey,
                hasGeminiProviderPlainKey,
            });
            const statusEl = this.containerEl.createDiv({ cls: 'ai-organiser-settings-status' });
            statusEl.createEl('span', { text: sourceText, cls: 'ai-organiser-status-success' });
        }

        // Always render the key input — labeled "Replace" when a key already
        // exists — so the user can paste over a stale/invalid one without
        // hunting through menus. (User report 2026-04-23: Google rejected a
        // silently-stored key with no visible way to overwrite it.)
        this.renderApiKeyField({
            name: hasGeminiKey
                ? (yt?.replaceApiKey || 'Replace Gemini API key')
                : (yt?.apiKey || 'Gemini API key'),
            desc: hasGeminiKey
                ? (yt?.replaceApiKeyDesc || 'Paste a new key to overwrite the stored one. Leave blank to keep the existing key.')
                : (yt?.apiKeyDesc || 'Required for YouTube processing. Get a key from Google AI Studio.'),
            secretId: PLUGIN_SECRET_IDS.YOUTUBE,
            currentValue: this.plugin.settings.youtubeGeminiApiKey,
            placeholder: 'AIza...',
            onChange: (value) => {
                this.plugin.settings.youtubeGeminiApiKey = value;
                void this.plugin.saveSettings();
            }
        });

        if (hasGeminiKey && hasSecretStorage) {
            // Clear-stored-keys affordance: wipe BOTH the dedicated YouTube
            // secret and the standard Gemini secret, since either could be
            // the invalid one feeding into `getYouTubeGeminiApiKey`.
            new Setting(this.containerEl)
                .setName(yt?.clearStoredKey || 'Clear stored Gemini keys')
                .setDesc(yt?.clearStoredKeyDesc || 'Remove both the dedicated YouTube key and the main Gemini key from secret storage. Use this if Google is rejecting a stored key as invalid.')
                .addButton(btn => {
                    btn.setButtonText(yt?.clearStoredKeyButton || 'Clear keys')
                        .setWarning()
                        .onClick(async () => {
                            await secretStorage.removeSecret(PLUGIN_SECRET_IDS.YOUTUBE);
                            const geminiSecretId = PROVIDER_TO_SECRET_ID.gemini;
                            if (geminiSecretId) {
                                await secretStorage.removeSecret(geminiSecretId);
                            }
                            this.plugin.settings.youtubeGeminiApiKey = '';
                            if (this.plugin.settings.providerSettings?.gemini) {
                                this.plugin.settings.providerSettings.gemini.apiKey = '';
                            }
                            await this.plugin.saveSettings();
                            this.settingTab.display();
                        });
                });
        }

        if (!hasGeminiKey) {
            const linkEl = this.containerEl.createDiv({ cls: 'ai-organiser-settings-link' });
            linkEl.createEl('a', {
                text: yt?.getApiKey || 'Get a free gemini API key from google AI studio',
                href: 'https://aistudio.google.com/apikey'
            });
        }
    }

    private describeYouTubeKeySource(sources: {
        hasDedicatedYouTubeKey: boolean;
        hasGeminiSecret: boolean;
        hasGeminiMainPlainKey: boolean;
        hasGeminiProviderPlainKey: boolean;
    }): string {
        const yt = this.plugin.t.settings.youtube;
        // Priority order mirrors getYouTubeGeminiApiKey resolution:
        // dedicated > provider-specific > main-cloud (only when gemini main).
        if (sources.hasDedicatedYouTubeKey) {
            return yt?.usingDedicatedKey || 'Using dedicated YouTube API key';
        }
        if (sources.hasGeminiSecret || sources.hasGeminiProviderPlainKey) {
            return yt?.usingProviderKey || 'Using saved gemini provider key';
        }
        if (sources.hasGeminiMainPlainKey) {
            return yt?.usingMainKey || 'Using your main gemini API key';
        }
        return yt?.usingProviderKey || 'Using saved gemini provider key';
    }

    // ─── One company for one job ────────────────────────────────────────

    /** Who does the job now, as the job itself decides it; a stored key alone proves nothing. */
    private renderWho(job: AiJobId, facts: AiFacts): void {
        const { t } = this.plugin;
        const answer = answerJob(job, facts);
        const by = answer.now && answer.now !== 'azure' ? t.yourAi.by.replace('{company}', companyName(answer.now.company, true)) : jobNeedText(t, answer);
        this.containerEl.createDiv({ cls: 'ai-organiser-settings-status' })
            .createEl('span', { text: by, cls: answer.now ? 'ai-organiser-status-success' : 'ai-organiser-status-warning' });
    }

    /** The key for a chosen company, when the job has none that it can use. */
    private renderJobKey(job: AiJobId, route: string, facts: AiFacts, secretId: string, name: string, desc: string, placeholder: string, field: 'pdfApiKey' | 'audioTranscriptionApiKey'): void {
        const way = wayByRoute(job, route);
        if (!way || answerJob(job, facts).ready.some((w) => w.route === route)) return;
        this.renderApiKeyField({
            name, desc, secretId, placeholder,
            currentValue: this.plugin.settings[field],
            // A key of another company can be in this box: it stays there, but is not used for this one.
            usable: !facts.ownKeys.has(secretId),
            onChange: (value) => {
                this.plugin.settings[field] = value;
                void this.plugin.saveSettings();
            },
        });
        const page = KEY_PAGES.get(way.company);
        if (page) {
            this.containerEl.createDiv({ cls: 'ai-organiser-settings-link' })
                .createEl('a', { text: this.plugin.t.welcome.openPage.replace('{company}', companyName(way.company, true)), href: page });
        }
    }

    private renderPdfProvider(facts: AiFacts): void {
        const { pdf, specialistProviders } = this.plugin.t.settings;
        const { settings } = this.plugin;
        const mainFirst = !!wayByRoute('pdf', settings.cloudServiceType) && !settings.pdfCompanyChosen;
        const chosen = mainFirst ? 'auto' : settings.pdfProvider || 'auto';
        this.containerEl.createEl('h4', { text: specialistProviders.pdfHeader });
        this.renderWho('pdf', facts);
        new Setting(this.containerEl)
            .setName(pdf.provider)
            .setDesc(pdf.providerDesc)
            .addDropdown((dropdown) => dropdown
                .addOption('auto', pdf.providerAuto)
                .addOptions(Object.fromEntries(waysFor('pdf').map((way) => [way.route, companyName(way.company, true)])))
                .setValue(chosen)
                .onChange((value) => {
                    settings.pdfProvider = value as 'auto' | 'claude' | 'gemini';
                    settings.pdfCompanyChosen = value !== 'auto';
                    void this.plugin.saveSettings();
                    this.settingTab.display();
                }));
        if (chosen === 'auto') return;
        const name = companyName(chosen, true);
        this.renderJobKey('pdf', chosen, facts, PLUGIN_SECRET_IDS.PDF, pdf.apiKey.replace('{provider}', name), pdf.apiKeyDesc.replace('{provider}', name),
            chosen === 'claude' ? 'sk-ant-...' : 'AIza...', 'pdfApiKey');
    }

    private renderAudioProvider(facts: AiFacts): void {
        const { audioTranscription: at, specialistProviders } = this.plugin.t.settings;
        const { settings } = this.plugin;
        const chosen = settings.audioTranscriptionProvider === 'groq' ? 'groq' : 'openai';
        this.containerEl.createEl('h4', { text: specialistProviders.audioHeader });
        this.renderWho('recordings', facts);
        new Setting(this.containerEl)
            .setName(at.provider)
            .setDesc(at.providerDesc)
            // gpt-audio is not offered here: two entries of OpenAI confused people, and for transcripts Whisper is better.
            .addDropdown((dropdown) => dropdown
                .addOptions(Object.fromEntries(waysFor('recordings').map((way) => [way.route, `${companyName(way.company)} Whisper`])))
                .setValue(chosen)
                .onChange((value) => {
                    settings.audioTranscriptionProvider = value as 'openai' | 'groq';
                    void this.plugin.saveSettings();
                    this.settingTab.display();
                }));
        const name = companyName(chosen, true);
        this.renderJobKey('recordings', chosen, facts, PLUGIN_SECRET_IDS.AUDIO, at.apiKey, this.plugin.t.yourAi.leaves.recordings.replace('{company}', name),
            chosen === 'openai' ? 'sk-...' : 'gsk_...', 'audioTranscriptionApiKey');
    }

    // ─── Audit (Any provider, Opus recommended) ─────────────────────────

    private renderAuditProvider(): void {
        const sp = this.plugin.t.settings.specialistProviders;
        const providerOptions = buildProviderOptions(this.plugin.t.dropdowns);
        const currentProvider = this.plugin.settings.auditProvider;

        // Sub-header
        this.containerEl.createEl('h4', { text: sp?.auditHeader || 'Audit — opus recommended' });

        // Enable toggle
        new Setting(this.containerEl)
            .setName(sp?.auditEnable || 'Enable audit')
            .setDesc(sp?.auditEnableDesc || 'Uses a reasoning model to validate outputs. Adds latency and API cost. Disabled by default.')
            .addToggle(toggle => {
                toggle
                    .setValue(this.plugin.settings.enableLLMAudit)
                    .onChange((value) => {
                        this.plugin.settings.enableLLMAudit = value;
                        void this.plugin.saveSettings();
                        this.settingTab.display();
                    });
            });

        if (!this.plugin.settings.enableLLMAudit) return;

        new Setting(this.containerEl)
            .setName(sp?.auditProvider || 'Audit provider')
            .setDesc(sp?.auditProviderDesc || 'Claude opus is recommended for strongest reasoning.')
            .addDropdown(dropdown => {
                dropdown.addOption('main', sp?.auditProviderMain || 'Use main provider');
                for (const [key, label] of Object.entries(providerOptions)) {
                    const isRecommended = key === 'claude';
                    dropdown.addOption(key, isRecommended ? `${label} (Recommended)` : label);
                }
                dropdown.setValue(currentProvider);
                dropdown.onChange((value) => {
                    this.plugin.settings.auditProvider = value as 'main' | AdapterType;
                    void this.plugin.saveSettings();
                });
            });
    }

}
