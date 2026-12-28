/** One page of the settings: what it still needs, a card for each feature that is on, and what else is possible here. */
import { Platform, Setting } from 'obsidian';
import type AIOrganiserPlugin from '../../main';
import { openCloudInventorySetup } from '../../commands/cloudInventoryCommands';
import { openInboxSweepSetup, openTasksSetup } from '../../commands/inboxSweepCommands';
import type { FeatureId } from '../../core/features';
import { FEATURE_BY_ID } from '../../core/features';
import type { SettingsPage } from '../../core/settingsPlaces';
import type { AiLook } from '../../services/aiLines';
import { AI_JOBS, answerJob, JOB_FEATURES, jobNeedText } from '../../services/aiJobs';
import { desktopOnlyFeature } from '../../services/featureActivation';
import { isFeatureEnabled } from '../../services/featureService';
import type { SetupNeed } from '../../services/setupNeeds';
import { openCaptureInboxSetup } from '../modals/CaptureInboxSetupModal';
import type { AIOrganiserSettingTab } from './AIOrganiserSettingTab';
import { switchFeature } from './featureSwitch';
import { renderIntegrationStatusRow } from './IntegrationStatusRow';
import { placeNeeds } from './settingsHome';
import { drawSection, keepOpen } from './settingsParts';
import { SETTINGS_SECTIONS } from './settingsSections';
import { YourAiSection } from './YourAiSection';

export async function drawPage(plugin: AIOrganiserPlugin, tab: AIOrganiserSettingTab, el: HTMLElement, page: SettingsPage, look: AiLook | null, first: boolean): Promise<void> {
    const { t, settings } = plugin;
    const p = t.settingsPages;
    const back = el.createEl('button', { cls: 'ai-organiser-settings-back', text: `‹ ${p.back}`, attr: { type: 'button' } });
    back.addEventListener('click', () => tab.go(null));
    el.createEl('h2', { text: p.pages[page.id].name, cls: 'ai-organiser-settings-page-title', attr: { tabindex: '-1' } });
    // "Your AI" shows at once what works and what does not.
    if (page.id !== 'your-ai') el.createEl('p', { text: p.pages[page.id].desc, cls: 'setting-item-description' });

    drawNeeds(plugin, tab, el, page, look, first);
    // The protected folders' first row already carries the name.
    for (const id of page.sections) await drawSection(plugin, tab, el, id, page.id === 'privacy' && id !== 'sub-protected-folders');
    for (const id of page.folds) await drawFold(plugin, tab, el, id);

    const isOn = (id: FeatureId): boolean => isFeatureEnabled(settings, id);
    for (const { feature, sections } of page.cards.filter((card) => isOn(card.feature))) {
        const card = el.createDiv({ cls: 'ai-organiser-settings-card', attr: { 'data-feature-id': feature } });
        drawSwitch(plugin, card, feature, true, look);
        // A section with the name of its own switch needs no second heading.
        for (const id of sections) await drawSection(plugin, tab, card, id, sections.length > 1 && SETTINGS_SECTIONS[id].title(t) !== t.features[feature].label);
    }
    if (page.id === 'tasks' || page.id === 'files') renderIntegrationStatusRow(el, plugin, () => tab.display());
    const off = page.cards.filter((card) => !isOn(card.feature));
    if (off.length === 0) return;
    el.createEl('h3', { text: p.also });
    const also = el.createDiv({ cls: 'ai-organiser-settings-also' });
    for (const { feature } of off) drawSwitch(plugin, also.createDiv({ attr: { 'data-feature-id': feature } }), feature, false, look);
}

async function drawFold(plugin: AIOrganiserPlugin, tab: AIOrganiserSettingTab, el: HTMLElement, id: string): Promise<void> {
    const { t } = plugin;
    const fold = el.createEl('details', { cls: 'ai-organiser-settings-card ai-organiser-settings-fold' });
    const summary = fold.createEl('summary');
    summary.createSpan({ text: SETTINGS_SECTIONS[id].title(t), cls: 'ai-organiser-settings-door-name' });
    summary.createSpan({ text: t.settingsPages.folds[id], cls: 'ai-organiser-settings-door-desc' });
    keepOpen(fold, id, tab);
    await drawSection(plugin, tab, fold, id, false);
}

/** What the AI, or this device, cannot do for a feature that is off: said before it is turned on. */
function warning(plugin: AIOrganiserPlugin, id: FeatureId, look: AiLook | null): string {
    const { t } = plugin;
    if (Platform.isMobile && desktopOnlyFeature(id)) return t.settingsPages.computerOnly;
    if (!look) return '';
    const answers = AI_JOBS.filter((job) => JOB_FEATURES[job].includes(id)).map((job) => ({ job, answer: answerJob(job, look.facts) })).filter(({ answer }) => !answer.now);
    return answers.map(({ job, answer }) => `${t.aiJobs.names[job]}: ${jobNeedText(t, answer)}`).join('. ');
}

function drawSwitch(plugin: AIOrganiserPlugin, el: HTMLElement, id: FeatureId, on: boolean, look: AiLook | null): void {
    const { t } = plugin;
    const row = new Setting(el).setName(t.features[id].label).setDesc(t.features[id].desc);
    row.settingEl.addClass('ai-organiser-settings-switch');
    if (FEATURE_BY_ID[id].core) { row.controlEl.createSpan({ text: t.features.alwaysOn, cls: 'setting-item-description' }); return; }
    const warn = on ? '' : warning(plugin, id, look);
    if (warn) row.descEl.createDiv({ text: warn, cls: 'ai-organiser-settings-door-open' });
    row.addToggle((toggle) => {
        toggle.setValue(on);
        toggle.toggleEl.setAttribute('aria-label', t.features[id].label);
        if (!on && Platform.isMobile && desktopOnlyFeature(id)) { toggle.setDisabled(true); return; }
        toggle.onChange((value) => { if (value !== on) switchFeature(plugin, id, value, el.ownerDocument, () => { toggle.setValue(on); }); });
    });
}

function drawNeeds(plugin: AIOrganiserPlugin, tab: AIOrganiserSettingTab, el: HTMLElement, page: SettingsPage, look: AiLook | null, first: boolean): void {
    if (page.id === 'your-ai') return;
    const p = plugin.t.settingsPages;
    const { steps, jobs, connect } = placeNeeds(plugin, page, look, Platform.isMobile);
    if (steps.length + jobs.length === 0 && !connect) return;
    const box = el.createDiv({ cls: 'ai-organiser-settings-needs' });
    box.createEl('h3', { text: p.stillNeed });
    if (connect) new Setting(box).setName(p.connectAi.name).setDesc(p.connectAi.desc).addButton((b) => b.setButtonText(p.setUp).setCta().onClick(() => plugin.openWelcome()));
    for (const need of steps) {
        new Setting(box).setName(p.needs[need.step].name).setDesc(p.needs[need.step].desc)
            .addButton((b) => b.setButtonText(p.setUp).setCta().onClick(() => openStep(plugin, tab, need)));
    }
    if (jobs.length === 0) return;
    const only = jobs.map((line) => line.job);
    // The way on is open at once; after that the person decides.
    if (first) tab.yourAi.openJob = only[0];
    new YourAiSection(plugin, box.createDiv(), tab, only).display();
}

function openStep(plugin: AIOrganiserPlugin, tab: AIOrganiserSettingTab, { step, feature }: SetupNeed): void {
    const done = (): void => tab.display();
    switch (step) {
        case 'inbox-folders': (feature === 'capture-inbox' ? openCaptureInboxSetup : openInboxSweepSetup)(plugin, done); return;
        case 'google-tasks': openTasksSetup(plugin, done); return;
        case 'drive': openCloudInventorySetup(plugin, done); return;
        case 'newsletter': tab.reveal('sub-newsletter', plugin.t.settings.newsletter.scriptUrl); return;
        case 'share-folders': tab.reveal('sub-ai-workspaces'); return;
        case 'claude-folder': tab.reveal('sub-claude-import');
    }
}
