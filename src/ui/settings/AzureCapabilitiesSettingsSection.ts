/**
 * Azure capabilities settings — per-capability 3-state rows (Use Azure / Bring
 * your own / Off) rendered from the capability registry. Only shown in Azure
 * mode. Each row states the Azure situation (✓ has / ⚠ partial / ✗ none) so a
 * feature your Azure can't serve is surfaced, never a silent failure.
 *
 * Plan: docs/plans/azure-capability-flexibility.md (Phase 3 / Cluster B).
 */

import { Setting, Notice } from 'obsidian';
import { BaseSettingSection } from './BaseSettingSection';
import { isAzureMode } from '../../services/azure/endpointResolver';
import { isFeatureEnabled } from '../../services/featureService';
import {
    listCapabilities,
    getCapability,
    type AzureCapabilityDef,
    type AzureCapabilityId,
} from '../../services/azure/azureCapabilities';
import { capabilityChoice, isByoConfigured } from '../../services/azure/resolveAzureCapability';
import { resolveAzureSpeechCredential, isAzureSpeechFastTranscriptionConfigured } from '../../services/azure/azureSpeechCredential';
import { PLUGIN_SECRET_IDS } from '../../core/secretIds';
import { AZURE_SPEECH_MAX_SPEAKERS_MAX, AZURE_SPEECH_MAX_SPEAKERS_MIN } from '../../core/constants';
import { resolveSpeechModelRequest } from '../../services/azure/speechModel';
import { phraseNames, phraseNamesWith } from '../../services/meetingPipeline/processingRuntime';
import { plural } from '../../utils/plural';
import { listVoices, clearVoiceCatalogCache } from '../../services/tts/voiceCatalogService';

export class AzureCapabilitiesSettingsSection extends BaseSettingSection {
    display(): void {
        if (!isAzureMode(this.plugin.settings)) return;
        const t = this.plugin.t.settings.azureCapabilities;
        this.containerEl.createEl('h4', { text: t.title });
        this.containerEl.createEl('p', { text: t.description, cls: 'setting-item-description' });

        for (const def of listCapabilities()) this.renderCapability(def.id);

        const speech = this.plugin.t.settings.azureSpeech;
        this.containerEl.createEl('h4', { text: speech.title });
        this.containerEl.createEl('p', { text: speech.description, cls: 'setting-item-description' });
        this.renderLegacyNotice();
        this.renderSpeechRegion();
        this.renderSpeechEndpoint();
        this.renderSpeechKey();
        this.renderVoicePicker();
        this.renderMaxSpeakers();
        this.renderSpeechModel();
        this.renderNamesAndTerms();
        this.renderStrictMode();
        this.renderDiarization();
    }

    /**
     * One capability's source row (and deployment, unless the caller draws its own).
     * Skipped when none of the dependent features is enabled.
     */
    renderCapability(id: AzureCapabilityId, options: { label?: string; withDeployment?: boolean } = {}): void {
        const def = getCapability(id);
        // OR semantics — show the row if ANY dependent feature is enabled.
        if (!def.featureFlags.some((f) => isFeatureEnabled(this.plugin.settings, f))) return;
        this.renderRow(def, options);
    }

    /** Legacy Global-Standard disclosure (DP-1): visible while Speech is unconfigured and strict mode is off. */
    renderLegacyNotice(): void {
        const s = this.plugin.settings;
        if (!s.azureSpeechRequired && (!s.azureSpeechRegion || !s.azureSpeechVoice)) {
            this.containerEl.createDiv({ cls: 'setting-item-description', text: this.plugin.t.settings.azureSpeech.legacyGlobalStandardNotice });
        }
    }

    renderSpeechRegion(): void {
        const t = this.plugin.t.settings.azureSpeech;
        const s = this.plugin.settings;
        new Setting(this.containerEl)
            .setName(t.region)
            .setDesc(t.regionDesc)
            .addText((text) => text
                .setPlaceholder(t.regionPlaceholder)
                .setValue(s.azureSpeechRegion)
                .onChange((value) => {
                    s.azureSpeechRegion = value.trim();
                    clearVoiceCatalogCache();
                    void this.plugin.saveSettings();
                }));

    }

    renderSpeechEndpoint(): void {
        const t = this.plugin.t.settings.azureSpeech;
        const s = this.plugin.settings;
        const endpointSetting = new Setting(this.containerEl)
            .setName(t.endpoint)
            .setDesc(t.endpointDesc)
            .addText((text) => text
                .setPlaceholder(t.endpointPlaceholder)
                .setValue(s.azureSpeechEndpoint)
                .onChange((value) => {
                    s.azureSpeechEndpoint = value.trim();
                    void this.plugin.saveSettings();
                }));
        // One-click derive for the common co-located case: the Speech resource IS
        // the Foundry resource, so its cognitiveservices custom domain is just
        // `<resource>.cognitiveservices.azure.com`. The value is written into the
        // field explicitly (D10 stays honoured — the connection test verifies it).
        if (!s.azureSpeechEndpoint && s.azureAIEndpoint) {
            endpointSetting.addButton((btn) => btn
                .setButtonText(t.deriveEndpoint)
                .setTooltip(t.deriveEndpointDesc)
                .onClick(() => {
                    try {
                        const resource = new URL(s.azureAIEndpoint).hostname.split('.')[0];
                        if (!resource) throw new Error('no host');
                        s.azureSpeechEndpoint = `https://${resource}.cognitiveservices.azure.com`;
                        void this.plugin.saveSettings();
                        new Notice(t.deriveEndpointDone);
                        this.settingTab.display();
                    } catch {
                        new Notice(t.voicesError);
                    }
                }));
        }

    }

    renderSpeechKey(): void {
        const t = this.plugin.t.settings.azureSpeech;
        const s = this.plugin.settings;
        new Setting(this.containerEl)
            .setName(t.apiKey)
            .setDesc(t.apiKeyDesc)
            .addText((text) => {
                text.inputEl.type = 'password';
                text.setValue(s.azureSpeechApiKey ?? '');
                text.onChange((value) => {
                    // Migrate into SecretStorage IMMEDIATELY, the same way
                    // migrateAzureSecretOnLoad does for the main Azure key —
                    // do NOT rely on the generic bulk migrateFromPlainText()
                    // flow. That flow only runs from a "Migrate" button gated
                    // on hasPlainTextKeys(), which does not check
                    // azureSpeechApiKey at all: on a fresh install with no
                    // OTHER plaintext key pending, that button never renders,
                    // so a value typed here would sit inert forever and
                    // resolveAzureSpeechCredential would silently fall back to
                    // the shared Foundry key instead (regression found
                    // 2026-09-11 — a correctly-entered key produced
                    // "unauthorized" with no way to tell why from the UI).
                    const secretStorage = this.plugin.secretStorageService;
                    const trimmed = value.trim();
                    if (!trimmed) {
                        s.azureSpeechApiKey = '';
                        void this.plugin.saveSettings();
                        return;
                    }
                    if (!secretStorage.isAvailable()) {
                        // No secure store on this platform — plaintext is the
                        // only option; resolveAzureSpeechCredential's dedicated
                        // getSecret() branch is skipped when unavailable, but
                        // getFoundryApiKey's own plainTextFallback still reads
                        // settings.azureApiKey, never this field, so leaving it
                        // here would be silently ignored the same way. Warn
                        // rather than pretend it took effect.
                        s.azureSpeechApiKey = value;
                        void this.plugin.saveSettings();
                        new Notice(t.apiKeyNoSecretStorage);
                        return;
                    }
                    void secretStorage.setSecret(PLUGIN_SECRET_IDS.AZURE_SPEECH, trimmed).then(async () => {
                        s.azureSpeechApiKey = '';
                        await this.plugin.saveSettings();
                    });
                });
            });

    }

    renderMaxSpeakers(): void {
        const t = this.plugin.t.settings.azureSpeech;
        const s = this.plugin.settings;
        new Setting(this.containerEl)
            .setName(t.maxSpeakers)
            .setDesc(t.maxSpeakersDesc)
            .addSlider((slider) => slider
                .setLimits(AZURE_SPEECH_MAX_SPEAKERS_MIN, AZURE_SPEECH_MAX_SPEAKERS_MAX, 1)
                .setValue(s.azureSpeechMaxSpeakers || 4)
                .setDynamicTooltip()
                .onChange((value) => {
                    s.azureSpeechMaxSpeakers = value;
                    void this.plugin.saveSettings();
                }));

    }

    renderSpeechModel(): void {
        const t = this.plugin.t.settings.azureSpeech;
        const s = this.plugin.settings;
        new Setting(this.containerEl)
            .setName(t.speechModel)
            .setDesc(t.speechModelDesc)
            .addDropdown((dd) => dd
                .addOption('default', t.speechModelDefault)
                .addOption('mai-transcribe', t.speechModelMai)
                .setValue(s.azureSpeechModel)
                .onChange((value) => {
                    s.azureSpeechModel = value === 'mai-transcribe' ? 'mai-transcribe' : 'default';
                    void this.plugin.saveSettings();
                    this.settingTab.display();
                }));
    }

    /** The switch for names and terms, and the list of terms that goes with it. */
    renderNamesAndTerms(): void {
        const t = this.plugin.t.settings.azureSpeech;
        const s = this.plugin.settings;
        if (s.azureSpeechModel !== 'mai-transcribe') {
            const kept = this.plugin.plaudImport?.names;
            const people = s.azureSpeechPhraseHints ? kept?.namesOf(kept.phrasePeople('') ?? []) ?? [] : [];
            const { phrases = [], left = 0 } = resolveSpeechModelRequest(s, { extraNames: phraseNamesWith(people, phraseNames(s)) });
            const now = s.azureSpeechPhraseHints ? [plural(t.phraseHintsCount, phrases.length), ...(left > 0 ? [plural(t.phraseHintsLeft, left)] : [])] : [];
            new Setting(this.containerEl)
                .setName(t.phraseHints)
                .setDesc([t.phraseHintsDesc, ...now].join(' '))
                .addToggle((toggle) => toggle
                    .setValue(s.azureSpeechPhraseHints)
                    .onChange((value) => {
                        s.azureSpeechPhraseHints = value;
                        void this.plugin.saveSettings();
                        this.settingTab.display();
                    }));
            if (!s.azureSpeechPhraseHints) return;
        }
        new Setting(this.containerEl)
            .setName(t.glossary)
            .setDesc(s.azureSpeechModel === 'mai-transcribe' ? t.glossaryDesc : t.glossaryHintsDesc)
            .addTextArea((ta) => ta
                .setValue(s.azureSpeechGlossary.join('\n'))
                .onChange((value) => {
                    s.azureSpeechGlossary = value.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
                    void this.plugin.saveSettings();
                }));
    }

    renderStrictMode(): void {
        const t = this.plugin.t.settings.azureSpeech;
        const s = this.plugin.settings;
        new Setting(this.containerEl)
            .setName(t.strictMode)
            .setDesc(t.strictModeDesc)
            .addToggle((toggle) => toggle
                .setValue(s.azureSpeechRequired)
                .onChange((value) => {
                    s.azureSpeechRequired = value;
                    void this.plugin.saveSettings();
                    this.settingTab.display();
                }));

    }

    renderDiarization(): void {
        const s = this.plugin.settings;
        // Diarization provider (Azure mode): the coordinator prefers the
        // in-region azure-speech surface once configured; this row controls
        // whether diarization is offered at all + the private fallback.
        new Setting(this.containerEl)
            .setName(this.plugin.t.diarization.providerLabel)
            .setDesc(this.plugin.t.diarization.providerDesc)
            .addDropdown((dd) => dd
                .addOption('none', this.plugin.t.diarization.providerOff)
                .addOption('azure-speech', this.plugin.t.diarization.providerAzureSpeech)
                .addOption('deepgram', this.plugin.t.diarization.providerDeepgram)
                .setValue(['azure-speech', 'deepgram'].includes(s.audioDiarisationProvider) ? s.audioDiarisationProvider : 'none')
                .onChange((value) => {
                    s.audioDiarisationProvider = value as 'none' | 'deepgram' | 'azure-speech';
                    void this.plugin.saveSettings();
                    // The Deepgram key field in Meeting minutes appears or hides with this choice.
                    this.settingTab.display();
                }));

        // Effective-provider status (user feedback 2026-06-11): the dropdown is
        // the stored CHOICE, but the coordinator routes azure mode to the
        // in-region surface once configured — show what will ACTUALLY run.
        const statusLine = this.containerEl.createDiv({ cls: 'setting-item-description' });
        void this.refreshDiarizationStatus(statusLine);
    }

    /** Mirror AudioAttachCoordinator's selection logic for display. */
    private async refreshDiarizationStatus(el: HTMLElement): Promise<void> {
        const tDia = this.plugin.t.diarization;
        const s = this.plugin.settings;
        try {
            if (s.audioDiarisationProvider !== 'deepgram' && s.audioDiarisationProvider !== 'azure-speech') {
                el.setText(tDia.statusNotConfigured);
                return;
            }
            if (await isAzureSpeechFastTranscriptionConfigured(this.plugin)) {
                el.setText(tDia.statusAzureSpeech);
                return;
            }
            if (s.audioDiarisationProvider === 'deepgram') {
                el.setText(tDia.statusDeepgram);
                return;
            }
            el.setText(tDia.statusNotConfigured);
        } catch {
            el.setText(tDia.statusNotConfigured);
        }
    }

    /** Catalog-backed voice picker with the M2 state matrix. */
    renderVoicePicker(): void {
        const t = this.plugin.t.settings.azureSpeech;
        const s = this.plugin.settings;
        const setting = new Setting(this.containerEl)
            .setName(t.voice)
            .setDesc(t.voiceDesc);

        const statusEl = this.containerEl.createDiv({ cls: 'setting-item-description' });

        setting.addText((text) => text
            .setPlaceholder(t.voicePlaceholder)
            .setValue(s.azureSpeechVoice)
            .onChange((value) => {
                s.azureSpeechVoice = value.trim();
                void this.plugin.saveSettings();
            }));

        // Primary affordance: load the catalog (cached) and open a searchable
        // picker — nobody should have to know Azure's voice-name grammar.
        setting.addButton((btn) => btn
            .setButtonText(t.browseVoices)
            .setCta()
            .onClick(() => { void this.openVoicePicker(statusEl); }));
        setting.addButton((btn) => btn
            .setButtonText(t.testSpeech)
            .onClick(() => { void this.testSpeech(statusEl); }));
    }

    /** Prove the key and region work: the voice catalogue needs the same credential transcription and diarisation use. */
    private async testSpeech(statusEl: HTMLElement): Promise<void> {
        const t = this.plugin.t.settings.azureSpeech;
        statusEl.setText(t.voicesLoading);
        const cred = await resolveAzureSpeechCredential(this.plugin);
        if (!cred.ok) { statusEl.setText(`${t.testSpeechFailed} (${t.reasonNoKey})`); return; }
        const r = await listVoices(this.plugin.settings, cred.value.key, {});
        if (!r.ok) { statusEl.setText(r.error === 'no-region' ? t.reasonNoRegion : t.testSpeechFailed); return; }
        statusEl.setText(t.testSpeechOk.replace('{region}', this.plugin.settings.azureSpeechRegion).replace('{count}', String(r.value.length)));
    }

    /** Fetch the regional catalog (cached) and open the fuzzy voice picker. */
    private async openVoicePicker(statusEl: HTMLElement): Promise<void> {
        const t = this.plugin.t.settings.azureSpeech;
        statusEl.setText(t.voicesLoading);
        const cred = await resolveAzureSpeechCredential(this.plugin);
        if (!cred.ok) {
            statusEl.setText(`${t.voicesError} (${t.reasonNoKey})`);
            return;
        }
        const r = await listVoices(this.plugin.settings, cred.value.key, {});
        if (!r.ok) {
            statusEl.setText(r.error === 'no-region' ? t.reasonNoRegion : t.voicesError);
            return;
        }
        if (r.value.length === 0) {
            statusEl.setText(t.voicesEmpty);
            return;
        }
        statusEl.setText(this.plugin.t.diarization.voicesLoaded.replace('{count}', String(r.value.length)));
        const { SpeechVoicePickerModal } = await import('../modals/SpeechVoicePickerModal');
        new SpeechVoicePickerModal(this.plugin.app, [...r.value], t.voicePickerPlaceholder, (voice) => {
            this.plugin.settings.azureSpeechVoice = voice.shortName;
            void this.plugin.saveSettings();
            new Notice(t.voicePicked.replace('{voice}', `${voice.displayName} (${voice.locale})`));
            this.settingTab.display();
        }).open();
    }

    private setMode(id: AzureCapabilityId, mode: 'azure' | 'byo' | 'off'): void {
        if (!this.plugin.settings.azureCapabilities) this.plugin.settings.azureCapabilities = {};
        const prev = this.plugin.settings.azureCapabilities[id];
        this.plugin.settings.azureCapabilities[id] = { mode, deployment: prev?.deployment };
        // A chosen read aloud source is deliberate: the old one-time flip must not undo it.
        if (id === 'tts') this.plugin.settings.azureTtsSeedV2 = true;
    }

    private setDeployment(id: AzureCapabilityId, deployment: string): void {
        if (!this.plugin.settings.azureCapabilities) this.plugin.settings.azureCapabilities = {};
        const prev = this.plugin.settings.azureCapabilities[id];
        this.plugin.settings.azureCapabilities[id] = { mode: prev?.mode ?? 'azure', deployment };
    }

    private renderRow(def: AzureCapabilityDef, { label, withDeployment = true }: { label?: string; withDeployment?: boolean }): void {
        const t = this.plugin.t.settings.azureCapabilities as unknown as Record<string, string>;
        const choice = capabilityChoice(this.plugin, def.id);

        const setting = new Setting(this.containerEl)
            .setName(label ?? t[def.labelKey])
            .setDesc(t[def.descKey])
            .addDropdown((dd) => {
                if (def.support !== 'none') dd.addOption('azure', t.modeAzure);
                dd.addOption('byo', t.modeByo);
                dd.addOption('off', t.modeOff);
                dd.setValue(choice.mode);
                dd.onChange((value) => {
                    this.setMode(def.id, value as 'azure' | 'byo' | 'off');
                    void this.plugin.saveSettings();
                    this.settingTab.display();   // re-render to reveal/hide the deployment + status
                });
            });
        setting.setClass('ai-organiser-azure-capability-row');

        // Situation line (✓ has / ⚠ partial / ✗ none).
        const statusText = def.support === 'full' ? t.statusHas
            : def.support === 'partial' ? t.statusPartial : t.statusNone;
        this.containerEl.createDiv({ cls: 'setting-item-description', text: statusText });

        // Azure deployment field (only when Azure mode is selected + the surface needs a deployment).
        if (withDeployment && choice.mode === 'azure' && def.needsDeployment) {
            new Setting(this.containerEl)
                .setName(t.deploymentLabel)
                .addText((text) => text
                    .setPlaceholder(t.deploymentPlaceholder)
                    .setValue(choice.deployment ?? '')
                    .onChange((value) => {
                        this.setDeployment(def.id, value.trim());
                        void this.plugin.saveSettings();
                    }));
        }

        // BYO status — async (SecretStorage). "checking…" → configured / not set.
        if (choice.mode === 'byo' || def.support === 'none') {
            const byoEl = this.containerEl.createDiv({ cls: 'setting-item-description', text: '…' });
            void isByoConfigured(this.plugin, def.byoConfigKind)
                .then((ok) => { byoEl.setText(ok ? t.byoConfigured : t.byoNotConfigured); })
                .catch(() => { byoEl.setText(t.byoNotConfigured); });
        }
    }
}
