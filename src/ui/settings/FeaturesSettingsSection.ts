import { Notice, Setting, ToggleComponent } from 'obsidian';
import { BaseSettingSection } from './BaseSettingSection';
import { FeatureDisableConfirmModal } from '../modals/FeatureDisableConfirmModal';
import {
    FEATURE_REGISTRY,
    FEATURE_BY_ID,
    type FeatureId,
} from '../../core/features';
import { projectSettingsGroups } from '../../services/featureProjection';
import { settingsGroupIcon, settingsGroupLabel } from './featureStagePresentation';
import {
    isFeatureEnabled,
    resolveEnable,
    resolveDisable,
    dependentsOf,
} from '../../services/featureService';
import { settingsPageReopener } from '../../utils/noticeUtils';
import { reloadSelf } from '../../services/pluginLifecycle';
import { describeError, formatGuidance } from '../../core/friendlyErrors';

/**
 * Features settings section (FT-5/FT-6/FT-8) — the single writer of `featureFlags` and the
 * sole trigger of `applyFeatureFlags`. Grouped by the unified taxonomy projection
 * (`projectSettingsGroups`: Core → workflow stages → Integrations); core toggles are locked
 * ("always on"). Enabling auto-enables transitive `requires` (with an "also enabled"
 * notice); disabling a feature with enabled dependents prompts a cascade-confirm.
 */
export class FeaturesSettingsSection extends BaseSettingSection {
    display(): void {
        this.renderReloadBanner();
        for (const group of projectSettingsGroups(FEATURE_REGISTRY)) {
            this.createSectionHeader(
                settingsGroupLabel(group, this.plugin.t),
                settingsGroupIcon(group),
                2,
            );
            for (const def of group.features) this.renderToggle(def.id);
        }
    }

    /**
     * One banner for however many switches changed: commands and views register at load, so the
     * button reloads AI Organiser itself (Obsidian stays open).
     */
    private renderReloadBanner(): void {
        if (!this.plugin.featureReloadPending) return;
        const t = this.plugin.t;
        const banner = this.containerEl.createDiv({ cls: 'ai-organiser-reload-pending', attr: { role: 'status' } });
        banner.createDiv({ cls: 'setting-item-description', text: t.features.reloadPending });
        const button = banner.createEl('button', { cls: 'mod-cta', text: t.features.reloadNow });
        let reloading = false;
        button.addEventListener('click', () => {
            if (reloading) return;
            reloading = true;
            const failed = formatGuidance(describeError(t, 'features-reload-failed'));
            // A reload that fails later frees the button, so it can be tried again.
            if (reloadSelf(this.plugin.app, this.plugin.manifest.id, failed, () => { reloading = false; }, settingsPageReopener(this.plugin, button)).ok) return;
            reloading = false;
            new Notice(formatGuidance(describeError(t, 'features-reload-unsupported')), 8000);
        });
    }

    private renderToggle(id: FeatureId): void {
        const def = FEATURE_BY_ID[id];
        const t = this.plugin.t.features;
        const setting = new Setting(this.containerEl)
            .setName(this.resolveCopy(def.labelKey))
            .setDesc(this.resolveCopy(def.descKey));
        // The target of each section's "turn off" link.
        setting.settingEl.setAttribute('data-feature-id', id);
        setting.addToggle((toggle) => {
            toggle.toggleEl.setAttribute('tabindex', '0');
            toggle.setValue(isFeatureEnabled(this.plugin.settings, id));
            if (def.core) {
                // Core features can't be disabled — lock the toggle + caption it (FT-6).
                toggle.setDisabled(true);
                setting.descEl.createSpan({
                    cls: 'ai-organiser-feature-always-on',
                    text: ` (${t.alwaysOn})`,
                });
                return;
            }
            toggle.onChange((value) => {
                if (value) this.handleEnable(id);
                else this.handleDisable(id, toggle);
            });
        });
    }

    /** Enable `id` + its transitive requires; surface the auto-enabled deps (FT-8). */
    private handleEnable(id: FeatureId): void {
        const { flags, also } = resolveEnable(this.plugin.settings.featureFlags, id);
        if (also.length > 0) {
            const names = also.map((d) => this.resolveCopy(FEATURE_BY_ID[d].labelKey)).join(', ');
            new Notice(this.plugin.t.features.alsoEnabled.replace('{features}', names), 6000);
        }
        void this.plugin.applyFeatureFlags(flags);
    }

    /** Disable `id`; if enabled dependents exist, confirm the cascade first (FT-8). */
    private handleDisable(id: FeatureId, toggle: ToggleComponent): void {
        const dependents = dependentsOf(this.plugin.settings, id);
        if (dependents.length === 0) {
            void this.plugin.applyFeatureFlags(resolveDisable(this.plugin.settings, id).flags);
            return;
        }
        const t = this.plugin.t.features;
        const depNames = dependents.map((d) => this.resolveCopy(FEATURE_BY_ID[d].labelKey)).join(', ');
        new FeatureDisableConfirmModal(this.plugin.app, {
            title: t.disableConfirmTitle,
            body: t.disableConfirmBody
                .replace('{feature}', this.resolveCopy(FEATURE_BY_ID[id].labelKey))
                .replace('{dependents}', depNames),
            confirmText: t.disableConfirmConfirm,
            cancelText: t.cancel,
            onConfirm: () => { void this.plugin.applyFeatureFlags(resolveDisable(this.plugin.settings, id).flags); },
            // Cancel → revert the visual toggle; no flag write, no re-render.
            onCancel: () => { toggle.setValue(true); },
            hostDocument: toggle.toggleEl.ownerDocument,
        }).open();
    }

    /**
     * Resolve a registry `labelKey`/`descKey` dotted path (e.g. `features.smart-note.label`)
     * into `this.plugin.t`. Falls back to the raw path — a visible signal of a missing key
     * (the registry-completeness test also guards label/desc resolution).
     */
    private resolveCopy(path: string): string {
        let cur: unknown = this.plugin.t;
        for (const part of path.split('.')) {
            if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
                cur = (cur as Record<string, unknown>)[part];
            } else {
                return path;
            }
        }
        return typeof cur === 'string' ? cur : path;
    }
}
