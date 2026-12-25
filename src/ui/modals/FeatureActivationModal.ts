/**
 * Turn on a feature chosen from the picker's "Available to turn on" block
 * (docs/plans/navigation-discoverability.md, decision 3).
 *
 * Shows what the feature does, every action it adds, the features turned on with it (named,
 * never silent), the setup it needs, and one "Turn on and reload" button. Turning on writes
 * the flags and the resume intent in one save, then reloads AI Organiser; after the reload the
 * chosen action is offered, never run. Cancel writes nothing.
 */
import { App, ButtonComponent, Modal, Notice, Platform } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { actionName } from '../../core/actionRegistry';
import { applyActivation, featureToActivate, planActivation, type ActivationPlan } from '../../services/featureActivation';
import { reloadSelf } from '../../services/pluginLifecycle';
import { describeError, formatGuidance } from '../../core/friendlyErrors';
import { isGuideItem, OWN_WINDOW_GOES_ON, setUpSteps } from '../../services/guide/setUpSteps';
import type { FeatureId } from '../../core/features';

export type ResumeInstead = { readonly kind: 'job'; readonly jobId: string } | { readonly kind: 'guide'; readonly id: string };

/** Load AI Organiser again after a saved change that adds commands. */
export function reloadWithFeature(plugin: AIOrganiserPlugin): void {
    const { t } = plugin;
    plugin.featureReloadPending = true;
    const reload = reloadSelf(plugin.app, plugin.manifest.id, formatGuidance(describeError(t, 'activation-reenable-failed')));
    if (!reload.ok) new Notice(formatGuidance(describeError(t, reload.error)), 0);
}

export class FeatureActivationModal extends Modal {
    private busy = false;

    /** `what`: the feature, or the feature of this action. `resume`: what comes after the reload; omitted, the action is offered. */
    constructor(app: App, private readonly plugin: AIOrganiserPlugin, private readonly what: string | { readonly feature: FeatureId }, private readonly resume?: ResumeInstead) {
        super(app);
    }

    onOpen(): void {
        const t = this.plugin.t;
        const a = t.activation;
        const feature = typeof this.what === 'string' ? featureToActivate(this.what) : this.what.feature;
        if (!feature) { this.close(); return; }
        const plan = planActivation(this.plugin.settings.featureFlags, feature, Platform.isMobile, this.plugin.settings);
        const label = (id: FeatureId): string => t.features[id].label;

        this.modalEl.addClass('ai-organiser-activation-modal');
        this.titleEl.setText(a.title.replace('{feature}', label(feature)));
        const { contentEl } = this;
        contentEl.empty();
        contentEl.createEl('p', { text: t.features[feature].desc });

        this.section(a.addsHeading, plan.adds.map((d) => actionName(t, d.id)));
        if (plan.also.length > 0) this.section(a.alsoHeading, plan.also.map(label));
        const left = this.stepsLeft(plan);
        this.section(a.setupHeading, left.length > 0 ? left : [a.setupNone]);

        if (plan.blocked === 'desktop-only') {
            contentEl.createEl('p', { cls: 'mod-warning', text: a.desktopOnly.replace('{feature}', label(feature)) });
        } else {
            contentEl.createEl('p', { cls: 'setting-item-description', text: a.reloadNote });
        }

        const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
        new ButtonComponent(buttons).setButtonText(a.cancel).onClick(() => this.close());
        if (!plan.blocked) {
            const turnOn = new ButtonComponent(buttons).setButtonText(a.turnOn).setCta();
            turnOn.onClick(() => { void this.turnOn(plan, turnOn); });
            // Focus the primary action; Obsidian's modal traps focus and returns it on close.
            window.setTimeout(() => turnOn.buttonEl.focus(), 0);
        }
    }

    /** What is still to do once it is on: the steps of the feature guide, and the set-up action where those steps cannot tell. */
    private stepsLeft(plan: ActivationPlan): string[] {
        const { t, settings, aiFacts } = this.plugin;
        const steps = isGuideItem(plan.feature)
            ? setUpSteps(t, { settings: { ...settings, featureFlags: plan.flags }, facts: aiFacts.current() }, plan.feature).steps.filter((s) => !s.done).map((s) => s.name)
            : [];
        if (isGuideItem(plan.feature) && (steps.length > 0 || !OWN_WINDOW_GOES_ON.has(plan.feature))) return steps;
        return plan.setup.map((d) => t.activation.setupStep.replace('{action}', () => actionName(t, d.id)));
    }

    private section(heading: string, items: readonly string[]): void {
        const block = this.contentEl.createDiv({ cls: 'ai-organiser-activation-section' });
        block.createEl('h4', { text: heading });
        const list = block.createEl('ul');
        for (const item of items) list.createEl('li', { text: item });
    }

    private async turnOn(plan: ActivationPlan, button: ButtonComponent): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        const t = this.plugin.t;
        button.setDisabled(true).setButtonText(t.activation.busy);
        const next = this.resume ?? (typeof this.what === 'string' ? { kind: 'action' as const, commandId: this.what } : null);
        const saved = await applyActivation(this.plugin, plan, next ? { v: 1, createdAt: Date.now(), ...next } : undefined);
        if (!saved.ok) {
            this.busy = false;
            button.setDisabled(false).setButtonText(t.activation.turnOn);
            new Notice(t.features.saveError, 6000);
            return;
        }
        this.close();
        reloadWithFeature(this.plugin);
    }

    onClose(): void {
        this.contentEl.empty();
    }
}
