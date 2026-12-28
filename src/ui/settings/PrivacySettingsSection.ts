import { Setting } from 'obsidian';
import { lookAtAi, type AiLine } from '../../services/aiLines';
import { companyName, type AiFacts } from '../../services/aiJobs';
import { extractHost, isLikelyLocalEndpoint } from '../../utils/smallHelpers';
import { BaseSettingSection } from './BaseSettingSection';

/** Look before a note is changed, and where each job of the AI sends what it reads. Read from what does the job now; it cannot be set here. */
export class PrivacySettingsSection extends BaseSettingSection {
    async display(): Promise<void> {
        const { containerEl, plugin } = this;
        const { settingName, settingDesc } = plugin.t.modals.reviewEdits;
        const t = plugin.t.settingsPages.privacy;
        new Setting(containerEl).setName(settingName).setDesc(settingDesc).addToggle((toggle) => toggle
            .setValue(plugin.settings.enableReviewedEdits)
            .onChange((value) => {
                plugin.settings.enableReviewedEdits = value;
                void plugin.saveSettings();
            }));

        containerEl.createEl('h3', { text: t.leavesTitle });
        const look = await lookAtAi(plugin);
        if (!look) { containerEl.createEl('p', { text: plugin.t.yourAi.unreadable }); return; }
        if (look.lines.every((line) => line.answer.now === null)) { new Setting(containerEl).setName(t.nothingSent).setDesc(t.nothingSentDesc); return; }
        containerEl.createEl('p', { text: t.leavesDesc, cls: 'setting-item-description' });
        for (const line of look.lines) new Setting(containerEl).setName(plugin.t.aiJobs.names[line.job]).setDesc(this.goesTo(line, look.facts));
    }

    private goesTo({ answer: { now } }: AiLine, facts: AiFacts): string {
        const t = this.plugin.t.settingsPages.privacy;
        if (now === null) return t.nowhere;
        if (now === 'azure') return t.toAzure;
        if (now.takes === 'consent') return t.staysHere;
        if (now.company !== 'own-server') return (facts.azure ? t.toOutside : t.to).replace('{company}', companyName(now.company, true));
        const { localEndpoint } = this.plugin.settings;
        return isLikelyLocalEndpoint(localEndpoint) ? t.staysHere : t.to.replace('{company}', extractHost(localEndpoint));
    }
}
