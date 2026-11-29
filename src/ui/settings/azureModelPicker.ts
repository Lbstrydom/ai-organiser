import type { Setting } from 'obsidian';
import { getAzureModelPresets } from '../../core/modelCatalog';

const CUSTOM = '__custom__';

export interface AzureModelPickerOptions {
    kind: 'chat' | 'embedding' | 'claude';
    current: string;
    placeholder: string;
    customLabel: string;
    /** Adds a first choice stored as an empty value, with this label. */
    emptyLabel?: string;
    commit: (value: string) => void;
}

/**
 * Dropdown of catalog presets + any stored value that isn't one (kept as a
 * passthrough, e.g. a tenant codename) + "Custom deployment name…", which
 * reveals a free-text box on the same row. Azure deployment names are
 * tenant-chosen, so typing a name stays possible — it is just no longer the
 * only way.
 */
export function addAzureModelPicker(setting: Setting, options: AzureModelPickerOptions): void {
    const { current, emptyLabel, commit } = options;
    const presets = getAzureModelPresets(options.kind);
    const isPreset = (v: string): boolean => presets.some(p => p.id === v);
    const textRef: { el: HTMLInputElement | null } = { el: null };

    setting.addDropdown(dropdown => {
        if (emptyLabel !== undefined) dropdown.addOption('', emptyLabel);
        for (const p of presets) dropdown.addOption(p.id, `${p.name} (${p.id})`);
        if (current && !isPreset(current)) dropdown.addOption(current, current);
        dropdown.addOption(CUSTOM, options.customLabel);
        dropdown
            .setValue(current || (emptyLabel !== undefined ? '' : CUSTOM))
            .onChange((value) => {
                if (value === CUSTOM) {
                    textRef.el?.show();
                    textRef.el?.focus();
                    return;
                }
                textRef.el?.hide();
                commit(value);
            });
    });
    setting.addText(text => {
        textRef.el = text.inputEl;
        text.setPlaceholder(options.placeholder)
            .setValue(current && !isPreset(current) ? current : '')
            .onChange((value) => {
                if (value.trim()) commit(value.trim());
            });
    });
    // Free text only when the saved value is a custom one, or nothing is set and there is no empty choice.
    if (isPreset(current) || (!current && emptyLabel !== undefined)) textRef.el?.hide();
}
