/**
 * Specialist Providers Settings Section
 * Unified section for all feature-specific LLM/API provider configurations.
 * Consolidates YouTube (Gemini), PDF (Claude/Gemini), Audio Transcription (Whisper),
 * and Flashcard (Claude recommended) provider/key configs in one visible place.
 */

import { Setting } from 'obsidian';
import { BaseSettingSection } from './BaseSettingSection';
import { companyName, wayByRoute, waysFor } from '../../services/aiJobs';
import { PLUGIN_SECRET_IDS, PROVIDER_TO_SECRET_ID } from '../../core/secretIds';
import type { AdapterType } from '../../services/adapters';
import { buildProviderOptions, PROVIDER_DEFAULT_MODEL } from '../../services/adapters/providerRegistry';
import { getProviderModels } from '../../services/adapters/modelRegistry';
import { isAzureMode } from '../../services/azure/endpointResolver';
import { effectiveAzureClaudeDeployment } from '../../services/azure/azureModelSync';
import { addAzureModelPicker } from './azureModelPicker';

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
            this.renderAzurePdfDeployment();
        } else {
            // === PDF (Claude or Gemini) ===
            await this.renderPdfProvider(hasSecretStorage, mainProvider);

            // === AUDIO TRANSCRIPTION (Whisper: OpenAI or Groq) ===
            await this.renderAudioProvider(hasSecretStorage, mainProvider);
        }

        // === FLASHCARD (Any provider, Claude recommended) ===
        this.renderFlashcardProvider();

        // === AUDIT (Any provider, Opus recommended) ===
        this.renderAuditProvider();

        // === QUICK PEEK (Any provider, fast/cheap recommended) ===
        this.renderQuickPeekProvider();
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

    /** PDFs are read by Claude on Azure; which deployment is the person's choice. */
    private renderAzurePdfDeployment(): void {
        const az = this.plugin.t.settings.llm.azure;
        const claude = effectiveAzureClaudeDeployment(this.plugin.settings);
        addAzureModelPicker(new Setting(this.containerEl).setName(az.pdfDeployment).setDesc(az.pdfDeploymentDesc), {
            kind: 'claude',
            current: this.plugin.settings.azurePdfDeployment,
            placeholder: az.pdfDeploymentPlaceholder,
            customLabel: az.modelCustom,
            emptyLabel: az.pdfDeploymentSame.replace('{deployment}', claude),
            commit: (value) => {
                this.plugin.settings.azurePdfDeployment = value;
                void this.plugin.saveSettings();
            },
        });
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

        // Model selection
        new Setting(this.containerEl)
            .setName(yt?.model || 'Gemini model')
            .setDesc(yt?.modelDesc || 'Model to use for YouTube video analysis')
            .addDropdown(dropdown => {
                // `latest-*` sentinels auto-upgrade to the newest tier
                // when Google releases a new model — chosen over hardcoded
                // ids so users don't get silently stranded on stale preview
                // suffixes (user report 2026-04-22).
                const flashLabel = 'Flash (latest, recommended)';
                const proLabel = 'Pro (latest, higher quality)';
                dropdown
                    .addOption('latest-flash', flashLabel)
                    .addOption('latest-pro', proLabel)
                    .setValue(this.plugin.settings.youtubeGeminiModel)
                    .onChange((value) => {
                        this.plugin.settings.youtubeGeminiModel = value;
                        void this.plugin.saveSettings();
                    });
            });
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

    // ─── PDF (Claude or Gemini) ─────────────────────────────────────────

    private async renderPdfProvider(hasSecretStorage: boolean, mainProvider: string): Promise<void> {
        const pdf = this.plugin.t.settings.pdf;
        const sp = this.plugin.t.settings.specialistProviders;
        const secretStorage = this.plugin.secretStorageService;
        const isPdfCapableMainProvider = !!wayByRoute('pdf', mainProvider);
        const selectedPdfProvider = this.plugin.settings.pdfProvider || 'auto';

        let hasClaudeSecret = false;
        let hasGeminiSecret = false;
        let hasDedicatedPdfKey = false;

        if (hasSecretStorage) {
            const claudeSecretId = PROVIDER_TO_SECRET_ID.claude;
            const geminiSecretId = PROVIDER_TO_SECRET_ID.gemini;
            [hasDedicatedPdfKey, hasClaudeSecret, hasGeminiSecret] = await Promise.all([
                secretStorage.hasSecret(PLUGIN_SECRET_IDS.PDF),
                claudeSecretId ? secretStorage.hasSecret(claudeSecretId) : Promise.resolve(false),
                geminiSecretId ? secretStorage.hasSecret(geminiSecretId) : Promise.resolve(false)
            ]);
        }

        const hasClaudePlainKey = (mainProvider === 'claude' && this.plugin.settings.cloudApiKey) ||
                                  this.plugin.settings.providerSettings?.claude?.apiKey;
        const hasGeminiPlainKey = (mainProvider === 'gemini' && this.plugin.settings.cloudApiKey) ||
                                  this.plugin.settings.providerSettings?.gemini?.apiKey;
        const hasClaudeKey = hasClaudeSecret || hasClaudePlainKey;
        const hasGeminiKey = hasGeminiSecret || hasGeminiPlainKey;
        const hasPdfCapableKey = hasClaudeKey || hasGeminiKey || hasDedicatedPdfKey;

        const effectiveProvider = this.resolveEffectivePdfProvider(
            isPdfCapableMainProvider, mainProvider, selectedPdfProvider, hasClaudeKey, hasGeminiKey, hasDedicatedPdfKey
        );

        // Sub-header
        this.containerEl.createEl('h4', { text: sp?.pdfHeader || '📄 PDF — claude or gemini' });

        if (hasPdfCapableKey && effectiveProvider) {
            const providerLabel = effectiveProvider.charAt(0).toUpperCase() + effectiveProvider.slice(1);
            const statusText = pdf?.usingMainProvider?.replace('{provider}', providerLabel)
                || `Using your ${providerLabel} API key`;
            const statusEl = this.containerEl.createDiv({ cls: 'ai-organiser-settings-status' });
            statusEl.createEl('span', { text: statusText, cls: 'ai-organiser-status-success' });
        }

        if (!isPdfCapableMainProvider) {
            new Setting(this.containerEl)
                .setName(pdf?.provider || 'PDF provider')
                .setDesc(pdf?.providerDesc || 'Choose which multimodal provider to use for PDF processing')
                .addDropdown(dropdown => {
                    dropdown
                        .addOption('auto', pdf?.providerAuto || 'Auto (use available key)')
                        .addOptions(Object.fromEntries(waysFor('pdf').map((way) => [way.route, companyName(way.company, true)])))
                        .setValue(selectedPdfProvider)
                        .onChange((value) => {
                            // A model name belongs to one vendor: it does not follow the provider.
                            if (value !== selectedPdfProvider) this.plugin.settings.pdfModel = '';
                            this.plugin.settings.pdfProvider = value as 'auto' | 'claude' | 'gemini';
                            void this.plugin.saveSettings();
                            this.settingTab.display();
                        });
                });

            const needsKeyField = selectedPdfProvider !== 'auto' &&
                ((selectedPdfProvider === 'claude' && !hasClaudeKey && !hasDedicatedPdfKey) ||
                 (selectedPdfProvider === 'gemini' && !hasGeminiKey && !hasDedicatedPdfKey));

            if (needsKeyField) {
                const providerName = selectedPdfProvider === 'claude' ? 'Claude' : 'Gemini';
                this.renderApiKeyField({
                    name: pdf?.apiKey?.replace('{provider}', providerName) || `${providerName} API Key`,
                    desc: pdf?.apiKeyDesc?.replace('{provider}', providerName) || `API key for ${providerName} PDF processing`,
                    secretId: PLUGIN_SECRET_IDS.PDF,
                    currentValue: this.plugin.settings.pdfApiKey,
                    placeholder: selectedPdfProvider === 'claude' ? 'sk-ant-...' : 'AIza...',
                    onChange: (value) => {
                        this.plugin.settings.pdfApiKey = value;
                        void this.plugin.saveSettings();
                    }
                });

                const linkEl = this.containerEl.createDiv({ cls: 'ai-organiser-settings-link' });
                if (selectedPdfProvider === 'claude') {
                    linkEl.createEl('a', {
                        text: pdf?.getClaudeKey || 'Get a claude API key from anthropic console',
                        href: 'https://console.anthropic.com/settings/keys'
                    });
                } else {
                    linkEl.createEl('a', {
                        text: pdf?.getGeminiKey || 'Get a free gemini API key from google AI studio',
                        href: 'https://aistudio.google.com/apikey'
                    });
                }
            }

            if (selectedPdfProvider !== 'auto') {
                new Setting(this.containerEl)
                    .setName(pdf?.model || 'Model')
                    .setDesc(pdf?.modelDesc || 'Model to use for PDF analysis')
                    .addDropdown(dropdown => {
                        const provider = selectedPdfProvider === 'claude' ? 'claude' : 'gemini';
                        // The registry is the model list; an unlisted stored value stays selectable.
                        const models = getProviderModels(provider);
                        const stored = this.plugin.settings.pdfModel;
                        dropdown.addOption('', provider === 'claude' ? 'Default (latest sonnet)' : 'Default (latest flash)');
                        for (const [id, label] of Object.entries(models)) dropdown.addOption(id, label);
                        if (stored && !Object.prototype.hasOwnProperty.call(models, stored)) dropdown.addOption(stored, stored);
                        dropdown
                            .setValue(this.plugin.settings.pdfModel)
                            .onChange((value) => {
                                this.plugin.settings.pdfModel = value;
                                void this.plugin.saveSettings();
                            });
                    });
            }
        }
    }

    private resolveEffectivePdfProvider(
        isPdfCapableMainProvider: boolean,
        mainProvider: string,
        selectedPdfProvider: string,
        hasClaudeKey: boolean | string | undefined,
        hasGeminiKey: boolean | string | undefined,
        hasDedicatedPdfKey: boolean
    ): string | null {
        if (isPdfCapableMainProvider) return mainProvider;
        // As the feature does it: the company that is set when it has a key, else the other one.
        const hasSelectedKey = hasDedicatedPdfKey || (selectedPdfProvider === 'claude' ? hasClaudeKey : hasGeminiKey);
        if (selectedPdfProvider !== 'auto' && hasSelectedKey) return selectedPdfProvider;
        if (hasClaudeKey) return 'claude';
        if (hasGeminiKey) return 'gemini';
        return null;
    }

    // ─── Audio Transcription (Whisper: OpenAI or Groq) ──────────────────

    private async renderAudioProvider(hasSecretStorage: boolean, mainProvider: string): Promise<void> {
        const at = this.plugin.t.settings.audioTranscription;
        const sp = this.plugin.t.settings.specialistProviders;
        const secretStorage = this.plugin.secretStorageService;
        const selectedProvider = this.plugin.settings.audioTranscriptionProvider === 'groq' ? 'groq' : 'openai';

        const mainKey = this.plugin.settings.cloudApiKey;
        const providerOpenAIKey = this.plugin.settings.providerSettings?.openai?.apiKey;
        const providerGroqKey = this.plugin.settings.providerSettings?.groq?.apiKey;

        let hasOpenAISecret = false;
        let hasGroqSecret = false;
        let hasDedicatedAudioKey = false;

        if (hasSecretStorage) {
            const openaiSecretId = PROVIDER_TO_SECRET_ID.openai;
            const groqSecretId = PROVIDER_TO_SECRET_ID.groq;
            [hasDedicatedAudioKey, hasOpenAISecret, hasGroqSecret] = await Promise.all([
                secretStorage.hasSecret(PLUGIN_SECRET_IDS.AUDIO),
                openaiSecretId ? secretStorage.hasSecret(openaiSecretId) : Promise.resolve(false),
                groqSecretId ? secretStorage.hasSecret(groqSecretId) : Promise.resolve(false)
            ]);
        }

        const hasOpenAIKey = hasOpenAISecret || (mainProvider === 'openai' && mainKey) || providerOpenAIKey;
        const hasGroqKey = hasGroqSecret || (mainProvider === 'groq' && mainKey) || providerGroqKey;
        const hasInheritedKey = (selectedProvider === 'openai' && hasOpenAIKey) ||
                               (selectedProvider === 'groq' && hasGroqKey);

        // Sub-header
        this.containerEl.createEl('h4', { text: sp?.audioHeader || '🎙️ Audio transcription — whisper' });

        if (hasInheritedKey || hasDedicatedAudioKey) {
            const statusEl = this.containerEl.createDiv({ cls: 'ai-organiser-settings-status' });
            if (selectedProvider === 'openai') {
                statusEl.createEl('span', {
                    text: at?.usingOpenAIKey || 'Using your OpenAI API key',
                    cls: 'ai-organiser-status-success'
                });
            } else {
                statusEl.createEl('span', {
                    text: at?.usingGroqKey || 'Using your Groq API key',
                    cls: 'ai-organiser-status-success'
                });
            }
        }

        new Setting(this.containerEl)
            .setName(at?.provider || 'Transcription provider')
            .setDesc(at?.providerDesc || 'Choose which whisper API to use for audio transcription')
            .addDropdown(dropdown => {
                dropdown
                    .addOptions(Object.fromEntries(waysFor('recordings').map((way) => [way.route, `${companyName(way.company)} Whisper`])))
                    // gpt-audio is deliberately NOT offered here (user feedback
                    // 2026-06-11: two OpenAI options confused the picker). For
                    // TRANSCRIPTION, Whisper is strictly better (timestamps, any
                    // length/format) and the gpt-audio STT path auto-falls-back
                    // to Whisper anyway. gpt-audio remains the NARRATION provider
                    // option (Audio narration settings), where it belongs.
                    .setValue(selectedProvider)
                    .onChange((value) => {
                        this.plugin.settings.audioTranscriptionProvider = value as 'openai' | 'groq';
                        void this.plugin.saveSettings();
                        this.settingTab.display();
                    });
            });

        if (!hasInheritedKey && !hasDedicatedAudioKey) {
            const mainProviderName = mainProvider.charAt(0).toUpperCase() + mainProvider.slice(1);
            const whisperProviderName = selectedProvider === 'openai' ? 'OpenAI' : 'Groq';
            const descText = `Separate from your ${mainProviderName} key. Enter an ${whisperProviderName} key to enable Whisper transcription.`;

            this.renderApiKeyField({
                name: at?.apiKey || `${whisperProviderName} API Key`,
                desc: descText,
                secretId: PLUGIN_SECRET_IDS.AUDIO,
                currentValue: this.plugin.settings.audioTranscriptionApiKey,
                placeholder: selectedProvider === 'openai' ? 'sk-...' : 'gsk_...',
                onChange: (value) => {
                    this.plugin.settings.audioTranscriptionApiKey = value;
                    void this.plugin.saveSettings();
                }
            });

            const linkEl = this.containerEl.createDiv({ cls: 'ai-organiser-settings-link' });
            const linkUrl = selectedProvider === 'openai'
                ? 'https://platform.openai.com/api-keys'
                : 'https://console.groq.com/keys';
            linkEl.createEl('a', {
                text: at?.getApiKey || `Get an API key from ${selectedProvider === 'openai' ? 'OpenAI' : 'Groq'}`,
                href: linkUrl
            });
        }
    }

    // ─── Flashcard (Any provider, Claude recommended) ───────────────────

    private renderFlashcardProvider(): void {
        const sp = this.plugin.t.settings.specialistProviders;
        const exportT = this.plugin.t.settings.export;
        const providerOptions = buildProviderOptions(this.plugin.t.dropdowns);
        const currentProvider = this.plugin.settings.flashcardProvider;

        // Sub-header
        this.containerEl.createEl('h4', { text: sp?.flashcardHeader || '🃏 Flashcards — claude recommended' });

        let modelSetting: Setting | undefined;

        new Setting(this.containerEl)
            .setName(exportT?.flashcardProvider || 'Flashcard provider')
            .setDesc(exportT?.flashcardProviderDesc || 'A strong reasoning model gives the best flashcards.')
            .addDropdown(dropdown => {
                dropdown.addOption('main', exportT?.flashcardProviderMain || 'Use main provider');
                for (const [key, label] of Object.entries(providerOptions)) {
                    const isRecommended = key === 'claude';
                    dropdown.addOption(key, isRecommended ? `${label} (Recommended)` : label);
                }
                dropdown.setValue(currentProvider);
                dropdown.onChange((value) => {
                    this.plugin.settings.flashcardProvider = value as 'main' | AdapterType;
                    this.plugin.settings.flashcardModel = '';
                    void this.plugin.saveSettings();
                    if (modelSetting) {
                        this.settingTab.display();
                    }
                });
            });

        const defaultModel = currentProvider === 'main'
            ? ''
            : PROVIDER_DEFAULT_MODEL[currentProvider] || '';

        modelSetting = new Setting(this.containerEl)
            .setName(exportT?.flashcardModel || 'Flashcard model')
            .setDesc(exportT?.flashcardModelDesc || 'Override the default model. Leave empty for provider default.')
            .addText(text => {
                text
                    .setPlaceholder(defaultModel || 'Provider default')
                    .setValue(this.plugin.settings.flashcardModel)
                    .onChange((value) => {
                        this.plugin.settings.flashcardModel = value.trim();
                        void this.plugin.saveSettings();
                    });
                if (currentProvider === 'main') {
                    text.setDisabled(true);
                }
            });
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

        let modelSetting: Setting | undefined;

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
                    this.plugin.settings.auditModel = '';
                    void this.plugin.saveSettings();
                    if (modelSetting) {
                        this.settingTab.display();
                    }
                });
            });

        const defaultModel = currentProvider === 'main'
            ? ''
            : PROVIDER_DEFAULT_MODEL[currentProvider] || '';

        modelSetting = new Setting(this.containerEl)
            .setName(sp?.auditModel || 'Audit model')
            .setDesc(sp?.auditModelDesc || 'Override the default model. Leave empty for provider default.')
            .addText(text => {
                text
                    .setPlaceholder(defaultModel || 'Provider default')
                    .setValue(this.plugin.settings.auditModel)
                    .onChange((value) => {
                        this.plugin.settings.auditModel = value.trim();
                        void this.plugin.saveSettings();
                    });
                if (currentProvider === 'main') {
                    text.setDisabled(true);
                }
            });
    }

    // ─── Quick Peek (Any provider, fast/cheap recommended) ──────────────

    private renderQuickPeekProvider(): void {
        const sp = this.plugin.t.settings.specialistProviders;
        const providerOptions = buildProviderOptions(this.plugin.t.dropdowns);
        const currentProvider = this.plugin.settings.quickPeekProvider;

        this.containerEl.createEl('h4', { text: sp?.quickPeekHeader || '⚡ Quick peek — fast triage' });

        let modelSetting: Setting | undefined;

        new Setting(this.containerEl)
            .setName(sp?.quickPeekProvider || 'Quick peek provider')
            .setDesc(sp?.quickPeekProviderDesc || 'LLM provider for quick triage summaries. Choose a fast, cheap model.')
            .addDropdown(dropdown => {
                dropdown.addOption('main', sp?.quickPeekProviderMain || 'Use main provider');
                for (const [key, label] of Object.entries(providerOptions)) {
                    dropdown.addOption(key, label);
                }
                dropdown.setValue(currentProvider);
                dropdown.onChange((value) => {
                    this.plugin.settings.quickPeekProvider = value as 'main' | AdapterType;
                    this.plugin.settings.quickPeekModel = '';
                    void this.plugin.saveSettings();
                    if (modelSetting) {
                        this.settingTab.display();
                    }
                });
            });

        const defaultModel = currentProvider === 'main'
            ? ''
            : PROVIDER_DEFAULT_MODEL[currentProvider] || '';

        modelSetting = new Setting(this.containerEl)
            .setName(sp?.quickPeekModel || 'Quick peek model')
            .setDesc(sp?.quickPeekModelDesc || 'Model override (empty = provider default)')
            .addText(text => {
                text
                    .setPlaceholder(defaultModel || 'Provider default')
                    .setValue(this.plugin.settings.quickPeekModel)
                    .onChange((value) => {
                        this.plugin.settings.quickPeekModel = value.trim();
                        void this.plugin.saveSettings();
                    });
                if (currentProvider === 'main') {
                    text.setDisabled(true);
                }
            });
    }
}
