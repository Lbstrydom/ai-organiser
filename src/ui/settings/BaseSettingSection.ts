import * as obsidianModule from 'obsidian';
import { Notice, setIcon, Setting } from 'obsidian';
import { labelTypedKey } from '../../services/apiKeyHelpers';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { logger } from '../../utils/logger';
import type AIOrganiserPlugin from '../../main';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import type { AdapterType } from '../../services/adapters';

export interface ApiKeyFieldOptions {
    name: string;
    desc: string;
    secretId: string;
    provider?: AdapterType;
    currentValue?: string;
    placeholder?: string;
    onChange: (value: string) => void;
    testCallback?: () => Promise<boolean>;
    /** Where the row goes; the section's own element when left out. */
    container?: HTMLElement;
    /** False when the stored key cannot be used here, because it is of another company. */
    usable?: boolean;
}

export abstract class BaseSettingSection {
    protected plugin: AIOrganiserPlugin;
    protected containerEl: HTMLElement;
    protected settingTab: AIOrganiserSettingTab;

    constructor(plugin: AIOrganiserPlugin, containerEl: HTMLElement, settingTab: AIOrganiserSettingTab) {
        this.plugin = plugin;
        this.containerEl = containerEl;
        this.settingTab = settingTab;
    }

    /**
     * Checks if native SettingGroup API is available (Obsidian 1.11+)
     */
    private isSettingGroupAvailable(): boolean {
        try {
            return typeof (obsidianModule as Record<string, unknown>).SettingGroup !== 'undefined';
        } catch {
            return false;
        }
    }

    /**
     * Creates a native SettingGroup for level 1 headers when available
     */
    private createNativeSettingGroup(container: HTMLElement, title: string, icon: string): HTMLElement {
        try {
            const SettingGroup = (obsidianModule as Record<string, unknown>).SettingGroup as (new (container: HTMLElement) => { setHeading: (t: string) => void; setIcon: (i: string) => void; settingEl?: HTMLElement }) | undefined;
            if (SettingGroup) {
                const group = new SettingGroup(container);
                group.setHeading(title);
                if (icon) {
                    group.setIcon(icon);
                }
                // Return the group container for further settings
                return (group).settingEl || container;
            }
        } catch {
            // Fall through to custom header
        }
        return this.createCustomHeader(container, title, icon, 1);
    }

    /**
     * Creates a custom header element (fallback)
     */
    private createCustomHeader(container: HTMLElement, title: string, icon: string, level: 1 | 2): HTMLElement {
        const headerEl = container.createEl(level === 1 ? 'h1' : 'h2', { cls: 'ai-organiser-settings-header' });
        const iconEl = headerEl.createSpan({ cls: 'ai-organiser-settings-header-icon' });
        setIcon(iconEl, icon);
        headerEl.createSpan({ text: title });
        return headerEl;
    }

    /**
     * Creates a section header with an icon
     * Note: Native SettingGroup disabled due to duplicate header issue
     * @param title - The header text
     * @param icon - Lucide icon name (e.g., 'bot', 'tag', 'search')
     * @param level - Header level (1 or 2), defaults to 1
     * @param container - Optional container element, defaults to this.containerEl
     */
    protected createSectionHeader(title: string, icon: string, level: 1 | 2 = 1, container?: HTMLElement): HTMLElement {
        const targetEl = container || this.containerEl;

        // Always use custom header for consistent rendering
        // Native SettingGroup caused duplicate headers when settings were added to containerEl
        return this.createCustomHeader(targetEl, title, icon, level);
    }

    /**
     * Renders an API key field with SecretStorage integration
     * Uses OS keychain (SecretComponent) on Obsidian 1.11+ or falls back to password field
     */
    protected renderApiKeyField(options: ApiKeyFieldOptions): Setting {
        const { name, desc, secretId, currentValue, onChange, testCallback, placeholder, container, usable } = options;
        const t = this.plugin.t.settings;
        const secretStorage = this.plugin.secretStorageService;

        const setting = new Setting(container ?? this.containerEl)
            .setName(name)
            .setDesc(desc);

        const useSecretStorage = secretStorage.isAvailable();
        const placeholderText = placeholder || t.secretStorage.apiKeyPlaceholder;

        if (useSecretStorage) {
            // Check key status asynchronously
            void secretStorage.hasSecret(secretId).then((stored) => {
                const hasKey = stored && usable !== false;
                // Add status indicator
                const statusEl = setting.nameEl.createSpan({
                    cls: hasKey ? 'ai-organiser-key-status-set' : 'ai-organiser-key-status-empty',
                    text: hasKey ? t.secretStorage.keyConfigured : t.secretStorage.noKeySet
                });
                statusEl.addClass('ai-organiser-ml-8');
                statusEl.addClass('ai-organiser-text-ui-small');
            });

            // Add device-only badge
            const deviceBadge = setting.nameEl.createSpan({
                cls: 'ai-organiser-device-badge',
                text: t.secretStorage.deviceOnly
            });
            deviceBadge.addClass('ai-organiser-text-ui-smaller');
            deviceBadge.addClass('ai-organiser-text-muted');
            deviceBadge.addClass('ai-organiser-ml-8');
        }

        // Use password text field with manual SecretStorage save
        // Note: Native SecretComponent (addSecret) has input issues in some environments,
        // so we use a standard password field that manually saves to SecretStorage
        setting.addText((text) => {
            text
                .setPlaceholder(placeholderText)
                .setValue(useSecretStorage ? '' : (currentValue || ''));

            text.inputEl.type = 'password';

            const save = async (): Promise<void> => {
                const value = text.getValue();
                if (!value) return;
                try {
                    await secretStorage.setSecret(secretId, value);
                    // The key is there now, also when the note beside it fails: it then counts for the company that is set.
                    await labelTypedKey(this.plugin, secretId).catch((error: unknown) => logger.warn('Settings', 'The company of a key could not be noted', error));
                } catch (error) {
                    logger.error('Settings', 'A key could not be stored', error);
                    new Notice(formatGuidance(describeError(this.plugin.t, 'key-not-saved')));
                    return;
                }
                onChange('');
                text.setValue('');

                // Update status indicator
                const existingStatus = setting.nameEl.querySelector('.ai-organiser-key-status-set, .ai-organiser-key-status-empty');
                if (existingStatus) {
                    existingStatus.className = 'ai-organiser-key-status-set';
                    existingStatus.textContent = t.secretStorage.keyConfigured;
                }
                new Notice(t.secretStorage.keySaved || 'API key saved securely');
            };

            // Enter saves at once
            text.inputEl.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                if (useSecretStorage) void save();
                else if (text.getValue()) onChange(text.getValue());
            });

            // Also save on blur (when clicking away)
            text.inputEl.addEventListener('blur', () => { if (useSecretStorage) void save(); });
        });

        // Add "Test Key" button if callback provided
        if (testCallback) {
            setting.addButton((btn) => {
                btn
                    .setButtonText(t.secretStorage.testKey)
                    .onClick(async () => {
                        btn.setDisabled(true);
                        btn.setButtonText(t.secretStorage.testing);
                        try {
                            const success = await testCallback();
                            btn.setButtonText(success ? t.secretStorage.valid : t.secretStorage.invalid);
                            window.setTimeout(() => {
                                btn.setButtonText(t.secretStorage.testKey);
                                btn.setDisabled(false);
                            }, 2000);
                        } catch (error) {
                            btn.setButtonText(t.secretStorage.error);
                            logger.error('Settings', 'Key test failed:', error);
                            window.setTimeout(() => {
                                btn.setButtonText(t.secretStorage.testKey);
                                btn.setDisabled(false);
                            }, 2000);
                        }
                    });
            });
        }

        if (!useSecretStorage) {
            // Show warning for older Obsidian versions
            const warningEl = setting.descEl.createDiv({
                cls: 'ai-organiser-fallback-warning',
                text: t.secretStorage.fallbackWarning
            });
            warningEl.addClass('ai-organiser-text-warning');
            warningEl.addClass('ai-organiser-text-ui-small');
            warningEl.addClass('ai-organiser-mt-4');
        }

        return setting;
    }

    abstract display(): void | Promise<void>;
}
