import { Setting, Notice } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { BaseSettingSection } from './BaseSettingSection';
import { ALL_ADAPTERS, buildProviderOptions } from '../../services/adapters/providerRegistry';
import type { AdapterType } from '../../services/adapters';
import { resolveProviderConnection } from '../../services/apiKeyHelpers';
import { getModelDisplayName } from '../../core/modelCatalog';
import { describeReview, type ModelInUse, type ReviewPairing } from '../../services/presentationIr/slideRoles';
import { addFolderPicker } from './components/FolderSuggest';

/**
 * Everything about slides in one place: where they are saved, the brand link, how they
 * are polished and searched for, and which models write and review them. The Plan choice
 * (Outline first or Straight to slides) is not here: the create panel remembers it.
 * The writer defaults to "Main" (the configured provider). The reviewer defaults to an automatic choice while the designer
 * framework is on, and to Main while it is off; a line under it says which models write and review right now.
 * A chosen provider with no key warns, and the resolver falls back to Main at runtime.
 */
export class SlidesSettingsSection extends BaseSettingSection {
    constructor(plugin: AIOrganiserPlugin, containerEl: HTMLElement, settingTab: AIOrganiserSettingTab) {
        super(plugin, containerEl, settingTab);
    }

    private reviewLine?: HTMLElement;
    private reviewerSelect?: HTMLSelectElement;
    private reviewRun = 0;

    /** What an unchosen reviewer means with today's settings. */
    private reviewerDefault(): string {
        const m = this.plugin.t.presentationModels;
        return this.plugin.settings.presentationDesignerFramework === true ? m.criticAuto : m.mainOption;
    }

    /** Says who writes and who reviews right now. A later call wins over an earlier one that is still looking up keys. */
    private async refreshReviewLine(): Promise<void> {
        const line = this.reviewLine;
        if (!line) return;
        const run = ++this.reviewRun;
        const first = this.reviewerSelect?.options?.[0];
        if (first) first.text = this.reviewerDefault();
        const now = await describeReview(this.plugin);
        if (run === this.reviewRun) line.setText(now ? this.reviewText(now) : '');
    }

    private reviewText(now: ReviewPairing): string {
        const m = this.plugin.t.presentationModels;
        const labels = buildProviderOptions(this.plugin.t.dropdowns);
        const name = (x: ModelInUse): string => getModelDisplayName(x.model) || labels[x.provider] || x.provider;
        const parts = [m.reviewNow.replace('{writer}', () => name(now.writer)).replace('{reviewer}', () => name(now.reviewer))];
        if (now.fallback) {
            parts.push({ 'no-other-model': m.reviewNoOther, 'chosen-not-set-up': m.reviewNotSetUp, 'cannot-switch': m.reviewCannotSwitch, local: m.reviewLocal }[now.fallback]);
        } else if (now.relation === 'same-model') parts.push(m.reviewSameModel);
        else if (now.relation === 'same-family') parts.push(m.reviewSameFamily);
        if (!now.chosen && !now.automatic) parts.push(m.reviewFrameworkOff);
        return parts.join(' ');
    }

    /** Keeps the line true while the settings are open: another section may change the main model or a key. */
    private watchSettings(line: HTMLElement): void {
        const root = this.settingTab.containerEl;
        if (!root) return;
        const onChange = (): void => {
            if (!line.isConnected) { root.removeEventListener('change', onChange); return; }
            // After the control's own handler has stored the value
            window.setTimeout(() => void this.refreshReviewLine(), 300);
        };
        root.addEventListener('change', onChange);
    }

    private roleDropdown(
        name: string, desc: string,
        get: () => string | null,
        set: (v: string | null) => void,
        options: Record<string, string>,
        noKeyWarning: string,
        onSelect?: (el: HTMLSelectElement) => void,
    ): void {
        new Setting(this.containerEl)
            .setName(name)
            .setDesc(desc)
            .addDropdown((dd) => {
                for (const [value, label] of Object.entries(options)) dd.addOption(value, label);
                dd.setValue(get() ?? 'main');
                onSelect?.(dd.selectEl);
                dd.onChange((value) => {
                    const provider = value === 'main' ? null : value;
                    set(provider);
                    if (provider) {
                        void resolveProviderConnection(this.plugin, provider as AdapterType).then((found) => {
                            if (!found) new Notice(noKeyWarning.replace('{provider}', options[provider] ?? provider));
                        });
                    }
                    void this.plugin.saveSettings();
                    void this.refreshReviewLine();
                });
            });
    }

    display(): void {
        const { containerEl, plugin } = this;
        const t = plugin.t;
        const chat = t.settings.aichat;
        this.createSectionHeader(t.presentationModels.settingsTitle, 'presentation', 2);
        containerEl.createEl('p', { text: t.presentationModels.settingsDescription, cls: 'setting-item-description' });

        addFolderPicker(
            new Setting(containerEl)
                .setName(chat.presentationOutputFolderTitle)
                .setDesc(chat.presentationOutputFolderDesc),
            plugin.app,
            () => plugin.settings.presentationOutputFolder || 'Presentations',
            (value) => {
                plugin.settings.presentationOutputFolder = value.trim() || 'Presentations';
                void plugin.saveSettings();
            },
            'Presentations',
        );

        // Brand path moved to the dedicated Brand section (Plan B). Leave a pointer.
        new Setting(containerEl)
            .setName(chat.presentationBrandGuidelinesTitle)
            .setDesc(chat.brandConfigMoved);

        // Export-engine toggle retired (2026-06): the structured-IR engine is
        // now the only path (legacy HTML generation is being removed). Any
        // stored 'html-legacy' value is coerced to 'structured-ir' on load by
        // migrateOldSettings().

        new Setting(containerEl)
            .setName(chat.refinementPassesTitle)
            .setDesc(chat.refinementPassesDesc)
            .addDropdown(dd => dd
                .addOption('1', chat.refinementPassesQuick)
                .addOption('2', chat.refinementPassesThorough)
                .setValue(String(plugin.settings.aichatRefinementPasses))
                .onChange(value => {
                    plugin.settings.aichatRefinementPasses = value === '2' ? 2 : 1;
                    void plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName(chat.brandToggleDefaultTitle)
            .setDesc(chat.brandToggleDefaultDesc)
            .addToggle(toggle => toggle
                .setValue(plugin.settings.aichatBrandToggleDefault)
                .onChange(value => {
                    plugin.settings.aichatBrandToggleDefault = value;
                    void plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName(chat.groundWebSearchTitle)
            .setDesc(chat.groundWebSearchDesc)
            .addToggle(toggle => toggle
                .setValue(plugin.settings.presentationGroundWebSearch)
                .onChange(value => {
                    plugin.settings.presentationGroundWebSearch = value;
                    void plugin.saveSettings();
                }));

        new Setting(containerEl).setName(t.presentationModels.modelsHeading).setHeading();
        const providerLabels = buildProviderOptions(t.dropdowns);
        const options: Record<string, string> = { main: t.presentationModels.mainOption };
        for (const p of ALL_ADAPTERS) options[p] = providerLabels[p] ?? p;

        // Defensive: a settings object that predates this field (or a partial test
        // fixture) gets a fresh default so the dropdowns can't crash.
        if (!this.plugin.settings.presentationModelRoles) {
            this.plugin.settings.presentationModelRoles = { storyboardGenerator: null, independentCritic: null, slideDesigner: null };
        }
        const roles = this.plugin.settings.presentationModelRoles;
        this.roleDropdown(
            t.presentationModels.generatorName, t.presentationModels.generatorDesc,
            () => roles.storyboardGenerator, (v) => { roles.storyboardGenerator = v; },
            options, t.presentationModels.noKeyWarning,
        );
        this.roleDropdown(
            t.presentationModels.criticName, t.presentationModels.criticDesc,
            () => roles.independentCritic, (v) => { roles.independentCritic = v; },
            { ...options, main: this.reviewerDefault() }, t.presentationModels.noKeyWarning,
            (el) => { this.reviewerSelect = el; },
        );
        this.reviewLine = containerEl.createDiv({ cls: 'ai-organiser-settings-status', attr: { 'aria-live': 'polite' } });
        void this.refreshReviewLine();
        this.watchSettings(this.reviewLine);
        this.renderDesignerFramework(options);
    }

    /** The slide designer framework: its master switch, its model, and whether its checks show. */
    private renderDesignerFramework(options: Record<string, string>): void {
        const { containerEl, plugin } = this;
        const m = plugin.t.presentationModels;
        new Setting(containerEl).setName(m.frameworkHeading).setHeading();
        new Setting(containerEl)
            .setName(m.frameworkName)
            .setDesc(m.frameworkDesc)
            .addToggle((toggle) => toggle
                .setValue(plugin.settings.presentationDesignerFramework === true)
                .onChange((value) => {
                    plugin.settings.presentationDesignerFramework = value;
                    void plugin.saveSettings();
                    void this.refreshReviewLine();
                }));
        const roles = plugin.settings.presentationModelRoles;
        this.roleDropdown(
            m.designerName, m.designerDesc,
            () => roles.slideDesigner ?? null, (v) => { roles.slideDesigner = v; },
            options, m.noKeyWarning,
        );
        const overrides = plugin.settings.presentationDesignerOverrides ?? {};
        new Setting(containerEl)
            .setName(m.slideChecksName)
            .setDesc(m.slideChecksDesc)
            .addToggle((toggle) => toggle
                .setValue(overrides.slideChecks === 'shown')
                .onChange((value) => {
                    const next = { ...(plugin.settings.presentationDesignerOverrides ?? {}) };
                    if (value) next.slideChecks = 'shown';
                    else delete next.slideChecks;
                    plugin.settings.presentationDesignerOverrides = next;
                    void plugin.saveSettings();
                }));
    }
}
